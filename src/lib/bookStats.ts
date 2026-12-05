import { Book } from './types';

const dur = (b: Book, i: number) => b.chapters[i]?.durationSec || 0;

/** Total recorded length of a book (seconds). */
export const recordedSec = (b: Book) => b.chapters.reduce((s, c) => s + (c.status === 'done' ? c.durationSec || 0 : 0), 0);

/** How far through the book you've listened (0..1). */
export function listenFraction(b: Book): number {
  const n = b.chapters.length;
  if (!b.position || !n) return 0;
  const { chapter, time } = b.position;
  const allTimed = b.chapters.every((c) => c.status === 'done' && c.durationSec);
  if (allTimed) {
    const total = recordedSec(b);
    let before = 0;
    for (let i = 0; i < chapter; i++) before += dur(b, i);
    return total ? Math.min(1, (before + time) / total) : 0;
  }
  const d = dur(b, chapter);
  return Math.min(1, (chapter + (d ? Math.min(1, time / d) : 0)) / n);
}

/** Listening time left in the book (recorded chapters only), in seconds. */
export function secondsLeft(b: Book, chapter = b.position?.chapter ?? 0, time = b.position?.time ?? 0): number {
  let left = Math.max(0, dur(b, chapter) - time);
  for (let i = chapter + 1; i < b.chapters.length; i++) if (b.chapters[i].status === 'done') left += dur(b, i);
  return left;
}

/** Start time of each chapter as a fraction of the recorded book (for the marks on the book bar). */
export function chapterMarks(b: Book): number[] {
  const total = recordedSec(b);
  if (!total) return [];
  const marks: number[] = [];
  let t = 0;
  b.chapters.forEach((c, i) => {
    if (i > 0) marks.push(t / total);
    t += c.status === 'done' ? c.durationSec || 0 : 0;
  });
  return marks;
}

/** Where (0..1) a chapter position falls within the whole recorded book. */
export function bookFraction(b: Book, chapter: number, time: number): number {
  const total = recordedSec(b);
  if (!total) return 0;
  let before = 0;
  for (let i = 0; i < chapter; i++) if (b.chapters[i].status === 'done') before += dur(b, i);
  return Math.min(1, (before + time) / total);
}
