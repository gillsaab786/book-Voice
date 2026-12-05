// How names and words should be said: replacements applied to the text just before it's spoken.
import { askJson } from './assist';
import { chapterTextFile } from './storage';
import { Book, Pronunciation, Segment } from './types';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compile(list: Pronunciation[]) {
  return list
    .filter((p) => p.from.trim() && p.to.trim())
    .sort((a, b) => b.from.length - a.from.length) // longer first ("Hermione Granger" before "Hermione")
    .map((p) => ({ re: new RegExp(`(^|[^\\p{L}\\p{N}])(${esc(p.from.trim())})(?=$|[^\\p{L}\\p{N}])`, 'giu'), to: p.to.trim() }));
}

/** The words as they should be said. */
export function applyPronunciations(parts: Segment[], list?: Pronunciation[]): Segment[] {
  if (!list?.length) return parts;
  const rules = compile(list);
  return parts.map((seg) => {
    let t = seg.text;
    for (const r of rules) t = t.replace(r.re, (_m, pre: string) => pre + r.to);
    return t === seg.text ? seg : { ...seg, text: t };
  });
}

/** AI looks through the start of the book for names and words a voice is likely to get wrong. */
export async function suggestPronunciations(book: Book, signal?: AbortSignal): Promise<Pronunciation[]> {
  let text = '';
  for (let i = 0; i < book.chapters.length && text.length < 24000; i++) {
    const f = chapterTextFile(book.id, i);
    if (f.exists) text += (await f.text()).slice(0, 24000 - text.length) + '\n\n';
  }
  if (text.length < 200) throw new Error('This book’s text isn’t available on the phone yet (scanned PDFs are read during conversion).');
  const j = await askJson<{ words: { word: string; sayAs: string }[] }>(
    'You help an audiobook narrator. From the book text, list up to 25 names, places, invented words, foreign words or abbreviations that a text-to-speech voice is likely to mispronounce. For each, give a simple phonetic respelling a voice will read correctly (e.g. "Hermione" → "her-MY-oh-nee", "Nguyen" → "Win", "Siobhan" → "shi-VAWN"). Skip ordinary words. Keep the word exactly as written in the book.',
    `Book: ${book.title}${book.author ? ` by ${book.author}` : ''}\n\n${text}`,
    {
      shape: '{"words":[{"word":"Hermione","sayAs":"her-MY-oh-nee"}]}',
      schema: { type: 'object', properties: { words: { type: 'array', items: { type: 'object', properties: { word: { type: 'string' }, sayAs: { type: 'string' } }, required: ['word', 'sayAs'] } } }, required: ['words'] },
      signal,
    }
  );
  const have = new Set((book.pronounce || []).map((p) => p.from.toLowerCase()));
  return (j.words || [])
    .filter((w) => w.word && w.sayAs && w.word.toLowerCase() !== w.sayAs.toLowerCase() && !have.has(w.word.toLowerCase()) && text.includes(w.word))
    .map((w) => ({ from: w.word.trim(), to: w.sayAs.trim() }));
}
