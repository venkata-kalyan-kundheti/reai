import React from 'react';
import { useViewStore } from '../../store/useViewStore.js';

export const LEVEL_OPTIONS = [
  {
    value: 'beginner',
    label: 'Beginner',
    description: 'Plain-language intuition and everyday analogies',
  },
  {
    value: 'medium',
    label: 'Medium',
    description: 'Balanced technical depth and core mechanisms',
  },
  {
    value: 'experienced',
    label: 'Experienced',
    description: 'Rigorous depth, edge cases, and system trade-offs',
  },
];

export const GOAL_OPTIONS = [
  {
    value: 'exam',
    label: 'Exam',
    description: 'Key definitions, step-by-step flow, and common exam traps',
  },
  {
    value: 'presentation',
    label: 'Presentation',
    description: 'Executive summary and slide-ready takeaways',
  },
  {
    value: 'understanding',
    label: 'Understanding',
    description: 'First-principles breakdown and end-to-end trace',
  },
];

export function LevelGoalChips({ onRegenerate, isLoading = false, mode = 'panel' }) {
  const { level, setLevel, goal, setGoal } = useViewStore();
  const isSetup = mode === 'setup';
  const showHint = isSetup || mode === 'popover';

  const handleLevelChange = (newLevel) => {
    if (newLevel === level) return;
    if (!isSetup && isLoading) return;
    setLevel(newLevel);
    if (!isSetup) {
      onRegenerate?.({ level: newLevel, goal });
    }
  };

  const handleGoalChange = (newGoal) => {
    if (newGoal === goal) return;
    if (!isSetup && isLoading) return;
    setGoal(newGoal);
    if (!isSetup) {
      onRegenerate?.({ level, goal: newGoal });
    }
  };

  const selectedLevel = LEVEL_OPTIONS.find((opt) => opt.value === level) || LEVEL_OPTIONS[1];
  const selectedGoal = GOAL_OPTIONS.find((opt) => opt.value === goal) || GOAL_OPTIONS[2];

  return (
    <div className={`chat-controls-bar ${showHint ? 'chat-controls-bar-setup' : ''}`}>
      <div className="chat-chip-group" role="group" aria-label="Explanation level">
        <span className="chat-chip-label">Level</span>
        {LEVEL_OPTIONS.map((opt) => {
          const active = level === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              className={`chat-chip-btn ${active ? 'active' : ''}`}
              onClick={() => handleLevelChange(opt.value)}
              disabled={!isSetup && isLoading}
              aria-pressed={active}
              title={opt.description}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <div className="chat-chip-group" role="group" aria-label="Explanation goal">
        <span className="chat-chip-label">Goal</span>
        {GOAL_OPTIONS.map((opt) => {
          const active = goal === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              className={`chat-chip-btn ${active ? 'active' : ''}`}
              onClick={() => handleGoalChange(opt.value)}
              disabled={!isSetup && isLoading}
              aria-pressed={active}
              title={opt.description}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {showHint && (
        <div className="upload-prefs-hint">
          <span>
            <strong>{selectedLevel.label}:</strong> {selectedLevel.description}
          </span>
          <span className="upload-prefs-dot" aria-hidden="true">•</span>
          <span>
            <strong>{selectedGoal.label}:</strong> {selectedGoal.description}
          </span>
        </div>
      )}
    </div>
  );
}

