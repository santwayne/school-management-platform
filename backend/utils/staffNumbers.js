// Bug 3 (Dec 10): a parent complaint said "Hi Dr. Harpreet Kaur" (name from
// the principal's staff record) but went to the Daily report "Principal
// number", which at the time was the operator's. Now the NUMBER decides the
// person: the name is the staff member that number belongs to. And Daily
// report settings warn when a number does not match the right staff record.

const digits = (p) => String(p || '').replace(/\D/g, '').replace(/^0+/, '');
const key = (p) => {
  const d = digits(p);
  return d.length === 10 ? `91${d}` : d;
};
export const samePhone = (a, b) => Boolean(key(a)) && key(a) === key(b);
const mask = (p) => (p ? `••••${digits(p).slice(-4)}` : '');
const ROLE_LABEL = { principal: 'Principal', operator: 'Operator', teacher: 'teacher', accountant: 'accountant', librarian: 'librarian' };

// The staff member a number belongs to (WhatsApp number or phone), preferring
// one with the expected role when two records share it.
export function staffForNumber(staff, phone, preferRole = null) {
  if (!phone) return null;
  const matches = (staff || []).filter((t) => samePhone(t.whatsapp_number, phone) || samePhone(t.phone, phone));
  return matches.find((t) => t.role === preferRole) || matches[0] || null;
}

// Name to greet whoever owns this number. Never a different person's name.
export function nameForNumber(staff, phone, role) {
  return staffForNumber(staff, phone, role)?.name || ROLE_LABEL[role] || 'there';
}

// Warnings for Control Center → Daily report. staff: [{ id, name, role, phone, whatsapp_number }].
// Returns { principal: { warning, suggested_phone, owner }, operator: {...} }.
export function digestNumberWarnings({ operatorPhone, principalPhone, staff }) {
  const out = {};
  for (const [role, phone] of [['principal', principalPhone], ['operator', operatorPhone]]) {
    const holder = (staff || []).find((t) => t.role === role);
    const holderPhone = holder ? holder.whatsapp_number || holder.phone : null;
    const result = { warning: null, suggested_phone: null, owner: null };
    if (!phone) {
      if (holderPhone) {
        result.warning = `No ${ROLE_LABEL[role].toLowerCase()} number set. ${holder.name}'s staff record has ${mask(holderPhone)}.`;
        result.suggested_phone = holderPhone;
      }
      out[role] = result;
      continue;
    }
    const owner = staffForNumber(staff, phone, role);
    result.owner = owner ? { id: owner.id, name: owner.name, role: owner.role } : null;
    if (!owner) {
      result.warning = `This number is not on any staff record, so WhatsApp messages will just say "Hi ${ROLE_LABEL[role]}".${
        holderPhone ? ` ${holder.name} (${ROLE_LABEL[role].toLowerCase()}) has ${mask(holderPhone)} on their staff record.` : ''
      }`;
      if (holderPhone) result.suggested_phone = holderPhone;
    } else if (owner.role !== role) {
      result.warning = `This number belongs to ${owner.name} (${ROLE_LABEL[owner.role] || owner.role}), not the ${ROLE_LABEL[role].toLowerCase()}. Messages meant for the ${ROLE_LABEL[role].toLowerCase()} (complaints, safety, urgent alerts) will go to ${owner.name}.${
        holderPhone ? ` ${holder.name}'s number is ${mask(holderPhone)}.` : ''
      }`;
      if (holderPhone && !samePhone(holderPhone, phone)) result.suggested_phone = holderPhone;
    }
    out[role] = result;
  }
  if (operatorPhone && principalPhone && samePhone(operatorPhone, principalPhone)) {
    out.operator.warning = [out.operator.warning, 'Operator and principal numbers are the same: one person gets everything.'].filter(Boolean).join(' ');
  }
  return out;
}
