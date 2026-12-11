import React, { useState, useEffect, useRef } from 'react';
import { Spinner } from '../common/Spinner.jsx';
import { CloseIcon, ArrowUpIcon } from '../common/Icons.jsx';

export function AskBar({
  onAsk,
  context,
  onClearContext,
  isLoading,
  disabled = false,
  placeholder = 'Message ReAI about this document…',
}) {
  const [question, setQuestion] = useState('');
  const inputRef = useRef(null);
  const lastAutoHintRef = useRef('');

  useEffect(() => {
    if (!context) {
      lastAutoHintRef.current = '';
      return;
    }
    if (context.questionHint) {
      setQuestion((prev) => {
        if (!prev.trim() || prev === lastAutoHintRef.current) {
          lastAutoHintRef.current = context.questionHint;
          return context.questionHint;
        }
        return prev;
      });
    }
    inputRef.current?.focus();
    if (context.questionHint) {
      requestAnimationFrame(() => {
        if (inputRef.current && inputRef.current.value === context.questionHint) {
          inputRef.current.select();
        }
      });
    }
  }, [context]);

  const isDisabled = disabled || isLoading;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!question.trim() || isDisabled) return;
    lastAutoHintRef.current = '';
    onAsk(question.trim(), context);
    setQuestion('');
  };

  return (
    <div className="chat-composer-wrap">
      <div className="chat-composer-inner">
        {context && (
          <div className="chat-target-pill">
            <span>
              Targeting:{' '}
              {context.selectionText
                ? `"${context.selectionText.slice(0, 50)}…"`
                : context.selectionRect?.page
                ? `Selected box (page ${context.selectionRect.page})`
                : 'Selected box region'}
            </span>
            <button
              type="button"
              onClick={onClearContext}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
              }}
              aria-label="Clear selection"
            >
              <CloseIcon size={13} />
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="chat-composer-pill">
          <input
            ref={inputRef}
            type="text"
            className="chat-composer-input"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={placeholder}
            disabled={isDisabled}
          />
          <button
            type="submit"
            className="chat-send-btn"
            disabled={!question.trim() || isDisabled}
            aria-label="Send question"
            title="Ask"
          >
            {isLoading ? <Spinner size={16} color="var(--cta-text)" /> : <ArrowUpIcon size={15} />}
          </button>
        </form>
      </div>
    </div>
  );
}

