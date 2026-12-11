import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { uploadDocument, fetchDocument, fetchDocuments, deleteDocument } from '../api/documents.js';
import { fetchMe, registerAccount, loginAccount, logoutAccount } from '../api/auth.js';
import { Spinner } from '../components/common/Spinner.jsx';
import { ErrorBanner } from '../components/common/ErrorBanner.jsx';
import {
  FileTextIcon,
  ImageIcon,
  TrashIcon,
  UserIcon,
  CloseIcon,
  LayoutSplitIcon,
} from '../components/common/Icons.jsx';
import { LevelGoalChips, LEVEL_OPTIONS, GOAL_OPTIONS } from '../components/ai/LevelGoalChips.jsx';
import { useViewStore } from '../store/useViewStore.js';

function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimeAgo(dateStr) {
  if (!dateStr) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(dateStr).getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function formatBadge(doc) {
  const fmt = (doc.sourceFormat || (doc.kind === 'image' ? 'image' : 'pdf')).toUpperCase();
  return fmt;
}

export function UploadPage() {
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState(null);
  const [recentDocs, setRecentDocs] = useState([]);
  const [loadingLibrary, setLoadingLibrary] = useState(false);
  const [user, setUser] = useState(null);
  const [authModalMode, setAuthModalMode] = useState(null); // null | 'login' | 'register'
  const [authForm, setAuthForm] = useState({ name: '', email: '', password: '' });
  const [authError, setAuthError] = useState(null);
  const [authBusy, setAuthBusy] = useState(false);

  const fileInputRef = useRef(null);
  const mountedRef = useRef(true);
  const navigate = useNavigate();
  const { level, goal } = useViewStore();

  const loadWorkspace = useCallback(async () => {
    setLoadingLibrary(true);
    try {
      const [docsRes, meRes] = await Promise.all([
        fetchDocuments().catch(() => null),
        fetchMe().catch(() => null),
      ]);
      if (!mountedRef.current) return;
      if (docsRes?.documents) setRecentDocs(docsRes.documents);
      if (meRes && 'user' in meRes) setUser(meRes.user);
    } finally {
      if (mountedRef.current) setLoadingLibrary(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    loadWorkspace();
    return () => {
      mountedRef.current = false;
    };
  }, [loadWorkspace]);

  const levelLabel = LEVEL_OPTIONS.find((o) => o.value === level)?.label || 'Medium';
  const goalLabel = GOAL_OPTIONS.find((o) => o.value === goal)?.label || 'Understanding';

  const pollDocumentReady = async (docId) => {
    setStatusMessage('Parsing pages and analyzing text layers...');
    while (mountedRef.current) {
      try {
        const { document: doc } = await fetchDocument(docId);
        if (!mountedRef.current) return;
        if (doc.status === 'ready') {
          navigate(`/doc/${doc._id}`);
          return;
        }
        if (doc.status === 'failed') {
          setError(doc.errorMessage || 'Failed to process document');
          setIsUploading(false);
          loadWorkspace();
          return;
        }
        if (doc.status === 'parsing' && doc.visionStatus === 'running') {
          const total = doc.visionProgress?.total || 0;
          const done = doc.visionProgress?.done || 0;
          setStatusMessage(
            total > 0
              ? `Analyzing images and diagrams (${done}/${total})...`
              : 'Analyzing images and diagrams...'
          );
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
    const looksValid =
      file.type === 'application/pdf' ||
      file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      file.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
      file.type === 'application/msword' ||
      file.type === 'application/vnd.ms-powerpoint' ||
      /^image\/(png|jpe?g|webp|gif)$/.test(file.type) ||
      /\.(pdf|docx?|pptx?|png|jpe?g|webp|gif)$/.test(name);
    if (!looksValid) {
      setError('Please select a PDF, Office file (PPTX, DOCX), or an image (PNG, JPG, WebP, GIF).');
      return;
    }

    setError(null);
    setIsUploading(true);
    setStatusMessage(/\.(pptx?|docx?)$/.test(name) ? 'Converting Office file and uploading...' : 'Uploading document...');

    try {
      const res = await uploadDocument(file);
      if (!mountedRef.current) return;
      const doc = res.document;
      if (res.reused && doc.status === 'ready') {
        navigate(`/doc/${doc._id}`);
      } else {
        await pollDocumentReady(doc._id);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err.message || 'Failed to upload document');
      setIsUploading(false);
    }
  };

  const handleDeleteDoc = async (e, docId) => {
    e.stopPropagation();
    try {
      await deleteDocument(docId);
      setRecentDocs((prev) => prev.filter((d) => d._id !== docId));
    } catch (err) {
      setError(err.message || 'Failed to delete document');
    }
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const fn = authModalMode === 'register' ? registerAccount : loginAccount;
      const res = await fn(authForm);
      setUser(res.user);
      setAuthModalMode(null);
      setAuthForm({ name: '', email: '', password: '' });
      await loadWorkspace();
    } catch (err) {
      setAuthError(err.message || 'Authentication failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logoutAccount();
      setUser(null);
      await loadWorkspace();
    } catch (err) {
      setError(err.message || 'Could not sign out');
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
    <div className="upload-page-shell">
      <header className="upload-navbar">
        <div className="upload-brand">
          <div className="upload-brand-mark" aria-hidden="true">
            <LayoutSplitIcon size={16} />
          </div>
          <span className="upload-brand-name">ReAI</span>
          <span className="upload-brand-tag">Document Workbench</span>
        </div>

        <div className="upload-session-pill">
          <span className="upload-session-dot" aria-hidden="true" />
          <UserIcon size={13} />
          {user ? (
            <>
              <span>Saved as <strong>{user.name || user.email}</strong></span>
              <button type="button" className="btn btn-sm" onClick={handleLogout}>
                Sign out
              </button>
            </>
          ) : (
            <>
              <span>Guest session (7-day history)</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setAuthError(null);
                  setAuthModalMode('login');
                }}
              >
                Sign in / Save permanently
              </button>
            </>
          )}
        </div>
      </header>

      <main className="upload-container">
        <div className="upload-workbench">
          <section className="upload-intro" aria-label="Workspace overview">
            <div className="upload-intro-copy">
              <div className="upload-eyebrow">Split-Screen Reading Studio</div>
              <h1 className="upload-headline">
                Understand complex documents without losing the source.
              </h1>
              <p className="upload-subheadline">
                Side-by-side AI explanations linked directly to the exact line, table, equation, or diagram region in your file.
              </p>
            </div>

            <div className="upload-format-strip" aria-label="Supported formats">
              <span className="upload-format-chip">.pdf</span>
              <span className="upload-format-chip">.pptx</span>
              <span className="upload-format-chip">.docx</span>
              <span className="upload-format-chip">.png / .jpg</span>
              <span className="upload-format-chip">max 25 MB</span>
            </div>
          </section>

          <ErrorBanner message={error} onDismiss={() => setError(null)} style={{ margin: 0 }} />

          <div className="upload-grid">
            <div className="upload-primary-col">
              <div
                className={`dropzone ${isDragging ? 'active' : ''}`}
                role="button"
                tabIndex={isUploading ? -1 : 0}
                aria-disabled={isUploading}
                aria-label="Upload a PDF, Office file, or image"
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClick={() => !isUploading && fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (!isUploading && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
              >
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    handleFile(file);
                  }}
                  accept="application/pdf,.docx,.pptx,.doc,.ppt,image/png,image/jpeg,image/webp,image/gif"
                  style={{ display: 'none' }}
                />

                {isUploading ? (
                  <div className="dropzone-inner">
                    <Spinner size={34} />
                    <div style={{ fontWeight: 600, color: 'var(--accent-hover)' }}>{statusMessage}</div>
                    <div style={{ fontSize: '0.83rem', color: 'var(--text-secondary)' }}>
                      Preparing {levelLabel} · {goalLabel} explanation…
                    </div>
                  </div>
                ) : (
                  <div className="dropzone-inner">
                    <div className="dropzone-icon-box">
                      <FileTextIcon size={25} strokeWidth={1.75} />
                    </div>
                    <div className="dropzone-title">
                      Drop a PDF, slides, doc, or image here, or <span className="dropzone-browse">browse</span>
                    </div>
                    <div className="dropzone-meta">
                      PDFs, presentations, documents, and images up to 25 MB • {user ? 'Synced to your account' : 'Private guest workspace'}
                    </div>
                    <div className="dropzone-cta-row">
                      <span className="btn btn-sm btn-primary">Choose file</span>
                    </div>
                  </div>
                )}
              </div>

              <section className="upload-prefs-card" aria-label="Explanation style preferences">
                <div className="upload-prefs-header">
                  <div className="upload-prefs-title-group">
                    <span className="upload-prefs-title">Explanation Style</span>
                    <span className="upload-prefs-subtitle">
                      {isUploading
                        ? 'You can still adjust this while uploading — generation starts with your selection.'
                        : 'Choose how ReAI explains your file before you upload (changeable anytime later).'}
                    </span>
                  </div>
                  <span className="upload-prefs-badge">
                    {levelLabel} · {goalLabel}
                  </span>
                </div>
                <LevelGoalChips mode="setup" />
              </section>
            </div>

            <div className="upload-secondary-col">
              {recentDocs.length > 0 || loadingLibrary ? (
                <section className="workspace-library-card" aria-label="Recent documents">
                  <div className="workspace-library-head">
                    <div>
                      <h2 className="workspace-library-title">Recent Documents</h2>
                      <span className="workspace-library-sub">
                        Pick up where you left off with synced explanations &amp; Q&amp;A history
                      </span>
                    </div>
                    <span className="workspace-library-count">{recentDocs.length}</span>
                  </div>

                  {loadingLibrary && recentDocs.length === 0 ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '14px 0', color: 'var(--text-secondary)', fontSize: '0.84rem' }}>
                      <Spinner size={15} />
                      <span>Loading workspace…</span>
                    </div>
                  ) : (
                    <div className="workspace-library-list">
                      {recentDocs.map((doc) => {
                        const ready = doc.status === 'ready';
                        const failed = doc.status === 'failed';
                        return (
                          <div
                            key={doc._id}
                            className={`workspace-doc-row ${ready ? 'clickable' : ''}`}
                            role={ready ? 'button' : undefined}
                            tabIndex={ready ? 0 : undefined}
                            onClick={() => ready && navigate(`/doc/${doc._id}`)}
                            onKeyDown={(e) => {
                              if (ready && (e.key === 'Enter' || e.key === ' ')) {
                                e.preventDefault();
                                navigate(`/doc/${doc._id}`);
                              }
                            }}
                          >
                            <div className="workspace-doc-icon">
                              {doc.kind === 'image' ? <ImageIcon size={16} /> : <FileTextIcon size={16} />}
                            </div>
                            <div className="workspace-doc-main">
                              <div className="workspace-doc-name">{doc.originalName}</div>
                              <div className="workspace-doc-meta">
                                <span className="workspace-doc-fmt">{formatBadge(doc)}</span>
                                {doc.pageCount > 0 && <span>{doc.pageCount} {doc.pageCount === 1 ? 'page' : 'pages'}</span>}
                                <span>{formatBytes(doc.sizeBytes)}</span>
                                {doc.regionCount > 0 && <span>{doc.regionCount} diagram parts</span>}
                                {doc.latestGeneration && (
                                  <span>{doc.latestGeneration.level} · {doc.latestGeneration.goal}</span>
                                )}
                                <span>{formatTimeAgo(doc.updatedAt || doc.createdAt)}</span>
                              </div>
                            </div>
                            <div className="workspace-doc-actions">
                              {!ready && (
                                <span className={`workspace-doc-status ${failed ? 'failed' : 'pending'}`}>
                                  {failed ? 'Failed' : 'Processing'}
                                </span>
                              )}
                              {ready && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigate(`/doc/${doc._id}`);
                                  }}
                                >
                                  Open
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-sm btn-nav-icon"
                                onClick={(e) => handleDeleteDoc(e, doc._id)}
                                title="Delete document"
                                aria-label={`Delete ${doc.originalName}`}
                              >
                                <TrashIcon size={13} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              ) : (
                <section className="workspace-library-card" aria-label="How ReAI works">
                  <div className="workspace-library-head">
                    <div>
                      <h2 className="workspace-library-title">How the Reader Works</h2>
                      <span className="workspace-library-sub">
                        Your uploaded files and Q&amp;A threads will appear here automatically
                      </span>
                    </div>
                  </div>

                  <div className="workspace-guide-list">
                    <div className="workspace-guide-item">
                      <span className="workspace-guide-num">01</span>
                      <div>
                        <div className="workspace-guide-title">Bidirectional Citation Linking</div>
                        <div className="workspace-guide-desc">
                          Click any explanation point or citation pill to jump straight to the exact paragraph or slide region.
                        </div>
                      </div>
                    </div>
                    <div className="workspace-guide-item">
                      <span className="workspace-guide-num">02</span>
                      <div>
                        <div className="workspace-guide-title">Diagrams, Equations &amp; Guided Tours</div>
                        <div className="workspace-guide-desc">
                          Architecture blocks, connecting arrows, tables, and KaTeX formulas stay cleanly indexed and walkable.
                        </div>
                      </div>
                    </div>
                    <div className="workspace-guide-item">
                      <span className="workspace-guide-num">03</span>
                      <div>
                        <div className="workspace-guide-title">Box Select &amp; Targeted Follow-ups</div>
                        <div className="workspace-guide-desc">
                          Highlight text or draw a box over any figure to ask focused questions without cluttering the main summary.
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="workspace-legend-strip" aria-label="Highlight color key">
                    <span>
                      <span className="workspace-legend-dot" style={{ background: 'var(--highlight-active-border)' }} />
                      Active source
                    </span>
                    <span>
                      <span className="workspace-legend-dot" style={{ background: 'var(--highlight-hover-border)' }} />
                      Hover / region
                    </span>
                    <span>
                      <span className="workspace-legend-dot" style={{ background: 'var(--highlight-pinned-border)' }} />
                      Pinned
                    </span>
                    <span>
                      <span className="workspace-legend-dot" style={{ background: 'var(--highlight-low-border)' }} />
                      Verify check
                    </span>
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      </main>

      {authModalMode && (
        <div className="auth-modal-backdrop" onClick={() => setAuthModalMode(null)}>
          <div
            className="auth-modal-card"
            role="dialog"
            aria-modal="true"
            aria-label={authModalMode === 'register' ? 'Create Workspace Account' : 'Sign In to Workspace'}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="lg-popover-head">
              <span>{authModalMode === 'register' ? 'Create Account (keeps guest uploads)' : 'Sign In to Save Workspace'}</span>
              <button type="button" className="lg-popover-close" onClick={() => setAuthModalMode(null)} aria-label="Close">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Upgrading keeps all files from your current guest session and extends retention to 1 year.
            </p>
            {authError && <div className="gen-status gen-status-error">{authError}</div>}
            <form onSubmit={handleAuthSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {authModalMode === 'register' && (
                <input
                  type="text"
                  className="auth-input"
                  placeholder="Your name (optional)"
                  value={authForm.name}
                  onChange={(e) => setAuthForm((f) => ({ ...f, name: e.target.value }))}
                />
              )}
              <input
                type="email"
                required
                className="auth-input"
                placeholder="Email address"
                value={authForm.email}
                onChange={(e) => setAuthForm((f) => ({ ...f, email: e.target.value }))}
              />
              <input
                type="password"
                required
                minLength={6}
                className="auth-input"
                placeholder="Password (min 6 chars)"
                value={authForm.password}
                onChange={(e) => setAuthForm((f) => ({ ...f, password: e.target.value }))}
              />
              <button type="submit" className="btn btn-primary" disabled={authBusy}>
                {authBusy ? 'Please wait…' : authModalMode === 'register' ? 'Create Account & Save' : 'Sign In'}
              </button>
            </form>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', textAlign: 'center' }}>
              {authModalMode === 'login' ? (
                <>
                  New here?{' '}
                  <button
                    type="button"
                    className="auth-switch-link"
                    onClick={() => {
                      setAuthError(null);
                      setAuthModalMode('register');
                    }}
                  >
                    Create a free account
                  </button>
                </>
              ) : (
                <>
                  Already have an account?{' '}
                  <button
                    type="button"
                    className="auth-switch-link"
                    onClick={() => {
                      setAuthError(null);
                      setAuthModalMode('login');
                    }}
                  >
                    Sign in
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
