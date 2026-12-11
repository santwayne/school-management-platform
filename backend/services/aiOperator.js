import pool from '../config/db.js';
import { raiseException, registerAction, runAction, hasAction, audit, recordRun } from './opsService.js';
import { patternKeyOf, QUIETABLE_SEVERITIES, QUIET_NOTE_PREFIX } from '../utils/opsPattern.js';

// ------------------------------------------------------------------
// AI operator: learns from how the operator handles the inbox.
//
// Every inbox item belongs to a pattern (utils/opsPattern.js). Once an hour
// the AI operator looks at the last 45 days of each pattern and:
//
//  1. Noise. A low / medium pattern the operator keeps dismissing without
//     ever acting on it gets one question in the inbox: "can these close by
//     themselves?". Approving it (inbox button, or APPROVE n then YES on
//     WhatsApp) quiets the pattern for 90 days: new ones are saved already
//     closed and never pushed. Dismissing the question means no, and it is
//     not asked again for 60 days.
//  2. Routine. A pattern whose one-tap action the operator always runs, and
//     never dismisses, gets one question: "should Waynur do this by
//     itself?". Only actions in AUTO_ALLOWED can ever be offered; anything
//     that moves money, messages parents or takes over a conversation never
//     is. Two failures in a row put it back to asking.
//
// Nothing changes without the operator's own approval of that question.
// Every change is written to ai_operator_log and shown in the Control
// Center, where the operator can switch any pattern back at any time.
// ------------------------------------------------------------------

export const WINDOW_DAYS = 45;
export const QUIET = { minDismissed: 5, days: 90 };
export const AUTO = { minActed: 4, failLimit: 2, dailyCap: 10 };
export const DECLINE_DAYS = 60;
export const ASK_EVERY_HOURS = 24; // at most one new question per school per day
export const AUTO_NOTE = 'Done automatically by the AI operator';

// Actions the AI operator may ever offer to run by itself. Each is internal
// to the school and safe to repeat. Payroll approval, parent takeover,
// certificate approval and anything that sends money or messages parents
// stay with a person.
export const AUTO_ALLOWED = new Set(['attention.notify_teachers']);

// Patterns that must always reach a person, whatever the operator did with
// them before: safety, complaints, a parent waiting for a human, money.
const NEVER_QUIET_SOURCES = new Set(['payslip', 'billing', 'ai_operator']);
const NEVER_QUIET_SHAPE = /(safety|complaint|takeover|callback|tc_request|talk_teacher|payroll|billing|paylink|^[^|]*\|plan:)/;

const SEV = { low: 1, medium: 2, high: 3, critical: 4 };
const oneLine = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// ---------- Pure helpers (unit-tested in tests/aiOperator.test.js) ----------

// rows: ops_exceptions rows (id, source, severity, title, dedupe_key,
// status, resolved_by, resolution_note, suggested_action, created_at).
// actedIds: ids of items whose one-tap action a person ran.
export function summarize(rows, actedIds = new Set()) {
  const out = new Map();
  for (const r of rows) {
    const key = patternKeyOf(r);
    const s = out.get(key) || {
      key, source: r.source, sampleTitle: r.title, seen: 0, dismissed: 0, handled: 0, acted: 0,
      autoClosed: 0, quieted: 0, autoDone: 0, open: 0, maxSeverity: 'low', actions: {}, labels: {}, lastSeen: null,
    };
    s.seen += 1;
    if ((SEV[r.severity] || 0) > (SEV[s.maxSeverity] || 0)) s.maxSeverity = r.severity;
    const note = String(r.resolution_note || '');
    const act = r.suggested_action?.action;
    if (act) {
      s.actions[act] = (s.actions[act] || 0) + 1;
      if (r.suggested_action.label) s.labels[act] = r.suggested_action.label;
    }
    if (note.startsWith(QUIET_NOTE_PREFIX)) s.quieted += 1;
    else if (note.startsWith(AUTO_NOTE)) s.autoDone += 1;
    else if (actedIds.has(Number(r.id)) || note === 'Done on WhatsApp') s.acted += 1;
    else if (r.status === 'dismissed') s.dismissed += 1;
    else if (r.status === 'resolved' && r.resolved_by) s.handled += 1;
    else if (r.status === 'resolved') s.autoClosed += 1;
    else s.open += 1;
    const at = r.created_at ? new Date(r.created_at) : null;
    if (at && (!s.lastSeen || at > s.lastSeen)) s.lastSeen = at;
    if (!s.lastTitleAt || (at && at >= s.lastTitleAt)) {
      s.sampleTitle = r.title;
      s.lastTitleAt = at;
    }
    out.set(key, s);
  }
  return out;
}

export function canQuiet(stats) {
  if (!stats) return false;
  if (NEVER_QUIET_SOURCES.has(stats.source)) return false;
  if (NEVER_QUIET_SHAPE.test(stats.key)) return false;
  return QUIETABLE_SEVERITIES.has(stats.maxSeverity);
}

function topAction(stats) {
  let best = null;
  for (const [a, n] of Object.entries(stats.actions || {})) if (!best || n > best[1]) best = [a, n];
  return best ? best[0] : null;
}

// What to ask the operator about this pattern, if anything:
// { ask: 'quiet' } | { ask: 'auto', action, label } | null.
// pattern: the ai_operator_patterns row (or null for a new pattern).
export function suggestionFor(stats, pattern, now = new Date()) {
  if (!stats) return null;
  if (pattern && pattern.mode && pattern.mode !== 'watch') return null;
  if (pattern?.asked_kind) return null;
  if (pattern?.declined_until && new Date(pattern.declined_until) > now) return null;

  const action = topAction(stats);
  if (
    action && AUTO_ALLOWED.has(action) && stats.acted >= AUTO.minActed &&
    stats.dismissed === 0 && stats.maxSeverity !== 'critical'
  ) {
    return { ask: 'auto', action, label: stats.labels?.[action] || 'Do the suggested action' };
  }
  if (canQuiet(stats) && stats.dismissed >= QUIET.minDismissed && stats.handled === 0 && stats.acted === 0) {
    return { ask: 'quiet' };
  }
  return null;
}

export function askText(kind, stats, label) {
  const sample = oneLine(stats.sampleTitle, 110);
  if (kind === 'quiet') {
    return {
      title: `Can items like "${sample}" close by themselves?`,
      body:
        `In the last ${WINDOW_DAYS} days this kind of item came up ${stats.seen} times and you closed it ${stats.dismissed} times without acting on it. ` +
        `If you approve, Waynur closes new ones by itself for ${QUIET.days} days and keeps them on record (Control Center, Dismissed). ` +
        'Anything high or critical still reaches you. Dismiss this to keep seeing them.',
    };
  }
  return {
    title: `Should Waynur "${oneLine(label, 60)}" by itself for items like "${sample}"?`,
    body:
      `You did "${label}" ${stats.acted} times for this kind of item in the last ${WINDOW_DAYS} days and never dismissed one. ` +
      'If you approve, Waynur does it automatically from now on and records each time. ' +
      `It stops by itself and tells you if it fails ${AUTO.failLimit} times. Dismiss this to keep deciding yourself.`,
  };
}

// ---------- Database ----------

async function log(schoolId, patternKey, kind, detail) {
  await pool.query('INSERT INTO ai_operator_log (school_id, pattern_key, kind, detail) VALUES ($1,$2,$3,$4)', [schoolId, patternKey, kind, detail]);
}

async function loadStats(schoolId, now) {
  const since = new Date(now.getTime() - WINDOW_DAYS * 24 * 3600 * 1000);
  const rows = await pool.query(
    `SELECT id, source, severity, title, dedupe_key, status, resolved_by, resolution_note, suggested_action, created_at
       FROM ops_exceptions WHERE school_id = $1 AND created_at > $2 AND source <> 'ai_operator'`,
    [schoolId, since]
  );
  const acted = await pool.query(
    `SELECT DISTINCT entity_id FROM audit_log
      WHERE school_id = $1 AND created_at > $2 AND actor_type = 'user' AND entity_type = 'ops_exception' AND action LIKE 'exception.action.%'`,
    [schoolId, since]
  );
  return summarize(rows.rows, new Set(acted.rows.map((r) => Number(r.entity_id))));
}

async function patternsOf(schoolId) {
  const r = await pool.query('SELECT * FROM ai_operator_patterns WHERE school_id = $1', [schoolId]);
  return new Map(r.rows.map((p) => [p.pattern_key, p]));
}

async function upsertPattern(schoolId, s) {
  const stats = { seen: s.seen, dismissed: s.dismissed, handled: s.handled, acted: s.acted, auto_closed: s.autoClosed, quieted: s.quieted, auto_done: s.autoDone, max_severity: s.maxSeverity };
  const r = await pool.query(
    `INSERT INTO ai_operator_patterns (school_id, pattern_key, source, sample_title, stats, updated_at)
     VALUES ($1,$2,$3,$4,$5,NOW())
     ON CONFLICT (school_id, pattern_key) DO UPDATE SET sample_title = EXCLUDED.sample_title, stats = EXCLUDED.stats, updated_at = NOW()
     RETURNING *`,
    [schoolId, s.key, s.source, oneLine(s.sampleTitle, 255), JSON.stringify(stats)]
  );
  return r.rows[0];
}

// A question we asked earlier: was it answered?
async function checkAnswers(schoolId, patterns, now) {
  for (const p of patterns.values()) {
    if (!p.asked_kind || !p.ask_exception_id) continue;
    const e = await pool.query('SELECT status, resolution_note FROM ops_exceptions WHERE id = $1 AND school_id = $2', [p.ask_exception_id, schoolId]);
    const status = e.rows[0]?.status;
    if (!status || status === 'open' || status === 'snoozed') continue;
    // Approval runs the registered action, which changes the mode and clears
    // the question itself. Anything else (dismissed, closed with DONE,
    // expired) is a no.
    const days = status === 'dismissed' ? DECLINE_DAYS : 30;
    const until = new Date(now.getTime() + days * 24 * 3600 * 1000);
    await pool.query(
      `UPDATE ai_operator_patterns SET asked_kind = NULL, ask_exception_id = NULL, declined_until = $2, updated_at = NOW() WHERE id = $1`,
      [p.id, until]
    );
    p.asked_kind = null;
    p.declined_until = until;
    await log(schoolId, p.pattern_key, 'declined', `You said no to "${oneLine(p.sample_title, 120)}". I won't ask about it again for ${days} days.`);
  }
}

async function endExpiredQuiet(schoolId, patterns, now) {
  for (const p of patterns.values()) {
    if (p.mode !== 'quiet' || !p.mode_until || new Date(p.mode_until) > now) continue;
    await pool.query(`UPDATE ai_operator_patterns SET mode = 'watch', mode_until = NULL, updated_at = NOW() WHERE id = $1`, [p.id]);
    p.mode = 'watch';
    await log(schoolId, p.pattern_key, 'quiet_ended', `"${oneLine(p.sample_title, 120)}" shows in your inbox again after ${QUIET.days} days. I'll ask again if you keep closing it.`);
  }
}

async function askNext(schoolId, stats, patterns, now) {
  const recent = await pool.query(
    `SELECT 1 FROM ai_operator_log WHERE school_id = $1 AND kind = 'asked' AND created_at > $2 LIMIT 1`,
    [schoolId, new Date(now.getTime() - ASK_EVERY_HOURS * 3600 * 1000)]
  );
  if (recent.rowCount) return null;
  const waiting = [...patterns.values()].some((p) => p.asked_kind);
  if (waiting) return null; // one open question at a time

  const candidates = [];
  for (const s of stats.values()) {
    const sug = suggestionFor(s, patterns.get(s.key), now);
    if (sug) candidates.push({ s, sug, weight: sug.ask === 'auto' ? 1000 + s.acted : s.dismissed });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.weight - a.weight);
  const { s, sug } = candidates[0];
  const text = askText(sug.ask, s, sug.label);
  const exceptionId = await raiseException({
    schoolId,
    source: 'ai_operator',
    severity: 'medium',
    title: text.title,
    body: text.body,
    suggestedAction:
      sug.ask === 'quiet'
        ? { label: 'Yes, close these by themselves', action: 'ai_operator.quiet', params: { pattern_key: s.key } }
        : { label: `Yes, ${oneLine(sug.label, 40).toLowerCase()} automatically`, action: 'ai_operator.auto', params: { pattern_key: s.key, action: sug.action, label: oneLine(sug.label, 80) } },
    dedupeKey: `ai_operator:${sug.ask}:${s.key}`.slice(0, 200),
  });
  if (!exceptionId) return null;
  const p = patterns.get(s.key) || (await upsertPattern(schoolId, s));
  await pool.query(
    `UPDATE ai_operator_patterns SET asked_kind = $2, asked_at = NOW(), ask_exception_id = $3, updated_at = NOW() WHERE id = $1`,
    [p.id, sug.ask, exceptionId]
  );
  await log(schoolId, s.key, 'asked', text.title);
  return { kind: sug.ask, pattern: s.key, exceptionId };
}

const systemUser = (schoolId) => ({ school_id: schoolId, teacher_id: null, role: 'ai_operator', name: 'AI operator' });

async function runAutoPatterns(schoolId, patterns, now) {
  const auto = [...patterns.values()].filter((p) => p.mode === 'auto' && p.auto_action && AUTO_ALLOWED.has(p.auto_action));
  if (!auto.length) return { done: 0, failed: 0 };
  const today = await pool.query(
    `SELECT COUNT(*)::int AS n FROM ai_operator_log WHERE school_id = $1 AND kind = 'auto_done' AND created_at > $2`,
    [schoolId, new Date(now.getTime() - 24 * 3600 * 1000)]
  );
  let budget = AUTO.dailyCap - today.rows[0].n;
  let done = 0;
  let failed = 0;
  for (const p of auto) {
    if (budget <= 0) break;
    if (!hasAction(p.auto_action)) continue;
    const open = await pool.query(
      `SELECT * FROM ops_exceptions
        WHERE school_id = $1 AND source = $2 AND status IN ('open', 'snoozed') AND severity <> 'critical'
          AND suggested_action->>'action' = $3 ORDER BY created_at LIMIT 5`,
      [schoolId, p.source, p.auto_action]
    );
    for (const exc of open.rows) {
      if (budget <= 0) break;
      if (patternKeyOf(exc) !== p.pattern_key) continue;
      try {
        const result = await runAction(p.auto_action, { params: exc.suggested_action.params || {}, user: systemUser(schoolId), exception: exc });
        await pool.query(
          `UPDATE ops_exceptions SET status = 'resolved', resolved_at = NOW(), resolution_note = $2 WHERE id = $1 AND status IN ('open', 'snoozed')`,
          [exc.id, `${AUTO_NOTE} (you approved this on ${new Date(p.decided_at || now).toISOString().slice(0, 10)})`]
        );
        await pool.query('UPDATE ai_operator_patterns SET auto_failures = 0, updated_at = NOW() WHERE id = $1', [p.id]);
        await audit({ schoolId, actorType: 'ai', action: `exception.action.${p.auto_action}`, entityType: 'ops_exception', entityId: exc.id, detail: { title: exc.title, by: 'ai_operator', result } });
        await log(schoolId, p.pattern_key, 'auto_done', `Did "${exc.suggested_action.label || p.auto_action}" for "${oneLine(exc.title, 120)}".`);
        done += 1;
        budget -= 1;
      } catch (err) {
        failed += 1;
        const r = await pool.query('UPDATE ai_operator_patterns SET auto_failures = auto_failures + 1, updated_at = NOW() WHERE id = $1 RETURNING auto_failures', [p.id]);
        await log(schoolId, p.pattern_key, 'auto_failed', `Could not do "${exc.suggested_action.label || p.auto_action}" for "${oneLine(exc.title, 120)}": ${oneLine(err.message, 160)}`);
        if (r.rows[0].auto_failures >= AUTO.failLimit) {
          await pool.query(`UPDATE ai_operator_patterns SET mode = 'watch', auto_action = NULL, auto_failures = 0, declined_until = $2, updated_at = NOW() WHERE id = $1`, [p.id, new Date(now.getTime() + DECLINE_DAYS * 24 * 3600 * 1000)]);
          await log(schoolId, p.pattern_key, 'demoted', `Stopped doing "${exc.suggested_action.label || p.auto_action}" by itself after ${AUTO.failLimit} failures. These come to you again.`);
          await raiseException({
            schoolId,
            source: 'ai_operator',
            severity: 'medium',
            title: `AI operator stopped doing "${oneLine(exc.suggested_action.label || p.auto_action, 60)}" by itself`,
            body: `It failed ${AUTO.failLimit} times (last error: ${oneLine(err.message, 200)}). Items like "${oneLine(p.sample_title, 120)}" come to you again until this is fixed.`,
            dedupeKey: `ai_operator:demoted:${p.pattern_key}`.slice(0, 200),
          });
          break;
        }
      }
    }
  }
  return { done, failed };
}

export async function reflectSchool(schoolId, now = new Date()) {
  const stats = await loadStats(schoolId, now);
  const patterns = await patternsOf(schoolId);
  for (const s of stats.values()) {
    if (s.seen >= 3 || patterns.has(s.key)) patterns.set(s.key, await upsertPattern(schoolId, s));
  }
  await checkAnswers(schoolId, patterns, now);
  await endExpiredQuiet(schoolId, patterns, now);
  const auto = await runAutoPatterns(schoolId, patterns, now);
  const asked = await askNext(schoolId, stats, patterns, now);
  return { patterns: stats.size, asked, ...auto };
}

let lastPass = 0;
export async function runAiOperator({ now = new Date(), force = false } = {}) {
  if (!force && Date.now() - lastPass < 55 * 60 * 1000) return { skipped: true };
  lastPass = Date.now();
  const startedAt = new Date();
  let ok = 0;
  let failed = 0;
  let firstError = null;
  const schools = await pool.query(`SELECT id FROM schools WHERE status = 'active'`);
  for (const { id } of schools.rows) {
    try {
      await reflectSchool(id, now);
      ok += 1;
    } catch (err) {
      failed += 1;
      firstError = firstError || err.message;
      console.error(`[ai-operator] school ${id} failed:`, err.message);
    }
  }
  await recordRun({ key: 'ai_operator', status: failed && !ok ? 'failed' : failed ? 'partial' : 'success', startedAt, itemsTotal: ok + failed, itemsSucceeded: ok, itemsFailed: failed, errorSummary: firstError });
  return { schools: ok, failed };
}

// ---------- The operator's answers (registered one-tap actions) ----------

async function ownPattern(schoolId, patternKey) {
  const r = await pool.query('SELECT * FROM ai_operator_patterns WHERE school_id = $1 AND pattern_key = $2', [schoolId, patternKey]);
  if (!r.rowCount) {
    const err = new Error('That pattern no longer exists.');
    err.status = 404;
    throw err;
  }
  return r.rows[0];
}

async function closeQuestion(schoolId, exception, user, note) {
  if (exception?.id && exception.source === 'ai_operator') {
    await pool.query(
      `UPDATE ops_exceptions SET status = 'resolved', resolved_at = NOW(), resolved_by = $3, resolution_note = $4 WHERE id = $1 AND school_id = $2 AND status IN ('open', 'snoozed')`,
      [exception.id, schoolId, user?.teacher_id || null, note]
    );
  }
}

export async function approveQuiet({ params, user, exception }) {
  const schoolId = user.school_id;
  const p = await ownPattern(schoolId, params?.pattern_key);
  const stats = { key: p.pattern_key, source: p.source, maxSeverity: p.stats?.max_severity || 'medium' };
  if (!canQuiet(stats)) {
    const err = new Error('This kind of item always needs a person, so it cannot close by itself.');
    err.status = 400;
    throw err;
  }
  const until = new Date(Date.now() + QUIET.days * 24 * 3600 * 1000);
  await pool.query(
    `UPDATE ai_operator_patterns SET mode = 'quiet', mode_until = $2, auto_action = NULL, decided_by = $3, decided_at = NOW(),
            asked_kind = NULL, ask_exception_id = NULL, declined_until = NULL, updated_at = NOW() WHERE id = $1`,
    [p.id, until, user.teacher_id || null]
  );
  // Close the ones already waiting, the same way new ones will close.
  const open = await pool.query(
    `SELECT id, source, title, dedupe_key, severity FROM ops_exceptions WHERE school_id = $1 AND source = $2 AND status IN ('open', 'snoozed')`,
    [schoolId, p.source]
  );
  const ids = open.rows.filter((e) => QUIETABLE_SEVERITIES.has(e.severity) && patternKeyOf(e) === p.pattern_key).map((e) => e.id);
  if (ids.length) {
    await pool.query(
      `UPDATE ops_exceptions SET status = 'dismissed', resolved_at = NOW(), resolution_note = $2 WHERE id = ANY($1::bigint[])`,
      [ids, `${QUIET_NOTE_PREFIX}: you agreed this kind of item can close by itself`]
    );
  }
  await closeQuestion(schoolId, exception, user, 'Approved: these close by themselves now');
  await log(schoolId, p.pattern_key, 'quiet_on', `Items like "${oneLine(p.sample_title, 120)}" now close by themselves until ${until.toISOString().slice(0, 10)}${ids.length ? ` (${ids.length} waiting closed)` : ''}.`);
  await audit({ schoolId, actorType: 'user', actorId: user.teacher_id, action: 'ai_operator.quiet_on', detail: { pattern_key: p.pattern_key, until, closed: ids.length } });
  return { quiet_until: until, closed: ids.length };
}

export async function approveAuto({ params, user, exception }) {
  const schoolId = user.school_id;
  const p = await ownPattern(schoolId, params?.pattern_key);
  if (!AUTO_ALLOWED.has(params?.action)) {
    const err = new Error('That action always needs a person.');
    err.status = 400;
    throw err;
  }
  await pool.query(
    `UPDATE ai_operator_patterns SET mode = 'auto', mode_until = NULL, auto_action = $2, auto_failures = 0, decided_by = $3, decided_at = NOW(),
            asked_kind = NULL, ask_exception_id = NULL, declined_until = NULL, updated_at = NOW() WHERE id = $1`,
    [p.id, params.action, user.teacher_id || null]
  );
  await closeQuestion(schoolId, exception, user, 'Approved: Waynur does this by itself now');
  await log(schoolId, p.pattern_key, 'auto_on', `Waynur now does "${oneLine(params.label || params.action, 80)}" by itself for items like "${oneLine(p.sample_title, 120)}".`);
  await audit({ schoolId, actorType: 'user', actorId: user.teacher_id, action: 'ai_operator.auto_on', detail: { pattern_key: p.pattern_key, action: params.action } });
  return { auto: params.action };
}

registerAction('ai_operator.quiet', approveQuiet);
registerAction('ai_operator.auto', approveAuto);

// The operator switches a pattern back to "show me these" from the Control
// Center. Not asked about again for 60 days.
export async function backToWatch(schoolId, patternId, user) {
  const r = await pool.query(
    `UPDATE ai_operator_patterns SET mode = 'watch', mode_until = NULL, auto_action = NULL, auto_failures = 0,
            declined_until = NOW() + make_interval(days => $3::int), decided_by = $4, decided_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND school_id = $2 RETURNING *`,
    [patternId, schoolId, DECLINE_DAYS, user?.teacher_id || null]
  );
  if (!r.rowCount) {
    const err = new Error('Not found');
    err.status = 404;
    throw err;
  }
  const p = r.rows[0];
  await log(schoolId, p.pattern_key, 'back_to_watch', `You switched "${oneLine(p.sample_title, 120)}" back: these come to you again.`);
  await audit({ schoolId, actorType: 'user', actorId: user?.teacher_id, action: 'ai_operator.back_to_watch', detail: { pattern_key: p.pattern_key } });
  return p;
}

export async function overview(schoolId) {
  const learned = await pool.query(
    `SELECT id, pattern_key, source, sample_title, mode, mode_until, auto_action, decided_at, asked_kind, stats
       FROM ai_operator_patterns WHERE school_id = $1 AND (mode <> 'watch' OR asked_kind IS NOT NULL)
      ORDER BY decided_at DESC NULLS LAST, updated_at DESC`,
    [schoolId]
  );
  const journal = await pool.query(
    'SELECT kind, detail, created_at FROM ai_operator_log WHERE school_id = $1 ORDER BY created_at DESC LIMIT 30',
    [schoolId]
  );
  return { learned: learned.rows, journal: journal.rows };
}

export default { runAiOperator, reflectSchool, overview, backToWatch, summarize, suggestionFor, canQuiet, askText };
