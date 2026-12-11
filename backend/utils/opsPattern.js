// ------------------------------------------------------------------
// AI operator: which inbox items are "the same kind of thing".
//
// Every ops_exceptions row belongs to a pattern. The pattern is the item's
// dedupe_key with anything that names one student, parent, date, period or
// phone number replaced by "*", so "attendance_not_marked:2026-12-10" and
// "attendance_not_marked:2026-12-11" are one pattern, and the operator's
// choices on one teach the AI operator about the next. Items without a
// dedupe_key fall back to their source and title with numbers removed.
// Pure (unit-tested in tests/aiOperator.test.js).
// ------------------------------------------------------------------

const MAX_KEY = 180;

export function patternKeyOf({ source, dedupe_key: dedupeKey, dedupeKey: dk2, title }) {
  const key = dedupeKey ?? dk2;
  const src = String(source || 'unknown').toLowerCase();
  if (key) {
    const shape = String(key)
      .split(':')
      .map((part) => (/\d/.test(part) ? '*' : part.toLowerCase()))
      .join(':');
    return `${src}|${shape}`.slice(0, MAX_KEY);
  }
  const words = String(title || '')
    .toLowerCase()
    .replace(/₹\s?[\d,.]+/g, '#')
    .replace(/\d+/g, '#')
    .replace(/[^a-z#\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${src}|t:${words}`.slice(0, MAX_KEY);
}

// Only low and medium items can ever be closed by the AI operator on its
// own. High and critical always reach a person, whatever was learned.
export const QUIETABLE_SEVERITIES = new Set(['low', 'medium']);

export const QUIET_NOTE_PREFIX = 'Closed by the AI operator';

export default { patternKeyOf, QUIETABLE_SEVERITIES, QUIET_NOTE_PREFIX };
