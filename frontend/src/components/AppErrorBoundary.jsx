import React from 'react';

// Without this, any error while drawing a page left a blank white screen
// (in the Android app too) with no way out except killing the app.
//
// The most common cause is a deploy: a phone that still has the old page
// open asks for a code file the new build no longer has ("Failed to fetch
// dynamically imported module"). That case reloads once, automatically,
// which picks up the new build.
const CHUNK_ERROR = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Loading chunk \d+ failed/i;
const RELOAD_KEY = 'waynur_chunk_reload_at';

export function isChunkLoadError(err) {
  return CHUNK_ERROR.test(String(err?.message || err || ''));
}

function reloadOnceForNewBuild() {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < 30000) return false; // already tried: don't loop
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // storage blocked: still try one reload
  }
  window.location.reload();
  return true;
}

export default class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('[Waynur] page crashed:', error, info?.componentStack);
    if (isChunkLoadError(error)) reloadOnceForNewBuild();
  }

  render() {
    if (!this.state.error) return this.props.children;
    const chunk = isChunkLoadError(this.state.error);
    return (
      <div className="min-h-screen bg-cream flex items-center justify-center p-6 text-center">
        <div className="max-w-sm space-y-4">
          <h1 className="font-display text-2xl text-ink">{chunk ? 'Waynur was updated' : 'Something went wrong'}</h1>
          <p className="text-sm text-ink-soft">
            {chunk ? 'A new version is available. Reload to continue.' : 'This page hit a problem. Reload to try again. If it keeps happening, tell the school office.'}
          </p>
          <div className="flex gap-2 justify-center">
            <button onClick={() => window.location.reload()} className="px-4 py-2 rounded-lg bg-terracotta text-white text-sm font-medium hover:bg-terracotta-deep">
              Reload
            </button>
            <button onClick={() => { this.setState({ error: null }); window.history.back(); }} className="px-4 py-2 rounded-lg border border-cream-deep text-sm text-ink">
              Go back
            </button>
          </div>
        </div>
      </div>
    );
  }
}
