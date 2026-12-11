import React from 'react';

export function ErrorBanner({ message, onDismiss, style }) {
  if (!message) return null;

  return (
    <div
      style={{
        background: 'rgba(239, 68, 68, 0.12)',
        border: '1px solid rgba(248, 113, 113, 0.45)',
        color: '#fecaca',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.3)',
        padding: '10px 14px',
        borderRadius: 'var(--radius-sm)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        fontSize: '0.84rem',
        margin: '10px 12px 0',
        ...style,
      }}
    >
      <span>{message}</span>
      {onDismiss && (
        <button
          onClick={onDismiss}
          style={{
            background: 'transparent',
            border: 'none',
            color: '#fecaca',
            cursor: 'pointer',
            fontWeight: 700,
            fontSize: '1rem',
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

