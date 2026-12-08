import React from 'react';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { getWalkthroughSteps } from '../../lib/segmentIndex.js';
import { useWalkthrough } from '../../hooks/useWalkthrough.js';
import { PlayIcon, PauseIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon } from '../common/Icons.jsx';

/** "Play workflow": steps through the diagram one highlighted part at a time. */
export function WalkthroughControls({ variant = 'bar' }) {
  const segments = useDocStore((s) => s.segments);
  const {
    walkthrough,
    startWalkthrough,
    pauseWalkthrough,
    resumeWalkthrough,
    stepWalkthrough,
    stopWalkthrough,
    setActiveAiTab,
  } = useViewStore();

  // Only register the walkthrough timer loop once (in the primary bar instance)
  useWalkthrough(variant !== 'trigger');

  const steps = getWalkthroughSteps(segments);
  const active = walkthrough.steps.length > 0;
  if (!steps.length && !active) return null;

  if (variant === 'trigger') {
    if (active) return null;
    return (
      <button
        type="button"
        className="btn btn-sm walk-trigger-btn"
        onClick={() => {
          setActiveAiTab('response');
          startWalkthrough(steps.map((s) => s.segmentId));
        }}
        title={`Play step-by-step diagram walkthrough (${steps.length} steps)`}
      >
        <PlayIcon size={11} />
        <span>Tour · {steps.length}</span>
      </button>
    );
  }

  if (!active) return null;

  return (
    <div className="walk-bar walk-bar-active">
      <span className="walk-title">
        Step {walkthrough.index + 1} of {walkthrough.steps.length}
      </span>
      <div style={{ display: 'flex', gap: '5px' }}>
        <button className="btn btn-sm" onClick={() => stepWalkthrough(-1)} disabled={walkthrough.index === 0} title="Previous step" aria-label="Previous step">
          <ChevronLeftIcon size={13} />
        </button>
        <button className="btn btn-sm" onClick={walkthrough.playing ? pauseWalkthrough : resumeWalkthrough}>
          {walkthrough.playing ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
          <span>{walkthrough.playing ? 'Pause' : 'Play'}</span>
        </button>
        <button className="btn btn-sm" onClick={() => stepWalkthrough(1)} disabled={walkthrough.index >= walkthrough.steps.length - 1} title="Next step" aria-label="Next step">
          <ChevronRightIcon size={13} />
        </button>
        <button className="btn btn-sm" onClick={stopWalkthrough}>
          <CloseIcon size={12} />
          <span>Stop</span>
        </button>
      </div>
    </div>
  );
}
