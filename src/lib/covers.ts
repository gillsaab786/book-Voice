import { File } from 'expo-file-system';
import { drawCoverImage, pdfCoverImage } from '../../modules/bookvoice-native/src';
import { parseEpub } from './parsers';
import { bookDir, sourceFile, updateBook } from './storage';
import { Book } from './types';

/** Colour pairs for drawn covers (deep, not garish, white text reads on all of them). */
const PALETTES: [string, string][] = [
  ['#3A1C71', '#D76D77'], ['#0F2027', '#2C5364'], ['#42275A', '#734B6D'], ['#141E30', '#35577D'],
  ['#5A3F37', '#2C7744'], ['#4B134F', '#C94B4B'], ['#1D2B64', '#7A6FA8'], ['#603813', '#B29F94'],
  ['#2B5876', '#4E4376'], ['#1F4037', '#5E9C76'], ['#8E2DE2', '#4A00E0'], ['#7B4397', '#DC2430'],
];

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export const coverColors = (title: string): [string, string] => PALETTES[hash(title || '?') % PALETTES.length];

/** file:// address of a book's cover picture, if it has one. */
export function coverUri(b: Pick<Book, 'id' | 'cover'>): string | undefined {
  if (!b.cover) return undefined;
  try {
    const f = new File(bookDir(b.id), b.cover);
    return f.exists ? f.uri : undefined;
  } catch {
    return undefined;
  }
}

const busy = new Set<string>();

/**
 * Gives a book a cover picture if it doesn't have one yet: the EPUB's own cover, a PDF's first page,
 * or a drawn one (gradient + title) so the lock screen always shows something.
 */
export async function ensureCover(b: Book, drawOnly = false): Promise<void> {
  if (busy.has(b.id) || b.coverTried || coverUri(b)) return;
  busy.add(b.id);
  try {
    let cover: string | undefined;
    let drawn = false;
    if (drawOnly) {
      // the importer already looked inside the file
    } else if (b.format === 'epub') {
      try {
        const parsed = await parseEpub(await sourceFile(b).bytes());
        if (parsed.cover) {
          cover = `cover.${parsed.cover.ext}`;
          const f = new File(bookDir(b.id), cover);
          if (f.exists) f.delete();
          f.create();
          f.write(parsed.cover.bytes);
        }
      } catch {}
    } else if (b.format === 'pdf') {
      const f = new File(bookDir(b.id), 'cover.jpg');
      if (await pdfCoverImage(sourceFile(b).uri, f.uri)) cover = 'cover.jpg';
    }
    if (!cover && (await drawCover(b))) {
      cover = 'cover-drawn.jpg';
      drawn = true;
    }
    await updateBook(b.id, { cover, coverDrawn: drawn, coverTried: true });
  } finally {
    busy.delete(b.id);
  }
}

async function drawCover(b: Pick<Book, 'id' | 'title' | 'author'>) {
  const f = new File(bookDir(b.id), 'cover-drawn.jpg');
  return drawCoverImage(b.title, b.author || '', coverColors(b.title), f.uri);
}

/** After a rename, redraw a drawn cover so it shows the new title. */
export async function redrawCover(b: Book) {
  if (!b.coverDrawn) return;
  if (await drawCover(b)) await updateBook(b.id, { cover: 'cover-drawn.jpg', coverAt: Date.now() });
}
