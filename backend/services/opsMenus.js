import pool from '../config/db.js';

// ------------------------------------------------------------------
// "approve 2" must mean item 2 of the WhatsApp list the person is looking
// at. Every numbered list we send to a staff number (today's plan, LIST,
// the 1 PM / 6 PM round-up, an instant alert) is stored here per number,
// along with a pending "Reply YES" confirmation (W-02 / W-09).
// ------------------------------------------------------------------

const MAX_ITEMS = 20;
const norm = (p) => `+${String(p || '').replace(/\D/g, '')}`;

// items: [{ type: 'exception'|'plan_item'|'action', id, title, ... }].
// append=true adds to the current list (instant alerts) and returns the
// numbers given; otherwise the list is replaced. Returns [n, ...].
export async function setMenu(schoolId, phone, items, { append = false } = {}) {
  const key = norm(phone);
  let list = [];
  if (append) {
    const cur = await pool.query('SELECT items, updated_at FROM ops_whatsapp_menus WHERE school_id = $1 AND phone = $2', [schoolId, key]);
    // A list older than a day is not what they are looking at any more.
    if (cur.rowCount && Date.now() - new Date(cur.rows[0].updated_at) < 24 * 3600 * 1000) list = cur.rows[0].items || [];
  }
  const numbers = [];
  for (const it of items) {
    const existing = list.findIndex((x) => x.type === it.type && String(x.id) === String(it.id));
    if (existing >= 0) {
      list[existing] = { ...list[existing], ...it };
      numbers.push(existing + 1);
    } else {
      list.push(it);
      numbers.push(list.length);
    }
  }
  if (list.length > MAX_ITEMS) list = list.slice(list.length - MAX_ITEMS);
  await pool.query(
    `INSERT INTO ops_whatsapp_menus (school_id, phone, items, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (school_id, phone) DO UPDATE SET items = EXCLUDED.items, updated_at = NOW()`,
    [schoolId, key, JSON.stringify(list)]
  );
  return numbers;
}

export async function getMenu(schoolId, phone) {
  const r = await pool.query('SELECT items, pending, pending_expires_at FROM ops_whatsapp_menus WHERE school_id = $1 AND phone = $2', [schoolId, norm(phone)]);
  const row = r.rows[0];
  if (!row) return { items: [], pending: null };
  const pending = row.pending && row.pending_expires_at && new Date(row.pending_expires_at) > new Date() ? row.pending : null;
  return { items: row.items || [], pending };
}

export async function setPending(schoolId, phone, pending, minutes = 15) {
  await pool.query(
    `INSERT INTO ops_whatsapp_menus (school_id, phone, pending, pending_expires_at) VALUES ($1, $2, $3, NOW() + make_interval(mins => $4::int))
     ON CONFLICT (school_id, phone) DO UPDATE SET pending = EXCLUDED.pending, pending_expires_at = EXCLUDED.pending_expires_at`,
    [schoolId, norm(phone), pending ? JSON.stringify(pending) : null, minutes]
  );
}

export const clearPending = (schoolId, phone) => setPending(schoolId, phone, null, 0);
