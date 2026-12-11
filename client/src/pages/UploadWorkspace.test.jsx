// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { UploadPage } from './UploadPage.jsx';
import * as documentsApi from '../api/documents.js';
import * as authApi from '../api/auth.js';

describe('UploadPage workspace library and optional account upgrade', () => {
  beforeEach(() => {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue({ user: null });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('lists recent documents and supports deleting a document', async () => {
    vi.spyOn(documentsApi, 'fetchDocuments').mockResolvedValue({
      documents: [
        {
          _id: 'docA',
          originalName: 'lecture-slides.pptx',
          kind: 'pdf',
          sourceFormat: 'pptx',
          sizeBytes: 204800,
          status: 'ready',
          pageCount: 14,
          regionCount: 3,
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    const delSpy = vi.spyOn(documentsApi, 'deleteDocument').mockResolvedValue({ ok: true });

    render(
      <MemoryRouter>
        <UploadPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('lecture-slides.pptx')).toBeTruthy();
    expect(screen.getByText('PPTX')).toBeTruthy();
    expect(screen.getByText('14 pages')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Delete lecture-slides\.pptx/i }));
    expect(delSpy).toHaveBeenCalledWith('docA');
    await vi.waitFor(() => {
      expect(screen.queryByText('lecture-slides.pptx')).toBeNull();
    });
  });

  it('opens sign-in / create account modal and upgrades guest session', async () => {
    vi.spyOn(documentsApi, 'fetchDocuments').mockResolvedValue({ documents: [] });
    const regSpy = vi.spyOn(authApi, 'registerAccount').mockResolvedValue({
      user: { id: 'u1', email: 'me@example.com', name: 'Me' },
    });

    render(
      <MemoryRouter>
        <UploadPage />
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: /Sign in \/ Save permanently/i }));
    fireEvent.click(screen.getByRole('button', { name: /Create a free account/i }));

    fireEvent.change(screen.getByPlaceholderText('Your name (optional)'), { target: { value: 'Me' } });
    fireEvent.change(screen.getByPlaceholderText('Email address'), { target: { value: 'me@example.com' } });
    fireEvent.change(screen.getByPlaceholderText(/Password/i), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Account & Save/i }));

    expect(regSpy).toHaveBeenCalledWith({ name: 'Me', email: 'me@example.com', password: 'secret123' });
    expect(await screen.findByText(/Saved as/i)).toBeTruthy();
  });
});
