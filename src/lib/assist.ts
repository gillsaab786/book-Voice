// Small AI jobs (suggestions, answers, recaps, scripts): free pooled keys first, Gemini as the backstop.
import { extractJson, poolChat } from './ai';
import { generateJson } from './gemini';
import { getKey, loadSettings } from './storage';

/**
 * Ask for a JSON answer. `shape` is an example of the JSON (for the pooled keys), `schema` the
 * Gemini response schema.
 */
export async function askJson<T>(
  system: string,
  user: string,
  opts: { shape: string; schema: object; signal?: AbortSignal; maxTokens?: number; geminiFirst?: boolean }
): Promise<T> {
  const tryPool = async () => {
    const r = await poolChat(`${system}\n\nAnswer with ONLY a JSON object, no other text, shaped exactly like:\n${opts.shape}`, user, {
      signal: opts.signal,
      maxTokens: opts.maxTokens || 8000,
    });
    return r ? extractJson<T>(r.text) : null;
  };
  if (!opts.geminiFirst) {
    const j = await tryPool().catch((e) => {
      if (e?.message === 'cancelled') throw e;
      return null;
    });
    if (j) return j;
  }
  const key = await getKey('gemini');
  if (!key) {
    const j = opts.geminiFirst ? await tryPool() : null;
    if (j) return j;
    throw new Error('Add a Gemini key, or another AI key, in Settings ▸ AI keys');
  }
  const s = await loadSettings();
  return generateJson<T>({ key, model: s.textModel, system, parts: [{ text: user }], schema: opts.schema, signal: opts.signal });
}
