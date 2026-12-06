import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { chunkKey, chunkSegments, planChunks, segmentsFromPlain } from './chunking';
import { DailyLimitError, timeLabel } from './errors';
import { Audio, scriptFromPdf } from './gemini';
import { ensurePdfOnGemini } from './importer';
import { adaptChapter } from './prep';
import { applyPronunciations } from './pronounce';
import { castBook, castChunk } from './cast';
import { castRules } from './prep';
import { chunkCharsFor, engineConcurrency, engineProblem, ENGINE_NAMES, geminiKeysReady, laneOf, profileFromSettings, profileLabel, synth } from './speech';
import {
  chapterAudioFile, chapterPartialFile, chapterScriptFile, chapterTextFile, chapterTimingFile, getKey, loadBook, loadSettings, saveBook, writeText,
} from './storage';
import { alignSentences, chunkSentences, Cue, findPauses, matchWordTimes, wordTimes } from './timing';
import { Book, Engine, Segment, Settings, VoiceProfile } from './types';
import { resample16, silence, toPcm, trimSilence, wavHeader } from './wav';
import { listening } from './listening';
import { loadSettings as loadS, saveSettings } from './storage';

export const RATE = 24000; // every chapter file: 24 kHz, 16-bit, mono

export type BookProgress = {
  bookId: string;
  title: string;
  engine: Engine;
  lane: string;
  percent: number; // 0..1
  state: 'queued' | 'reading' | 'recording' | 'waiting' | 'error' | 'done';
  message: string;
  chapter?: number;
  waitUntil?: number;
  eta?: number; // seconds
  error?: string;
};

export type Progress = {
  running: boolean;
  books: Record<string, BookProgress>;
  order: string[]; // queue order
};

type QueueItem = { bookId: string; chapters?: number[]; redo?: boolean; addedAt: number; waitUntil?: number };

const queueFile = () => new File(Paths.document, '.queue.json');
const liveDir = () => {
  const d = new Directory(Paths.cache, 'live');
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
  return d;
};
/** Characters in the first speech request when someone is waiting to listen (a few seconds of audio). */
const QUICK_CHARS = 450;

/** A piece of a chapter that's still being recorded, ready to play. start/dur are seconds in the chapter. */
export type LiveChunk = { bookId: string; chapter: number; n: number; uri: string; start: number; dur: number };

/** Stop this book (or this chapter) for now and do something else first; progress is kept. */
class YieldError extends Error {
  constructor(public why: 'book' | 'chapter') {
    super('yield');
  }
}

const isLive = (bookId: string, i: number) => listening.live?.bookId === bookId && listening.live.chapter === i;
const gapMs = () => 220 + Math.round(Math.random() * 200); // people never pause identically
const CHAPTER_LEAD_MS = 700;

class Converter {
  private queue: QueueItem[] = [];
  private running = new Map<string, { abort: AbortController; engine: string; started: number; p0: number; yieldNow?: boolean }>();
  private liveListeners = new Set<(c: LiveChunk) => void>();
  private listeners = new Set<(p: Progress) => void>();
  private timer: any = null;
  private loaded = false;
  progress: Progress = { running: false, books: {}, order: [] };

  subscribe(fn: (p: Progress) => void) {
    this.listeners.add(fn);
    fn(this.progress);
    return () => void this.listeners.delete(fn);
  }
  private emitNow() {
    this.progress = { running: this.running.size > 0, books: { ...this.progress.books }, order: this.queue.map((q) => q.bookId) };
    this.listeners.forEach((l) => l(this.progress));
  }
  private emitTimer: any = null;
  private emit() {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emitNow();
    }, 250);
  }
  private setBook(id: string, patch: Partial<BookProgress>) {
    const prev = this.progress.books[id] || ({ bookId: id, title: '', engine: 'gemini', lane: 'gemini', percent: 0, state: 'queued', message: '' } as BookProgress);
    this.progress.books[id] = { ...prev, ...patch };
    this.emit();
  }

  /** Load the saved queue (after the app was closed) and carry on. */
  async restore() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const d = new Directory(Paths.cache, 'live');
      if (d.exists) d.delete();
    } catch {}
    try {
      const f = queueFile();
      if (f.exists) this.queue = JSON.parse(await f.text());
    } catch {}
    for (const q of this.queue) await this.describe(q.bookId, 'queued');
    this.emitNow();
    this.tick();
  }
  private persist() {
    const f = queueFile();
    if (!f.exists) f.create();
    f.write(JSON.stringify(this.queue));
  }

  private async describe(bookId: string, state: BookProgress['state']) {
    try {
      const b = await loadBook(bookId);
      const s = await loadSettings();
      const p = b.profile || profileFromSettings(s);
      this.setBook(bookId, { title: b.title, engine: p.engine, lane: laneOf(p, s), percent: bookPercent(b), state, message: state === 'queued' ? `Waiting · ${ENGINE_NAMES[p.engine]}` : '' });
    } catch {}
  }

  /** Add a book (or some chapters) to the queue, optionally with the voice to use. */
  async enqueue(bookId: string, opts: { chapters?: number[]; redo?: boolean; profile?: VoiceProfile } = {}) {
    await this.restore();
    if (opts.profile) {
      const b = await loadBook(bookId);
      b.profile = opts.profile;
      saveBook(b);
    }
    const existing = this.queue.find((q) => q.bookId === bookId);
    if (existing && !opts.chapters) {
      existing.waitUntil = undefined;
    } else if (existing && opts.chapters) {
      existing.chapters = existing.chapters ? Array.from(new Set([...existing.chapters, ...opts.chapters])) : undefined;
    } else {
      this.queue.push({ bookId, chapters: opts.chapters, redo: opts.redo, addedAt: Date.now() });
    }
    this.persist();
    await this.describe(bookId, 'queued');
    this.tick();
  }

  isQueued(bookId: string) {
    return this.queue.some((q) => q.bookId === bookId);
  }

  move(bookId: string, dir: -1 | 1) {
    const i = this.queue.findIndex((q) => q.bookId === bookId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= this.queue.length) return;
    [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]];
    this.persist();
    this.emitNow();
    this.tick();
  }

  /** Remove from the queue (stops it if it's converting). Finished chapters are kept. */
  stop(bookId?: string) {
    const ids = bookId ? [bookId] : this.queue.map((q) => q.bookId);
    this.queue = this.queue.filter((q) => !ids.includes(q.bookId));
    for (const id of ids) {
      this.running.get(id)?.abort.abort();
      delete this.progress.books[id];
    }
    this.persist();
    this.emitNow();
  }

  /**
   * One book at a time, in queue order: it's finished before the next one starts. A book waiting for a
   * daily limit to reset lets the next one go meanwhile, and takes over again when it can carry on.
   */
  private tick() {
    clearTimeout(this.timer);
    const now = Date.now();
    let nextWake = Infinity;
    const ready = this.queue.filter((q) => {
      if (q.waitUntil && q.waitUntil > now) {
        nextWake = Math.min(nextWake, q.waitUntil);
        return false;
      }
      return true;
    });
    const first = ready[0];
    for (const [id, r] of this.running) if (!first || id !== first.bookId) r.yieldNow = true; // stops at the next chunk
    if (first && !this.running.size) void this.start(first, this.progress.books[first.bookId]?.lane || 'gemini');
    if (nextWake < Infinity) this.timer = setTimeout(() => this.tick(), Math.min(nextWake - now + 1000, 2 ** 31 - 1));
    if (this.running.size) void activateKeepAwakeAsync('convert').catch(() => {});
    else deactivateKeepAwake('convert');
    this.emitNow();
  }

  /** Put a book at the front of the queue (adding it if needed) — e.g. you pressed play on it. */
  async prioritize(bookId: string) {
    await this.restore();
    if (!this.isQueued(bookId)) await this.enqueue(bookId);
    const i = this.queue.findIndex((q) => q.bookId === bookId);
    if (i > 0) {
      const [q] = this.queue.splice(i, 1);
      this.queue.unshift(q);
    }
    const q = this.queue[0];
    if (q) q.waitUntil = undefined;
    this.persist();
    this.tick();
  }

  /** Audio of a chapter being recorded, piece by piece, for listening straight away. */
  onLive(fn: (c: LiveChunk) => void) {
    this.liveListeners.add(fn);
    return () => void this.liveListeners.delete(fn);
  }

  /** Everything recorded so far of a chapter still in progress, as one playable file (null if nothing yet). */
  async liveSnapshot(bookId: string, i: number): Promise<{ uri: string; dur: number; next: number } | null> {
    const b = await loadBook(bookId).catch(() => null);
    const ch = b?.chapters[i];
    if (!b || !ch || ch.status !== 'speaking' || !ch.chunksDone || !ch.pcmBytes) return null;
    const partial = chapterPartialFile(bookId, i);
    if (!partial.exists) return null;
    const snap = new File(liveDir(), `${bookId}-${i}-snap${ch.chunksDone}.wav`);
    if (snap.exists) snap.delete();
    partial.copy(snap);
    const h = snap.open(FileMode.ReadWrite);
    try {
      h.offset = 0;
      h.writeBytesSync(wavHeader(ch.pcmBytes, RATE)); // bytes past this (a chunk being written) are ignored
    } finally {
      h.close();
    }
    return { uri: snap.uri, dur: ch.pcmBytes / (RATE * 2), next: ch.chunksDone };
  }

  private writeLive(bookId: string, i: number, n: number, parts: Uint8Array[], start: number) {
    if (!this.liveListeners.size) return;
    try {
      const len = parts.reduce((a, x) => a + x.length, 0);
      const f = new File(liveDir(), `${bookId}-${i}-${n}.wav`);
      if (f.exists) f.delete();
      f.create();
      const h = f.open(FileMode.WriteOnly);
      try {
        h.writeBytesSync(wavHeader(len, RATE));
        for (const x of parts) h.writeBytesSync(x);
      } finally {
        h.close();
      }
      const c: LiveChunk = { bookId, chapter: i, n, uri: f.uri, start, dur: len / (RATE * 2) };
      this.liveListeners.forEach((l) => l(c));
    } catch {}
  }

  /** Should this book stop for now (another book goes first), or switch to the chapter you're waiting for? */
  private shouldYield(book: Book, i: number): 'book' | 'chapter' | null {
    if (this.running.get(book.id)?.yieldNow) return 'book';
    const L = listening.live;
    if (L && L.bookId === book.id && L.chapter !== i && book.chapters[L.chapter] && book.chapters[L.chapter].status !== 'done') return 'chapter';
    return null;
  }

  private async start(q: QueueItem, engine: string) {
    const abort = new AbortController();
    // claim the slot straight away, so a second tick can't start another book meanwhile
    const slot = { abort, engine, started: Date.now(), p0: 0 };
    this.running.set(q.bookId, slot);
    const book0 = await loadBook(q.bookId).catch(() => null);
    if (!book0) {
      this.running.delete(q.bookId);
      this.stop(q.bookId);
      this.tick();
      return;
    }
    slot.p0 = bookPercent(book0);
    this.setBook(q.bookId, { state: 'reading', message: 'Starting…', error: undefined, waitUntil: undefined });
    this.emitNow();
    let finished = false;
    try {
      await this.runBook(q, abort.signal);
      finished = true;
    } catch (e: any) {
      if (e instanceof YieldError) {
        this.setBook(q.bookId, { state: 'queued', message: 'Paused · another book goes first', eta: undefined });
      } else if (e instanceof DailyLimitError) {
        q.waitUntil = e.resumeAt;
        this.setBook(q.bookId, { state: 'waiting', waitUntil: e.resumeAt, message: `${e.message} · carries on at ${timeLabel(e.resumeAt)}` });
      } else if (e?.message !== 'cancelled') {
        this.setBook(q.bookId, { state: 'error', error: e?.message || String(e), message: e?.message || String(e) });
        // keep it in the queue but don't spin on it
        q.waitUntil = Date.now() + 10 * 60e3;
      }
    } finally {
      this.running.delete(q.bookId);
      if (finished) {
        this.queue = this.queue.filter((x) => x !== q);
        this.setBook(q.bookId, { state: 'done', percent: 1, message: 'Ready to listen', eta: undefined });
        setTimeout(() => {
          if (this.progress.books[q.bookId]?.state === 'done') delete this.progress.books[q.bookId];
          this.emitNow();
        }, 60e3);
      }
      this.persist();
      this.tick();
    }
  }

  private async runBook(q: QueueItem, signal: AbortSignal) {
    const s = await loadSettings();
    const book = await loadBook(q.bookId);
    const profile = book.profile || profileFromSettings(s);
    const problem = await engineProblem(profile.engine, s);
    if (problem) throw new Error(problem);

    const idxs = (q.chapters ?? book.chapters.map((_, i) => i)).filter((i) => i < book.chapters.length);
    if (q.redo) {
      idxs.forEach((i) => resetChapter(book, i));
      q.redo = false;
      this.persist();
    }
    const todo = idxs.filter((i) => !(book.chapters[i].status === 'done' && chapterAudioFile(book, i).exists));
    const update = (msg: string, state: BookProgress['state'], chapter?: number) => {
      const r = this.running.get(book.id);
      const pct = bookPercent(book);
      let eta: number | undefined;
      if (r && pct - r.p0 > 0.01) eta = ((Date.now() - r.started) / 1000) * ((1 - pct) / (pct - r.p0));
      this.setBook(book.id, { title: book.title, engine: profile.engine, lane: laneOf(profile, s), percent: pct, state, message: msg, chapter, eta });
    };

    // Text preparation runs ahead of the voice, several chapters at once.
    const prep = new Map<number, Promise<Segment[]>>();
    const AHEAD = 4;
    const ensurePrep = (i: number) => {
      if (!prep.has(i)) {
        const p = this.ensureScript(book, i, s, profile, signal, (m) => update(m, 'reading', i));
        p.catch(() => {}); // handled when awaited
        prep.set(i, p);
      }
      return prep.get(i)!;
    };
    /** Chapters still to do, with the one you're about to listen to first. */
    const remaining = new Set(todo);
    const order = () => {
      const list = [...remaining].sort((a, b) => a - b);
      if (listening.bookId !== book.id || listening.chapter < 0) return list;
      const from = listening.chapter;
      return [...list.filter((i) => i >= from), ...list.filter((i) => i < from)];
    };

    while (remaining.size || this.liveWanted(book) !== null) {
      if (signal.aborted) throw new Error('cancelled');
      if (this.running.get(book.id)?.yieldNow) throw new YieldError('book');
      // the chapter you're waiting to hear goes first, even if it wasn't part of this job
      const want = this.liveWanted(book);
      if (want !== null) remaining.add(want);
      const next = order();
      const i = next[0];
      remaining.delete(i);
      const ch = book.chapters[i];
      // Someone is waiting for this chapter: short first request, and its first part of the text first.
      const early: { p?: Promise<void> } = {};
      if (isLive(book.id, i) && !ch.chunksDone && !prep.has(i) && !chapterScriptFile(book.id, i).exists) {
        const p = this.ensureScript(book, i, s, profile, signal, (m) => update(m, 'reading', i), (first) => {
          early.p = this.recordFirst(book, i, first, s, profile, signal).catch(() => {});
        });
        p.catch(() => {});
        prep.set(i, p);
      }
      next.slice(0, AHEAD).forEach(ensurePrep);
      update(`Preparing “${ch.title}”`, 'reading', i);
      let segs: Segment[];
      try {
        segs = await ensurePrep(i);
        if (early.p) await early.p;
      } catch (e: any) {
        if (e instanceof DailyLimitError || e?.message === 'cancelled' || signal.aborted) throw e;
        ch.status = 'error';
        ch.error = e?.message || String(e);
        saveBook(book);
        continue;
      }
      try {
        await this.synthesize(book, i, segs, s, profile, signal, (m) => update(m, 'recording', i));
      } catch (e: any) {
        if (e instanceof YieldError && e.why === 'chapter') {
          remaining.add(i); // picked up again after the chapter you're listening to
          saveBook(book);
          continue;
        }
        if (e instanceof YieldError) {
          saveBook(book);
          throw e;
        }
        if (e instanceof DailyLimitError || e?.message === 'cancelled' || signal.aborted) {
          if (ch.status === 'speaking' && !ch.chunksDone) ch.status = 'scripted';
          saveBook(book);
          throw e instanceof DailyLimitError ? e : new Error('cancelled');
        }
        ch.status = 'error';
        ch.error = e?.message || String(e);
        saveBook(book);
        if (/key|PERMISSION|401|403|billing|region/i.test(ch.error!)) throw e;
      }
    }
    const failed = todo.filter((i) => book.chapters[i].status === 'error');
    if (failed.length) throw new Error(`${failed.length} chapter${failed.length > 1 ? 's' : ''} failed — long-press them to retry`);
  }

  /** A chapter you're listening to live that this job still has to record (or null). */
  private liveWanted(book: Book): number | null {
    const L = listening.live;
    if (!L || L.bookId !== book.id) return null;
    const c = book.chapters[L.chapter];
    return c && c.status !== 'done' && c.status !== 'error' ? L.chapter : null;
  }

  /**
   * Records the opening lines of a chapter as soon as its first bit of text is ready, so listening can start
   * in seconds. The rest of the chapter carries on from here (same chunk plan, checked by fingerprint).
   */
  private async recordFirst(book: Book, i: number, first: Segment[], s: Settings, p: VoiceProfile, signal: AbortSignal) {
    const ch = book.chapters[i];
    if (ch.chunksDone) return;
    const size = chunkCharsFor(p.engine, s);
    const head = planChunks(first, size, QUICK_CHARS, !!p.cast)[0];
    if (!head?.length) return;
    const c0 = castChunk(book, p, head);
    const spoken = await synthSafe(s, c0.profile, applyPronunciations(c0.parts, book.pronounce), signal);
    const body = trimSilence(spoken.pcm, RATE);
    if (ch.chunksDone || signal.aborted) return;
    const partial = chapterPartialFile(book.id, i);
    if (partial.exists) partial.delete();
    partial.create();
    const lead = silence(CHAPTER_LEAD_MS, RATE);
    const gap = silence(gapMs(), RATE);
    const h = partial.open(FileMode.ReadWrite);
    try {
      h.offset = 0;
      h.writeBytesSync(wavHeader(0, RATE));
      h.writeBytesSync(lead);
      h.writeBytesSync(body);
      h.writeBytesSync(gap);
    } finally {
      h.close();
    }
    const cues = buildCues(head, spoken, body, lead.length / (RATE * 2));
    writeText(chapterTimingFile(book.id, i), JSON.stringify(cues));
    Object.assign(ch, {
      status: 'speaking', chunksDone: 1, chunkChars: size, pcmBytes: lead.length + body.length + gap.length, sampleRate: RATE,
      voiceLabel: profileLabel(p), quick: { chars: QUICK_CHARS, key: chunkKey(head) },
    });
    saveBook(book);
    if (isLive(book.id, i)) this.writeLive(book.id, i, 0, [lead, body, gap], 0);
  }

  private async ensureScript(
    book: Book, i: number, s: Settings, p: VoiceProfile, signal: AbortSignal, say: (m: string) => void, onFirst?: (segs: Segment[]) => void
  ): Promise<Segment[]> {
    const f = chapterScriptFile(book.id, i);
    if (f.exists) return JSON.parse(await f.text());
    const ch = book.chapters[i];
    ch.status = 'scripting';
    ch.error = undefined;
    saveBook(book);

    let segs: Segment[] = [];
    if (book.format === 'pdf' && !book.pdfText) {
      const key = await getKey('gemini');
      if (!key) throw new Error('This PDF needs Gemini (or a Mistral key for OCR) to be read');
      const file = await ensurePdfOnGemini(book, key);
      const [a, b] = ch.pages!;
      for (let pg = a; pg <= b; pg += 8) {
        const range: [number, number] = [pg, Math.min(b, pg + 7)];
        say(`Reading pages ${range[0]}–${range[1]}`);
        segs.push(...(await scriptFromPdf(key, s.textModel, file, range, ch.title, signal, p.narration)));
      }
    } else {
      const text = await chapterTextFile(book.id, i).text();
      if (!p.adaptText) segs = segmentsFromPlain(`${ch.title}\n\n${text}`);
      else {
        // full cast: find the characters once, then each line is tagged with who says it
        let extra = '';
        if (p.cast && p.engine === 'gemini') {
          if (!book.cast?.length) {
            say('Casting the characters…');
            await castBook(book, p, signal).catch(() => []);
          }
          if (book.cast?.length) extra = castRules(book.cast.map((m) => m.name));
        }
        segs = await adaptChapter(ch.title, text, p.narration, s.textModel, (d, t) => say(`Adapting “${ch.title}” ${d}/${t}`), signal, onFirst, extra);
      }
      if (!p.adaptText && onFirst) onFirst(segs);
    }
    if (!segs.length) throw new Error('No narratable text in this section');
    writeText(f, JSON.stringify(segs));
    if (ch.status === 'scripting') ch.status = 'scripted';
    saveBook(book);
    return segs;
  }

  private async synthesize(book: Book, i: number, segs: Segment[], s: Settings, p: VoiceProfile, signal: AbortSignal, say: (m: string) => void) {
    const ch = book.chapters[i];
    const size = (ch.chunksDone && ch.chunkChars) || chunkCharsFor(p.engine, s);
    ch.chunkChars = size;
    // someone waiting to listen: a short first request; a chapter started that way keeps the same plan
    const quickNow = !ch.chunksDone && isLive(book.id, i);
    const first = ch.chunksDone ? ch.quick?.chars : quickNow ? QUICK_CHARS : undefined;
    const chunks = planChunks(segs, size, first, !!p.cast);
    const partial = chapterPartialFile(book.id, i);
    const label = profileLabel(p);
    const planChanged = !!ch.chunksDone && !!ch.quick && ch.quick.key !== chunkKey(chunks[0] || []);
    if ((ch.voiceLabel && ch.voiceLabel !== label && ch.chunksDone) || planChanged) {
      if (partial.exists) partial.delete();
      ch.chunksDone = 0;
      ch.pcmBytes = 0;
      ch.quick = undefined;
    }
    if (!ch.chunksDone) ch.quick = first ? { chars: first, key: chunkKey(chunks[0] || []) } : undefined;
    if (!partial.exists || ch.sampleRate !== RATE) {
      if (partial.exists) partial.delete();
      const tf = chapterTimingFile(book.id, i);
      if (tf.exists) tf.delete();
      partial.create();
      ch.chunksDone = 0;
      ch.pcmBytes = 0;
    }
    ch.status = 'speaking';
    ch.chunksTotal = chunks.length;
    ch.voiceLabel = label;
    ch.sampleRate = RATE;
    saveBook(book);

    const timingFile = chapterTimingFile(book.id, i);
    let cues: Cue[] = [];
    if (ch.pcmBytes && timingFile.exists) {
      try {
        cues = JSON.parse(await timingFile.text());
      } catch {}
    }
    const handle = partial.open(FileMode.ReadWrite);
    try {
      if (!ch.pcmBytes) {
        handle.offset = 0;
        handle.writeBytesSync(wavHeader(0, RATE));
        const lead = silence(CHAPTER_LEAD_MS, RATE);
        handle.writeBytesSync(lead);
        ch.pcmBytes = lead.length;
      }
      // several Gemini keys: more requests at once (each key has its own allowance)
      const conc = p.engine === 'gemini' ? Math.min(8, engineConcurrency(p.engine, s) * Math.min(3, await geminiKeysReady(p.ttsModel || s.ttsModel))) : engineConcurrency(p.engine, s);
      let next = ch.chunksDone || 0;
      while (next < chunks.length) {
        if (signal.aborted) throw new Error('cancelled');
        const y = this.shouldYield(book, i);
        if (y) throw new YieldError(y);
        say(`Recording “${ch.title}” ${Math.round((next / chunks.length) * 100)}%`);
        // the quick first request goes alone, so it's ready as soon as possible
        const batch = chunks.slice(next, next + (next === 0 && ch.quick ? 1 : conc));
        const audios = await Promise.all(
          batch.map((parts) => {
            const c = castChunk(book, p, parts); // full cast: this request's character voice
            return synthSafe(s, c.profile, applyPronunciations(c.parts, book.pronounce), signal);
          })
        );
        for (let b = 0; b < audios.length; b++) {
          const body = trimSilence(audios[b].pcm, RATE);
          const startSec = ch.pcmBytes! / (RATE * 2);
          cues.push(...buildCues(batch[b], audios[b], body, startSec));
          handle.offset = 44 + ch.pcmBytes!;
          handle.writeBytesSync(body);
          const gap = silence(gapMs(), RATE);
          handle.writeBytesSync(gap);
          ch.pcmBytes! += body.length + gap.length;
          // listening to this chapter right now: hand the new audio to the player
          if (isLive(book.id, i)) this.writeLive(book.id, i, next, next === 0 ? [silence(CHAPTER_LEAD_MS, RATE), body, gap] : [body, gap], next === 0 ? 0 : startSec);
          next++;
          ch.chunksDone = next;
        }
        writeText(timingFile, JSON.stringify(cues));
        saveBook(book);
      }
      handle.offset = 0;
      handle.writeBytesSync(wavHeader(ch.pcmBytes!, RATE));
    } finally {
      handle.close();
    }
    const out = chapterAudioFile(book, i);
    if (out.exists) out.delete();
    partial.move(out);
    ch.durationSec = ch.pcmBytes! / (RATE * 2);
    ch.status = 'done';
    ch.error = undefined;
    saveBook(book);
  }
}

const letters = (parts: Segment[]) => parts.reduce((n, x) => n + x.text.replace(/<[^>]{1,20}>/g, '').length, 0);

/**
 * One speech request, 24 kHz PCM out. Big Gemini requests give more audio per day (the free
 * limit counts requests), but if Gemini cuts a long one short we split it, try again, and
 * remember to use smaller requests from now on.
 */
type Spoken = { pcm: Uint8Array; words?: { w: string; t: number }[] };

async function synthSafe(s: Settings, p: VoiceProfile, parts: Segment[], signal?: AbortSignal, depth = 0): Promise<Spoken> {
  const chars = letters(parts);
  let pcm: Uint8Array | null = null;
  let words: Spoken['words'];
  let cut = false;
  try {
    const a = await synth(s, p, parts, signal);
    pcm = to24k(a);
    words = a.words;
    cut = !!a.truncated;
  } catch (e: any) {
    if (e?.message !== 'TRUNCATED' && !/too long|exceeds|maximum|token/i.test(e?.message || '')) throw e;
    cut = true;
  }
  const seconds = pcm ? pcm.length / 2 / RATE : 0;
  // natural speech is ~13–16 characters a second; far less audio than that means it was cut off
  if (p.engine === 'gemini' && chars > 900 && depth < 3 && (cut || seconds < (chars / 15) * 0.45)) {
    const halves = chunkSegments(parts, Math.ceil(chars / 2) + 40);
    if (halves.length > 1) {
      const smaller = Math.max(1500, Math.floor(chars * 0.7));
      if (smaller < s.chunkChars) {
        const cur = await loadS();
        if (smaller < cur.chunkChars) await saveSettings({ ...cur, chunkChars: smaller });
      }
      const pieces: Uint8Array[] = [];
      for (const h of halves) pieces.push((await synthSafe(s, p, h, signal, depth + 1)).pcm);
      const gap = silence(gapMs(), RATE);
      const out = new Uint8Array(pieces.reduce((n, x) => n + x.length, 0) + gap.length * (pieces.length - 1));
      let o = 0;
      pieces.forEach((x, k) => {
        out.set(x, o);
        o += x.length;
        if (k < pieces.length - 1) {
          out.set(gap, o);
          o += gap.length;
        }
      });
      return { pcm: out };
    }
  }
  if (!pcm) throw new Error('No audio returned');
  return { pcm, words };
}

/**
 * Read-along timing for one chunk of speech: when each sentence starts (and each word), in chapter time.
 * Exact when the voice service reports word times; otherwise worked out from the pauses in the audio.
 */
function buildCues(parts: Segment[], spoken: Spoken, body: Uint8Array, startSec: number): Cue[] {
  const sentences = chunkSentences(parts);
  const dur = body.length / (RATE * 2);
  let starts: number[] | null = null;
  let words: number[][] = [];
  if (spoken.words?.length) {
    const trimmed = (body.byteOffset - spoken.pcm.byteOffset) / 2 / RATE;
    const ws = spoken.words.map((x) => ({ w: x.w, t: x.t - trimmed }));
    const per: number[][] = [];
    let j = 0;
    for (const x of sentences) {
      const m = matchWordTimes(x.s, ws, j);
      if (!m) break;
      per.push(m.times);
      j = m.next;
    }
    if (per.length === sentences.length) {
      starts = per.map((t) => Math.max(0, t[0]));
      words = per.map((t) => t.map((v) => +Math.max(0, v - t[0]).toFixed(2)));
    }
  }
  if (!starts) {
    starts = alignSentences(sentences.map((x) => x.s), dur, findPauses(body, RATE));
    const fine = findPauses(body, RATE, 60);
    words = sentences.map((x, k) => {
      const a = starts![k];
      const b = starts![k + 1] ?? dur;
      return wordTimes(x.s, b - a, fine.filter((q) => q.t > a && q.t < b).map((q) => ({ t: q.t - a, len: q.len })));
    });
  }
  return sentences.map((x, k) => ({ t: +(startSec + starts![k]).toFixed(2), s: x.s, p: x.p, ...(x.d ? { d: true } : {}), ...(words[k]?.length > 1 ? { w: words[k] } : {}) }));
}

/** Progress of a whole book, 0..1 (text prep counts for a little, the voice for the rest). */
export function bookPercent(b: Book): number {
  if (!b.chapters.length) return 0;
  let sum = 0;
  for (const c of b.chapters) {
    if (c.status === 'done') sum += 1;
    else if (c.status === 'speaking') sum += 0.12 + 0.88 * ((c.chunksDone || 0) / Math.max(1, c.chunksTotal || 1));
    else if (c.status === 'scripted') sum += 0.12;
    else if (c.status === 'scripting') sum += 0.04;
  }
  return sum / b.chapters.length;
}

function to24k(a: Audio): Uint8Array {
  const pcm = toPcm(a.bytes, a.mimeType);
  if (pcm.bits !== 16) throw new Error(`Unexpected audio format ${pcm.bits}-bit`);
  let data = pcm.data;
  if (pcm.channels === 2) {
    const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const mono = new Uint8Array(data.length / 2);
    const m = new DataView(mono.buffer);
    for (let i = 0; i < mono.length / 2; i++) m.setInt16(i * 2, (v.getInt16(i * 4, true) + v.getInt16(i * 4 + 2, true)) >> 1, true);
    data = mono;
  }
  return resample16(data, pcm.sampleRate, RATE);
}

export function voiceLabel(s: Settings) {
  return profileLabel(profileFromSettings(s));
}

export function resetChapter(book: Book, i: number, keepScript = true) {
  const ch = book.chapters[i];
  for (const f of [chapterPartialFile(book.id, i), chapterAudioFile(book, i), chapterTimingFile(book.id, i)]) if (f.exists) f.delete();
  if (!keepScript) {
    const sc = chapterScriptFile(book.id, i);
    if (sc.exists) sc.delete();
  }
  Object.assign(ch, { status: 'pending', chunksDone: 0, pcmBytes: 0, chunksTotal: undefined, durationSec: undefined, error: undefined, voiceLabel: undefined });
  saveBook(book);
}

export const converter = new Converter();

export async function previewVoice(s: Settings, text: string, profile?: VoiceProfile): Promise<File> {
  const p = { ...(profile || profileFromSettings(s)), dialogueMode: false };
  const a = await synth(s, p, [{ speaker: 'NARRATOR', text }]);
  return audioToWavFile(a);
}

export async function audioToWavFile(a: Audio): Promise<File> {
  const data = to24k(a);
  const f = new File(Paths.cache, `preview-${Date.now()}.wav`);
  f.create();
  const h = f.open(FileMode.WriteOnly);
  h.writeBytesSync(wavHeader(data.length, RATE));
  h.writeBytesSync(data);
  h.close();
  return f;
}
