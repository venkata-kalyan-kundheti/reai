import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useViewStore } from '../../store/useViewStore.js';
import { pxToNorm, normToPx } from '../../lib/geometry.js';

export function BoxSelectLayer({ pageNumber, pageWidth, pageHeight, onBoxDrawn }) {
  const { isDrawingBox, selectionBox } = useViewStore();
  const [dragStart, setDragStart] = useState(null);
  const [currentDrag, setCurrentDrag] = useState(null);
  const containerRef = useRef(null);
  const dragRef = useRef({ start: null, current: null });

  const finishDrag = useCallback(() => {
    const { start, current } = dragRef.current;
    dragRef.current = { start: null, current: null };
    setDragStart(null);
    setCurrentDrag(null);

    if (!start || !current) return;

    const rect = containerRef.current?.getBoundingClientRect();
    const w = rect?.width || pageWidth;
    const h = rect?.height || pageHeight;
    const minX = Math.min(start.x, current.x);
    const minY = Math.min(start.y, current.y);
    const width = Math.abs(current.x - start.x);
    const height = Math.abs(current.y - start.y);

    if (width >= 6 && height >= 6 && w > 0 && h > 0) {
      const norm = pxToNorm({ left: minX, top: minY, width, height }, w, h);
      onBoxDrawn?.({ page: pageNumber, rect: norm });
    }
  }, [onBoxDrawn, pageHeight, pageNumber, pageWidth]);

  useEffect(() => {
    if (!dragStart) return undefined;

    const onWindowMove = (e) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const curX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const curY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      const next = { x: curX, y: curY };
      dragRef.current.current = next;
      setCurrentDrag(next);
    };

    const onWindowUp = (e) => {
      e.stopPropagation();
      finishDrag();
    };

    window.addEventListener('mousemove', onWindowMove);
    window.addEventListener('mouseup', onWindowUp);
    return () => {
      window.removeEventListener('mousemove', onWindowMove);
      window.removeEventListener('mouseup', onWindowUp);
    };
  }, [dragStart, finishDrag]);

  const hasSavedBox = selectionBox && selectionBox.page === pageNumber && selectionBox.rect;
  if (!isDrawingBox && !hasSavedBox) return null;

  const handleMouseDown = (e) => {
    if (!isDrawingBox || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    const rect = containerRef.current.getBoundingClientRect();
    const startX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const startY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const pt = { x: startX, y: startY };
    dragRef.current = { start: pt, current: pt };
    setDragStart(pt);
    setCurrentDrag(pt);
  };

  const currentBox =
    dragStart && currentDrag
      ? {
          left: Math.min(dragStart.x, currentDrag.x),
          top: Math.min(dragStart.y, currentDrag.y),
          width: Math.abs(currentDrag.x - dragStart.x),
          height: Math.abs(currentDrag.y - dragStart.y),
        }
      : hasSavedBox
      ? normToPx(selectionBox.rect, pageWidth, pageHeight)
      : null;

  return (
    <div
      ref={containerRef}
      className="box-select-layer"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        cursor: isDrawingBox ? 'crosshair' : 'default',
        pointerEvents: isDrawingBox ? 'auto' : 'none',
        zIndex: 20,
      }}
      onMouseDown={handleMouseDown}
      onClick={(e) => {
        if (isDrawingBox) e.stopPropagation();
      }}
    >
      {currentBox && (
        <div
          className="box-select-rect"
          style={{
            position: 'absolute',
            left: `${currentBox.left}px`,
            top: `${currentBox.top}px`,
            width: `${currentBox.width}px`,
            height: `${currentBox.height}px`,
            border: '2px dashed var(--highlight-hover-border)',
            backgroundColor: 'rgba(56, 189, 248, 0.16)',
            boxShadow: '0 0 16px rgba(56, 189, 248, 0.22), inset 0 0 12px rgba(56, 189, 248, 0.12)',
            pointerEvents: 'none',
          }}
        />
      )}
    </div>
  );
}

