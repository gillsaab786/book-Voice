// Videos into audiobooks: Gemini watches a YouTube video (or a video / audio file from your phone),
// splits it into chapters, and writes out everything that's said as clean, readable text. The result is a
// normal book: narrated in your chosen voice, with read-along, bookmarks, Ask and the rest.
import { File } from 'expo-file-system';
import { uid } from './bytes';
import { ensureCover } from './covers';
import { generateJson, uploadFile } from './gemini';
import { bookDir, chapterTextFile, getKey, loadSettings, saveBook, sourceFile, writeText } from './storage';
import { Book } from './types';

export const youtubeId = (url: string): string | null =>
  /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/i.exec(url)?.[1] || null;
export const isVideoLink = (url: string) => !!youtubeId(url);

const MEDIA_EXT: Record<string, string> = {
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
};
export const mediaType = (name: string, mime?: string | null) =>
  (mime && /^(video|audio)\//.test(mime) ? mime : undefined) || MEDIA_EXT[(name.split('.').pop() || '').toLowerCase()];

const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

type Outline = { title: string; speaker?: string; durationSeconds: number; chapters: { title: string; start: number; end: number }[] };

/**
 * Makes a book from a YouTube link or a video/audio file. `mode`: "clean" = everything said, as tidy
 * readable prose (fillers and false starts removed); "exact" = word for word.
 */
export async function importVideo(
  src: { url?: string; file?: { uri: string; name: string; mimeType?: string | null } },
  onStatus: (s: string) => void,
  mode: 'clean' | 'exact' = 'clean',
  signal?: AbortSignal
): Promise<Book> {
  const key = await getKey('gemini');
  if (!key) throw new Error('Turning videos into books uses Gemini — add your Gemini key in Settings ▸ AI keys.');
  const s = await loadSettings();
  const model = s.textModel;

  let media: { fileData: { fileUri: string; mimeType?: string } };
  let thumb: string | undefined;
  let sourceName: string;
  if (src.url) {
    const id = youtubeId(src.url);
    if (!id) throw new Error('That isn’t a YouTube video link.');
    const url = `https://www.youtube.com/watch?v=${id}`;
    media = { fileData: { fileUri: url } };
    thumb = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
    sourceName = url;
  } else if (src.file) {
    const mime = mediaType(src.file.name, src.file.mimeType);
    if (!mime) throw new Error('That isn’t a video or audio file BookVoice can read.');
    onStatus('Uploading to Gemini…');
    const up = await uploadFile(key, new File(src.file.uri), mime, src.file.name, 600);
    media = { fileData: { fileUri: up.uri, mimeType: mime } };
    sourceName = src.file.name;
  } else throw new Error('Nothing to add');

  // 1. Watch it quickly (few frames) and plan the chapters.
  onStatus('Watching the video…');
  const outline = await generateJson<Outline>({
    key, model, signal,
    system:
      'You turn videos and talks into audiobooks. Watch/listen to the whole thing and plan it as a book: a good title (not clickbait), the main speaker or channel, the total length in seconds, and chapters that follow the topics — each 6 to 20 minutes, covering the whole video from 0 to the end with no gaps, start/end in seconds.',
    parts: [{ ...media, videoMetadata: { fps: 0.05 } }, { text: 'Plan the chapters for this video.' }],
    schema: {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING' }, speaker: { type: 'STRING' }, durationSeconds: { type: 'NUMBER' },
        chapters: { type: 'ARRAY', items: { type: 'OBJECT', properties: { title: { type: 'STRING' }, start: { type: 'NUMBER' }, end: { type: 'NUMBER' } }, required: ['title', 'start', 'end'] } },
      },
      required: ['title', 'durationSeconds', 'chapters'],
    },
    config: { mediaResolution: 'MEDIA_RESOLUTION_LOW' },
  });
  let chapters = (outline.chapters || []).filter((c) => c.end > c.start).sort((a, b) => a.start - b.start);
  const total = Math.max(outline.durationSeconds || 0, chapters[chapters.length - 1]?.end || 0);
  if (!chapters.length && total > 0) {
    // no plan: even 15-minute parts
    chapters = [];
    for (let t = 0; t < total; t += 900) chapters.push({ title: `Part ${chapters.length + 1}`, start: t, end: Math.min(total, t + 900) });
  }
  if (!chapters.length) throw new Error('Gemini couldn’t watch this video (it may be private, age-restricted or too new).');

  // 2. Write out each chapter, a few at a time.
  const texts: string[] = new Array(chapters.length).fill('');
  let done = 0;
  const instruction =
    mode === 'exact'
      ? 'Transcribe everything said in this part, word for word, in the language spoken. Paragraph breaks where the speaker moves on. If several people talk, start their paragraphs with their name and a colon.'
      : 'Write out everything said in this part as clean, readable book text in the language spoken: keep every point, story, example and number, in order, in the speaker’s own voice and words — only remove filler (um, uh, you know), repeats, false starts, sponsor reads and "like and subscribe". Do not summarise or shorten. Paragraphs where the speaker moves on. If several people talk, start their paragraphs with their name and a colon. If something shown on screen matters (a chart, a slide, code), describe it in one sentence.';
  const one = async (k: number) => {
    const c = chapters[k];
    const r = await generateJson<{ text: string }>({
      key, model, signal,
      system: 'You turn videos into audiobook chapters. Answer with the chapter text only.',
      parts: [
        { ...media, videoMetadata: { startOffset: `${Math.floor(c.start)}s`, endOffset: `${Math.ceil(c.end)}s`, fps: 0.2 } },
        { text: `${instruction}\n\nThis part runs from ${fmt(c.start)} to ${fmt(c.end)} (chapter: "${c.title}").` },
      ],
      schema: { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: ['text'] },
      config: { mediaResolution: 'MEDIA_RESOLUTION_LOW' },
    });
    texts[k] = (r.text || '').trim();
    onStatus(`Writing out the video… ${++done}/${chapters.length}`);
  };
  onStatus(`Writing out the video… 0/${chapters.length}`);
  for (let i = 0; i < chapters.length; i += 3) await Promise.all(chapters.slice(i, i + 3).map((_, j) => one(i + j)));
  const kept = chapters.map((c, k) => ({ title: c.title, text: texts[k] })).filter((c) => c.text.length > 40);
  if (!kept.length) throw new Error('Gemini couldn’t hear any speech in this video.');

  // 3. A normal book.
  const title = (outline.title || sourceName).slice(0, 140);
  const book: Book = {
    id: uid(), title, author: outline.speaker || undefined, format: 'txt', sourceName, addedAt: Date.now(),
    chapters: kept.map((c) => ({ id: uid(), title: c.title, status: 'pending' })),
  };
  if (src.url) book.sourceUrl = sourceName;
  bookDir(book.id);
  writeText(sourceFile(book), kept.map((c) => `${c.title}\n\n${c.text}`).join('\n\n\n'));
  kept.forEach((c, i) => writeText(chapterTextFile(book.id, i), c.text));
  if (thumb) {
    try {
      const f = await File.downloadFileAsync(thumb, new File(bookDir(book.id), 'cover.jpg'), { idempotent: true });
      if ((f.size || 0) > 2000) book.cover = 'cover.jpg';
    } catch {}
  }
  book.coverTried = !!book.cover;
  saveBook(book);
  if (!book.cover) void ensureCover(book, true);
  return book;
}
