import { Worker } from 'bullmq';
import { connection } from '../config/queue.js';
import { recordRun } from '../services/opsService.js';
import { runDailyDigest } from '../services/dailyDigest.js';
import { runMidDayDigest } from '../services/opsAlerts.js';

// The report itself lives in services/dailyDigest.js; re-exported here for
// older imports.
export { sanitizeTemplateParam, fallbackDigestLine, buildDigestFacts, runDailyDigest } from '../services/dailyDigest.js';

const worker = new Worker(
  'OpsDigestQueue',
  async (job) => {
    if (job.name === 'dailyDigest') return runDailyDigest();
    if (job.name === 'mediumDigest') return runMidDayDigest();
    console.warn(`Unknown job name on OpsDigestQueue: ${job.name}`);
  },
  { connection }
);

// Platform-level heartbeat. "success" only when something was actually
// sent (or there was genuinely nothing to send); a run that skipped every
// school records "skipped" with the reasons, so "ran 10 h ago" can no longer
// hide a report that went nowhere (W-01 / W-06).
worker.on('completed', (job, rv) => {
  const key = job?.name === 'mediumDigest' ? 'ops_midday_digest' : 'ops_daily_digest';
  const status = rv?.failed && !rv?.sent ? 'failed' : !rv?.sent && rv?.skipped ? 'skipped' : rv?.failed ? 'partial' : 'success';
  recordRun({ key, status, itemsTotal: (rv?.sent || 0) + (rv?.failed || 0), itemsSucceeded: rv?.sent || 0, itemsFailed: rv?.failed || 0, errorSummary: rv?.reasons?.length ? rv.reasons.join('; ').slice(0, 500) : null, meta: rv || {} });
});
worker.on('failed', (job, err) => {
  console.error(`OpsDigestQueue job ${job?.id} failed:`, err.message);
  recordRun({ key: job?.name === 'mediumDigest' ? 'ops_midday_digest' : 'ops_daily_digest', status: 'failed', errorSummary: err.message });
});

export default worker;
