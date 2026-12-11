import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import { getMe, register, login, logout } from '../controllers/auth.controller.js';

const router = Router();

router.get('/me', asyncHandler(getMe));
router.post('/register', writeLimiter, asyncHandler(register));
router.post('/login', writeLimiter, asyncHandler(login));
router.post('/logout', asyncHandler(logout));

export default router;
