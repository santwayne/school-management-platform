import React, { useEffect, useState } from 'react';
import { Search, Plus, Pencil, Trash2, X, UploadCloud, MessageCircle } from 'lucide-react';
import { apiRequest } from '../../api';
import { normalizePhone } from '../../lib/phone';
import StaffImportModal from './StaffImportModal';

export default function TeachersTab() {
  const [teachers, setTeachers] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modal, setModal] = useState(null); // null | 'add' | teacher object being edited
  const [importOpen, setImportOpen] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '', role: 'teacher', whatsapp_number: '', whatsapp_opt_in: true });
  const [notice, setNotice] = useState('');
  const [autoOptIn, setAutoOptIn] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      setTeachers(await apiRequest('/api/academics/teachers'));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    apiRequest('/api/academics/staff-whatsapp-settings').then((s) => setAutoOptIn(s.staff_auto_opt_in)).catch(() => {});
  }, []);

  const notOptedIn = teachers.filter((t) => t.whatsapp_opt_in_status !== 'OPTED_IN');

  // Bug 1: opt everyone in at once. Staff who replied STOP themselves are skipped.
  const optInAll = async () => {
    const eligible = notOptedIn.filter((t) => !t.whatsapp_opted_out_self && (t.whatsapp_number || t.phone));
    if (!eligible.length) {
      setNotice('Everyone who can be opted in already is.');
      return;
    }
    if (!confirm(`Turn on WhatsApp alerts for ${eligible.length} staff member${eligible.length === 1 ? '' : 's'}? Their phone number is used as the WhatsApp number when none is set. Staff who replied STOP on WhatsApp are skipped.`)) return;
    setBulkBusy(true);
    setError('');
    try {
      const r = await apiRequest('/api/academics/teachers/whatsapp-opt-in-bulk', { method: 'POST', body: {} });
      const skipped = r.skipped?.length ? ` Skipped: ${r.skipped.map((t) => `${t.name} (${t.reason})`).join(', ')}.` : '';
      setNotice(`WhatsApp alerts turned on for ${r.opted_in} staff member${r.opted_in === 1 ? '' : 's'}.${skipped}`);
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBulkBusy(false);
    }
  };

  const toggleAutoOptIn = async (e) => {
    const on = e.target.checked;
    setAutoOptIn(on);
    try {
      await apiRequest('/api/academics/staff-whatsapp-settings', { method: 'PUT', body: { staff_auto_opt_in: on } });
    } catch (err) {
      setAutoOptIn(!on);
      setError(err.message);
    }
  };

  const openAdd = () => {
    setForm({ name: '', email: '', phone: '', password: '', role: 'teacher', whatsapp_number: '', whatsapp_opt_in: true });
    setModal('add');
  };
  const openEdit = (t) => {
    setForm({
      name: t.name,
      email: t.email,
      phone: t.phone,
      password: '',
      role: t.role,
      // Empty box = same as phone.
      whatsapp_number: t.whatsapp_number && t.whatsapp_number !== t.phone ? t.whatsapp_number : '',
      whatsapp_opt_in: t.whatsapp_opt_in_status === 'OPTED_IN',
      whatsapp_opted_out_self: t.whatsapp_opted_out_self,
    });
    setModal(t);
  };

  const save = async () => {
    setError('');
    const normalized = normalizePhone(form.phone);
    if (!normalized) {
      setError('Enter a valid phone number (10 digits, optionally with +91).');
      return;
    }
    const wa = form.whatsapp_number.trim() ? normalizePhone(form.whatsapp_number) : '';
    if (wa === null) {
      setError('Enter a valid WhatsApp number (10 digits, optionally with +91), or leave it empty to use the phone.');
      return;
    }
    const waBody = { whatsapp_number: wa, whatsapp_opt_in: form.whatsapp_opt_in };
    try {
      if (modal === 'add') {
        await apiRequest('/api/academics/teachers', { method: 'POST', body: { name: form.name, email: form.email, password: form.password, role: form.role, phone: normalized, ...waBody } });
      } else {
        await apiRequest(`/api/academics/teachers/${modal.id}`, { method: 'PATCH', body: { name: form.name, phone: normalized, ...waBody } });
      }
      setModal(null);
      load();
    } catch (err) {
      setError(err.message);
    }
  };

  const remove = async (id) => {
    if (!confirm('Remove this teacher? They will lose access immediately.')) return;
    try {
      await apiRequest(`/api/academics/teachers/${id}`, { method: 'DELETE' });
      load();
    } catch (err) {
      setError(err.message);
    }
  };

  const filtered = teachers.filter((t) => t.name.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search staff…"
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg bg-white border border-cream-deep focus:outline-none focus:ring-2 focus:ring-terracotta/40"
          />
        </div>
        <button onClick={optInAll} disabled={bulkBusy} className="ml-auto inline-flex items-center gap-1.5 text-sm font-medium px-3.5 py-2 rounded-lg border border-cream-deep text-ink hover:bg-cream-deep/40 transition disabled:opacity-50">
          <MessageCircle className="w-4 h-4" /> {bulkBusy ? 'Turning on…' : `Opt in all staff on WhatsApp${notOptedIn.length ? ` (${notOptedIn.length})` : ''}`}
        </button>
        <button onClick={() => setImportOpen(true)} className="inline-flex items-center gap-1.5 text-sm font-medium px-3.5 py-2 rounded-lg border border-cream-deep text-ink hover:bg-cream-deep/40 transition">
          <UploadCloud className="w-4 h-4" /> Import staff
        </button>
        <button onClick={openAdd} className="inline-flex items-center gap-1.5 text-sm font-medium px-3.5 py-2 rounded-lg bg-terracotta text-primary-foreground hover:bg-terracotta-deep transition">
          <Plus className="w-4 h-4" /> Add staff
        </button>
      </div>

      {error && <div className="rounded-xl bg-destructive/10 border border-destructive/20 px-4 py-3 text-sm text-destructive">{error}</div>}
      {notice && <div className="rounded-xl bg-cream-deep/40 border border-cream-deep px-4 py-3 text-sm text-ink">{notice}</div>}
      {autoOptIn !== null && (
        <label className="flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" checked={autoOptIn} onChange={toggleAutoOptIn} className="w-4 h-4 mt-0.5 accent-terracotta" />
          <span>
            Turn on WhatsApp alerts automatically when a staff member messages the school number
            <span className="block text-xs text-ink-soft">Their number is matched to their staff record and they get the staff menu, never the admission assistant. Anyone who replied STOP stays off.</span>
          </span>
        </label>
      )}

      <div className="rounded-2xl bg-white border border-cream-deep/70 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="text-left font-medium text-xs uppercase tracking-wider text-ink-soft px-4 py-3 bg-cream-deep/40">Name</th>
                <th className="text-left font-medium text-xs uppercase tracking-wider text-ink-soft px-4 py-3 bg-cream-deep/40">Email</th>
                <th className="text-left font-medium text-xs uppercase tracking-wider text-ink-soft px-4 py-3 bg-cream-deep/40">Phone</th>
                <th className="text-left font-medium text-xs uppercase tracking-wider text-ink-soft px-4 py-3 bg-cream-deep/40">Role</th>
                <th className="text-left font-medium text-xs uppercase tracking-wider text-ink-soft px-4 py-3 bg-cream-deep/40">WhatsApp alerts</th>
                <th className="px-4 py-3 bg-cream-deep/40" />
              </tr>
            </thead>
            <tbody className="divide-y divide-cream-deep/60">
              {loading ? (
                <tr><td className="px-4 py-4 text-ink-soft" colSpan={6}>Loading…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td className="px-4 py-4 text-ink-soft" colSpan={6}>No teachers found.</td></tr>
              ) : (
                filtered.map((t) => (
                  <tr key={t.id} className="hover:bg-cream-deep/20">
                    <td className="px-4 py-3 font-medium">{t.name}</td>
                    <td className="px-4 py-3 text-ink-soft">{t.email}</td>
                    <td className="px-4 py-3 text-ink-soft">{t.phone}</td>
                    <td className="px-4 py-3 text-ink-soft capitalize">{t.role}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {t.whatsapp_opt_in_status === 'OPTED_IN' ? (
                        <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">On{t.whatsapp_number && t.whatsapp_number !== t.phone ? ` · ${t.whatsapp_number}` : ''}</span>
                      ) : t.whatsapp_opted_out_self ? (
                        <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-cream-deep/60 text-ink-soft" title="They replied STOP on WhatsApp">Off (replied STOP)</span>
                      ) : (
                        <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-700">Off</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button onClick={() => openEdit(t)} className="p-1.5 text-ink-soft hover:text-terracotta-deep"><Pencil className="w-3.5 h-3.5" /></button>
                      {t.role !== 'principal' && (
                        <button onClick={() => remove(t.id)} className="p-1.5 text-ink-soft hover:text-destructive"><Trash2 className="w-3.5 h-3.5" /></button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {modal && (
        <div className="fixed inset-0 bg-ink/40 flex items-center justify-center z-50 p-4" onClick={() => setModal(null)}>
          <div className="bg-white rounded-2xl p-6 w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-display text-lg text-ink">{modal === 'add' ? 'Add staff' : 'Edit staff'}</h3>
              <button onClick={() => setModal(null)}><X className="w-4 h-4 text-ink-soft" /></button>
            </div>
            {/* P-15: this error banner used to only exist outside the modal
                (below, in the page body) — completely hidden behind this
                modal's own overlay, so a failed Save silently looked like
                nothing happened until a second click (which might just
                retry the same failure, or coincidentally succeed). */}
            {error && <div className="mb-3 rounded-xl bg-destructive/10 border border-destructive/20 px-3 py-2 text-xs text-destructive">{error}</div>}
            <div className="space-y-3">
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Name" className="w-full px-3 py-2 rounded-lg border border-cream-deep text-sm" />
              {modal === 'add' && (
                <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-cream-deep text-sm">
                  <option value="teacher">Teacher</option>
                  <option value="accountant">Accountant</option>
                  <option value="librarian">Librarian</option>
                  <option value="operator">Operator (Control Center)</option>
                </select>
              )}
              {modal === 'add' && (
                <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="Email" className="w-full px-3 py-2 rounded-lg border border-cream-deep text-sm" />
              )}
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="Phone" className="w-full px-3 py-2 rounded-lg border border-cream-deep text-sm" />
              <input value={form.whatsapp_number} onChange={(e) => setForm({ ...form, whatsapp_number: e.target.value })} placeholder="WhatsApp number (empty = same as phone)" inputMode="tel" className="w-full px-3 py-2 rounded-lg border border-cream-deep text-sm" />
              <label className="flex items-start gap-2 text-sm text-ink">
                <input type="checkbox" checked={form.whatsapp_opt_in} onChange={(e) => setForm({ ...form, whatsapp_opt_in: e.target.checked })} className="w-4 h-4 mt-0.5 accent-terracotta" />
                <span>
                  WhatsApp alerts (opted in)
                  <span className="block text-xs text-ink-soft">Parent messages for their class, substitutions, payslips and school alerts come to this number.</span>
                  {form.whatsapp_opted_out_self && !form.whatsapp_opt_in && (
                    <span className="block text-xs text-amber-700">They replied STOP on WhatsApp. Turn this on only if they asked you to.</span>
                  )}
                </span>
              </label>
              {modal === 'add' && (
                <input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} type="password" placeholder="Set a login password" className="w-full px-3 py-2 rounded-lg border border-cream-deep text-sm" />
              )}
              <button onClick={save} className="w-full py-2 rounded-lg bg-terracotta text-primary-foreground text-sm font-medium hover:bg-terracotta-deep transition">
                {modal === 'add' ? 'Add staff' : 'Save changes'}
              </button>
            </div>
          </div>
        </div>
      )}
      {importOpen && <StaffImportModal onClose={() => setImportOpen(false)} onDone={load} />}
    </div>
  );
}
