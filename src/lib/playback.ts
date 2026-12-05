import { AudioPlayer, AudioPlaylist, AudioPlaylistStatus, createAudioPlayer, createAudioPlaylist, setAudioModeAsync } from 'expo-audio';
import { uid } from './bytes';
import { cueAt, Cue } from './timing';
import { chapterAudioFile, chapterTimingFile, loadBook, loadSettings, onBookSaved, saveSettings, updateBook } from './storage';
import { coverUri } from './covers';
import { converter, LiveChunk } from './converter';
import { Book, Bookmark } from './types';
import { listening } from './listening';

export const SKIP_SEC = 40;

/** Sleep timer: stop after N minutes, after N chapters (1 = end of this chapter), or at the end of the book. */
export type SleepMode = { kind: 'minutes'; n: number } | { kind: 'chapters'; n: number } | { kind: 'book' } | null;
const FADE_SEC = 30;

export type PlayState = {
  book?: Book;
  chapter: number;
  playing: boolean;
  time: number;
  duration: number;
  rate: number;
  sleepLabel?: string;
  /** finished what's recorded; the next chapter plays as soon as it's converted */
  waiting?: boolean;
  /** this chapter is still being recorded (you're hearing it as it's made) */
  live?: boolean;
};

/** One track in the playlist: a whole chapter file, or a piece of a chapter still being recorded (off = its start in the chapter). */
type Entry = { ch: number; off: number; dur: number; live?: boolean };

/**
 * One app-wide playlist (one track per recorded chapter) so that:
 *  - audio keeps going in the background and auto-advances chapters,
 *  - lock screen / headphones / Siri ("skip back 40 seconds", "next track") work natively,
 *  - your exact place is saved and restored after the app is closed.
 */
class Playback {
  private pl: AudioPlaylist | null = null;
  private entries: Entry[] = []; // playlist index -> where it is in the book
  private cur = 0; // playlist index playing now
  private liveOff: (() => void) | null = null;
  private liveNext = new Map<number, number>(); // chapter -> next live piece expected
  private liveBuf: LiveChunk[] = [];
  private listeners = new Set<(s: PlayState) => void>();
  private pendingSeek: number | null = null;
  private lastSave = 0;
  private sleepTick: ReturnType<typeof setInterval> | null = null;
  private sleepEndsAt = 0; // ms timestamp for minute mode
  private chaptersLeft = 0; // chapter mode
  private sleepMode: SleepMode = null;
  private modeSet = false;
  /** Reached the end of what's recorded while the book is still converting: play the next chapter when it lands. */
  private waitingNext = false;
  /** played something since the last save (for "last listened") */
  private heard = false;
  state: PlayState = { chapter: -1, playing: false, time: 0, duration: 0, rate: 1 };

  constructor() {
    // newly finished chapters join the queue while you listen
    onBookSaved((b) => {
      if (!this.pl || b.id !== this.state.book?.id) return;
      // keep the player's copy fresh (bookmarks, cover, newly recorded chapters)
      const newCover = b.cover !== this.state.book.cover;
      this.emit({ book: b });
      if (newCover) {
        try {
          this.pl.updateLockScreenMetadata(this.meta(b, this.state.chapter));
        } catch {}
      }
      const last = this.entries[this.entries.length - 1]?.ch ?? -1;
      for (let i = last + 1; i < b.chapters.length; i++) {
        if (b.chapters[i].status !== 'done') break;
        const f = chapterAudioFile(b, i);
        if (!f.exists) break;
        this.append({ ch: i, off: 0, dur: b.chapters[i].durationSec || 0 }, f.uri);
      }
      if (this.state.live && b.chapters[this.state.chapter]?.status === 'done') this.emit({ live: false });
    });
  }

  subscribe(fn: (s: PlayState) => void) {
    this.listeners.add(fn);
    fn(this.state);
    return () => void this.listeners.delete(fn);
  }
  private emit(p: Partial<PlayState>) {
    this.state = { ...this.state, ...p };
    listening.bookId = this.state.book?.id;
    listening.chapter = this.state.chapter;
    this.listeners.forEach((l) => l(this.state));
  }

  private async load(bookId: string, chapter: number, time: number, autoplay: boolean) {
    await this.audioMode();
    if (!this.modeSet) {
      this.modeSet = true;
      this.state.rate = (await loadSettings()).playbackRate || 1;
    }
    const book = await loadBook(bookId);
    const entries: Entry[] = [];
    const sources: { uri: string }[] = [];
    book.chapters.forEach((c, i) => {
      const f = chapterAudioFile(book, i);
      if (c.status === 'done' && f.exists) {
        entries.push({ ch: i, off: 0, dur: c.durationSec || 0 });
        sources.push({ uri: f.uri });
      }
    });
    const idx = entries.findIndex((e) => e.ch === chapter);
    if (idx < 0) throw new Error('This chapter has no audio yet');
    this.stopLive();
    this.build(book, entries, sources, idx, time, autoplay);
    const s = await loadSettings();
    if (s.lastBookId !== bookId) await saveSettings({ ...s, lastBookId: bookId });
  }

  /** A fresh playlist. */
  private build(book: Book, entries: Entry[], sources: { uri: string }[], idx: number, time: number, autoplay: boolean) {
    if (this.pl) {
      try {
        this.pl.clearLockScreenControls();
        this.pl.destroy();
      } catch {}
    }
    this.waitingNext = false;
    const pl = createAudioPlaylist({ sources, updateInterval: 250, loop: 'none' });
    this.pl = pl;
    this.entries = entries;
    this.cur = idx;
    pl.addListener('playlistStatusUpdate', (st) => this.onStatus(st));
    pl.addListener('trackChanged', (e) => this.onTrack(e.currentIndex, e.previousIndex));
    if (idx > 0) pl.skipTo(idx);
    const local = time - entries[idx].off;
    this.pendingSeek = local > 1 ? local : null;
    pl.playbackRate = this.state.rate;
    const chapter = entries[idx].ch;
    this.emit({ book, chapter, waiting: false, live: !!entries[idx].live && book.chapters[chapter]?.status !== 'done' });
    this.lockScreen(chapter);
    if (autoplay) pl.play();
    this.emit({ playing: autoplay, time, duration: this.chapterDur(chapter) });
  }

  /** Adds a track at the end; if we were waiting for it, plays it. */
  private append(e: Entry, uri: string) {
    if (!this.pl) return;
    this.pl.add({ uri });
    this.entries.push(e);
    if (this.waitingNext) {
      this.waitingNext = false;
      this.pendingSeek = null;
      this.pl.skipTo(this.entries.length - 1);
      this.emit({ waiting: false, chapter: e.ch, time: e.off, live: !!e.live });
      this.play();
    } else if (e.ch === this.state.chapter && e.live) {
      this.emit({ duration: this.chapterDur(e.ch) });
    }
  }

  /** Length of a chapter (for a chapter still being recorded: what's recorded so far). */
  private chapterDur(ch: number): number {
    const parts = this.entries.filter((e) => e.ch === ch);
    if (parts.some((e) => e.live)) return Math.max(0, ...parts.map((e) => e.off + e.dur));
    return this.state.book?.chapters[ch]?.durationSec || parts[0]?.dur || this.state.duration;
  }

  /**
   * Play a chapter now, even if it isn't recorded yet: it jumps the queue, its first lines are recorded in
   * a few seconds, and the rest streams in while you listen.
   */
  async listenNow(bookId: string, chapter: number, startAt?: number) {
    const book = await loadBook(bookId);
    if (!book.chapters[chapter]) return;
    if (book.chapters[chapter].status === 'done' && chapterAudioFile(book, chapter).exists) return this.open(bookId, chapter, startAt);
    const time = startAt ?? (book.position?.chapter === chapter ? book.position.time : 0);
    await this.audioMode();
    if (!this.modeSet) {
      this.modeSet = true;
      this.state.rate = (await loadSettings()).playbackRate || 1;
    }
    if (this.pl) {
      try {
        this.pl.pause();
        this.pl.clearLockScreenControls();
        this.pl.destroy();
      } catch {}
      this.pl = null;
    }
    this.entries = [];
    this.waitingNext = true;
    this.pendingStart = time;
    this.emit({ book, chapter, time, duration: 0, playing: false, waiting: true, live: true });
    await this.goLive(bookId, chapter);
    await converter.prioritize(bookId);
    const s = await loadSettings();
    if (s.lastBookId !== bookId) await saveSettings({ ...s, lastBookId: bookId });
  }
  private pendingStart = 0;

  /** Follow a chapter that's being recorded: what's there now, then each new piece as it's made. */
  private async goLive(bookId: string, chapter: number) {
    listening.live = { bookId, chapter };
    if (!this.liveOff) this.liveOff = converter.onLive((c) => this.onLiveChunk(c));
    if (this.liveNext.has(chapter)) return;
    this.liveNext.set(chapter, 0);
    const snap = await converter.liveSnapshot(bookId, chapter);
    if (snap && (this.liveNext.get(chapter) || 0) <= snap.next) {
      this.liveNext.set(chapter, snap.next);
      this.addLive({ ch: chapter, off: 0, dur: snap.dur, live: true }, snap.uri);
    }
    this.drainLive();
  }

  private onLiveChunk(c: LiveChunk) {
    if (c.bookId !== this.state.book?.id || !this.liveNext.has(c.chapter)) return;
    this.liveBuf.push(c);
    this.drainLive();
  }

  private drainLive() {
    for (let progress = true; progress; ) {
      progress = false;
      for (const c of [...this.liveBuf]) {
        const want = this.liveNext.get(c.chapter);
        if (want === undefined || c.n < want) {
          this.liveBuf.splice(this.liveBuf.indexOf(c), 1);
        } else if (c.n === want) {
          this.liveBuf.splice(this.liveBuf.indexOf(c), 1);
          this.liveNext.set(c.chapter, want + 1);
          this.addLive({ ch: c.chapter, off: c.start, dur: c.dur, live: true }, c.uri);
          progress = true;
        }
      }
    }
  }

  private addLive(e: Entry, uri: string) {
    const book = this.state.book;
    if (!book) return;
    if (!this.pl) {
      // the first audio of the chapter you're waiting for: start playing
      this.waitingNext = false;
      const t = Math.max(0, Math.min(this.pendingStart, e.off + e.dur - 1));
      this.build(book, [e], [{ uri }], 0, t, true);
      return;
    }
    this.append(e, uri);
  }

  private stopLive() {
    this.liveOff?.();
    this.liveOff = null;
    this.liveNext.clear();
    this.liveBuf = [];
    listening.live = undefined;
  }

  private meta(book: Book, chapter: number) {
    return { title: book.chapters[chapter]?.title, artist: book.title, albumTitle: book.author, artworkUrl: coverUri(book) };
  }

  /** Play a chapter (resumes from your saved spot in that chapter unless startAt is given). */
  async open(bookId: string, chapter: number, startAt?: number) {
    const book = await loadBook(bookId);
    const resume = startAt ?? (book.position?.chapter === chapter ? book.position.time : 0);
    await this.load(bookId, chapter, resume, true);
  }

  /** Continue a book from where you left it (recording the chapter first if it isn't yet). */
  async resumeBook(bookId: string, autoplay = true) {
    const book = await loadBook(bookId);
    const ch = book.position?.chapter ?? 0;
    const time = book.position?.time || 0;
    const ready = book.chapters[ch]?.status === 'done' && chapterAudioFile(book, ch).exists;
    if (ready) return this.load(bookId, ch, time, autoplay);
    if (autoplay) return this.listenNow(bookId, ch, time);
    // not recorded yet: show it, and record it as soon as you press play
    this.emit({ book, chapter: ch, time, duration: 0, playing: false });
  }

  /** On app start: put the last book back exactly where you left it (paused). */
  async restore() {
    if (this.pl) return;
    const s = await loadSettings();
    if (!s.lastBookId) return;
    try {
      await this.resumeBook(s.lastBookId, false);
    } catch {}
  }

  private async audioMode() {
    await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' }).catch(() => {});
  }

  /** Lock screen / Control Center controls for the book (taken back from the converter's notice). */
  private lockScreen(chapter = this.state.chapter) {
    const book = this.state.book;
    if (!this.pl || !book) return;
    try {
      this.pl.setActiveForLockScreen(true, this.meta(book, chapter), {
        showSeekBackward: true,
        seekBackwardIntervalSeconds: SKIP_SEC,
        showSeekForward: true,
        seekForwardIntervalSeconds: SKIP_SEC,
        showNextTrack: true, // replaces the forward button on iOS; Siri "next track" = next chapter
        showPreviousTrack: false, // keep the 40 s rewind button on the lock screen
      });
    } catch {}
  }

  play() {
    if (!this.pl) {
      const b = this.state.book;
      if (b && this.state.chapter >= 0 && !this.state.waiting) void this.listenNow(b.id, this.state.chapter, this.state.time).catch(() => {});
      return;
    }
    void this.audioMode().then(() => {
      this.lockScreen();
      this.pl?.play();
    });
  }
  pause() {
    if (!this.pl && this.state.waiting) {
      // stop waiting for a chapter that's being recorded (it keeps recording; press play to hear it)
      this.waitingNext = false;
      this.stopLive();
      this.emit({ waiting: false, playing: false });
      return;
    }
    this.pl?.pause();
    void this.savePosition();
  }
  toggle() {
    if (!this.pl) return this.play();
    this.state.playing ? this.pause() : this.play();
  }

  async seekBy(sec: number) {
    if (!this.pl) return;
    const t = this.state.time + sec;
    const firstOfCh = this.entries.findIndex((e) => e.ch === this.state.chapter);
    if (t < 0 && sec < 0 && firstOfCh > 0) {
      // rewinding past the start goes back into the previous chapter, like a real audiobook
      const prevCh = this.entries[firstOfCh - 1].ch;
      return this.seekIn(prevCh, Math.max(0, this.chapterDur(prevCh) + t));
    }
    return this.seekTo(Math.max(0, Math.min(this.chapterDur(this.state.chapter) - 0.5, t)));
  }
  /** Move to a time (seconds) in the chapter that's playing. */
  async seekTo(sec: number) {
    return this.seekIn(this.state.chapter, Math.max(0, sec));
  }
  private async seekIn(ch: number, t: number) {
    if (!this.pl) return;
    let idx = -1;
    this.entries.forEach((e, k) => {
      if (e.ch === ch && e.off <= t + 0.01) idx = k;
    });
    if (idx < 0) return;
    const local = Math.max(0, t - this.entries[idx].off);
    if (idx === this.cur) await this.pl.seekTo(local);
    else {
      this.pendingSeek = local;
      this.pl.skipTo(idx);
    }
    this.emit({ chapter: ch, time: t });
  }

  async setRate(rate: number) {
    if (this.pl) this.pl.playbackRate = rate;
    this.emit({ rate });
    const s = await loadSettings();
    await saveSettings({ ...s, playbackRate: rate });
  }

  next(dir = 1) {
    const b = this.state.book;
    if (!b) return;
    const target = this.state.chapter + dir;
    if (target < 0 || target >= b.chapters.length) return;
    const idx = this.entries.findIndex((e) => e.ch === target);
    if (!this.pl || idx < 0) {
      void this.listenNow(b.id, target).catch(() => {}); // not recorded yet: record it now and play
      return;
    }
    this.pendingSeek = null;
    this.pl.skipTo(idx);
  }

  setSleep(mode: SleepMode) {
    if (this.sleepTick) clearInterval(this.sleepTick);
    this.sleepTick = null;
    this.sleepMode = mode;
    if (this.pl) this.pl.volume = 1;
    if (mode?.kind === 'minutes') {
      this.sleepEndsAt = Date.now() + mode.n * 60e3;
      // gentle fade over the last 30 s, then stop — like falling asleep to someone reading
      this.sleepTick = setInterval(() => this.minuteTick(), 1000);
    } else if (mode?.kind === 'chapters') {
      this.chaptersLeft = mode.n;
    }
    this.updateSleepLabel();
  }

  private minuteTick() {
    if (!this.state.playing) {
      // paused: push the deadline back so the timer only counts listening time
      this.sleepEndsAt += 1000;
      return;
    }
    const left = (this.sleepEndsAt - Date.now()) / 1000;
    if (left <= 0) return this.sleepNow();
    if (this.pl) this.pl.volume = left < FADE_SEC ? Math.max(0.05, left / FADE_SEC) : 1;
    if (Math.round(left) % 15 === 0) this.updateSleepLabel();
  }

  private sleepNow() {
    if (this.sleepTick) clearInterval(this.sleepTick);
    this.sleepTick = null;
    this.sleepMode = null;
    this.pl?.pause();
    if (this.pl) this.pl.volume = 1;
    // rewind a little so you pick up from something you remember hearing
    void this.seekBy(-20);
    this.emit({ sleepLabel: undefined, playing: false });
    void this.savePosition();
  }

  private updateSleepLabel() {
    const m = this.sleepMode;
    let label: string | undefined;
    if (m?.kind === 'minutes') label = `${Math.max(1, Math.ceil((this.sleepEndsAt - Date.now()) / 60e3))} min left`;
    else if (m?.kind === 'chapters') label = this.chaptersLeft === 1 ? 'End of chapter' : `${this.chaptersLeft} chapters left`;
    else if (m?.kind === 'book') label = 'End of book';
    this.emit({ sleepLabel: label });
  }

  private chime: AudioPlayer | null = null;

  /** The sentence being read at a moment in a chapter (for bookmarks). */
  async sentenceAt(bookId: string, chapter: number, time: number): Promise<string | undefined> {
    try {
      const f = chapterTimingFile(bookId, chapter);
      if (!f.exists) return undefined;
      const cues: Cue[] = JSON.parse(await f.text());
      const i = cueAt(cues, time + 0.15);
      return i >= 0 ? cues[i].s : undefined;
    } catch {
      return undefined;
    }
  }

  /** Bookmark where you are (with the sentence being read), with a soft chime. */
  async addBookmark(note?: string): Promise<Bookmark | null> {
    const b = this.state.book;
    if (!b || this.state.chapter < 0) return null;
    const time = Math.max(0, this.state.time - 1.5);
    const bm: Bookmark = { id: uid(), chapter: this.state.chapter, time, text: await this.sentenceAt(b.id, this.state.chapter, this.state.time), note, at: Date.now() };
    await updateBook(b.id, (x) => ({ bookmarks: [...(x.bookmarks || []), bm] }));
    try {
      this.chime ??= createAudioPlayer(require('../../assets/sounds/bookmark.wav'));
      this.chime.volume = 0.55;
      await this.chime.seekTo(0);
      this.chime.play();
    } catch {}
    return bm;
  }

  async editBookmark(bookId: string, id: string, change: Partial<Bookmark> | null) {
    await updateBook(bookId, (x) => ({
      bookmarks: (x.bookmarks || []).flatMap((m) => (m.id !== id ? [m] : change ? [{ ...m, ...change }] : [])),
    }));
  }

  /** Jump to a bookmark (recording that chapter first if needed). */
  async goTo(bookId: string, chapter: number, time: number) {
    if (this.state.book?.id === bookId && this.pl && this.entries.some((e) => e.ch === chapter)) {
      await this.seekIn(chapter, time);
      this.play();
      return;
    }
    await this.listenNow(bookId, chapter, time);
  }

  get sleep(): SleepMode {
    return this.sleepMode;
  }

  async savePosition() {
    const b = this.state.book;
    if (!b || this.state.chapter < 0) return;
    this.lastSave = Date.now();
    try {
      const position = { chapter: this.state.chapter, time: Math.max(0, this.state.time - 2) };
      await updateBook(b.id, this.state.playing || this.heard ? { position, lastPlayedAt: Date.now() } : { position });
      this.heard = false;
    } catch {}
  }

  private onTrack(currentIndex: number, previousIndex: number) {
    const e = this.entries[currentIndex];
    this.cur = currentIndex;
    if (!e || !this.state.book) return;
    const chapter = e.ch;
    const newChapter = this.entries[previousIndex]?.ch !== chapter;
    if (this.sleepMode?.kind === 'chapters' && currentIndex === previousIndex + 1 && newChapter) {
      this.chaptersLeft--;
      if (this.chaptersLeft <= 0) {
        // stop at the very start of the next chapter, so tomorrow begins cleanly
        this.sleepMode = null;
        this.pl?.pause();
        this.pendingSeek = null;
        void this.pl?.seekTo(0);
        this.emit({ sleepLabel: undefined, playing: false });
      } else this.updateSleepLabel();
    }
    if (newChapter) {
      try {
        this.pl?.updateLockScreenMetadata(this.meta(this.state.book, chapter));
      } catch {}
    }
    const live = !!e.live && this.state.book.chapters[chapter]?.status !== 'done';
    this.emit({ chapter, time: e.off + (this.pendingSeek ?? 0), duration: this.chapterDur(chapter), live });
    if (newChapter) void this.savePosition();
  }

  private onStatus(st: AudioPlaylistStatus) {
    const e = this.entries[st.currentIndex];
    this.cur = st.currentIndex;
    const off = e?.off || 0;
    if (this.pendingSeek !== null && st.isLoaded && st.duration > 0) {
      const t = this.pendingSeek;
      this.pendingSeek = null;
      void this.pl?.seekTo(t);
      this.emit({ time: off + t });
      return;
    }
    const chapter = e?.ch ?? this.state.chapter;
    if (st.playing) this.heard = true;
    const duration = e?.live ? this.chapterDur(chapter) : st.duration || this.state.duration;
    this.emit({ playing: st.playing, time: off + st.currentTime, duration, chapter });
    if (Date.now() - this.lastSave > 5000 && st.playing) void this.savePosition();
    if (st.didJustFinish && st.currentIndex === this.entries.length - 1) {
      const b = this.state.book;
      const last = this.entries[this.entries.length - 1]?.ch ?? -1;
      if (b && e?.live && b.chapters[last]?.status !== 'done') {
        // caught up with the recording: the next piece plays the moment it's ready
        this.waitingNext = true;
        this.emit({ waiting: true });
      } else if (b && last + 1 < b.chapters.length && b.chapters[last + 1].status !== 'done') {
        // next chapter isn't recorded yet: record it now and carry on as it comes in
        this.waitingNext = true;
        this.emit({ waiting: true });
        void this.goLive(b.id, last + 1).then(() => converter.prioritize(b.id)).catch(() => {});
      }
      // end of everything recorded so far (also the "End of book" sleep option)
      if (this.sleepMode?.kind === 'book' || this.sleepMode?.kind === 'chapters') this.setSleep(null);
      this.emit({ playing: false });
      void this.savePosition();
    }
  }
}

export const playback = new Playback();
