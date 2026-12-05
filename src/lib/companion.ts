// AI around a book: ask it questions, hear a recap of where you were, or a two-host podcast about it.
import { AudioPlayer, createAudioPlayer } from 'expo-audio';
import { File } from 'expo-file-system';
import { askJson } from './assist';
import { uid } from './bytes';
import { converter, previewVoice } from './converter';
import { playback } from './playback';
import { profileFromSettings } from './speech';
import { bookDir, chapterScriptFile, chapterTextFile, chapterTimingFile, loadBook, loadSettings, saveBook, writeText } from './storage';
import { Book, Segment, VoiceProfile } from './types';

/** The book's text you've reached (spoiler-safe: stops where you are in the current chapter). */
export async function textSoFar(book: Book, opts: { chapter?: number; time?: number; maxChars?: number; whole?: boolean } = {}): Promise<string> {
  const max = opts.maxChars ?? 400000;
  const upto = opts.whole ? book.chapters.length - 1 : opts.chapter ?? book.position?.chapter ?? book.chapters.length - 1;
  const parts: string[] = [];
  for (let i = 0; i <= upto && i < book.chapters.length; i++) {
    let t = await chapterText(book, i);
    if (!t) continue;
    if (!opts.whole && i === upto) {
      const d = book.chapters[i].durationSec;
      const time = opts.time ?? (book.position?.chapter === i ? book.position.time : 0);
      t = d ? t.slice(0, Math.max(400, Math.round((t.length * time) / d))) : t.slice(0, 600);
    }
    parts.push(`## ${book.chapters[i].title}\n${t}`);
  }
  let all = parts.join('\n\n');
  // too long for the model: keep the start and, mostly, the most recent part
  if (all.length > max) all = all.slice(0, Math.round(max * 0.2)) + '\n\n[…]\n\n' + all.slice(all.length - Math.round(max * 0.8));
  return all;
}

async function chapterText(book: Book, i: number): Promise<string> {
  const f = chapterTextFile(book.id, i);
  if (f.exists) return f.text();
  const sc = chapterScriptFile(book.id, i);
  if (sc.exists) return (JSON.parse(await sc.text()) as Segment[]).map((x) => x.text.replace(/<[^>]{1,20}>/g, ' ')).join('\n\n');
  return '';
}

export type Answer = { answer: string; quotes: { text: string; chapter?: string }[] };

/** Ask a question about the book, answered only from what you've heard so far (unless `whole`). */
export async function askBook(book: Book, question: string, history: { q: string; a: string }[], whole = false, signal?: AbortSignal): Promise<Answer> {
  const text = await textSoFar(book, { whole, maxChars: 350000 });
  if (!text.trim()) throw new Error('This book’s text isn’t on the phone yet — it’s read when the first chapter is converted.');
  const prior = history.slice(-4).map((h) => `Q: ${h.q}\nA: ${h.a}`).join('\n\n');
  return askJson<Answer>(
    `You are a friendly, sharp reading companion for the book "${book.title}"${book.author ? ` by ${book.author}` : ''}. Answer the listener's question using ONLY the book text given${
      whole ? '' : ' — it stops where they are, so never reveal or guess anything that happens later'
    }. Be warm and concise (2–6 sentences), like a friend who knows the book well. Include up to 3 short exact quotes from the text that support the answer (copied word for word, under 30 words each) with the chapter title they're from. If the text doesn't say, say so honestly.`,
    `${prior ? `Earlier in this conversation:\n${prior}\n\n` : ''}Question: ${question}\n\nBOOK TEXT:\n${text}`,
    {
      shape: '{"answer":"...","quotes":[{"text":"exact words from the book","chapter":"Chapter 3"}]}',
      schema: {
        type: 'object',
        properties: { answer: { type: 'string' }, quotes: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, chapter: { type: 'string' } }, required: ['text'] } } },
        required: ['answer'],
      },
      signal,
      geminiFirst: text.length > 90000, // long books need Gemini's big context
    }
  );
}

/** "Previously…": a short spoken recap of the story so far, ending where you stopped. */
export async function recapBook(book: Book, signal?: AbortSignal): Promise<string> {
  const text = await textSoFar(book, { maxChars: 300000 });
  if (!text.trim()) throw new Error('Nothing to recap yet.');
  const j = await askJson<{ recap: string }>(
    'You write the "Previously on…" recap a listener hears when they come back to an audiobook after a few days. 120–170 words, spoken style, warm and vivid, present tense, no spoilers beyond the text given. Remind them who the main people are and what just happened, ending exactly at the moment they stopped, so they can carry on listening. No headings, no lists.',
    `Book: ${book.title}${book.author ? ` by ${book.author}` : ''}\n\n${text}`,
    { shape: '{"recap":"Previously…"}', schema: { type: 'object', properties: { recap: { type: 'string' } }, required: ['recap'] }, signal, geminiFirst: text.length > 90000 }
  );
  return j.recap.trim();
}

/** True when you haven't listened to this book for a while (time for a recap). */
export function needsRecap(book: Book, days: number): boolean {
  return !!days && !!book.lastPlayedAt && !!book.position && Date.now() - book.lastPlayedAt > days * 86400e3;
}

// ---------------------------------------------------------------- reading answers aloud

let voicePlayer: AudioPlayer | null = null;
let voiceFile: File | null = null;

/** Says some text in the book's voice (pauses the book while it talks). */
export async function sayAloud(book: Book | null, text: string): Promise<void> {
  stopSaying();
  const s = await loadSettings();
  const profile = { ...(book?.profile || profileFromSettings(s)), dialogueMode: false };
  const f = await previewVoice(s, text, profile);
  if (playback.state.playing) playback.pause();
  voiceFile = f;
  voicePlayer = createAudioPlayer({ uri: f.uri });
  voicePlayer.play();
}

export function stopSaying() {
  try {
    voicePlayer?.pause();
    voicePlayer?.remove();
  } catch {}
  voicePlayer = null;
  try {
    voiceFile?.delete();
  } catch {}
  voiceFile = null;
}

// ---------------------------------------------------------------- podcast

/** Two Gemini voices that sound good as a pair of hosts. */
const HOSTS: [VoiceProfile['voice'], VoiceProfile['voice']] = [
  { id: 'Sulafat', label: 'Sulafat — warm', prebuilt: true },
  { id: 'Charon', label: 'Charon — informative', prebuilt: true },
];

/**
 * A two-host podcast episode about a chapter (or the whole book), added to the library as its own
 * "book" so it plays with covers, read-along and the lock screen. Returns the new book.
 */
export async function makePodcast(book: Book, chapter: number | 'book', onStatus: (s: string) => void, signal?: AbortSignal): Promise<Book> {
  const s = await loadSettings();
  const whole = chapter === 'book';
  onStatus('Reading the book…');
  const source = whole ? await textSoFar(book, { whole: true, maxChars: 500000 }) : await chapterText(book, chapter as number);
  if (source.trim().length < 300) throw new Error('There isn’t enough text here for an episode yet.');
  const about = whole ? `the whole book "${book.title}"` : `"${book.chapters[chapter as number].title}" from "${book.title}"`;
  onStatus('Writing the episode…');
  const j = await askJson<{ title: string; lines: { host: 'A' | 'B'; text: string; mood?: string }[] }>(
    `Write a lively two-host podcast episode discussing ${about}${book.author ? ` by ${book.author}` : ''}. Host A (warm, curious, guides the conversation) and Host B (sharp, funny, brings insight) talk like real friends who loved it: natural back-and-forth, short turns, reactions ("wait, really?", laughs), their own opinions and favourite moments, and the big ideas explained simply. ${
      whole ? 'Cover the whole book, its arc and what it means.' : 'Stay on this chapter; don’t reveal anything after it.'
    } About ${whole ? '2200' : '1500'} words. Open with a hook, end with a takeaway. No sound effects, no stage directions inside the text; put the tone of each line in "mood" (e.g. "amused", "thoughtful").`,
    `TEXT:\n${source}`,
    {
      shape: '{"title":"Episode title","lines":[{"host":"A","mood":"excited","text":"..."},{"host":"B","mood":"amused","text":"..."}]}',
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          lines: { type: 'array', items: { type: 'object', properties: { host: { type: 'string', enum: ['A', 'B'] }, text: { type: 'string' }, mood: { type: 'string' } }, required: ['host', 'text'] } },
        },
        required: ['title', 'lines'],
      },
      signal,
      geminiFirst: source.length > 90000,
      maxTokens: 12000,
    }
  );
  const lines = (j.lines || []).filter((l) => l.text?.trim());
  if (lines.length < 6) throw new Error('The episode came back too short — try again.');
  const segs: Segment[] = lines.map((l) => ({ speaker: l.host === 'B' ? 'DIALOGUE' : 'NARRATOR', style: l.mood ? `podcast host, ${l.mood}` : 'podcast host', text: l.text.trim() }));
  const title = `🎙 ${j.title || (whole ? book.title : book.chapters[chapter as number].title)}`;
  const ep: Book = {
    id: uid(), title, author: `Podcast · ${book.title}`, format: 'txt', sourceName: `${title}.txt`, addedAt: Date.now(), folder: 'Podcasts',
    chapters: [{ id: uid(), title: j.title || 'Episode', status: 'scripted' }],
    cover: undefined,
    profile: {
      ...profileFromSettings(s), engine: 'gemini', voice: HOSTS[0], dialogueMode: true, dialogueVoice: HOSTS[1], adaptText: false, narration: 'faithful',
      style: 'two friends hosting a relaxed, lively book podcast; natural back-and-forth, real laughs and reactions',
    },
  };
  bookDir(ep.id);
  // transcript (for Ask / recap) and the ready script, so nothing is rewritten
  writeText(chapterTextFile(ep.id, 0), lines.map((l) => `${l.host === 'B' ? 'B' : 'A'}: ${l.text}`).join('\n\n'));
  writeText(chapterScriptFile(ep.id, 0), JSON.stringify(segs));
  // share the book's cover picture
  const cover = book.cover ? new File(bookDir(book.id), book.cover) : null;
  if (cover?.exists) {
    try {
      cover.copy(new File(bookDir(ep.id), book.cover!));
      ep.cover = book.cover;
      ep.coverTried = true;
    } catch {}
  }
  saveBook(ep);
  onStatus('Recording — it starts in a few seconds');
  await converter.enqueue(ep.id, { profile: ep.profile });
  return loadBook(ep.id);
}

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Where a quote is in the audio (chapter + time), so you can hear it. */
export async function findQuote(book: Book, quote: string, chapterTitle?: string): Promise<{ chapter: number; time: number } | null> {
  const q = squash(quote).slice(0, 30);
  if (q.length < 8) return null;
  const order = book.chapters.map((_, i) => i);
  const hint = chapterTitle ? book.chapters.findIndex((c) => squash(c.title) === squash(chapterTitle)) : -1;
  if (hint >= 0) order.unshift(hint);
  for (const i of order) {
    const f = chapterTimingFile(book.id, i);
    if (!f.exists) continue;
    try {
      const cues: { t: number; s: string }[] = JSON.parse(await f.text());
      for (let k = 0; k < cues.length; k++) {
        const two = squash(cues[k].s + ' ' + (cues[k + 1]?.s || ''));
        if (two.includes(q)) return { chapter: i, time: cues[k].t };
      }
    } catch {}
  }
  return null;
}
