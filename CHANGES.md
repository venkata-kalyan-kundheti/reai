# What changed

## Gemini reliability
- NEW `server/src/services/llm/gemini/scheduler.js` - RPM/TPM/concurrency/priority/cooldown admission control
- NEW `server/src/services/llm/errors.js` - error classification, Retry-After parsing, backoff
- REWRITTEN `server/src/services/llm/geminiProvider.js` - timeouts, retries, fallback model, finish reasons, JSON-schema + image parts
- NEW `server/src/utils/{sleep,guestQuota,llmHttp}.js`; `errorHandler.js` sends `Retry-After`

## Context + generation
- REWRITTEN `llm/prompts.js` (outline, previous-section tail, continuation, figure rules, prompt-injection guard)
- NEW `generation/context.js` (outline, BM25 retrieval, context assembly), `generation/sectionRunner.js`
- REWRITTEN `generation/{generate,ask,simplify,runner,sectioning,confidence}.js`
- `controllers/generations.controller.js`: resume, supersede, no more hanging SSE after a failure/restart
- `controllers/ask.controller.js`: cancel on disconnect, 90s deadline, friendly HTTP errors
- `index.js`: interrupted generations/vision passes are marked resumable on boot
- FIXED follow-up segment ids colliding with main ids (`s_0` vs `fs_<id>_0`)

## Phase 5 (diagrams)
- NEW `ingest/{figures,visionPass,pdfjsPolyfills}.js`, `vision/{regions,geminiProvider,mockProvider}.js`
- Document: `visionStatus/visionProgress/regionCount`; Chunk: `regionRole/regionSeq/figure`

## Client
- `useDocStore`: de-duplicated segments (cached runs / reconnects used to double), stream state
- `sse.js`, `useGenerationStream.js`: progress/notice events, reconnect with re-sync
- NEW `GenerationStatus`, `WalkthroughControls`, `useWalkthrough`; `HighlightLayer` handles follow-ups, regions, walkthrough
- `DocumentPage`: stable loading effect (changing Level/Goal no longer reloads the page), Resume, diagram polling/banner

## Tests (76 server + 7 client)
`vitest.config.js` forces the mock providers so tests never spend your API quota.

# Round 2: images

## Server
- NEW `utils/fileType.js` (content sniffing, header-only image size), `services/ingest/{imagePrep,imageTiles,imagePipeline}.js`
- `vision/geminiProvider.js`: `analyzeImage` (text + diagram parts in one call), arrows (`next`) and `confidence` on parts
- `vision/regions.js`: flow order from arrows, snap offset boxes to PDF text, `regionConfidence`
- `documents.controller.js` / `middleware/upload.js`: accept images, identify by content, helpful errors; serves the right Content-Type
- `Document.kind`, `Chunk.regionConfidence`, `saveBuffer` + cross-drive safe `saveUpload`
- `index.js`: uploads stuck in processing after a restart are marked failed

## Client
- NEW `ImageViewer.jsx`; `DocumentPage` picks the viewer by `doc.kind`; `UploadPage` accepts images
- `HighlightLayer`: dashed low-confidence parts, single dim mask over everything except active parts

## Tests
Server: 96 unit tests pass here; the e2e file (now incl. an image-upload scenario) needs a running MongoDB.

# Round 3: box accuracy
- `normalizeRect.js` + `extractText.js`: PDF text boxes from real font ascent/descent (overlap with drawn text 0.54 -> 0.91)
- NEW `vision/refine.js`: pixel-based box snapping for images and PDF diagram parts; used in `imagePipeline.js` and `visionPass.js`
- Vision calls: thinking budget (`VISION_THINKING_BUDGET`), high media resolution (auto-dropped if unsupported), stricter box prompt
- `imagePipeline.js`: dense images re-read as a 2x2 tile grid (`VISION_DENSE_RETRY`); `imageTiles.js#planGrid`
- NEW `server/scripts/vision-debug.mjs` (`npm run vision:debug -- <file>`): red = raw model box, green = corrected
- Tests: ground-truth benchmarks (`refine.test.js`, `pdfBoxAccuracy.test.js`, `imageAccuracy.test.js`); server 106 unit tests pass here
- New .env settings: `VISION_THINKING_BUDGET`, `VISION_REFINE`, `VISION_DENSE_RETRY`
