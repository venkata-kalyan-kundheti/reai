import crypto from 'node:crypto';
import { z } from 'zod';
import { User } from '../models/User.js';
import { Document } from '../models/Document.js';
import { Generation } from '../models/Generation.js';
import { HttpError } from '../utils/httpError.js';
import { env } from '../config/env.js';

const ACCOUNT_TTL_DAYS = 365;

const registerSchema = z.object({
  email: z.string().email('Please enter a valid email address').max(200),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  name: z.string().max(100).optional().default(''),
});

const loginSchema = z.object({
  email: z.string().email('Please enter a valid email address').max(200),
  password: z.string().min(1, 'Password is required').max(128),
});

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  const [salt, keyHex] = String(storedHash || '').split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function setUserCookie(res, userId) {
  res.cookie('reai_user', `u_${userId}`, {
    httpOnly: true,
    signed: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
}

async function migrateGuestWorkspace(req, userOwnerId) {
  const guestCookie = req.signedCookies?.reai_guest;
  if (!guestCookie || guestCookie === userOwnerId) return;
  const extendedExpiry = new Date(Date.now() + ACCOUNT_TTL_DAYS * 24 * 60 * 60 * 1000);
  await Promise.all([
    Document.updateMany(
      { ownerGuestId: guestCookie },
      { $set: { ownerGuestId: userOwnerId, expiresAt: extendedExpiry } }
    ),
    Generation.updateMany(
      { ownerGuestId: guestCookie },
      { $set: { ownerGuestId: userOwnerId } }
    ),
  ]);
}

function publicUser(user) {
  return {
    id: String(user._id),
    email: user.email,
    name: user.name || user.email.split('@')[0],
  };
}

export async function getMe(req, res) {
  if (!req.userId) {
    return res.json({ user: null });
  }
  const user = await User.findById(req.userId).select('_id email name').lean();
  if (!user) {
    res.clearCookie('reai_user');
    return res.json({ user: null });
  }
  res.json({ user: publicUser(user) });
}

export async function register(req, res) {
  const { email, password, name } = registerSchema.parse(req.body);
  const normalized = email.toLowerCase().trim();

  const existing = await User.findOne({ email: normalized }).select('_id').lean();
  if (existing) {
    throw new HttpError(409, 'EMAIL_EXISTS', 'An account with this email already exists. Please sign in instead.');
  }

  const user = await User.create({
    email: normalized,
    name: name.trim(),
    passwordHash: hashPassword(password),
  });

  const ownerId = `u_${user._id}`;
  await migrateGuestWorkspace(req, ownerId);
  setUserCookie(res, user._id);

  res.status(201).json({ user: publicUser(user) });
}

export async function login(req, res) {
  const { email, password } = loginSchema.parse(req.body);
  const normalized = email.toLowerCase().trim();

  const user = await User.findOne({ email: normalized });
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
  }

  const ownerId = `u_${user._id}`;
  await migrateGuestWorkspace(req, ownerId);
  setUserCookie(res, user._id);

  res.json({ user: publicUser(user) });
}

export async function logout(req, res) {
  res.clearCookie('reai_user');
  res.json({ ok: true });
}
