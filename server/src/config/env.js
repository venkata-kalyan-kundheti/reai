import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config(); // fallback to current working directory .env

const emptyToUndef = (v) => (v === '' ? undefined : v);
const str = (def) => z.preprocess(emptyToUndef, def !== undefined ? z.string().default(def) : z.string());
const num = (def) => z.preprocess(emptyToUndef, z.coerce.number().default(def));
const optNum = () => z.preprocess(emptyToUndef, z.coerce.number().optional());

const envSchema = z.object({
  NODE_ENV: z.preprocess(emptyToUndef, z.enum(['development', 'test', 'production']).default('development')),
  PORT: num(4000),
  MONGO_URI: str('mongodb://localhost:27017/reai'),
  CLIENT_ORIGIN: str('http://localhost:5173'),
  STORAGE_DIR: str('./storage'),
  MAX_FILE_MB: num(25),
  MAX_PAGES: num(300),
  GUEST_TTL_DAYS: num(7),
  COOKIE_SECRET: z.string().min(1, 'COOKIE_SECRET is required'),

  LLM_PROVIDER: z.preprocess(emptyToUndef, z.enum(['mock', 'anthropic', 'gemini']).default('mock')),
  LLM_API_KEY: z.preprocess(emptyToUndef, z.string().optional()),
  LLM_API_KEYS: z.preprocess(emptyToUndef, z.string().optional()),
  LLM_MODEL: z.preprocess(emptyToUndef, z.string().optional()),
  SINGLE_PASS_LIMIT_CHARS: num(40000),
  SECTION_SIZE_CHARS: num(24000),

  // ---- Gemini / LLM traffic control (set these to YOUR tier's real limits) ----
  LLM_FALLBACK_MODEL: z.preprocess(emptyToUndef, z.string().optional()), // e.g. gemini-2.5-flash-lite (own quota bucket)
  LLM_RPM: num(8),                       // requests per minute allowed for one model
  LLM_TPM: num(200000),                  // tokens per minute allowed for one model (input + output estimate)
  LLM_MAX_CONCURRENT: num(2),            // simultaneous in-flight requests per model
  LLM_MAX_RETRIES: num(4),               // retries after the first attempt (429 / 503 / timeouts / network)
  LLM_FIRST_TOKEN_TIMEOUT_MS: num(60000),// max wait for the first streamed token
  LLM_IDLE_TIMEOUT_MS: num(30000),       // max silence between streamed chunks
  LLM_REQUEST_TIMEOUT_MS: num(150000),   // hard cap for one attempt
  LLM_QUEUE_TIMEOUT_MS: num(240000),     // max time a background job waits for a free slot
  LLM_INTERACTIVE_QUEUE_TIMEOUT_MS: num(45000), // same, for Ask / "I didn't get this"
  LLM_MAX_OUTPUT_TOKENS: num(8192),
  LLM_MAX_CONTINUATIONS: num(3),         // extra calls when a section is cut off by the token limit
  LLM_THINKING_BUDGET: optNum(),         // 0 disables thinking (faster, cheaper). Blank = auto (0 for *flash* models)
  GENERATIONS_PER_10_MIN: num(12),       // per guest
  ASKS_PER_10_MIN: num(30),              // per guest

  VISION_PROVIDER: z.preprocess(emptyToUndef, z.enum(['mock', 'gemini']).default('mock')),
  VISION_API_KEY: z.preprocess(emptyToUndef, z.string().optional()),
  VISION_API_KEYS: z.preprocess(emptyToUndef, z.string().optional()),
  VISION_MODEL: z.preprocess(emptyToUndef, z.string().optional()),
  MAX_VISION_PAGES: num(30),
  VISION_RENDER_SCALE: num(1.6),
  VISION_THINKING_BUDGET: num(1024),      // reasoning tokens for box accuracy (0 = off, -1 = model decides)
  VISION_REFINE: z.preprocess((v) => (v === undefined || v === '' ? true : !['0', 'false', 'off'].includes(String(v).toLowerCase())), z.boolean()), // snap boxes to real pixels
  VISION_DENSE_RETRY: z.preprocess((v) => (v === undefined || v === '' ? true : !['0', 'false', 'off'].includes(String(v).toLowerCase())), z.boolean()), // re-read dense images in 4 tiles

  // ---- Dedicated key(s) for arrow pointing, flow paths & highlight shape verification ----
  ARROW_API_KEY: z.preprocess(emptyToUndef, z.string().optional()),
  ARROW_API_KEYS: z.preprocess(emptyToUndef, z.string().optional()),
  ARROW_MODEL: z.preprocess(emptyToUndef, z.string().optional()),

  SOFFICE_PATH: str('soffice'),
  EMBEDDING_MODEL: str('text-embedding-004'),
  LLM_VERIFY_CITATIONS: z.preprocess(
    (v) => (v === undefined || v === '' ? true : !['0', 'false', 'off'].includes(String(v).toLowerCase())),
    z.boolean()
  ),
}).refine(
  (data) => {
    if ((data.LLM_PROVIDER === 'anthropic' || data.LLM_PROVIDER === 'gemini') && !splitKeyList(data.LLM_API_KEY, data.LLM_API_KEYS).length) return false;
    return true;
  },
  { message: 'LLM_API_KEY or LLM_API_KEYS is required when LLM_PROVIDER is anthropic or gemini', path: ['LLM_API_KEY'] }
).refine(
  (data) => {
    if (data.VISION_PROVIDER === 'gemini' && !splitKeyList(data.VISION_API_KEY, data.VISION_API_KEYS).length) return false;
    return true;
  },
  { message: 'VISION_API_KEY or VISION_API_KEYS is required when VISION_PROVIDER is gemini', path: ['VISION_API_KEY'] }
);

function splitKeyList(single, multi) {
  const seen = new Set();
  const out = [];
  for (const raw of [single, ...String(multi || '').split(',')]) {
    const k = String(raw || '').trim();
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:');
  console.error(JSON.stringify(parsed.error.format(), null, 2));
  process.exit(1);
}

export const env = parsed.data;

export function getLlmApiKeys({ includeSpillover = false } = {}) {
  const primary = splitKeyList(env.LLM_API_KEY, env.LLM_API_KEYS);
  if (!includeSpillover || env.VISION_PROVIDER !== 'gemini') return primary;
  const extra = splitKeyList(env.VISION_API_KEY, env.VISION_API_KEYS).filter((k) => !primary.includes(k));
  return [...primary, ...extra];
}

export function getVisionApiKeys({ includeSpillover = false } = {}) {
  const primary = splitKeyList(env.VISION_API_KEY, env.VISION_API_KEYS);
  if (!includeSpillover || env.LLM_PROVIDER !== 'gemini') return primary;
  const extra = splitKeyList(env.LLM_API_KEY, env.LLM_API_KEYS).filter((k) => !primary.includes(k));
  return [...primary, ...extra];
}

export function getArrowApiKeys() {
  const dedicated = splitKeyList(env.ARROW_API_KEY, env.ARROW_API_KEYS);
  if (dedicated.length) return dedicated;
  return getVisionApiKeys({ includeSpillover: true });
}
