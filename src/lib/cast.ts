// Full cast: AI finds the main characters and gives each a fitting Gemini voice, so conversations
// sound like a radio play — the narrator tells the story, every character speaks in their own voice.
import { askJson } from './assist';
import { chapterTextFile, updateBook } from './storage';
import { Book, CastMember, PREBUILT_VOICES, Segment, VOICE_GENDER, VoiceProfile } from './types';

type Found = { name: string; gender: string; age?: string; traits?: string };

/** Picks a voice for each character: matching gender, the best-fitting sound, no two the same. */
export function assignVoices(chars: Found[], avoid: string[]): CastMember[] {
  const used = new Set(avoid);
  const desc = Object.fromEntries(PREBUILT_VOICES);
  const want = (c: Found) => `${c.age || ''} ${c.traits || ''}`.toLowerCase();
  const fit = (voice: string, c: Found) => {
    const d = desc[voice] || '';
    const w = want(c);
    let score = 0;
    if (/old|elder|grand|mature|wise/.test(w) && /mature|gravelly|even|knowledgeable|informative/.test(d)) score += 3;
    if (/child|young|teen|girl|boy|kid/.test(w) && /youthful|upbeat|bright|lively/.test(d)) score += 3;
    if (/gentle|kind|soft|warm|shy/.test(w) && /gentle|soft|warm|smooth/.test(d)) score += 2;
    if (/stern|cold|harsh|villain|angry|tough|commanding/.test(w) && /firm|gravelly|forward/.test(d)) score += 2;
    if (/funny|cheer|playful|excit|energetic/.test(w) && /upbeat|excitable|lively|casual|friendly/.test(d)) score += 2;
    if (/calm|clever|smart|doctor|teacher|scholar/.test(w) && /clear|informative|knowledgeable|even/.test(d)) score += 1;
    return score;
  };
  return chars.map((c) => {
    const g: 'male' | 'female' | 'other' = /^f|woman|girl/i.test(c.gender) ? 'female' : /^m|man|boy/i.test(c.gender) ? 'male' : 'other';
    let pool = Object.keys(VOICE_GENDER).filter((v) => (g === 'other' || VOICE_GENDER[v] === g) && !used.has(v));
    if (!pool.length) pool = Object.keys(VOICE_GENDER).filter((v) => g === 'other' || VOICE_GENDER[v] === g);
    pool.sort((a, b) => fit(b, c) - fit(a, c));
    const voice = pool[0] || 'Puck';
    used.add(voice);
    return { name: c.name.trim(), gender: g, age: c.age, traits: c.traits, voice };
  });
}

const casting = new Map<string, Promise<CastMember[]>>();

/** Reads the start of the book and casts its main characters (once, even if asked from several places). */
export function castBook(book: Book, profile: VoiceProfile, signal?: AbortSignal): Promise<CastMember[]> {
  const going = casting.get(book.id);
  if (going) return going.then((c) => ((book.cast = c), c));
  const p = doCast(book, profile, signal).finally(() => casting.delete(book.id));
  casting.set(book.id, p);
  return p;
}

async function doCast(book: Book, profile: VoiceProfile, signal?: AbortSignal): Promise<CastMember[]> {
  let text = '';
  for (let i = 0; i < book.chapters.length && text.length < 40000; i++) {
    const f = chapterTextFile(book.id, i);
    if (f.exists) text += (await f.text()).slice(0, 40000 - text.length) + '\n\n';
  }
  if (text.length < 300) return [];
  const j = await askJson<{ characters: Found[] }>(
    'You are casting an audiobook radio play. From the book text, list the characters who SPEAK (have dialogue), most important first, up to 10. For each: name (as the book usually calls them), gender (male / female / other), age (child / young / adult / old) and 2-5 words on how they sound or what they are like (e.g. "gruff old sailor", "shy, gentle girl", "sharp, sarcastic detective"). Leave out the narrator.',
    `Book: ${book.title}${book.author ? ` by ${book.author}` : ''}\n\n${text}`,
    {
      shape: '{"characters":[{"name":"Anna","gender":"female","age":"young","traits":"curious, brave"}]}',
      schema: {
        type: 'object',
        properties: {
          characters: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, gender: { type: 'string' }, age: { type: 'string' }, traits: { type: 'string' } }, required: ['name', 'gender'] } },
        },
        required: ['characters'],
      },
      signal,
    }
  );
  const chars = (j.characters || []).filter((c) => c.name?.trim()).slice(0, 10);
  const cast = assignVoices(chars, [profile.voice.id]);
  await updateBook(book.id, { cast });
  book.cast = cast;
  return cast;
}

const same = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * For one speech request: the character voice it uses (the main speaker in it), and a delivery hint on
 * every other character's lines so the voice acts them differently.
 */
export function castChunk(book: Book, p: VoiceProfile, parts: Segment[]): { profile: VoiceProfile; parts: Segment[] } {
  if (!p.cast || p.engine !== 'gemini' || !book.cast?.length) return { profile: p, parts };
  const find = (who?: string) => book.cast!.find((m) => same(m.name, who) || (!!who && m.name.split(' ')[0].toLowerCase() === who.split(' ')[0].toLowerCase()));
  const count = new Map<string, number>();
  for (const s of parts) if (s.speaker === 'DIALOGUE' && s.who) count.set(s.who, (count.get(s.who) || 0) + s.text.length);
  const main = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const lead = find(main);
  if (!lead) return { profile: p, parts };
  const out = parts.map((s) => {
    if (s.speaker !== 'DIALOGUE' || !s.who) return s;
    const m = find(s.who);
    const who = m?.name || s.who;
    const like = [m?.age && m.age !== 'adult' ? m.age : '', m?.traits || ''].filter(Boolean).join(', ');
    const hint = `as ${who}${like ? ` (${like})` : ''}`;
    return { ...s, style: s.style ? `${s.style}; ${hint}` : hint };
  });
  return { profile: { ...p, dialogueMode: true, dialogueVoice: { id: lead.voice, label: lead.voice, prebuilt: true } }, parts: out };
}
