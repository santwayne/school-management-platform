import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../api';
import { ErrorBanner, PageTitle } from './opsUi';

export default function OpsSettings() {
  const [form, setForm] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checks, setChecks] = useState(null);

  useEffect(() => {
    apiRequest('/api/ops/settings')
      .then((s) => {
        setChecks(s.number_checks || null);
        setForm({ ...s, operator_digest_phone: s.operator_digest_phone || '', principal_digest_phone: s.principal_digest_phone || '' });
      })
      .catch((e) => setError(e.message));
    apiRequest('/api/ops/digest/preview').then(setPreview).catch(() => {});
  }, []);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    try {
      const { number_checks, ...body } = form;
      const r = await apiRequest('/api/ops/settings', { method: 'PUT', body });
      setChecks(r.number_checks || null);
      setSaved(true);
      setError('');
      apiRequest('/api/ops/digest/preview').then(setPreview).catch(() => {});
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (!form) return error ? <ErrorBanner message={error} /> : <div className="text-sm text-ink-soft">Loading…</div>;
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  return (
    <div className="space-y-6 max-w-2xl">
      <PageTitle title="Daily report" subtitle="Every morning at 8 AM, a one-line summary of yesterday goes on WhatsApp to the numbers below. It also appears in the dashboard notifications." />
      <ErrorBanner message={error} />

      <form onSubmit={save} className="bg-white rounded-2xl border border-cream-deep/70 p-5 space-y-4">
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={form.digest_enabled} onChange={set('digest_enabled')} className="w-4 h-4 accent-terracotta" />
          Send the daily report
        </label>
        <div className="grid sm:grid-cols-2 gap-4">
          <label className="block text-sm">
            <span className="text-ink-soft">Operator's WhatsApp number</span>
            <input value={form.operator_digest_phone} onChange={set('operator_digest_phone')} placeholder="98765 43210" inputMode="tel" className="mt-1 w-full px-3 py-2 rounded-lg border border-cream-deep" />
            <NumberCheck check={checks?.operator} onUse={(p) => setForm({ ...form, operator_digest_phone: p })} />
          </label>
          <label className="block text-sm">
            <span className="text-ink-soft">Principal's WhatsApp number</span>
            <input value={form.principal_digest_phone} onChange={set('principal_digest_phone')} placeholder="98765 43210" inputMode="tel" className="mt-1 w-full px-3 py-2 rounded-lg border border-cream-deep" />
            <NumberCheck check={checks?.principal} onUse={(p) => setForm({ ...form, principal_digest_phone: p })} />
          </label>
        </div>
        <label className="block text-sm max-w-xs">
          <span className="text-ink-soft">Language of the report text</span>
          <select value={form.digest_language} onChange={set('digest_language')} className="mt-1 w-full px-3 py-2 rounded-lg border border-cream-deep">
            <option value="hinglish">Hinglish</option>
            <option value="en">English</option>
          </select>
          <span className="block text-xs text-ink-soft mt-1">The WhatsApp template around it stays in English (Meta approved it in English).</span>
        </label>
        <label className="flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" checked={form.ops_alerts_enabled} onChange={set('ops_alerts_enabled')} className="w-4 h-4 mt-0.5 accent-terracotta" />
          <span>
            Instant WhatsApp alerts
            <span className="block text-xs text-ink-soft">High and urgent inbox items go to the operator's number the moment they happen (urgent ones to the principal too), with Approve / Snooze / Done buttons. Medium items come in a 1 PM and 6 PM round-up. Between 9 PM and 7 AM only urgent items are sent. Reply LIST any time for all open items.</span>
          </span>
        </label>
        <label className="block text-sm max-w-xs">
          <span className="text-ink-soft">Close inbox items not seen again for (days)</span>
          <input type="number" min="3" max="365" value={form.ops_item_expiry_days} onChange={set('ops_item_expiry_days')} className="mt-1 w-full px-3 py-2 rounded-lg border border-cream-deep" />
        </label>
        <div className="flex items-center gap-3">
          <button disabled={saving} className="px-4 py-2 rounded-lg bg-terracotta text-white text-sm font-medium hover:bg-terracotta-deep disabled:opacity-50">
            {saving ? 'Saving…' : 'Save'}
          </button>
          {saved && <span className="text-sm text-ink-soft">Saved.</span>}
        </div>
      </form>

      <DeliveryStatus />

      <AiAutomationSwitches />

      {preview && (
        <section className="space-y-2">
          <h2 className="font-display text-lg text-ink">Tomorrow's report would say</h2>
          <blockquote className="bg-white rounded-2xl border border-cream-deep/70 px-5 py-4 text-sm text-ink">{preview.line}</blockquote>
          <p className="text-xs text-ink-soft">Same order and wording every day; only the numbers change.</p>
        </section>
      )}
    </div>
  );
}

// Bug 3: whose number is this? Shows the staff member it belongs to, or a
// warning when it belongs to someone else / nobody (checked on load and save).
function NumberCheck({ check, onUse }) {
  if (!check) return null;
  if (!check.warning) {
    return check.owner ? <span className="block text-xs text-ink-soft mt-1">✓ {check.owner.name}'s number on the staff list</span> : null;
  }
  return (
    <span className="block text-xs text-amber-700 mt-1">
      ⚠ {check.warning}
      {check.suggested_phone && (
        <button type="button" onClick={() => onUse(check.suggested_phone)} className="ml-1 underline">
          Use {check.suggested_phone}
        </button>
      )}
      <span className="block text-ink-soft">Save to check again.</span>
    </span>
  );
}

const KIND_LABEL = { daily_report: '8 AM report', daily_plan: "7:30 AM plan", ops_alert: 'Last instant alert' };
const STATUS_TEXT = { sent: 'sent', delivered: 'delivered', read: 'read', failed: 'FAILED' };
const when = (d) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// "Did today's WhatsApp go out, and if not, why?" plus a Send now button
// that asks before sending a second time.
function DeliveryStatus() {
  const [st, setSt] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => apiRequest('/api/ops/digest/status').then(setSt).catch((e) => setMsg(e.message));
  useEffect(() => {
    load();
  }, []);
  const send = async (force = false) => {
    setBusy(true);
    setMsg('');
    try {
      const r = await apiRequest('/api/ops/digest/send', { method: 'POST', body: { force } });
      setMsg(r.sent ? `Sent to ${r.sent} number${r.sent === 1 ? '' : 's'}.` : `Not sent: ${r.reason || 'see Activity log → Messages sent'}`);
    } catch (err) {
      if (err.status === 409 && err.data?.needs_confirm) {
        setBusy(false);
        if (window.confirm(err.message)) return send(true);
        return;
      }
      setMsg(err.message);
    } finally {
      setBusy(false);
      load();
    }
  };
  if (!st) return msg ? <ErrorBanner message={msg} /> : null;
  const problems = [st.report_problem, st.plan_problem].filter(Boolean);
  return (
    <section className="bg-white rounded-2xl border border-cream-deep/70 p-5 space-y-3 text-sm">
      <div className="flex items-center gap-3">
        <h2 className="font-display text-lg text-ink flex-1">WhatsApp delivery</h2>
        <button disabled={busy} onClick={() => send(false)} className="px-3 py-1.5 rounded-lg border border-cream-deep text-ink hover:bg-cream disabled:opacity-50">
          {busy ? 'Sending…' : 'Send report now'}
        </button>
      </div>
      {problems.map((p) => (
        <p key={p} className="text-destructive">⚠ {p}</p>
      ))}
      <ul className="space-y-1">
        {Object.entries(KIND_LABEL).map(([k, label]) => {
          const last = st.last?.[k];
          return (
            <li key={k} className="flex gap-2">
              <span className="w-36 text-ink-soft">{label}</span>
              <span className={last?.status === 'failed' ? 'text-destructive' : 'text-ink'}>
                {last ? `${STATUS_TEXT[last.status] || last.status}, ${when(last.created_at)}${last.status === 'failed' && last.error ? `: ${last.error}` : ''}` : 'nothing sent yet'}
              </span>
            </li>
          );
        })}
      </ul>
      {msg && <p className="text-ink-soft">{msg}</p>}
      <p className="text-xs text-ink-soft">If the 8 AM report has not gone out by 8:15, Waynur retries once and then raises a High item and emails the principal.</p>
    </section>
  );
}

// AI automations that only reach staff (no parent ever gets these), so they
// are on by default. Parent notes have their own screen with consent.
function AiAutomationSwitches() {
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    apiRequest('/api/ai-automation/settings').then(setForm).catch((e) => setError(e.message));
  }, []);
  if (!form) return error ? <ErrorBanner message={error} /> : null;
  const toggle = (key) => async (e) => {
    const next = { ...form, [key]: e.target.checked };
    setForm(next);
    try {
      await apiRequest('/api/ai-automation/settings', { method: 'PUT', body: { [key]: e.target.checked } });
      setError('');
    } catch (err) {
      setError(err.message);
      setForm(form);
    }
  };
  return (
    <section className="bg-white rounded-2xl border border-cream-deep/70 p-5 space-y-3 text-sm">
      <h2 className="font-display text-lg text-ink">AI helpers</h2>
      <ErrorBanner message={error} />
      <label className="flex items-start gap-2 text-ink">
        <input type="checkbox" checked={form.daily_plan_enabled} onChange={toggle('daily_plan_enabled')} className="w-4 h-4 mt-0.5 accent-terracotta" />
        <span>
          Today's plan at 7:30 AM (Mon–Sat)
          <span className="block text-xs text-ink-soft">The three things most worth doing today, on the Control Center and on WhatsApp to the numbers above (template <code>principal_daily_plan</code>).</span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-ink">
        <input type="checkbox" checked={form.early_warning_enabled} onChange={toggle('early_warning_enabled')} className="w-4 h-4 mt-0.5 accent-terracotta" />
        <span>
          Weekly "needs attention" list (Sunday night)
          <span className="block text-xs text-ink-soft">Students whose attendance, marks, homework or tutor sessions point to a problem, with the evidence and a first step. Staff only.</span>
        </span>
      </label>
    </section>
  );
}
