import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { UploadPage } from './pages/UploadPage.jsx';
import { Spinner } from './components/common/Spinner.jsx';

const DocumentPage = lazy(() =>
  import('./pages/DocumentPage.jsx').then((m) => ({ default: m.DocumentPage }))
);

export default function App() {
  return (
    <Suspense
      fallback={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
          <Spinner size={32} />
        </div>
      }
    >
      <Routes>
        <Route path="/" element={<UploadPage />} />
        <Route path="/doc/:id" element={<DocumentPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

