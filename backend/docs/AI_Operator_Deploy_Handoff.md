# AI operator (Dec 12): deploy handoff (Hinglish)

## Kya badla
Ab tak Control Center ka har item operator ko khud dekhna padta tha. Ab **AI operator** dekhta hai ki operator har tarah ke item ke saath kya karta hai, aur usse seekhta hai:

| Kya dekha | AI operator kya karta hai |
|---|---|
| Ek hi tarah ka low/medium item 45 din mein 5+ baar dismiss hua, ek baar bhi fix/action nahi | Inbox mein ek sawaal: "Kya ye apne aap close ho sakte hain?" Approve kiya to 90 din tak naye wale khud close (record mein rehte hain, WhatsApp pe nahi aate) |
| Kisi item ka one-tap action (abhi sirf "Tell the class teachers") 4+ baar chalaya, kabhi dismiss nahi | Sawaal: "Kya Waynur ye khud kar de?" Approve kiya to aage se automatic, har baar record |
| Automatic action 2 baar fail | Khud band, item phir operator ke paas, inbox mein batata hai |
| Operator ne sawaal dismiss kiya | Matlab "nahi". 60 din tak dobara nahi poochega |

Safety:
- High aur critical item kabhi khud close nahi hote.
- Safety, complaint, parent takeover, admission callback, payroll, billing kabhi quiet nahi hote.
- Payroll approve, parent takeover, certificate approve kabhi automatic nahi.
- Din mein max 1 naya sawaal, ek time pe ek hi sawaal, din mein max 10 automatic actions per school.
- Control Center home pe "What the AI operator learned" section: har seekhi hui cheez + "Send these to me again" button.
- Sawaal medium item hai, to 1 PM / 6 PM WhatsApp round-up mein bhi aata hai: `APPROVE n` phir `YES`.

## Files
- `backend/services/aiOperator.js` (naya): seekhna, sawaal, auto action, journal
- `backend/utils/opsPattern.js` (naya): kaunse items "ek hi tarah" ke hain
- `backend/services/opsService.js`: quiet kiye gaye low/medium items closed save hote hain, push nahi
- `backend/workers/healthCheck.js`: har ghante AI operator chalta hai (health loop ke andar, Redis band ho tab bhi)
- `backend/routes/ops.js`: `GET /api/ops/ai-operator`, `POST /api/ops/ai-operator/patterns/:id/watch`
- `backend/models/schema.sql`: 2 nayi tables (`ai_operator_patterns`, `ai_operator_log`) + automation registry row. Sirf additive.
- `frontend/src/components/ops/AiOperatorLearned.jsx` (naya) + `OpsOverview.jsx`

## Server steps (EC2)
```bash
# 1) Backup
pg_dump "$DATABASE_URL" > ~/backup-before-ai-operator-$(date +%F).sql

# 2) Backend
cd /home/ubuntu/school-management-platform/backend
git fetch origin && git checkout master && git pull origin master
npm install
npm run migrate                       # 2 nayi tables banengi, purana data same
pm2 restart waynur-backend --update-env

# 3) Frontend
cd /home/ubuntu/school-management-platform/frontend
npm install
npm run build                         # nginx wahi dist serve karta hai
```
Koi naya env var nahi, koi naya WhatsApp template nahi.

## Deploy ke baad check
1. `pm2 logs waynur-backend --lines 50` mein `[ai-operator]` error nahi hona chahiye.
2. Control Center → Automations mein "AI operator (learns from your inbox choices)" ~1 ghante baad green.
3. Jab tak kuch seekha nahi, home pe naya section nahi dikhega. Normal hai.

## Rollback
```bash
cd /home/ubuntu/school-management-platform && git checkout <purana commit>
cd backend && pm2 restart waynur-backend --update-env
cd ../frontend && npm run build
```
Nayi tables rehne do; purana code unhe use nahi karta. Sab quiet band karne ke liye bina rollback:
`UPDATE ai_operator_patterns SET mode = 'watch', auto_action = NULL;`
