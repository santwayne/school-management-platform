# Staff WhatsApp fixes: handover (10 Dec 2026, second report)

Four bugs from testing PR #91 on the live school.

## Deploy (EC2 i-00ddfa0b4e48f82a1)
```
cd /home/ubuntu/school-management-platform/backend
git pull origin master
npm install
npm run migrate                # REQUIRED: 2 new columns + closes the fake enquiry
pm2 restart waynur-backend --update-env
cd ../frontend && npm install && npm run build
```
No new env vars, no new Meta templates.

## After deploy (2 minutes)
1. Admin → Staff → **Opt in all staff on WhatsApp**. Or edit one person and tick **WhatsApp alerts**.
2. Control Center → Daily report: check the line under each number. It now says whose number it is, or warns if it belongs to someone else.

## What changed

| Bug | Cause | Fix |
|---|---|---|
| 1. No opt-in on Edit staff | `teachers.whatsapp_opt_in_status` defaults to OPTED_OUT and only Class Manager could change it | Edit staff / Add staff now have a **WhatsApp number** box (empty = same as phone) and a **WhatsApp alerts** tick. The Staff list has a WhatsApp column and an **Opt in all staff** button (`POST /api/academics/teachers/whatsapp-opt-in-bulk`). Opting someone in closes their "could not be told on WhatsApp" inbox item. |
| 2. Teacher's "hello" got the admission assistant | Staff were matched on `whatsapp_number` only (most records only have `phone`), and any non-command text fell through to parent → admissions | `findStaffByPhone` matches the WhatsApp number **or** the phone, for any staff role, opted in or not. Staff get a staff menu (HOMEWORK / LESSON PLAN / SHARE for teachers), never admissions. On their first message they are **opted in automatically** (toggle on the Staff tab, on by default). Staff can reply **STOP / START**. Their own STOP is remembered: auto opt-in and "opt in all" skip them. Any open enquiry from a staff number is closed (`lost`, reason "staff number"); the migration closes the one already created. A staff member who is also a parent, or a fee collector, keeps the old parent / receipt handling. |
| 3. Name from staff record, number from Daily report | `staffRecipients` took the principal's name from the staff list and the number from settings | The number decides the person: the greeting uses the name of whoever that number belongs to on the staff list ("Hi john" if the principal number is john's), or "Principal" if it is on no record. Daily report settings show ✓ *X's number*, or a warning ("This number belongs to john (Operator), not the principal…") with a **Use +91…** button for the principal's own staff number. |
| 4. Duplicate instant alert | `raiseException` pushes immediately, and the health loop's sweep in the same tick also saw `whatsapp_pushed_at IS NULL` while the first send was in flight | `pushExceptionAlert` claims the item atomically (`UPDATE … WHERE whatsapp_pushed_at IS NULL`) before sending. Only one caller wins, across processes too. It also checks per item, per number: no second `ops_alert` for the same item to the same number within 20 hours unless the first failed (forced pushes included). If every send fails, the claim is released so the sweep retries. |

## Tests
- `npm test`: 212 pass (new `tests/staffWhatsappDec10.test.js`).
- `tests/e2e-staffWhatsappDec10.mjs` (throwaway DB + mock Meta): 15/15 pass. On the old code, the bug 4 check fails with **3** ops_alerts for one item.
