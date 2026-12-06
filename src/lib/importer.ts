import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { uid } from './bytes';
import { pdfOutline, uploadFile } from './gemini';
import { pdfToBook, readPdfPages } from './pdf';
import { parseDocx, parseEpub, parseHtmlDoc, parsePlainText, ParsedBook } from './parsers';
import { bookDir, chapterTextFile, getKey, loadSettings, saveBook, sourceFile, writeText } from './storage';
import { Book, BookFormat } from './types';
import { pdfCoverImage } from '../../modules/bookvoice-native/src';
import { ensureCover } from './covers';
import { extractArticle, hostOf, titleFromText } from './web';
import { importVideo, isVideoLink, mediaType } from './video';

const EXT: Record<string, BookFormat> = {
  epub: 'epub', pdf: 'pdf', txt: 'txt', text: 'txt', md: 'md', markdown: 'md', docx: 'docx', html: 'html', htm: 'html', xhtml: 'html',
};

export const PICK_TYPES = [
  'application/epub+zip', 'application/pdf', 'text/plain', 'text/markdown', 'text/html',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/octet-stream', '*/*',
];

/** Video or audio files to turn into books. */
export async function pickMedia(): Promise<DocumentPicker.DocumentPickerAsset[]> {
  const r = await DocumentPicker.getDocumentAsync({ type: ['video/*', 'audio/*'], multiple: false, copyToCacheDirectory: true });
  return r.canceled ? [] : r.assets;
}

export async function pickBooks(): Promise<DocumentPicker.DocumentPickerAsset[]> {
  const r = await DocumentPicker.getDocumentAsync({ type: PICK_TYPES, multiple: true, copyToCacheDirectory: true });
  return r.canceled ? [] : r.assets;
}

export async function importBook(asset: { uri: string; name: string }, onStatus: (s: string) => void): Promise<Book> {
  const ext = (asset.name.split('.').pop() || '').toLowerCase();
  const format = EXT[ext];
  if (!format) {
    if (['mobi', 'azw', 'azw3', 'kfx'].includes(ext))
      throw new Error(`${ext.toUpperCase()} isn't supported directly. Convert it to EPUB with Calibre (free), then add it.`);
    throw new Error(`Unsupported file type: .${ext}`);
  }
  const baseTitle = asset.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ');
  const book: Book = { id: uid(), title: baseTitle, format, sourceName: asset.name, addedAt: Date.now(), chapters: [] };
  bookDir(book.id);
  const src = sourceFile(book);
  new File(asset.uri).copy(src);

  let parsed: ParsedBook | null = null;
  if (format === 'pdf') {
    const pages = await readPdfPages(src, (m) => onStatus(m));
    if (pages) {
      // Text found: treat it like an EPUB (chapters + text files), no AI needed to read it.
      parsed = pdfToBook(pages, baseTitle);
      book.pdfText = true;
    } else {
      // Scanned PDF and no OCR key: Gemini reads the pages during conversion.
      const key = await getKey('gemini');
      if (!key) throw new Error('This PDF is scanned images. Add a Gemini key, or a Mistral key (Settings ▸ AI keys) for OCR.');
      const s = await loadSettings();
      onStatus('Sending PDF to Gemini…');
      book.geminiFile = await uploadPdf(key, src, baseTitle);
      onStatus('Gemini is reading the table of contents…');
      const o = await pdfOutline(key, s.textModel, book.geminiFile);
      if (o.title) book.title = o.title;
      if (o.author) book.author = o.author;
      const secs = (o.sections || [])
        .filter((x) => x.startPage >= 1 && x.endPage >= x.startPage)
        .sort((a, b) => a.startPage - b.startPage);
      if (!secs.length) {
        const total = Math.max(1, o.totalPages || 1);
        for (let p = 1; p <= total; p += 10) secs.push({ title: `Pages ${p}–${Math.min(total, p + 9)}`, startPage: p, endPage: Math.min(total, p + 9) });
      }
      book.chapters = secs.map((x) => ({ id: uid(), title: x.title, pages: [x.startPage, x.endPage] as [number, number], status: 'pending' }));
    }
  }
  if (parsed) {
    book.title = parsed.title && parsed.title !== 'Untitled' ? parsed.title : baseTitle;
    book.author = parsed.author;
    book.chapters = parsed.chapters.map((c) => ({ id: uid(), title: c.title, status: 'pending' }));
    parsed.chapters.forEach((c, i) => writeText(chapterTextFile(book.id, i), c.text));
  }
  if (format === 'pdf') {
    // The first page becomes the cover.
    const out = new File(bookDir(book.id), 'cover.jpg');
    if (await pdfCoverImage(src.uri, out.uri)) book.cover = 'cover.jpg';
  }
  if (format !== 'pdf') {
    onStatus('Reading book…');
    const bytes = await src.bytes();
    if (format === 'epub') parsed = await parseEpub(bytes);
    else if (format === 'docx') parsed = await parseDocx(bytes);
    else if (format === 'html') parsed = parseHtmlDoc(bytes, baseTitle);
    else parsed = parsePlainText(await src.text(), baseTitle);
    book.title = parsed.title && parsed.title !== 'Untitled' ? parsed.title : baseTitle;
    book.author = parsed.author;
    book.chapters = parsed.chapters.map((c) => ({ id: uid(), title: c.title, status: 'pending' }));
    parsed.chapters.forEach((c, i) => writeText(chapterTextFile(book.id, i), c.text));
    await storeCover(book, parsed.cover);
  }
  book.coverTried = !!book.cover;
  saveBook(book);
  if (!book.cover) void ensureCover(book, true); // no picture in the file: draw one
  return book;
}

/** Saves a cover picture into the book's folder. */
export async function storeCover(book: Book, cover?: { bytes: Uint8Array; ext: string }) {
  if (!cover) return;
  try {
    const name = `cover.${cover.ext}`;
    const f = new File(bookDir(book.id), name);
    if (f.exists) f.delete();
    f.create();
    await f.write(cover.bytes);
    book.cover = name;
  } catch {}
}

/** A book made from text (pasted, shared, or read off a web page). */
export async function importText(
  text: string,
  opts: { title?: string; author?: string; sourceUrl?: string; coverUrl?: string } = {}
): Promise<Book> {
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (clean.length < 20) throw new Error('There isn’t enough text here to make a book.');
  const title = (opts.title || titleFromText(clean)).slice(0, 140);
  const book: Book = { id: uid(), title, author: opts.author, format: 'txt', sourceName: opts.sourceUrl || `${title}.txt`, addedAt: Date.now(), chapters: [] };
  if (opts.sourceUrl) book.sourceUrl = opts.sourceUrl;
  bookDir(book.id);
  writeText(sourceFile(book), clean);
  const parsed = parsePlainText(clean, title);
  book.chapters = parsed.chapters.map((c) => ({ id: uid(), title: c.title, status: 'pending' }));
  parsed.chapters.forEach((c, i) => writeText(chapterTextFile(book.id, i), c.text));
  if (opts.coverUrl) {
    try {
      const ext = /\.(png|webp|gif)(\?|$)/i.exec(opts.coverUrl)?.[1]?.toLowerCase() || 'jpg';
      const f = await File.downloadFileAsync(opts.coverUrl, new File(bookDir(book.id), `cover.${ext}`), { idempotent: true });
      if ((f.size || 0) > 2000) book.cover = `cover.${ext}`;
    } catch {}
  }
  book.coverTried = !!book.cover;
  saveBook(book);
  if (!book.cover) void ensureCover(book, true);
  return book;
}

const FILE_EXT = /\.(epub|pdf|docx|txt|md|markdown)(\?|#|$)/i;
const FILE_TYPES: Record<string, string> = {
  'application/epub+zip': 'epub', 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/markdown': 'md',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
const BROWSER_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** Adds a web page (the article on it) or a book file at a web address. */
export async function importUrl(url: string, onStatus: (s: string) => void): Promise<Book> {
  url = url.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  if (isVideoLink(url)) return importVideo({ url }, onStatus); // YouTube: Gemini writes it out as a book
  onStatus(`Opening ${hostOf(url)}…`);
  const direct = FILE_EXT.exec(url)?.[1]?.toLowerCase();
  let res: Response | null = null;
  if (!direct) {
    res = await fetch(url, { headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml,*/*' } });
    if (!res.ok) throw new Error(`The site answered ${res.status}. If it needs a login, open the page, select the text, and share it to BookVoice.`);
  }
  const type = (res?.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const fileExt = direct || FILE_TYPES[type];
  if (fileExt) {
    // A book file on the web: download it and add it like any other file.
    onStatus('Downloading…');
    const dir = new Directory(Paths.cache, 'downloads');
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const base = decodeURIComponent(url.split(/[?#]/)[0].split('/').pop() || 'book').replace(/\.[^.]+$/, '') || 'book';
    const name = `${base.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80)}.${fileExt === 'markdown' ? 'md' : fileExt}`;
    const f = await File.downloadFileAsync(url, new File(dir, name), { idempotent: true, headers: { 'User-Agent': BROWSER_UA } });
    try {
      return await importBook({ uri: f.uri, name }, onStatus);
    } finally {
      try {
        f.delete();
      } catch {}
    }
  }
  onStatus('Finding the article…');
  const html = await res!.text();
  const a = extractArticle(html, url);
  if (a.text.length < 200) throw new Error('Couldn’t find readable text on that page. Try selecting the text and sharing it to BookVoice instead.');
  return importText(a.text, { title: a.title, author: a.author || a.site, sourceUrl: url, coverUrl: a.image });
}

const MIME_EXT: Record<string, string> = { ...Object.fromEntries(Object.entries(FILE_TYPES)), 'text/html': 'html', 'application/xhtml+xml': 'html' };

/** Whatever was shared to BookVoice from another app: files, a link, or some text. */
export async function importShared(
  share: { files?: { path: string; fileName?: string | null; mimeType?: string | null }[] | null; text?: string | null; webUrl?: string | null; meta?: { title?: string } | null },
  onStatus: (s: string) => void
): Promise<{ added: Book[]; errors: string[] }> {
  const added: Book[] = [];
  const errors: string[] = [];
  const attempt = async (label: string, fn: () => Promise<Book>) => {
    try {
      added.push(await fn());
    } catch (e: any) {
      errors.push(`${label}: ${e?.message || e}`);
    }
  };
  if (share.files?.length) {
    for (const f of share.files) {
      let name = f.fileName || f.path.split('/').pop() || 'book';
      const ext = f.mimeType ? MIME_EXT[f.mimeType.toLowerCase()] : undefined;
      if (!/\.[a-z0-9]{2,8}$/i.test(name) && ext) name = `${name}.${ext}`;
      onStatus(`Adding ${name}…`);
      if (mediaType(name, f.mimeType)) await attempt(name, () => importVideo({ file: { uri: f.path, name, mimeType: f.mimeType } }, onStatus));
      else await attempt(name, () => importBook({ uri: f.path, name }, onStatus));
    }
  } else {
    const text = (share.text || '').trim();
    const url = share.webUrl || undefined;
    // a long passage of selected text beats the page link that comes with it (not for videos)
    if ((text.length > 400 && !(url && isVideoLink(url))) || (!url && text)) {
      onStatus('Adding the text…');
      await attempt('Text', () => importText(url ? text.replace(url, '').trim() : text, { title: share.meta?.title || undefined, sourceUrl: url }));
    } else if (url) {
      await attempt(hostOf(url), () => importUrl(url, onStatus));
    }
  }
  return { added, errors };
}

async function uploadPdf(key: string, src: File, title: string) {
  try {
    return await uploadFile(key, src, 'application/pdf', title);
  } catch (e: any) {
    throw new Error(`Gemini couldn't take this PDF (${e?.message || e}). Add a Mistral key in Settings ▸ AI keys to read scanned PDFs instead.`);
  }
}

/** Re-upload a PDF if its Gemini file has expired (Gemini keeps uploads ~48h). */
export async function ensurePdfOnGemini(book: Book, key: string): Promise<{ uri: string; mimeType: string }> {
  if (book.geminiFile && book.geminiFile.expiresAt - Date.now() > 30 * 60e3) return book.geminiFile;
  book.geminiFile = await uploadFile(key, sourceFile(book), 'application/pdf', book.title);
  saveBook(book);
  return book.geminiFile;
}
