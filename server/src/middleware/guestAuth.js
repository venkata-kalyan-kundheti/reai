import crypto from 'node:crypto';
import { env } from '../config/env.js';

const USER_COOKIE_RE = /^u_[a-f0-9]{24}$/i;

export function guestAuth(req, res, next) {
  let id = req.signedCookies?.reai_guest;
  if (!id) {
    id = crypto.randomUUID();
    res.cookie('reai_guest', id, {
      httpOnly: true,
      signed: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      maxAge: env.GUEST_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
  }

  const userCookie = req.signedCookies?.reai_user;
  if (typeof userCookie === 'string' && USER_COOKIE_RE.test(userCookie)) {
    req.userId = userCookie.slice(2);
    req.guestId = userCookie;
  } else {
    req.userId = null;
    req.guestId = id;
  }
  next();
}

