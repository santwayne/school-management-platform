import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../api';
import { formatDateTime, ErrorBanner, PageTitle } from './opsUi';

const FILTERS = [
  { key: '', label: 'Everything' },
  { key: 'whatsapp.', label: 'Messages sent' },
  { key: 'exception.', label: 'Inbox actions' },
  { key: 'automation.', label: 'Manual runs' },
  { key: 'ops.', label: 'Reports & settings' },
];

const ACTION_TEXT = {
  'whatsapp.absence_alert_sent': 'Absence alert sent to parent',
  'whatsapp.absence_alert_failed': 'Absence alert failed',
  'whatsapp.delivery_failed': 'WhatsApp message not delivered',
  'exception.resolved': 'Inbox item resolved',
  'exception.dismissed': 'Inbox item dismissed',
  'exception.snoozed': 'Inbox item snoozed',
  'automation.run_now': 'Automation run by hand',
  'ops.digest_sent': 'Daily report sent',
  'ops.digest_failed': 'Daily report NOT sent',
  'ops.digest_skipped': 'Daily report skipped',
  'ops.digest_sent_manually': 'Daily report sent by hand',
  'ops.watchdog_digest': 'Daily report missing: retried',
  'ops.watchdog_plan': "Today's plan missing: retried",
  'ops.settings_updated': 'Daily report settings changed',
  'ops.midday_digest': 'Round-up sent on WhatsApp',
  'ops.whatsapp_command': 'WhatsApp reply from staff acted on',
  'ops.attendance_check': 'Attendance-marked check (10 AM)',
  'ai.daily_plan': "Today's plan built",
  'ai.daily_plan_skipped': "Today's plan skipped",
  'whatsapp.staff_sent': 'WhatsApp to staff',
  'whatsapp.staff_failed': 'WhatsApp to staff FAILED',
  'whatsapp.staff_reply': 'WhatsApp reply from staff',
  'whatsapp.staff_skipped': 'WhatsApp to staff skipped',
  'exception.expired': 'Old inbox items closed automatically',
};

const KIND_TEXT = { daily_report: 'Daily report', daily_plan: "Today's plan", ops_alert: 'Alert', ops_digest: 'Round-up', parent_alert: 'Parent message', reply: 'Reply' };

function describe(row) {
  if (ACTION_TEXT[row.action]) return ACTION_TEXT[row.action];
  if (row.action.startsWith('exception.action.')) return `Inbox one-click action: ${row.action.replace('exception.action.', '')}`;
  return row.action;
}

function detailText(row) {
  const d = row.detail || {};
  // Staff WhatsApp: who, what, and the delivery status from Meta.
  if (row.action.startsWith('whatsapp.staff_')) {
    const who = [d.role, d.to || d.from].filter(Boolean).join(' ');
    const status = d.status ? ` · ${d.status}${d.error ? `: ${d.error}` : ''}` : '';
    return `${KIND_TEXT[d.kind] ? `${KIND_TEXT[d.kind]}: ` : ''}${d.title || ''}${who ? ` (${who})` : ''}${status}`;
  }
  if (d.title) return d.title;
  if (d.note) return d.note;
  if (d.automation_key) return d.automation_key;
  if (d.error) return d.error;
  if (d.line) return d.line;
  return '';
}

export default function AuditLog() {
  const [filter, setFilter] = useState('');
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async (append = false, from = null) => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ limit: '100' });
      if (filter) q.set('action', filter);
      if (from) q.set('cursor', from);
      const d = await apiRequest(`/api/ops/audit?${q}`);
      setItems((prev) => (append ? [...prev, ...d.items] : d.items));
      setCursor(d.next_cursor);
      setError('');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(false);
  }, [filter]);

  return (
    <div className="space-y-5">
      <PageTitle title="Activity log" subtitle="What the system and your team did, and when. Use it when a parent says a message never came." />
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key || 'all'}
            onClick={() => setFilter(f.key)}
            className={`px-3 py-1.5 rounded-lg text-sm ${filter === f.key ? 'bg-ink text-cream' : 'bg-white border border-cream-deep text-ink-soft hover:text-ink'}`}
          >
            {f.label}
          </button>
        ))}
      </div>
      <ErrorBanner message={error} />
      <div className="bg-white rounded-2xl border border-cream-deep/70 overflow-x-auto">
        {items.length === 0 && !loading ? (
          <p className="px-5 py-8 text-sm text-ink-soft text-center">No activity yet.</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {items.map((r) => (
                <tr key={r.id} className="border-b border-cream-deep/40 last:border-0 align-top">
                  <td className="px-5 py-2.5 text-ink-soft whitespace-nowrap">{formatDateTime(r.created_at)}</td>
                  <td className="px-5 py-2.5 text-ink">{describe(r)}</td>
                  <td className="px-5 py-2.5 text-ink-soft">{r.actor_type === 'user' ? r.actor_name || 'Staff' : r.actor_type === 'ai' ? 'AI' : 'System'}</td>
                  <td className="px-5 py-2.5 text-ink-soft text-xs max-w-md">{detailText(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {cursor && (
        <button onClick={() => load(true, cursor)} disabled={loading} className="px-4 py-2 rounded-lg border border-cream-deep text-sm text-ink-soft hover:text-ink">
          {loading ? 'Loading…' : 'Load older'}
        </button>
      )}
    </div>
  );
}
