import React from 'react';
import ReactDOM from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import App from './App.jsx';
import './index.css';
import { setupNative } from './native';
import AppErrorBoundary, { isChunkLoadError } from './components/AppErrorBoundary.jsx';

setupNative();

// Vite reports a missing code file after a deploy here, before React sees it.
window.addEventListener('vite:preloadError', (event) => {
  if (isChunkLoadError(event?.payload)) {
    event.preventDefault();
    try {
      const last = Number(sessionStorage.getItem('waynur_chunk_reload_at') || 0);
      if (Date.now() - last < 30000) return;
      sessionStorage.setItem('waynur_chunk_reload_at', String(Date.now()));
    } catch {
      // ignore
    }
    window.location.reload();
  }
});

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <HelmetProvider>
        <App />
      </HelmetProvider>
    </AppErrorBoundary>
  </React.StrictMode>
);
