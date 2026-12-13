# ReAI — Split-Screen AI Document & Diagram Explainer

**Understand dense technical documents, slide decks, and architecture diagrams faster — with two-way visual proof.**

ReAI is a full-stack AI reading and diagram-analysis workbench that renders your original document side by side with a structured, streaming AI explanation. Every explanation point, step, and Q&A response is anchored to exact normalized `[0, 1]^2` coordinates on the page or diagram—so hovering or clicking an AI claim highlights the exact source sentence, table, polygon shape, or directional arrow path, and clicking any region in the document jumps directly back to its explanation.

[**Watch the 3m33s Demo Video**](https://youtu.be/5XUAEo3T5W0) · [**System Architecture**](#system-architecture) · [**AI Pipeline**](#ai-implementation--8-model-orchestration) · [**Getting Started**](#getting-started) · [**API Reference**](#api-reference)

[![Demo Video](https://img.shields.io/badge/Demo_Video-YouTube_(3m33s)-FF0000?logo=youtube&logoColor=white)](https://youtu.be/5XUAEo3T5W0)
[![Frontend](https://img.shields.io/badge/Client-React_18_%7C_Vite_%7C_Zustand-61DAFB?logo=react&logoColor=black)](#tech-stack)
[![Backend](https://img.shields.io/badge/Server-Node.js_%7C_Express_%7C_MongoDB_7-339933?logo=node.js&logoColor=white)](#tech-stack)
[![AI](https://img.shields.io/badge/AI-Google_%40google%2Fgenai_(Gemini)-4285F4?logo=google&logoColor=white)](#ai-implementation--8-model-orchestration)
[![Tests](https://img.shields.io/badge/Unit_Tests-220_Passing_(39_Suites)-2EA44F)](#testing--benchmarks)

---

## Overview & Motivation

### Target Audience
- **Students & Exam Candidates:** Studying dense textbooks, lecture slide decks, equations, and multi-step system flows.
- **Researchers & Analysts:** Reviewing academic papers, multi-column publications, tables, and embedded figures where every claim must be verifiable.
- **Software & Hardware Engineers:** Dissecting architecture schematics, RAG workflows, circuit block diagrams, and execution pipelines.

### The Problem with Conventional AI Chatbots
1. **Lost Context & Unverified Claims:** Chatbots dump unanchored walls of text in a separate window, forcing constant tab-switching and manual searching to verify whether a summary reflects the actual source.
2. **Single-Feed Scroll Fatigue:** High-level summaries, targeted follow-up questions, and beginner clarifications all pile into one linear chat history, burying key takeaways.
3. **Diagram Blindness & Bounding-Box Drift:** Text-only assistants flatten flowcharts and system diagrams into prose—losing topology and execution order—while naive vision-LLM bounding boxes often drift off drawn borders or miss dense labels.

### How ReAI Solves It

| Dimension | Linear AI Chatbots | ReAI Workbench |
|---|---|---|
| **Source Grounding** | Unlinked prose or coarse page citations | **Two-way `[0, 1]^2` coordinate sync** + **Spotlight** SVG mask isolating exact lines, polygons, and arrows |
| **Reading Ergonomics** | Single infinite scroll mixing summaries and Q&A | **Three focused tabs** (`AI Response`, `Queries`, `I didn't get this`) + collapsible/swappable split panes |
| **Diagram Understanding** | Flat text descriptions | **4 parallel Vision workers + dedicated Arrow & Shape pass + zero-cost pixel Ink-Snapping** + animated **Tour** |
| **Targeted Follow-ups** | Copy broken PDF text or describe coordinates in prose | **Select Box** draw-to-ask attaches zoomed visual crops + hybrid BM25/embedding retrieval |
| **Audience Adaptation** | Generic tone | Pre-upload & live **Level × Goal** matrix (`Beginner`/`Medium`/`Experienced` × `Exam`/`Presentation`/`Understanding`) |

---

## Interface Showcase

> **Demo Walkthrough:** See ReAI running end-to-end on multi-page PDFs and complex RAG architecture diagrams in the [**3m33s YouTube Demonstration Video**](https://youtu.be/5XUAEo3T5W0).

| Document Workbench & Upload Hub | Split-Screen PDF & Cited AI Response |
|---|---|
| ![ReAI Document Workbench](docs/screenshots/upload-workbench.jpg) | ![Split-Screen PDF and AI Response](docs/screenshots/split-screen-pdf.jpg) |
| Drag-and-drop upload for `.pdf`, `.pptx`, `.docx`, and images (`.png`, `.jpg`, `.webp`, `.gif`) up to 25 MB, pre-upload **Level × Goal** configuration, and **Recent Documents** with tracked diagram part counts. | Side-by-side PDF and structured AI explanation with clickable page-chunk badges (`p.1 #0`), **Outline**, **Find**, zoom, pane swap, and **Tour** controls. |

| Diagram Step-by-Step Breakdown | Spotlight Mode & Shape Cutouts |
|---|---|
| ![Split-Screen Diagram Breakdown](docs/screenshots/split-screen-diagram.jpg) | ![Spotlight Mode with Diamond and Oval Cutouts](docs/screenshots/spotlight-mode.jpg) |
| Workflows and architecture images are parsed into numbered steps (`Step 3`, `Step 4`, `Phase 2`) wired to individual component nodes and directed edge pills (`Create Embe → Store in Ve`). | **Spotlight** dims surrounding content with an SVG mask while cutting out exact **diamond** (`#3`) and **oval** (`#5`) polygons synced with the active AI segment and **Back to where I was**. |

| Three Focused Tabs (`Queries`) | Select Box Draw-to-Ask | "I didn't get this" Analogies |
|---|---|---|
| ![Three Focused AI Tabs](docs/screenshots/three-tabs-queries.jpg) | ![Select Box Draw-to-Ask](docs/screenshots/select-box-query.jpg) | ![I didn't get this Tooltip](docs/screenshots/simplify-analogy.jpg) |
| **AI Response**, **Queries**, and **I didn't get this** stay cleanly separated while highlighting exact nodes and incoming arrows. | Draw a rectangle over any region (`Augment Prompt with retrieved context`) to send that exact visual crop (`Targeting: Selected box`) to the Queries engine. | Hover any dense segment and click **I didn't get this** to generate progressive everyday analogies in a dedicated linked tab. |

---

## System Architecture

ReAI decouples **deterministic document geometry & pixel refinement** from **multi-model AI inference**, persisting normalized structural chunks and cached explanations in MongoDB while streaming UI updates over Server-Sent Events (SSE).

```mermaid
flowchart LR
  Upload["Upload (PDF / PPTX / DOCX / Image)"] --> Sniff["Magic-Byte Sniffing & SHA-256 Dedupe"]
  Sniff --> Branch{"Document Kind"}
  Branch -- "PDF / Office" --> Convert["LibreOffice (soffice) -> PDF + pdfjs-dist"]
  Convert --> TextGeo["Font-Metric Lines, Columns & Furniture Filter"]
  Convert --> FigDetect["Operator-List Figure Scoring & Canvas Render"]
  Branch -- "Image / Scanned PDF" --> ImgPrep["EXIF Normalize & Dual-Res Buffer (2000px / 4400px)"]
  FigDetect --> StageA["Stage A: 4 Parallel Vision Workers (Layout, Crops, 2x2 Tiles, OCR)"]
  ImgPrep --> StageA
  StageA --> Refine["Ink-Snapping (Morphology, Contours, Geodesic BFS)"]
  Refine --> StageB["Stage B: Arrow & Shape Worker ([idx] Badges + Polylines)"]
  TextGeo --> Mongo[("MongoDB 7 (Documents, Chunks, Embeddings, Generations)")]
  StageB --> Mongo
  Mongo --> StageC["Stage C: 3 Reasoning Workers (SSE Stream, Hybrid Ask, Simplify + Verify)"]
  StageC --> Scheduler["Priority Scheduler (RPM / TPM / Fallback Cascade)"]
  Scheduler --> Client["React 18 Split-Screen Studio (Zustand + SVG Highlights)"]
```

### Ingestion & Document Geometry Pipeline

1. **Content-Sniffed Upload Validation (`server/src/utils/fileType.js`, `middleware/upload.js`):**
   - Never trusts file extensions or client `Content-Type` headers. Reads magic bytes to identify `%PDF-`, PNG, JPEG, WebP, GIF, OOXML ZIP containers (`word/document.xml` vs. `ppt/presentation.xml`), and legacy OLE2 binary Office streams (`.doc`, `.ppt`).
   - Performs header-only image dimension parsing (`readImageSize`) **before decoding**, rejecting decompression bombs exceeding `50,000,000` pixels or images under `32 px`.
   - Computes SHA-256 hashes (`sha256File`) to instantaneously reuse already-processed uploads within the active workspace.
2. **Office Conversion (`server/src/services/ingest/convertToPdf.js`):**
   - Converts `.pptx`, `.docx`, `.ppt`, and `.doc` files via headless LibreOffice (`soffice --headless --convert-to pdf`), using an isolated temporary `-env:UserInstallation` profile per job so concurrent uploads never deadlock on LibreOffice locks.
3. **PDF Text & Multi-Column Layout Reconstruction (`extractText.js`, `normalizeRect.js`, `buildChunks.js`, `detectColumns.js`, `detectFurniture.js`):**
   - **Font-Metric Bounding Boxes:** Computes normalized `[0, 1]^2` rectangles from each glyph run's real font `ascent` and `descent` vectors (`styles[font]`) rather than baseline-to-em estimates.
   - **Line, Script & Vertical Grouping:** Merges items sharing `>= 50%` vertical overlap, attaches superscripts/subscripts back to parent equation lines, strips soft hyphens with NFKC normalization, and isolates rotated/vertical text (such as chart axes) before column detection.
   - **Furniture & Column Detection:** Strips repeated headers/footers and page numbers across multi-page PDFs, detects vertical whitespace gutters (ignoring multi-cell table bands), and chunks prose into `heading`, `paragraph`, `list_item`, `caption`, and `table` records (`MAX_CHUNK_CHARS = 1200`).
4. **Image Normalization (`server/src/services/ingest/imagePrep.js`):**
   - Applies EXIF orientation, flattens alpha channels onto solid white (`#ffffff`), preserves lossless PNG for diagrams/screenshots (falling back to JPEG above 4 MB), and maintains a `2000 px` display copy alongside an in-memory `4400 px` (`MAX_VISION_SIDE`) copy for crisp Stage 2 crops and pixel snapping.

---

### AI Implementation & 8-Model Orchestration

All AI providers sit behind clean service interfaces (`services/llm/index.js`, `services/vision/index.js`), powered in production by the **Google `@google/genai` SDK** (`^2.0.0`), with an optional **Anthropic Claude adapter** (`@anthropic-ai/sdk`) and deterministic **mock providers** (`LLM_PROVIDER=mock`, `VISION_PROVIDER=mock`) for offline development and automated tests.

#### Stage A — 4 Parallel Vision Workers (`VISION_API_KEYS` Pool)
Implemented in `vision/geminiProvider.js`, `ingest/imagePipeline.js`, `ingest/visionPass.js`, and `ingest/imageTiles.js`:
- **Whole-Page / Image Spatial Extraction:** Uses `MEDIA_RESOLUTION_HIGH` and structured spatial reasoning (`VISION_THINKING_BUDGET=1024`) with strict JSON schemas (`SCHEMA` / `IMAGE_SCHEMA`) to extract `text_blocks` and diagram `regions` (`id`, `parent_id`, `figure`, `label`, `role`, `seq`, `next`, `shape_type`, `is_complex`, `confidence`, and `[ymin, xmin, ymax, xmax]` `0–1000` coordinates). On PDFs, spatial text-chunk hints anchor vision labels directly to vector text coordinates (`formatSpatialHints`, `snapRegionsToText`).
- **Targeted High-DPI Sub-Crops:** When containers or stages carry `is_complex=true` or dense sub-regions, `planComplexCrops` renders padded crops (`1100–2200 px`) so nested micro-blocks (e.g., MUX, ALU, registers) are detected cleanly.
- **Adaptive `2×2` / `3×2` Dense Tiling & Tall Slicing:** Automatically re-reads dense diagrams across overlapping grids (`planGrid`) and slices ultra-tall/wide images (`long / short > 2.2`) into up to 5 overlapping strips (`planTiles`), merging duplicates across seams via IoU, containment, and label similarity (`mergeTileResults`).
- **PDF Figure Filtering & Scanned OCR:** `findFigurePages` inspects PDF operator lists (`paintImageXObject`, `constructPath`) to skip text-only pages; if a PDF has no selectable text layer, `runScannedPdfOcr` falls back to full-page Vision OCR.

#### Stage B — 1 Dedicated Arrow & Shape Worker (`ARROW_API_KEY`)
Implemented in `vision/arrows.js` and `vision/geminiProvider.js#analyzeArrows`:
- **Visual Index Tagging (`buildAnnotatedArrowImage`):** Draws dashed cyan outlines and compact numbered `[0]`, `[1]`, ... yellow-on-slate badges onto an in-memory copy of the diagram.
- **Directed Path & Shape Extraction:** Prompts the dedicated arrow model with both the annotated image and component coordinate manifest to return:
  - Directed `edges` (`from_id`, `to_id`, `label`, `role`, `bidirectional`, and multi-waypoint `path_points` tracing orthogonal bends and U-loops around intermediate boxes),
  - `node_corrections` upgrading clipped multi-part card bounds and verifying geometric `shape_type` (`diamond`, `circle`, `oval`, `hexagon`, `parallelogram`, `cylinder`, `trapezoid`, `triangle`).
- **Obstacle-Aware Edge Validation:** Validates both Stage 3 and earlier Stage 1/2 edges against real pixel ink and node boundaries (`refineArrowEdges`, `snapPolylineToNodes`), preventing hallucinated ghost links.

#### Stage C — 3 Reasoning Workers (`LLM_API_KEYS` + `LLM_FALLBACK_MODEL` Pool)
Implemented across `services/generation/` and `services/llm/`:
1. **Lookahead Streaming Explainer (`generate.js`, `sectionRunner.js`, `prompts.js`):**
   - Splits documents over `SINGLE_PASS_LIMIT_CHARS` (40,000 chars default) at heading boundaries (`sectioning.js`), passes document outlines and previous-section tails for coherence, and launches lookahead section generation when multiple LLM keys are configured.
   - Enforces NDJSON line-by-line streaming (`ndjsonParser.js`), prompt-injection isolation (`<document_chunks>` untrusted data wrappers), and automatic `MAX_TOKENS` / mid-stream drop continuations (`LLM_MAX_CONTINUATIONS`).
2. **Select-Box & Hybrid Retrieval Query Engine (`ask.js`, `context.js`, `embeddings.js`):**
   - Combines spatial bounding-box intersection (`chunksInRegion`, ranking inner components above outer containers) with **Hybrid Retrieval** fused via **Reciprocal Rank Fusion (RRF)**:
     - **Sparse Lexical:** BM25 (`k1 = 1.4`, `b = 0.75`) over tokenized chunks.
     - **Dense Semantic:** 256-dimensional **Gemini `text-embedding-004`** vectors indexed lazily into MongoDB (`embedding: { select: false }`), with a zero-API stemmed/synonym + character-trigram fallback (`localSemanticScore`) if offline or quota-limited.
   - Attaches zoomed image crops (`loadSelectionVisualParts`) directly to Gemini when the user uses **Select Box**, preserving recent Q&A turn context (`loadRecentAskTurns`).
3. **Progressive Simplification & Grounding Verification (`simplify.js`, `confidence.js`):**
   - **I didn't get this:** Generates plain-language analogies in a separate tab (up to 3 progressive attempts per segment, remembering prior explanations to switch analogies).
   - **Dual-Stage Confidence Engine:** `evaluateConfidence` checks stemmed word/acronym/number overlap between each segment and its cited chunks (flagging suspect lines with dashed UI borders). When `LLM_VERIFY_CITATIONS=true`, `verifySuspectSegments` runs a lightweight structured Gemini verification pass (`thinkingBudget: 0`) to confirm valid analogies or attach concise mismatch reasons.

---

### Deterministic Pixel Refinement ("Ink-Snapping")

Vision LLMs excel at identifying *what* components exist and *roughly where* they sit, but their raw bounding boxes often drift by several percent. [`server/src/services/vision/refine.js`](server/src/services/vision/refine.js) deterministically snaps loose boxes onto actual pixel geometry at **zero extra API cost**:

- **Background Estimation:** Samples quantized RGB bins along the outer ring of a padded local window (biased toward the diagram's global canvas background so neighboring bars aren't mistaken for background).
- **Shape Mode (Boxes, Cards, Containers):** Flood-fills background from window borders to isolate solid shapes + enclosed interiors, runs $O(n)$ prefix-sum morphological erosion (`erode`) to sever thin connecting arrows and separate touching boxes, selects the highest-IoU candidate component, and rebuilds the full un-eroded exterior mask. Also handles hollow wire loops and pastel/low-contrast swimlane cards.
- **Contour & Geometry Tracing:** Extracts closed boundaries via **Moore neighborhood tracing**, simplifies vertices with **Douglas-Peucker**, validates against concave spikes and self-intersections, and stores exact polygon vertices on `Chunk.regionPolygon` (with geometric polygon synthesis fallback via `shapeTypeToPolygon` for diamonds, ovals, hexagons, cylinders, etc.).
- **Arrow Spine Tracing (`extractEdgePolyline`):** Bridges 1 px anti-aliasing gaps and runs a **two-pass geodesic BFS** across the dominant ink component to trace L/U/S-shaped connector paths, orienting the polyline toward whichever tip holds greater arrowhead ink mass.
- **Conservative Safety Gate:** Refinements are accepted only if `IoU >= 0.30` and the area ratio stays within `[0.35, 3.2]`; otherwise the model's original box is preserved untouched.

---

### Traffic Control, Resilience & Security

- **Per-Bucket Priority Scheduler (`server/src/services/llm/gemini/scheduler.js`):** Tracks sliding-window RPM, TPM (estimated upfront, reconciled with `usageMetadata.totalTokenCount` on release), and concurrency per `(keyTag, model)` pair. Interactive requests (`Ask` / `Simplify`) preempt `GENERATION`, which preempts `BACKGROUND` vision tasks. On `429`, the bucket pauses for Google's `Retry-After` duration and adapts down to 60% RPM for 5 minutes; daily quota exhaustion blocks the bucket immediately so failover shifts instantly to the next key or Flash fallback model (`FLASH_FALLBACKS`).
- **Timeouts, Abort & Crash Recovery (`geminiProvider.js`, `ask.controller.js`, `index.js`):** Enforces first-token, idle-chunk, queue, and hard request timeouts; aborts upstream Gemini streams immediately when the browser disconnects (`res.on('close')`); marks interrupted generations as resumable on server reboot (`SERVER_RESTARTED`); and purges expired guest storage hourly (`cleanup.js`).
- **Security Hardening (`app.js`, `guestAuth.js`, `auth.controller.js`, `localDisk.js`, `rateLimit.js`):** `helmet` security headers, localhost/origin CORS allowlist, `express-rate-limit` (600 requests / 15 min global; 60 writes / 10 min) plus per-guest AI quotas, HMAC-signed `HttpOnly` cookies (`reai_guest`, `reai_user`), `scrypt` + `crypto.timingSafeEqual` password authentication, strict `zod` validation, and path-traversal guards (`resolveWithin`).

---

## Frontend Architecture

- **State Management (`client/src/store/`):**
  - `useDocStore.js`: Holds document metadata, `chunkMap`, streamed `segments` (idempotently upserted on SSE replay), `followups`, reverse `sourceToSegmentIndex`, and a computed `flowGraph` (`downstream`, `upstream`, `incidentEdges`, `edgeEndpoints`) powering connected node/arrow cascades.
  - `useViewStore.js`: Controls `activeSegmentId`, `hoveredChunkId`, 1-second hover-to-Spotlight timer (`SPOTLIGHT_DELAY_MS`), `pinnedSourceId`, `highlightMode` (`spotlight` | `box`), `regionLabelsEnabled`, `leftPane` orientation, `collapsedPane`, `historyStack` (for **Back to where I was**), `selectionBox`, `walkthrough` state, and `Level × Goal` preferences.
- **Highlight & Overlay Engine (`HighlightLayer.jsx`, `ChunkHitLayer.jsx`, `BoxSelectLayer.jsx`):** Renders SVG `<mask>` dimming cutouts, glow filters, animated dashed polylines with oriented arrowheads, dashed orange borders for low-confidence segments, and collision-free floating label pills with dashed leader lines (`tagLayout.js`).
- **Rich Segment Rendering (`richText.jsx`):** Parses inline/display **KaTeX** equations (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`), Markdown tables, fenced code blocks, bold lead prefixes, and inline citation badges (`SourceBadge.jsx`) with floating hover previews (`SourcePreview.jsx`).

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Client** | React 18 (`^18.3.1`), Vite (`^5.4.0`), React Router (`^6.26.0`), Zustand (`^4.5.4`), `react-pdf` (`^9.1.1`), `react-resizable-panels` (`^2.1.0`), KaTeX (`^0.19.1`) |
| **Server** | Node.js (ES Modules), Express 4 (`^4.19.2`), MongoDB 7 + Mongoose (`^8.5.0`), `multer`, `zod` (`^3.23.8`), `pino`, `helmet`, `cors`, `cookie-parser`, `express-rate-limit` |
| **Document & Vision** | `pdfjs-dist` (`4.4.168`), `@napi-rs/canvas` (`^1.1.0`), headless LibreOffice (`soffice`), custom pixel morphology & contour engine (`refine.js`) |
| **AI & Retrieval** | Google `@google/genai` (`^2.0.0`), Anthropic `@anthropic-ai/sdk` (`^0.32.1`), BM25 + `text-embedding-004` RRF hybrid search, SSE NDJSON streaming |
| **Testing** | Vitest (`^2.0.5`), Supertest (`^7.0.0`), `@testing-library/react` (`^16.0.0`), `jsdom` |

---

## Repository Structure

```text
reai/
├─ package.json                     # npm workspaces ["client", "server"]
├─ docker-compose.yml               # mongo:7 container
├─ .env.example                     # offline mock-mode defaults
├─ docs/screenshots/                # UI & workflow screenshots
├─ server/
│  ├─ package.json
│  ├─ .env.example                  # full multi-key Gemini & accuracy configuration
│  ├─ scripts/vision-debug.mjs      # CLI overlay visualizer (raw red vs refined green)
│  └─ src/
│     ├─ index.js                   # bootstrap, crash recovery, hourly TTL cleanup
│     ├─ app.js                     # Express middleware, health endpoints, routes
│     ├─ config/env.js              # zod-validated env & key-pool helpers
│     ├─ models/                    # Document, Chunk, Generation, User
│     ├─ routes/ & controllers/     # auth, documents, generations, ask/simplify
│     ├─ schemas/                   # zod request, chunk, and segment validators
│     └─ services/
│        ├─ ingest/                 # pipeline, imagePipeline, convertToPdf, extractText,
│        │                          # buildChunks, detectColumns, detectFurniture, figures,
│        │                          # imagePrep, imageTiles, normalizeRect, visionPass
│        ├─ vision/                 # geminiProvider, mockProvider, arrows, refine, regions
│        ├─ llm/                    # geminiProvider, gemini/scheduler, embeddings, errors,
│        │                          # anthropicProvider, mockProvider, ndjsonParser, prompts
│        ├─ generation/             # generate, sectionRunner, sectioning, context,
│        │                          # confidence, validateSegments, ask, simplify, runner
│        └─ storage/                # localDisk storage & cascade deletion
└─ client/
   ├─ package.json
   └─ src/
      ├─ pages/                     # UploadPage.jsx, DocumentPage.jsx
      ├─ store/                     # useDocStore.js, useViewStore.js
      ├─ hooks/                     # useGenerationStream, useScrollSync, useWalkthrough, useHotkeys
      ├─ lib/                       # geometry, pageLayout, richText, segmentIndex, tagLayout
      └─ components/
         ├─ layout/                 # SplitLayout, PaneHeader, Toolbar, EdgeTab
         ├─ pdf/                    # PdfViewer, PdfPage, ImageViewer, HighlightLayer,
         │                          # ChunkHitLayer, BoxSelectLayer, DocumentNavigator, SelectionToolbar
         ├─ ai/                     # AiPanel, SegmentItem, SourceBadge, SourcePreview,
         │                          # LevelGoalChips, AskBar, WalkthroughControls, GenerationStatus
         └─ common/                 # BackToWhereIWas, ErrorBanner, Spinner, ThemeToggle, Icons
```

---

## Getting Started

### Prerequisites
- **Node.js 20+** and **npm**
- **Docker** (recommended for MongoDB 7) or a local MongoDB 7 instance
- **LibreOffice (`soffice`)** *(optional — required only for `.pptx`, `.docx`, `.ppt`, `.doc` uploads)*
- **Google Gemini API Key(s)** *(optional — leave `mock` providers enabled for zero-key offline use)*

### Installation & Setup

```bash
# 1. Clone the repository
git clone https://github.com/venkata-kalyan-kundheti/reai.git
cd reai

# 2. Start MongoDB 7
docker compose up -d

# 3. Install workspace dependencies (client + server)
npm install

# 4. Copy the server environment template
cp server/.env.example server/.env
```

Choose your AI mode in `server/.env`:
- **Live Gemini Mode:** Set `COOKIE_SECRET` (32+ chars), `LLM_PROVIDER=gemini`, `VISION_PROVIDER=gemini`, and fill in `LLM_API_KEY` (or comma-separated `LLM_API_KEYS`), `VISION_API_KEY` (or `VISION_API_KEYS`), and optionally `ARROW_API_KEY`.
- **Zero-Key Offline Mode:** Set `LLM_PROVIDER=mock` and `VISION_PROVIDER=mock` to test the full split-screen UI, ingestion pipeline, highlighting, Select Box, and Tour without external API calls.
- **Client Configuration:** The Vite client defaults to `http://localhost:4000` (`client/src/api/http.js`). Set `VITE_API_URL` only if serving the API from a different origin.

```bash
# 5. Start Express (:4000) and Vite (:5173) concurrently
npm run dev
```

Visit **[http://localhost:5173](http://localhost:5173)**—guest sessions start immediately via signed cookies (`7-day` retention), with optional sign-up to extend workspace retention to `365 days`.

### Key Environment Variables (`server/.env`)

| Variable | Default | Description |
|---|---|---|
| `PORT` / `MONGO_URI` / `CLIENT_ORIGIN` | `4000` / `mongodb://localhost:27017/reai` / `http://localhost:5173` | HTTP port, database URI, allowed frontend origin |
| `COOKIE_SECRET` | *(required)* | Secret for signing `reai_guest` and `reai_user` cookies |
| `MAX_FILE_MB` / `MAX_PAGES` / `GUEST_TTL_DAYS` | `25` / `300` / `7` | Upload size/page caps and guest TTL |
| `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_API_KEYS` | `mock` | `mock` \| `gemini` \| `anthropic` and primary/pooled API keys |
| `LLM_MODEL` / `LLM_FALLBACK_MODEL` | `gemini-3.8-flash` | Primary generation model and optional dedicated fallback model |
| `LLM_RPM` / `LLM_TPM` / `LLM_MAX_CONCURRENT` | `8` / `200000` / `2` | Per-(key, model) scheduler admission limits |
| `SINGLE_PASS_LIMIT_CHARS` / `SECTION_SIZE_CHARS` | `40000` / `24000` | Threshold for multi-section chunking & target section size |
| `VISION_PROVIDER` / `VISION_API_KEY` / `VISION_API_KEYS` | `mock` | `mock` \| `gemini` and parallel Vision worker key pool |
| `VISION_THINKING_BUDGET` / `VISION_REFINE` / `VISION_DENSE_RETRY` | `1024` / `true` / `true` | Spatial reasoning tokens, pixel Ink-Snapping, and `2×2` dense tiling |
| `ARROW_API_KEY` / `ARROW_API_KEYS` / `ARROW_MODEL` | — | Dedicated key pool & model for Stage B `[idx]` arrow & shape analysis |
| `EMBEDDING_MODEL` / `LLM_VERIFY_CITATIONS` | `text-embedding-004` / `true` | Dense retrieval model and suspect-segment verification toggle |
| `SOFFICE_PATH` | `soffice` | Path to headless LibreOffice executable |

### Keyboard Shortcuts

| Key | Action |
|---|---|
| `j` / `k` | Navigate to next / previous AI segment |
| `p` | Pin or unpin the active source highlight |
| `+` / `-` | Zoom document or diagram in / out |
| `Escape` | Clear active highlight, selection box, or drawing mode |

---

## API Reference

### Endpoints

| Method | Path | Description | Status Codes |
|---|---|---|---|
| `GET` | `/api/health` | Basic liveness check | `200` |
| `GET` | `/api/health/llm` | Scheduler queues, RPM/TPM stats, cooldowns (non-production) | `200`, `404` |
| `GET` | `/api/auth/me` | Current user session or `{ user: null }` | `200` |
| `POST` | `/api/auth/register` | Create account & migrate guest documents (365-day TTL) | `201`, `400`, `409` |
| `POST` | `/api/auth/login` / `logout` | Authenticate or clear `reai_user` cookie | `200`, `401` |
| `GET` | `/api/documents` | List non-expired documents + latest generation summary | `200` |
| `POST` | `/api/documents` | Upload PDF, Office file, or image (`file` multipart field) | `200` (reused), `202`, `400`, `413`, `415`, `422` |
| `GET` | `/api/documents/:id` | Poll parse & `visionStatus` / `visionProgress` | `200`, `404` |
| `GET` | `/api/documents/:id/chunks` | Fetch normalized text & `image_region` chunks | `200`, `404`, `409` |
| `GET` | `/api/documents/:id/file` | Stream original/converted PDF or normalized image | `200`, `403`, `404` |
| `DELETE` | `/api/documents/:id` | Cascade-delete document, chunks, generations, and disk files | `200`, `404` |
| `POST` | `/api/generations` | Start, retrieve cached (`level:goal:question`), or resume generation | `200` (cached), `202`, `400`, `404`, `409` |
| `GET` | `/api/generations/:id` | Retrieve generation segments & document follow-ups | `200`, `404` |
| `GET` | `/api/generations/:id/stream` | SSE stream (`meta`, `progress`, `notice`, `segment`, `done`, `error`) | `200`, `404` |
| `POST` | `/api/generations/:id/ask` | Submit text or `selectionRect` query (`Queries` tab) | `200`, `400`, `404`, `504` |
| `POST` | `/api/generations/:id/simplify` | Request `"I didn't get this"` simplification (max 3 per segment) | `200`, `404`, `409` |

### Data Contracts & Deterministic IDs
- **ID Conventions (`server/src/utils/ids.js`):** Text chunks `c_<page>_<index>`, diagram regions `r_<page>_<index>`, explanation segments `s_<order>`, follow-up groups `f_<uuid8>`, follow-up segments `fs_<fId>_<order>`.
- **Normalized Geometry:** All boxes (`{ x, y, w, h }`) and polygon vertices (`[{ x, y }]`) reside in `[0, 1]^2` from top-left origin.
- **Collections (`server/src/models/`):**
  - `Document`: Ownership, `kind` (`pdf` | `image`), `sourceFormat`, SHA-256 `fileHash`, page dimensions, `visionStatus` / `visionProgress`, `expiresAt`.
  - `Chunk`: `chunkId`, `type` (`heading` | `paragraph` | `list_item` | `caption` | `table` | `image_region`), `rects`, `bbox`, diagram topology (`parentRegionId`, `regionSeq`, `regionFromId`, `regionToId`, `regionNextIds`, `regionPolygon`, `regionPathType`), and hidden `embedding` (`[Number]`, `select: false`).
  - `Generation`: Unique `(documentId, cacheKey)`, `segments`, `followups`, `progress`, `usage`, and resumable error state.
  - `User`: Email, name, `scrypt`-salted password hash.

---

## Testing & Benchmarks

### Automated Test Suites
Both workspaces use Vitest (`server/vitest.config.js` forces mock providers so tests never spend API quota):

```bash
# Run full monorepo suite (server + client)
npm test

# Run individually
npm run test -w server
npm run test -w client

# Production frontend bundle check
npm run build -w client
```

- **Unit Tests:** **220 unit tests passing across 39 test files** (`173` server tests across `24` files + `47` client tests across `15` files).
- **Integration Suite:** `server/src/e2e.test.js` covers 10 end-to-end PDF and image upload/generation flows against a live MongoDB instance (`MONGO_URI`).

### Measured Box-Accuracy Benchmarks
- **PDF Font-Metric Alignment (`pdfBoxAccuracy.test.js`):** Median IoU against rendered pixels improved from `0.54` (baseline-to-em) to **`>= 0.85`** across multi-font pages.
- **Pixel Ink-Snapping (`refine.test.js`):** On synthetic ground-truth diagrams with 15%-perturbed bounding boxes, pixel refinement achieves **`> 0.90` median IoU** on filled and outline-only diagrams, **`> 0.88` median IoU** on dark-theme diagrams, and significant IoU gains even at 25% perturbation—while leaving already-accurate boxes intact.

### Visual Accuracy Debugger
Render raw vision-model boxes (dashed red) overlaid against Ink-Snapped & arrow-traced polygons/polylines (solid green) on any local image or PDF page:

```bash
npm run vision:debug -w server -- "C:\path\to\diagram.png"
npm run vision:debug -w server -- "C:\path\to\paper.pdf" --page 3
npm run vision:debug -w server -- "C:\path\to\diagram.png" --no-refine
```

Outputs `server/debug/<name>.png` and a per-region IoU JSON report in `server/debug/<name>.json`.
