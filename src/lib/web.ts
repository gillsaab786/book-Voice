// Turning a web page into something worth listening to: the article itself, without menus, ads and comments.
// Pure functions (no React Native imports) so they can be tested in Node.
import { decodeEntities, htmlToText } from './html';

export type Article = { title: string; author?: string; site?: string; image?: string; text: string };

const metaContent = (html: string, keys: string[]): string | undefined => {
  for (const k of keys) {
    for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
      const name = /\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
      if (name?.toLowerCase() !== k) continue;
      const v = /\bcontent\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
      const val = v ? decodeEntities(v[2] ?? v[3] ?? '').trim() : '';
      if (val) return val;
    }
  }
  return undefined;
};

/** Resolves a link on a page to a full address (React Native's URL doesn't handle ../ paths). */
export function absoluteUrl(href: string, base: string): string | undefined {
  href = href.trim();
  if (/^https?:\/\//i.test(href)) return href;
  if (href.startsWith('//')) return (/^https?:/i.exec(base)?.[0] || 'https:') + href;
  const m = /^(https?:\/\/[^/?#]+)([^?#]*)/i.exec(base);
  if (!m || /^[a-z]+:/i.test(href)) return undefined;
  if (href.startsWith('/')) return m[1] + href;
  const dir = m[2].replace(/[^/]*$/, '') || '/';
  const out: string[] = [];
  for (const part of (dir + href).split('/')) {
    if (part === '..') {
      if (out.length > 1) out.pop();
    } else if (part !== '.') out.push(part);
  }
  if (out[0] !== '') out.unshift('');
  return m[1] + out.join('/');
}

const oneLine = (html: string) => htmlToText(html).replace(/\s+/g, ' ').trim();

/** Pulls the readable article out of a page. */
export function extractArticle(html: string, url: string): Article {
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  let title = metaContent(html, ['og:title', 'twitter:title']) || (titleTag ? decodeEntities(titleTag).replace(/\s+/g, ' ').trim() : '');
  const site = metaContent(html, ['og:site_name', 'application-name']);
  // "Headline | Site name" → "Headline"
  if (site && title.endsWith(site)) title = title.slice(0, -site.length).replace(/[\s|–—·:-]+$/, '').trim() || title;
  const author = metaContent(html, ['author', 'article:author', 'parsely-author', 'sailthru.author', 'byl'])?.replace(/^by\s+/i, '');
  const img = metaContent(html, ['og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']);

  let body = html
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<(script|style|noscript|svg|math|template|iframe|form|button|select|nav|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  // The main part of the page: the <article> with the most paragraph text, else <main>, else everything.
  const pText = (s: string) => (s.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || []).reduce((n, p) => n + oneLine(p).length, 0);
  const regions = [...body.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map((m) => m[1]);
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(body)?.[1] || /<[^>]+role\s*=\s*["']main["'][^>]*>([\s\S]*)/i.exec(body)?.[1];
  if (main) regions.push(main);
  const best = regions.sort((a, b) => pText(b) - pText(a))[0];
  if (best && pText(best) > 600) body = best;

  const out: string[] = [];
  for (const m of body.matchAll(/<(p|h[1-4]|blockquote|li|pre)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const tag = m[1].toLowerCase();
    const inner = m[2];
    const text = oneLine(inner);
    if (!text) continue;
    if (tag[0] === 'h') {
      if (text.length < 120 && text !== title) out.push(text);
      continue;
    }
    const linkChars = [...inner.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].reduce((n, a) => n + oneLine(a[1]).length, 0);
    const minLen = tag === 'li' ? 60 : 25;
    if (text.length < minLen || linkChars > text.length * 0.5) continue;
    if (/^(share|advertisement|subscribe|sign up|read more|related|cookie|©)/i.test(text)) continue;
    out.push(text);
  }
  let text = out.join('\n\n');
  if (text.length < 400) text = htmlToText(body); // not an article-shaped page: take all its text
  return { title: title || hostOf(url), author: author || undefined, site, image: img ? absoluteUrl(img, url) : undefined, text: text.trim() };
}

export const hostOf = (url: string) => (/^https?:\/\/(?:[^@/]+@)?([^:/?#]+)/i.exec(url)?.[1] || url).replace(/^www\./, '');

/** First http(s) link in some shared text, if any. */
export function findUrl(s: string | null | undefined): string | undefined {
  return s?.match(/https?:\/\/[^\s<>"']+/i)?.[0]?.replace(/[).,;!?]+$/, '');
}

/** A title for pasted text: its first short line, else its first few words. */
export function titleFromText(text: string): string {
  const first = text.trim().split('\n')[0].trim();
  if (first.length >= 3 && first.length <= 80) return first.replace(/[.:;,]+$/, '');
  const words = text.trim().split(/\s+/).slice(0, 7).join(' ');
  return words.length > 60 ? words.slice(0, 60) + '…' : words + '…';
}
