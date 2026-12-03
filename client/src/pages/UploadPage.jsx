import React, { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { uploadDocument, fetchDocument } from '../api/documents.js';
import { Spinner } from '../components/common/Spinner.jsx';
import { ErrorBanner } from '../components/common/ErrorBanner.jsx';
import { LevelGoalChips, LEVEL_OPTIONS, GOAL_OPTIONS } from '../components/ai/LevelGoalChips.jsx';
import { useViewStore } from '../store/useViewStore.js';

export function UploadPage() {
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState(null);
  const fileInputRef = useRef(null);
  const navigate = useNavigate();
  const { level, goal } = useViewStore();

  const levelLabel = LEVEL_OPTIONS.find((o) => o.value === level)?.label || 'Medium';
  const goalLabel = GOAL_OPTIONS.find((o) => o.value === goal)?.label || 'Understanding';

  const pollDocumentReady = async (docId) => {
    setStatusMessage('Parsing pages and analyzing text layers...');
    // Poll indefinitely until the document is ready or fails
    while (true) {
      try {
        const { document: doc } = await fetchDocument(docId);
        if (doc.status === 'ready') {
          navigate(`/doc/${doc._id}`);
          return;
        }
        if (doc.status === 'failed') {
          setError(doc.errorMessage || 'Failed to process document');
          setIsUploading(false);
          return;
        }
      } catch (err) {
        console.warn('Poll error:', err);
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  };

  const handleFile = async (file) => {
    if (!file) return;
    const name = file.name.toLowerCase();
    if (/\.(heic|heif)$/.test(name)) {
      setError('HEIC photos are not supported. Export it as JPG or PNG first.');
      return;
    }
    if (/\.svg$/.test(name)) {
      setError('SVG files are not supported. Export it as PNG or PDF first.');
      return;
    }
    const looksValid = file.type === 'application/pdf' || /^image\/(png|jpe?g|webp|gif)$/.test(file.type) || /\.(pdf|png|jpe?g|webp|gif)$/.test(name);
    if (!looksValid) {
      setError('Please select a PDF or an image (PNG, JPG, WebP, GIF).');
      return;
    }

    setError(null);
    setIsUploading(true);
    setStatusMessage('Uploading document...');

    try {
      const res = await uploadDocument(file);
      const doc = res.document;
      if (res.reused && doc.status === 'ready') {
        navigate(`/doc/${doc._id}`);
      } else {
        await pollDocumentReady(doc._id);
      }
    } catch (err) {
      setError(err.message || 'Failed to upload document');
      setIsUploading(false);
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  };

  return (
    <div className="upload-container">
      <div className="upload-stage">
        <div className="upload-hero">
          <h1 style={{ fontSize: '2.5rem', fontWeight: 800, letterSpacing: '-0.03em', marginBottom: '8px' }}>
            Re<span style={{ color: 'var(--accent-primary)' }}>AI</span>
          </h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: '1.05rem', maxWidth: '520px', margin: '0 auto' }}>
            Split-screen AI document explainer. Every AI explanation is linked directly to the exact source in your PDF or image.
          </p>
        </div>

        <ErrorBanner message={error} onDismiss={() => setError(null)} />

        <section className="upload-prefs-card" aria-label="Explanation style preferences">
          <div className="upload-prefs-header">
            <div className="upload-prefs-title-group">
              <span className="upload-prefs-title">Explanation Style</span>
              <span className="upload-prefs-subtitle">
                {isUploading
                  ? 'You can still adjust this while uploading — generation starts with your selection.'
                  : 'Choose how ReAI explains your PDF or image before you upload (changeable anytime later).'}
              </span>
            </div>
            <span className="upload-prefs-badge">
              {levelLabel} · {goalLabel}
            </span>
          </div>
          <LevelGoalChips mode="setup" />
        </section>

        <div
          className={`dropzone ${isDragging ? 'active' : ''}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => !isUploading && fileInputRef.current?.click()}
        >
          <input
            type="file"
            ref={fileInputRef}
            onChange={(e) => handleFile(e.target.files?.[0])}
            accept="application/pdf,image/png,image/jpeg,image/webp,image/gif"
            style={{ display: 'none' }}
          />

          {isUploading ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px' }}>
              <Spinner size={36} />
              <div style={{ fontWeight: 600, color: 'var(--accent-primary)' }}>{statusMessage}</div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Preparing {levelLabel} · {goalLabel} explanation…
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
              <div style={{ fontSize: '2.5rem' }}>📄</div>
              <div style={{ fontSize: '1.1rem', fontWeight: 600 }}>
                Drop a PDF or an image here, or <span style={{ color: 'var(--accent-primary)' }}>browse</span>
              </div>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                PDFs and images (PNG, JPG, WebP, GIF) up to 25 MB • Fully private guest session
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

