import React, { useCallback, useEffect, useState } from 'react';
import { Brain } from 'lucide-react';
import { apiRequest } from '../../api';
import { timeAgo } from './opsUi';

// What the AI operator learned from the operator's inbox choices, with the
// switch to undo any of it. Hidden until it has learned something.
const MODE_TEXT = {
  quiet: (p) => `Closes by itself${p.mode_until ? ` until ${new Date(p.mode_until).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}`,
  auto: () => 'Done automatically',
};

export default function AiOperatorLearned() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await apiRequest('/api/ops/ai-operator'));
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const showAgain = async (id) => {
    setBusy(id);
    try {
      await apiRequest(`/api/ops/ai-operator/patterns/${id}/watch`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const decided = (data?.learned || []).filter((p) => p.mode !== 'watch');
  const journal = data?.journal || [];
  if (!decided.length && !journal.length) return null;

  return (
    <section className="space-y-3">
      <h2 className="font-display text-lg text-ink flex items-center gap-2">
        <Brain className="w-4 h-4 text-terracotta" /> What the AI operator learned
      </h2>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {decided.length > 0 && (
        <ul className="bg-white rounded-2xl border border-cream-deep/70 divide-y divide-cream-deep/50 text-sm">
          {decided.map((p) => (
            <li key={p.id} className="flex items-start gap-3 px-5 py-3">
              <div className="flex-1 min-w-0">
                <div className="text-ink">{p.sample_title}</div>
                <div className="text-xs text-ink-soft mt-0.5">{(MODE_TEXT[p.mode] || (() => p.mode))(p)}, since you approved it {timeAgo(p.decided_at)}</div>
              </div>
              <button onClick={() => showAgain(p.id)} disabled={busy === p.id} className="text-terracotta-deep hover:underline disabled:opacity-50 shrink-0">
                {busy === p.id ? 'Saving…' : 'Send these to me again'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {journal.length > 0 && (
        <ul className="text-xs text-ink-soft space-y-1 px-1">
          {journal.slice(0, 6).map((j, i) => (
            <li key={i}>
              {timeAgo(j.created_at)}: {j.detail}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
