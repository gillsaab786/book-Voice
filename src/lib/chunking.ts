import { splitText } from './parsers';
import { Segment } from './types';

/** Plain paragraphs -> NARRATOR segments (used when "adapt text with Gemini" is off). */
export function segmentsFromPlain(text: string): Segment[] {
  return text
    .split(/\n{2,}/)
    .map((t) => t.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .map((t) => ({ speaker: 'NARRATOR', text: t }));
}

/**
 * Group segments into TTS requests of at most `max` characters.
 * Long segments are split at sentence boundaries; order is preserved.
 */
export function chunkSegments(segs: Segment[], max: number, cast = false): Segment[][] {
  const out: Segment[][] = [];
  let cur: Segment[] = [];
  let len = 0;
  const flush = () => {
    if (cur.length) out.push(cur);
    cur = [];
    len = 0;
  };
  segs.forEach((seg, segIndex) => {
    const pieces = seg.text.length > max ? splitText(seg.text, max) : [seg.text];
    // full cast: a different character starts a new request once this one is a fair size (one character voice per request)
    if (cast && seg.speaker === 'DIALOGUE' && seg.who && len > Math.min(700, max * 0.3)) {
      const curWho = cur.find((c) => c.speaker === 'DIALOGUE' && c.who)?.who;
      if (curWho && curWho.toLowerCase() !== seg.who.toLowerCase()) flush();
    }
    for (const text of pieces) {
      if (len + text.length > max) flush();
      cur.push({ ...seg, text, i: seg.i ?? segIndex });
      len += text.length + 1;
    }
    // a scene break is a natural place to start a fresh request
    if (/<long pause>\s*$/.test(seg.text) && len > max * 0.5) flush();
  });
  flush();
  return out;
}

/**
 * The speech requests for a chapter. With `first`, the opening request is kept short so the first
 * audio is ready in seconds (you can start listening while the rest is recorded).
 */
export function planChunks(segs: Segment[], max: number, first?: number, cast = false): Segment[][] {
  if (!first || first >= max) return chunkSegments(segs, max, cast);
  const all = segs.map((s, i) => ({ ...s, i: s.i ?? i }));
  const head: Segment[] = [];
  let len = 0;
  let k = 0;
  while (k < all.length && len + all[k].text.length <= first) {
    head.push(all[k]);
    len += all[k].text.length + 1;
    k++;
  }
  let rest = all.slice(k);
  if (!head.length && rest.length) {
    // the first paragraph alone is longer: take its first sentences
    const [a, ...b] = splitText(rest[0].text, first);
    head.push({ ...rest[0], text: a });
    rest = b.length ? [{ ...rest[0], text: b.join(' ') }, ...rest.slice(1)] : rest.slice(1);
  }
  return [head, ...chunkSegments(rest, max, cast)];
}

/** A short fingerprint of a chunk's text (to check a quick first chunk still matches the script). */
export function chunkKey(parts: Segment[]): string {
  const t = parts.map((p) => p.text).join('\u0001');
  let h = 5381;
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
  return `${t.length}:${(h >>> 0).toString(36)}`;
}

/** Text chunks for the Gemini script pass (keeps output comfortably within limits). */
export const PREP_CHARS = 18000;
