import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import {
  createGeneration,
  getGeneration,
  streamGeneration,
} from '../controllers/generations.controller.js';
import { handleAsk, handleSimplify } from '../controllers/ask.controller.js';

const router = Router();

router.post('/', writeLimiter, asyncHandler(createGeneration));
router.get('/:id', asyncHandler(getGeneration));
router.get('/:id/stream', asyncHandler(streamGeneration));
router.post('/:id/ask', writeLimiter, asyncHandler(handleAsk));
router.post('/:id/simplify', writeLimiter, asyncHandler(handleSimplify));

export default router;

