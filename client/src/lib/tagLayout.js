const PILL_HEIGHT = 22;
const MIN_PILL_WIDTH = 64;
const MAX_PILL_WIDTH = 220;
const EDGE_MARGIN = 4;

/** Conservative bounding size estimate matching `.region-tag-pill` styles. */
export function estimatePillSize(icon = '', label = '') {
  const iconStr = String(icon || '');
  const textStr = String(label || '');
  // Capped visually at max-width in CSS so width stays predictable for collision checks.
  const est = 26 + Math.min(28, iconStr.length * 7) + textStr.length * 6.8;
  return {
    width: Math.max(MIN_PILL_WIDTH, Math.min(MAX_PILL_WIDTH, Math.ceil(est))),
    height: PILL_HEIGHT,
  };
}

function overlapArea(a, b, pad = 0) {
  const ax0 = a.left - pad;
  const ay0 = a.top - pad;
  const ax1 = a.left + a.width + pad;
  const ay1 = a.top + a.height + pad;
  const bx0 = b.left;
  const by0 = b.top;
  const bx1 = b.left + b.width;
  const by1 = b.top + b.height;

  const ix = Math.max(0, Math.min(ax1, bx1) - Math.max(ax0, bx0));
  const iy = Math.max(0, Math.min(ay1, by1) - Math.max(ay0, by0));
  return ix * iy;
}

function clampBox(left, top, width, height, pageWidth, pageHeight) {
  const maxL = Math.max(EDGE_MARGIN, pageWidth - width - EDGE_MARGIN);
  const maxT = Math.max(EDGE_MARGIN, pageHeight - height - EDGE_MARGIN);
  return {
    left: Math.max(EDGE_MARGIN, Math.min(maxL, left)),
    top: Math.max(EDGE_MARGIN, Math.min(maxT, top)),
    width,
    height,
  };
}

function rectGapDistance(a, b) {
  const dx = Math.max(b.left - (a.left + a.width), 0, a.left - (b.left + b.width));
  const dy = Math.max(b.top - (a.top + a.height), 0, a.top - (b.top + b.height));
  return Math.hypot(dx, dy);
}

function closestBorderPoint(fromPt, rect) {
  const x = Math.max(rect.left, Math.min(rect.left + rect.width, fromPt.x));
  const y = Math.max(rect.top, Math.min(rect.top + rect.height, fromPt.y));
  return { x, y };
}

function generateCandidates(anchor, pillW, pillH, pageWidth, pageHeight) {
  const cx = anchor.left + anchor.width / 2;
  const cy = anchor.top + anchor.height / 2;
  const gap = 8;
  const stepY = pillH + 6;
  const stepX = Math.max(48, Math.round(pillW * 0.45));

  const raw = [
    // Primary adjacent positions (top preferred, then bottom, then left/right sides)
    [cx - pillW / 2, anchor.top - pillH - gap],
    [anchor.left, anchor.top - pillH - gap],
    [anchor.left + anchor.width - pillW, anchor.top - pillH - gap],
    [cx - pillW / 2, anchor.top + anchor.height + gap],
    [anchor.left, anchor.top + anchor.height + gap],
    [anchor.left + anchor.width - pillW, anchor.top + anchor.height + gap],
    [anchor.left - pillW - gap, cy - pillH / 2],
    [anchor.left + anchor.width + gap, cy - pillH / 2],
    [anchor.left - pillW - gap, anchor.top],
    [anchor.left + anchor.width + gap, anchor.top],
  ];

  // Stacked vertical & staggered horizontal bands in case adjacent pills or boxes block primary slots
  for (let row = 1; row <= 5; row++) {
    const aboveY = anchor.top - pillH - gap - row * stepY;
    const belowY = anchor.top + anchor.height + gap + row * stepY;
    const xOffsets = [0, -stepX, stepX, -stepX * 2, stepX * 2];
    for (const dx of xOffsets) {
      raw.push([cx - pillW / 2 + dx, aboveY]);
      raw.push([cx - pillW / 2 + dx, belowY]);
    }
  }

  for (let col = 1; col <= 3; col++) {
    const leftX = anchor.left - pillW - gap - col * 52;
    const rightX = anchor.left + anchor.width + gap + col * 52;
    for (const dy of [0, -stepY, stepY, -stepY * 2, stepY * 2]) {
      raw.push([leftX, cy - pillH / 2 + dy]);
      raw.push([rightX, cy - pillH / 2 + dy]);
    }
  }

  const seen = new Set();
  const out = [];
  for (const [x, y] of raw) {
    const box = clampBox(Math.round(x), Math.round(y), pillW, pillH, pageWidth, pageHeight);
    const k = `${box.left},${box.top}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(box);
    }
  }
  return out;
}

const normLabel = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

function isDuplicateLabelPill(a, b, pageWidth) {
  const la = normLabel(a.label);
  const lb = normLabel(b.label);
  if (!la || la !== lb) return false;
  if (overlapArea(a.anchorRect, b.anchorRect, 8) > 0) return true;
  return rectGapDistance(a.anchorRect, b.anchorRect) <= Math.max(180, pageWidth * 0.38);
}

function pickPreferredPill(a, b) {
  const aPrio = (a.priority || 0) + (a.isEdge ? 0 : 0.6) + (a.icon && a.icon !== 'pin' ? 0.3 : 0);
  const bPrio = (b.priority || 0) + (b.isEdge ? 0 : 0.6) + (b.icon && b.icon !== 'pin' ? 0.3 : 0);
  return bPrio > aPrio ? b : a;
}

/**
 * Place floating `.region-tag-pill` elements around their target regions so they never overlap
 * one another and stay clear of all highlighted boxes (`obstacles`). Adds a subtle SVG leader
 * segment when a pill shifts away from its target so ownership remains unambiguous.
 */
export function layoutTagPills({ requests = [], obstacles = [], pageWidth = 0, pageHeight = 0 }) {
  if (!requests.length || !pageWidth || !pageHeight) return [];

  // Deduplicate by chunkId first, keeping highest priority request.
  const dedupedMap = new Map();
  for (const req of requests) {
    const prev = dedupedMap.get(req.chunkId);
    if (!prev || (req.priority || 0) > (prev.priority || 0)) {
      dedupedMap.set(req.chunkId, req);
    }
  }

  // Collapse duplicate detections with identical label and nearby anchors into one pill.
  const uniqueLabelPills = [];
  for (const req of dedupedMap.values()) {
    const dupIdx = uniqueLabelPills.findIndex((existing) => isDuplicateLabelPill(existing, req, pageWidth));
    if (dupIdx < 0) uniqueLabelPills.push(req);
    else uniqueLabelPills[dupIdx] = pickPreferredPill(uniqueLabelPills[dupIdx], req);
  }

  // Place primary highlighted boxes before arrow pills, top-to-bottom then left-to-right.
  const ordered = uniqueLabelPills.sort(
    (a, b) =>
      (b.priority || 0) - (a.priority || 0) ||
      a.anchorRect.top - b.anchorRect.top ||
      a.anchorRect.left - b.anchorRect.left
  );

  const placedBoxes = [];
  const results = [];

  for (const req of ordered) {
    const { width: pillW, height: pillH } = estimatePillSize(req.icon, req.label);
    const candidates = generateCandidates(req.anchorRect, pillW, pillH, pageWidth, pageHeight);
    const acx = req.anchorRect.left + req.anchorRect.width / 2;
    const acy = req.anchorRect.top + req.anchorRect.height / 2;

    let bestBox = candidates[0];
    let bestCost = Infinity;

    for (const cand of candidates) {
      let obsOverlap = 0;
      for (const obs of obstacles) {
        obsOverlap += overlapArea(cand, obs, 5);
      }
      let pillOverlap = 0;
      for (const prev of placedBoxes) {
        pillOverlap += overlapArea(cand, prev, 6);
      }

      const pcx = cand.left + cand.width / 2;
      const pcy = cand.top + cand.height / 2;
      const dist = rectGapDistance(cand, req.anchorRect) + Math.hypot(pcx - acx, pcy - acy) * 0.15;
      const cost = obsOverlap * 10000 + pillOverlap * 5000 + dist;

      if (cost < bestCost) {
        bestCost = cost;
        bestBox = cand;
        if (obsOverlap === 0 && pillOverlap === 0 && dist <= 16) break;
      }
    }

    placedBoxes.push(bestBox);

    const gapDist = rectGapDistance(bestBox, req.anchorRect);
    let leader = null;
    if (gapDist > 6) {
      const pCenter = { x: bestBox.left + bestBox.width / 2, y: bestBox.top + bestBox.height / 2 };
      const targetPt = closestBorderPoint(pCenter, req.anchorRect);
      const pillPt = closestBorderPoint(targetPt, bestBox);
      leader = { x1: pillPt.x, y1: pillPt.y, x2: targetPt.x, y2: targetPt.y };
    }

    results.push({
      ...req,
      left: bestBox.left,
      top: bestBox.top,
      width: bestBox.width,
      height: bestBox.height,
      leader,
    });
  }

  return results;
}
