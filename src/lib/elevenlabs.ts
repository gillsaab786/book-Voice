import { fetch as expoFetch } from 'expo/fetch';
import { base64ToBytes, sleep } from './bytes';
import { Audio } from './gemini';
import { Segment, Settings } from './types';

/** Optional provider: any voice in your own ElevenLabs library (e.g. a licensed Iconic voice). */
export async function elevenSpeak(key: string, s: Settings, parts: Segment[], signal?: AbortSignal): Promise<Audio> {
  if (!s.elevenVoiceId) throw new Error('Set an ElevenLabs voice ID in Settings');
  const text = parts
    .map((p) => (p.speaker === 'DIALOGUE' ? `“${p.text}”` : p.text))
    .join(' ')
    .replace(/<long pause>/g, ' ... ... ')
    .replace(/<short pause>/g, ' ... ')
    .replace(/<(sigh|laugh|breath|gasp|cough)>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  for (let attempt = 0; ; attempt++) {
    const stamps = !noStamps;
    const res = await expoFetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(s.elevenVoiceId)}${stamps ? '/with-timestamps' : ''}?output_format=pcm_24000`,
      {
        method: 'POST',
        headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: stamps ? 'application/json' : 'audio/pcm' },
        body: JSON.stringify({ text, model_id: s.elevenModel }),
        signal,
      }
    );
    if (res.ok && stamps) {
      // audio plus the exact moment each character is spoken: exact word highlighting
      const j: any = await res.json();
      if (j?.audio_base64) return { bytes: base64ToBytes(j.audio_base64), mimeType: 'audio/L16;rate=24000', words: wordsFrom(j.alignment) };
      noStamps = true;
      continue;
    }
    if (res.ok) return { bytes: new Uint8Array(await res.arrayBuffer()), mimeType: 'audio/L16;rate=24000' };
    const body = await res.text();
    if (stamps && (res.status === 404 || res.status === 405 || res.status === 422)) {
      noStamps = true; // this account/model can't do timestamps: plain audio
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await sleep(2000 * 2 ** attempt);
      continue;
    }
    throw new Error(`ElevenLabs ${res.status}: ${body.slice(0, 200)}`);
  }
}

let noStamps = false;

/** Character timings → word start times. */
function wordsFrom(a: any): { w: string; t: number }[] | undefined {
  const chars: string[] = a?.characters;
  const starts: number[] = a?.character_start_times_seconds;
  if (!Array.isArray(chars) || !Array.isArray(starts) || chars.length !== starts.length) return undefined;
  const out: { w: string; t: number }[] = [];
  let cur = '';
  let t0 = 0;
  chars.forEach((c, i) => {
    if (/\s/.test(c)) {
      if (cur) out.push({ w: cur, t: t0 });
      cur = '';
    } else {
      if (!cur) t0 = starts[i];
      cur += c;
    }
  });
  if (cur) out.push({ w: cur, t: t0 });
  return out;
}
