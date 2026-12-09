# Waynur WhatsApp fixes: handover (10 Dec 2026)

This PR fixes both bug reports from 9 Dec 2026:
- **Parent WhatsApp assistant**: bugs 1 to 4
- **Operator WhatsApp notifications**: W-01 to W-15

## What you must do before it fully works

### 1. Create 2 Meta templates (WhatsApp Manager → "Waynur" account → Message templates)
Create both as **Utility**, language **English**.

**`ops_alert`**: add 3 **Quick reply** buttons in this order: `Approve`, `Snooze 1 day`, `Done`
```
Waynur alert ({{1}}): {{2}}

Details: {{3}}

Open in Waynur: {{4}}

Tap a button below, or reply APPROVE, SNOOZE or DONE with the item number.
```
Sample values: `High, Waynur Public School` · `Approve payroll for Nov 2026: 1 staff, ₹27,200` · `26 working days. Nothing unusual found. (Item 1)` · `https://waynur.com/ops/inbox?focus=12`

**`parent_message_alert`**
```
Hi {{1}}, message from a parent: {{2}}. Please check the Waynur app.
```
Sample values: `Amanpreet Singh` · `Rajesh (+91 99885 84930) asked for leave for Aarav Sharma on Fri, 11 Dec: "kl aarav nhi aagega"`

Until Meta approves them, Waynur sends a plain text instead. That only works if the staff member messaged the school number in the last 24 hours. Every failure shows up in the Control Center inbox and under Activity log → Messages sent. Nothing fails silently.

### 2. Add env vars to `backend/.env` on the EC2
```
SARVAM_API_KEY=...          # voice notes → text (bug 1). Get it from dashboard.sarvam.ai
# optional:
# APP_URL=https://waynur.com           (links in alerts; defaults to PUBLIC_SITE_URL / waynur.com)
# WHATSAPP_OPS_ALERT_BUTTONS=0         (only if ops_alert was created WITHOUT the 3 buttons)
# OPS_DIGEST_AI=1                      (turns the AI rewording of the daily report back on; off by default, W-12)
# ATTENDANCE_CHECK_HOUR=10
```

### 3. Deploy (EC2 i-00ddfa0b4e48f82a1)
```
cd /home/ubuntu/school-management-platform/backend
git pull origin master
npm install
npm run migrate                # REQUIRED: new table + columns. Raising inbox items breaks without it.
pm2 restart waynur-backend --update-env
cd ../frontend && npm install && npm run build
```

## What changed

### Parent assistant
| Bug | Fix |
|---|---|
| 1. No reply to voice notes | `routes/whatsapp.js` now handles `audio`. The voice note is downloaded, turned into text with Sarvam (`services/speechToText.js`, saaras:v4, Latin-script output), then handled exactly like a typed message (parent assistant, admissions, doubt bot). If it can't be understood, the parent gets "Voice note samajh nahi aaya, please likh ke bhejein" in their language. |
| 2. "kl aarav nhi aagega" not understood | New `utils/parentText.js` turns WhatsApp spellings into full words before intent and date matching (nhi/ni/nai→nahi, kl→kal, aagega/ayega→aayega, …). The leave regex is wider (absent hoga, nahi aa payega, school nahi jayegi, won't come, Hindi and Gurmukhi). The AI classifier prompt now includes Hinglish examples. |
| 3. "okh" → English reply | okh/okk/hmm/ji/achha/👍 now count as "thanks" (🙏). The doubt bot is told the chat's language (`generateAIHint(text, { lang })`). The chat language survives the 30-minute state reset, and an "ok" never switches it. |
| 4. Staff never told on WhatsApp | New `services/staffAlerts.js → notifyStaff()`. Talk-to-teacher and leave requests go to the class teacher. Complaints go to the principal, the operator and the class teacher. Safety goes to the same three. Unclear voice notes are handled the same way. Uses template `parent_message_alert`, falls back to text, and every send is logged. |

### Operator notifications
| ID | Fix |
|---|---|
| W-01 | The report no longer skips a school silently. Each reason ("turned off", "no number", "WhatsApp not connected") is logged and shown, and the heartbeat records "skipped" instead of "success". A **watchdog** in the 10-minute health loop checks that the 8 AM report was actually sent today by 8:15. If not, it retries once, then raises a High item and emails the principal. The 7:30 plan gets the same check at 7:45. A new **Control Center → Daily report → WhatsApp delivery** panel shows the last send and its status, has a "Send report now" button, and states why nothing is going out. |
| W-02 | Daily report numbers and principal/operator staff numbers are now routed **before** the fee collector flow. That flow is why "approve payroll … \| 3" got a request for a cash receipt photo. New commands: `LIST`, `APPROVE 2`, `SNOOZE 2`, `DONE 2`, `OPEN 2`, `YES`/`NO`. "approve payroll for 2026-11 \| 3" is understood. Approving always asks for confirmation first, e.g. "Approve 2026-11 payroll: ₹27,200 for 1 staff? Reply YES". Payroll can only be approved from the principal's number. Any other text goes to Ask AI, as the Ask AI page promises. |
| W-03/04 | High and critical inbox items are pushed to the operator the moment they're raised. Critical items also go to the principal. Medium items come in a 1 PM and a 6 PM round-up. From 9 PM to 7 AM only critical items are pushed; held items go out at 7 AM. There's a toggle in Daily report settings. |
| W-05 | A parent message that Meta fails to deliver becomes a High inbox item naming the parent and the child, with what the error means and what to do. This also triggers an instant operator alert. |
| W-06 | Automation lights are now per school. **Off** means not set up or not on this school's plan (GPS, biometric, AI features). **No activity** means an event-driven job has been silent too long (e.g. "No absence alerts for 63 days: is attendance being marked?"). The report and plan show **red** when not delivered on time. |
| W-07 | Open items not seen for 21 days close themselves. The number of days is configurable; critical and payroll items are excluded. Old "0 staff, ₹0" payroll items are closed by the migration. Items older than 14 days no longer go into the daily plan's top 3, and empty payroll runs aren't suggested. |
| W-08 | At 10 AM Mon–Sat, any class with no attendance raises a High alert (pushed to WhatsApp). Days marked as holidays in Events are skipped. |
| W-09 | Alerts have Approve / Snooze / Done buttons and a deep link to the item. Plan items are numbered and say "Reply APPROVE 1". The old "APPROVE <database id>" replies still work. |
| W-10 | New `staff_whatsapp_messages` table. Every outgoing and incoming staff message gets an Activity log row under "Messages sent", and Meta status updates it to sent / delivered / read / failed. |
| W-11/12 | The report has a fixed order and wording, with "Open issues now: 8 (4 high, 4 medium)" first. It uses the same count as the inbox at send time and ends with "Reply LIST". AI rewording is off. |
| W-13 | "Send to WhatsApp now" (plan) and "Send report now" ask before sending the same thing twice. |
| W-14 | The Needs attention list defaults to the latest week that was checked, even when nobody was flagged, instead of staying on 2026-W42. |
| W-15 | The template stays English. The Hinglish option only changes the report text inside it, which sends fine; the setting now says so. |

## Tests
- `npm test`: 207 pass, including new `tests/opsWhatsApp.test.js` and new Hinglish cases in `tests/parentAssistant.test.js`
- `tests/e2e-whatsappFixes.mjs` (throwaway DB, mock Meta + Sarvam): all 32 checks pass, covering every item in both reports' retest checklists

## Retest on Waynur Public School after deploy
1. Voice note "Aarav kal nahi aayega" → leave created, Hinglish confirmation. A mumbled voice note → "please likh ke bhejein".
2. `kl aarav nhi aagega`, `aj beta ni ayega`, `parso riya school nahi jayegi` → leave created on the right date. The class teacher gets a WhatsApp.
3. During a Hinglish chat send `okh` / `hmm` → 🙏. Ask something after 30 min → still Hinglish.
4. "class teacher se baat karni hai" → class teacher's WhatsApp. "shikayat karni hai" → principal + operator.
5. From the principal's number: `LIST` → numbered items. `APPROVE <payroll n>` → confirmation → `YES` → payroll approved.
6. Send to a number that isn't on WhatsApp → operator alert within a minute.
7. Next morning: the 8 AM report and 7:30 plan arrive; Daily report → WhatsApp delivery shows "delivered".
8. Skip attendance for one class → alert at 10 AM.
