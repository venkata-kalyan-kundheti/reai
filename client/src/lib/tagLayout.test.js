import { describe, it, expect } from 'vitest';
import { layoutTagPills } from './tagLayout.js';

function overlaps(a, b, pad = 0) {
  const ix = Math.max(0, Math.min(a.left + a.width + pad, b.left + b.width) - Math.max(a.left - pad, b.left));
  const iy = Math.max(0, Math.min(a.top + a.height + pad, b.top + b.height) - Math.max(a.top - pad, b.top));
  return ix * iy > 0;
}

describe('layoutTagPills', () => {
  it('separates adjacent component and arrow pills without overlapping each other or highlighted boxes', () => {
    const githubBox = { left: 400, top: 620, width: 110, height: 80 };
    const jsonBox = { left: 550, top: 610, width: 150, height: 90 };
    const mcpArrowAnchor = { left: 375, top: 650, width: 12, height: 12 };

    const placed = layoutTagPills({
      pageWidth: 900,
      pageHeight: 800,
      obstacles: [githubBox, jsonBox, mcpArrowAnchor],
      requests: [
        { chunkId: 'r_1_3', label: 'GitHub MCP Server', icon: '#3', anchorRect: githubBox, isEdge: false, priority: 2 },
        { chunkId: 'r_1_4', label: 'JSON Request / Response', icon: '#4', anchorRect: jsonBox, isEdge: false, priority: 2 },
        { chunkId: 'r_1_8', label: 'MCP', icon: '•', anchorRect: mcpArrowAnchor, isEdge: true, priority: 1.5 },
      ],
    });

    expect(placed).toHaveLength(3);
    // No two placed pills may overlap
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        expect(overlaps(placed[i], placed[j])).toBe(false);
      }
      // No pill may overlap either highlighted component box
      expect(overlaps(placed[i], githubBox)).toBe(false);
      expect(overlaps(placed[i], jsonBox)).toBe(false);
    }
  });

  it('deduplicates duplicate chunkIds and keeps pills within page bounds', () => {
    const topEdgeBox = { left: 780, top: 4, width: 80, height: 40 };
    const placed = layoutTagPills({
      pageWidth: 850,
      pageHeight: 600,
      obstacles: [topEdgeBox],
      requests: [
        { chunkId: 'r_1_0', label: 'Very Long Workflow Component Name', icon: '#1', anchorRect: topEdgeBox, priority: 1 },
        { chunkId: 'r_1_0', label: 'Very Long Workflow Component Name', icon: '#1', anchorRect: topEdgeBox, priority: 4 },
      ],
    });

    expect(placed).toHaveLength(1);
    expect(placed[0].top).toBeGreaterThanOrEqual(4);
    expect(placed[0].left + placed[0].width).toBeLessThanOrEqual(846);
    expect(overlaps(placed[0], topEdgeBox)).toBe(false);
  });

  it('adds a leader line when a pill must move away from a crowded box', () => {
    const a = { left: 200, top: 200, width: 120, height: 60 };
    const blockerAbove = { left: 150, top: 130, width: 220, height: 65 };
    const blockerBelow = { left: 150, top: 265, width: 220, height: 65 };
    const placed = layoutTagPills({
      pageWidth: 800,
      pageHeight: 600,
      obstacles: [a, blockerAbove, blockerBelow],
      requests: [
        { chunkId: 'r_1_0', label: 'Core Engine', icon: '#1', anchorRect: a, priority: 2 },
      ],
    });

    expect(placed).toHaveLength(1);
    expect(overlaps(placed[0], a)).toBe(false);
    expect(overlaps(placed[0], blockerAbove)).toBe(false);
    expect(overlaps(placed[0], blockerBelow)).toBe(false);
    expect(placed[0].leader).toBeTruthy();
  });

  it('collapses duplicate identical-label pills from node and edge detections into one numbered pill', () => {
    const pillNode = { left: 260, top: 460, width: 220, height: 34 };
    const edgeMid = { left: 310, top: 470, width: 12, height: 12 };
    const otherNode = { left: 560, top: 340, width: 110, height: 70 };

    const placed = layoutTagPills({
      pageWidth: 900,
      pageHeight: 600,
      obstacles: [pillNode, edgeMid, otherNode],
      requests: [
        { chunkId: 'r_2_6', label: 'Monitor the position • Manage risk', icon: '#7', anchorRect: pillNode, isEdge: false, priority: 2 },
        { chunkId: 'r_2_7', label: 'Monitor the position • Manage risk', icon: '#7', anchorRect: pillNode, isEdge: false, priority: 2 },
        { chunkId: 'r_2_8', label: 'Monitor the position • Manage risk', icon: 'pin', anchorRect: edgeMid, isEdge: true, priority: 1.5 },
        { chunkId: 'r_2_9', label: 'Trade executed', icon: '#6', anchorRect: otherNode, isEdge: false, priority: 2 },
      ],
    });

    expect(placed.filter((p) => p.label.startsWith('Monitor'))).toHaveLength(1);
    expect(placed.find((p) => p.label.startsWith('Monitor')).icon).toBe('#7');
    expect(placed).toHaveLength(2);
  });
});
