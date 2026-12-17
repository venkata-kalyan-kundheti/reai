import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env, getLlmApiKeys, getVisionApiKeys } from './config/env.js';
import { guestAuth } from './middleware/guestAuth.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { notFound, errorHandler } from './middleware/errorHandler.js';
import authRoutes from './routes/auth.routes.js';
import documentsRoutes from './routes/documents.routes.js';
import generationsRoutes from './routes/generations.routes.js';
import { allSchedulerStats } from './services/llm/gemini/scheduler.js';

const app = express();

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

const PRIVATE_LAN_ORIGIN_RE =
  /^http:\/\/(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/;

export function isAllowedOrigin(origin) {
  if (!origin || origin === env.CLIENT_ORIGIN) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) return true;
  return env.NODE_ENV !== 'production' && PRIVATE_LAN_ORIGIN_RE.test(origin);
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) return callback(null, true);
      callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
  })
);

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser(env.COOKIE_SECRET));

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

// Live view of the Gemini traffic controller (queue length, requests/tokens used this minute, cooldowns).
// Handy to see why a request is waiting. Disabled in production.
app.get('/api/health/llm', (req, res) => {
  if (env.NODE_ENV === 'production') return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  res.json({
    provider: env.LLM_PROVIDER,
    model: env.LLM_MODEL,
    fallback: env.LLM_FALLBACK_MODEL,
    keyPools: { llm: getLlmApiKeys().length, vision: getVisionApiKeys().length },
    schedulers: allSchedulerStats(),
  });
});

app.use('/api', apiLimiter);
app.use(guestAuth);

app.use('/api/auth', authRoutes);
app.use('/api/documents', documentsRoutes);
app.use('/api/generations', generationsRoutes);

app.use(notFound);
app.use(errorHandler);

export default app;

