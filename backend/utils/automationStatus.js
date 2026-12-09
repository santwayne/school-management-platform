// ------------------------------------------------------------------
// W-06: "Working" must mean "did its job for THIS school", not "the shared
// job ran somewhere". automation_registry is platform-wide; this turns a
// registry row + this school's own runs into the light the operator sees.
//
//   off    — not set up / not on this school's plan (was "Working")
//   quiet  — event-driven and nothing happened for a long time
//            (absence alerts 63 days ago → probably attendance not marked)
//   red    — a daily message that has not been delivered on time
// ------------------------------------------------------------------

const DAY = 24 * 3600 * 1000;

const AI_KEYS = new Set(['performance_drift', 'weekly_progress_summary', 'recurring_doubt', 'student_early_warning', 'principal_daily_plan', 'progress_notes_draft', 'progress_notes_send']);

// Event-driven automations and how many quiet days are worth a look.
const QUIET_DAYS = {
  attendance_alert: 7,
  attendance_escalation: null, // only when parents don't reply: silence is normal
  admission_assistant: 21,
  parent_assistant: 21,
  ops_alert_push: null,
  staff_parent_alert: null,
  voice_note_stt: null,
  attendance_not_marked: null,
};

// Daily deliveries: max hours since the last successful send.
const DELIVERY_HOURS = { ops_daily_digest: 26, principal_daily_plan: 50 };

const fmt = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const daysAgo = (d, now) => Math.floor((now - new Date(d)) / DAY);

// a: registry row (with light/stale already computed from the global row).
// ctx: { schoolRun, lastDelivered, gpsBuses, biometric, sttConfigured, hasAi, digestEnabled, planEnabled }
export function schoolAutomationStatus(a, ctx = {}, now = new Date()) {
  const key = a.automation_key;
  const run = ctx.schoolRun || null; // this school's latest automation_runs row
  const out = { light: a.light, status_note: null, last_run_at: run?.started_at || a.last_run_at, stale: a.stale };

  if (key === 'gps_poll' && !ctx.gpsBuses) return { ...out, light: 'off', stale: false, status_note: 'Not set up: no GPS-connected buses' };
  if (key === 'teacher_attendance_rollup' && !ctx.biometric) return { ...out, light: 'off', stale: false, status_note: 'Not set up: school uses manual staff attendance' };
  if (key === 'voice_note_stt' && !ctx.sttConfigured) return { ...out, light: 'off', stale: false, status_note: 'Not set up: speech-to-text key missing on the server' };
  if (AI_KEYS.has(key) && ctx.hasAi === false) return { ...out, light: 'off', stale: false, status_note: 'Not on this school’s plan (AI plan)' };
  if (key === 'ops_daily_digest' && ctx.digestEnabled === false) return { ...out, light: 'off', stale: false, status_note: 'Turned off in Control Center → Daily report' };
  if (key === 'principal_daily_plan' && ctx.planEnabled === false) return { ...out, light: 'off', stale: false, status_note: 'Turned off in AI settings' };

  if (DELIVERY_HOURS[key]) {
    const last = ctx.lastDelivered;
    if (run?.status === 'skipped' && run.error_summary) return { ...out, light: 'red', status_note: `Not sent: ${run.error_summary}` };
    if (!last) return { ...out, light: run ? 'red' : a.light, status_note: run ? 'Never delivered on WhatsApp' : out.status_note };
    if (now - new Date(last) > DELIVERY_HOURS[key] * 3600 * 1000) return { ...out, light: 'red', status_note: `Not delivered since ${fmt(last)}` };
    return { ...out, light: run?.status === 'partial' ? 'amber' : 'green', status_note: `Delivered ${fmt(last)}`, last_run_at: last };
  }

  if (!a.expected_interval_minutes && key in QUIET_DAYS) {
    const limit = QUIET_DAYS[key];
    if (run?.status === 'failed') return { ...out, light: 'red', status_note: run.error_summary ? `Last time failed: ${String(run.error_summary).slice(0, 120)}` : 'Last time failed' };
    if (limit) {
      if (!run) return { ...out, light: 'quiet', status_note: 'No activity at this school yet' };
      const d = daysAgo(run.started_at, now);
      if (d >= limit) {
        return {
          ...out,
          light: 'quiet',
          status_note: key === 'attendance_alert' ? `No absence alerts for ${d} days: is attendance being marked?` : `No activity for ${d} days`,
        };
      }
    }
    if (run) return { ...out, light: run.status === 'partial' ? 'amber' : 'green' };
  }
  return out;
}
