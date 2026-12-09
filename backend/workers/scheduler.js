import { guidanceQueue, teacherAttendanceQueue, gpsPollQueue, libraryQueue, feeReminderQueue, pettyCashReminderQueue, staffLeaveReminderQueue, teachingReminderQueue, lowAttendanceAlertQueue, eventReminderQueue, performanceDriftQueue, weeklyProgressSummaryQueue, recurringDoubtQueue, opsDigestQueue, admissionFollowupQueue, substitutionQueue, payrollQueue, certificateQueue, aiAutomationQueue } from '../config/queue.js';

// Every clock-time job runs on India time regardless of the server's own
// timezone (EC2 defaults to UTC, which made the "7 AM" teacher nudge fire
// at 12:30 PM IST, fee reminders at 2:30 PM, and so on).
const CRON_TZ = process.env.CRON_TZ || 'Asia/Kolkata';

// Adding `tz` changes BullMQ's repeat key, so the old timezone-less
// repeatables already stored in Redis would keep firing alongside the new
// ones (every job twice a day). Remove any clock-time repeatable that has no
// timezone before the schedule*() functions re-register them. Idempotent:
// after the first run there is nothing left to remove.
export async function purgeTimezonelessRepeatables() {
  const queues = [guidanceQueue, teacherAttendanceQueue, libraryQueue, feeReminderQueue, pettyCashReminderQueue, staffLeaveReminderQueue, lowAttendanceAlertQueue, eventReminderQueue, performanceDriftQueue, weeklyProgressSummaryQueue, recurringDoubtQueue, aiAutomationQueue, opsDigestQueue, payrollQueue];
  let removed = 0;
  for (const q of queues) {
    const jobs = await q.getRepeatableJobs();
    for (const j of jobs) {
      if (j.pattern && !j.tz) {
        await q.removeRepeatableByKey(j.key);
        removed += 1;
      }
    }
  }
  if (removed) console.log(`Removed ${removed} timezone-less repeatable job(s); re-registering on ${CRON_TZ}.`);
  return removed;
}

// The worker only reacts to jobs that land on GuidanceQueue — nothing put
// any there before. This registers a repeatable job so it actually fires
// every morning instead of the worker sitting idle forever.
export async function scheduleDailyGuidance() {
  await guidanceQueue.add(
    'dailyNudge',
    {},
    {
      repeat: { pattern: process.env.GUIDANCE_CRON || '0 7 * * *', tz: CRON_TZ }, // 7:00 AM daily, India time
      removeOnComplete: true,
      jobId: 'daily-guidance-nudge', // prevents duplicate repeatables on restart
    }
  );
  console.log('Daily guidance job scheduled.');
}

// Rolls up the day's raw punch events into teacher_attendance_daily, once a
// day late at night so the day's punches are all in.
export async function scheduleTeacherAttendanceAggregation() {
  await teacherAttendanceQueue.add(
    'aggregateDaily',
    {},
    {
      repeat: { pattern: process.env.ATTENDANCE_AGGREGATION_CRON || '0 22 * * *', tz: CRON_TZ }, // 10:00 PM daily
      removeOnComplete: true,
      jobId: 'daily-teacher-attendance-aggregation',
    }
  );
  console.log('Daily teacher attendance aggregation job scheduled.');
}

// Marks overdue books and sends a due/overdue WhatsApp digest to every
// registered library contact — mirrors the daily guidance job's pattern.
export async function scheduleLibraryDigest() {
  await libraryQueue.add(
    'dailyLibraryDigest',
    {},
    {
      repeat: { pattern: process.env.LIBRARY_DIGEST_CRON || '0 8 * * *', tz: CRON_TZ }, // 8:00 AM daily
      removeOnComplete: true,
      jobId: 'daily-library-digest',
    }
  );
  console.log('Daily library digest job scheduled.');
}

// Automatic fee-payment reminders — mirrors the daily library digest job's
// pattern. 9:00 AM (after the library digest at 8:00) so a school's morning
// WhatsApp sends don't all land in the exact same minute.
export async function scheduleFeeReminders() {
  await feeReminderQueue.add(
    'dailyFeeReminders',
    {},
    {
      repeat: { pattern: process.env.FEE_REMINDER_CRON || '0 9 * * *', tz: CRON_TZ }, // 9:00 AM daily
      removeOnComplete: true,
      jobId: 'daily-fee-reminders',
    }
  );
  console.log('Daily fee reminder job scheduled.');
}

// Petty cash pending reminder — 9:30 AM, after the fee reminder job.
export async function schedulePettyCashReminders() {
  await pettyCashReminderQueue.add(
    'dailyPettyCashReminders',
    {},
    {
      repeat: { pattern: process.env.PETTY_CASH_REMINDER_CRON || '30 9 * * *', tz: CRON_TZ }, // 9:30 AM daily
      removeOnComplete: true,
      jobId: 'daily-petty-cash-reminders',
    }
  );
  console.log('Daily petty cash reminder job scheduled.');
}

// Staff leave pending reminder — 10:00 AM, after the petty cash reminder job.
export async function scheduleStaffLeaveReminders() {
  await staffLeaveReminderQueue.add(
    'dailyStaffLeaveReminders',
    {},
    {
      repeat: { pattern: process.env.STAFF_LEAVE_REMINDER_CRON || '0 10 * * *', tz: CRON_TZ }, // 10:00 AM daily
      removeOnComplete: true,
      jobId: 'daily-staff-leave-reminders',
    }
  );
  console.log('Daily staff leave reminder job scheduled.');
}

// Polls every ~10 min for timetable periods about to start and reminds the
// assigned teacher — see workers/teachingReminderWorker.js for why this
// polls timetable_slots/lesson_plans instead of extending the existing
// (daily, not period-aware, and — per schema.sql's note — effectively
// broken today) GuidanceQueue/dailyGuidanceWorker.js.
export async function scheduleTeachingReminders() {
  await teachingReminderQueue.add(
    'checkUpcomingClasses',
    {},
    {
      repeat: { every: 10 * 60 * 1000 },
      removeOnComplete: true,
      jobId: 'teaching-reminder-poll',
    }
  );
  console.log('Upcoming-class teacher reminder polling job scheduled.');
}

// Low-attendance rolling-threshold check — weekly (Monday morning) rather
// than daily, since the underlying percentage barely moves day to day and
// a daily check would just be re-querying the same slow-moving number.
export async function scheduleLowAttendanceAlerts() {
  await lowAttendanceAlertQueue.add(
    'weeklyLowAttendanceCheck',
    {},
    {
      repeat: { pattern: process.env.LOW_ATTENDANCE_ALERT_CRON || '15 8 * * 1', tz: CRON_TZ }, // Monday 8:15 AM
      removeOnComplete: true,
      jobId: 'weekly-low-attendance-check',
    }
  );
  console.log('Weekly low-attendance alert job scheduled.');
}

// Upcoming-event parent reminder — daily, 8:45 AM (after the other morning jobs).
export async function scheduleEventReminders() {
  await eventReminderQueue.add(
    'dailyEventReminders',
    {},
    {
      repeat: { pattern: process.env.EVENT_REMINDER_CRON || '45 8 * * *', tz: CRON_TZ }, // 8:45 AM daily
      removeOnComplete: true,
      jobId: 'daily-event-reminders',
    }
  );
  console.log('Daily event reminder job scheduled.');
}

// Weekly performance-snapshot computation, Sunday night (after the school
// week ends) so the Principal Dashboard has fresh drift flags Monday morning.
export async function schedulePerformanceDrift() {
  await performanceDriftQueue.add(
    'weeklyPerformanceSnapshot',
    {},
    {
      repeat: { pattern: process.env.PERFORMANCE_DRIFT_CRON || '0 20 * * 0', tz: CRON_TZ }, // Sunday 8:00 PM
      removeOnComplete: true,
      jobId: 'weekly-performance-snapshot',
    }
  );
  console.log('Weekly performance drift snapshot job scheduled.');
}

// Weekly class-progress summary to parents — Sunday 8:30 PM, after the
// performance drift job (they share some of the same underlying data,
// running back-to-back keeps both reads close to the same week boundary).
export async function scheduleWeeklyProgressSummaries() {
  await weeklyProgressSummaryQueue.add(
    'weeklyClassSummaries',
    {},
    {
      repeat: { pattern: process.env.WEEKLY_SUMMARY_CRON || '30 20 * * 0', tz: CRON_TZ }, // Sunday 8:30 PM
      removeOnComplete: true,
      jobId: 'weekly-class-progress-summaries',
    }
  );
  console.log('Weekly class-progress summary job scheduled.');
}

// Recurring-doubt notification — Monday 11:00 AM, spaced away from the
// other morning jobs (9:00/9:30/10:00) so a school's WhatsApp sends don't
// all cluster in one window.
export async function scheduleRecurringDoubtCheck() {
  await recurringDoubtQueue.add(
    'weeklyRecurringDoubtCheck',
    {},
    {
      repeat: { pattern: process.env.RECURRING_DOUBT_CRON || '0 11 * * 1', tz: CRON_TZ }, // Monday 11:00 AM
      removeOnComplete: true,
      jobId: 'weekly-recurring-doubt-check',
    }
  );
  console.log('Weekly recurring-doubt check job scheduled.');
}

// Polls pull-based-vendor buses every 30s for their current location.
export async function scheduleGpsPolling() {
  await gpsPollQueue.add(
    'pollBuses',
    {},
    {
      repeat: { every: 30 * 1000 },
      removeOnComplete: true,
      jobId: 'gps-poll-buses',
    }
  );
  console.log('GPS bus polling job scheduled.');
}

// Operator Control Center daily digest. Pinned to IST explicitly (tz) so
// it lands at 8 AM for the school regardless of the server's own timezone
// — an EC2/Render box is often UTC, where a bare '0 8 * * *' would fire
// at 1:30 PM IST.
export async function scheduleOpsDailyDigest() {
  await opsDigestQueue.add(
    'dailyDigest',
    {},
    {
      repeat: { pattern: process.env.OPS_DIGEST_CRON || '0 8 * * *', tz: 'Asia/Kolkata' },
      removeOnComplete: true,
      jobId: 'ops-daily-digest',
    }
  );
  // Medium inbox items in one 1 PM and one 6 PM WhatsApp round-up (high
  // items are pushed instantly; see services/opsAlerts.js).
  for (const [pattern, jobId] of [[process.env.OPS_MIDDAY_CRON || '0 13 * * 1-6', 'ops-midday-digest-1pm'], [process.env.OPS_EVENING_CRON || '0 18 * * 1-6', 'ops-midday-digest-6pm']]) {
    await opsDigestQueue.add('mediumDigest', {}, { repeat: { pattern, tz: 'Asia/Kolkata' }, removeOnComplete: true, jobId });
  }
  console.log('Operator daily digest job scheduled (8:00 AM IST), round-ups at 1 PM and 6 PM.');
}

// Admission follow-ups + campus-visit reminders, every 30 min. The worker
// itself decides what is due, so the exact tick time doesn't matter.
export async function scheduleAdmissionFollowups() {
  await admissionFollowupQueue.add('admissionFollowups', {}, { repeat: { every: 30 * 60 * 1000 }, removeOnComplete: true, jobId: 'admission-followups' });
  console.log('Admission follow-up job scheduled (every 30 min).');
}

// Substitution planner, every 15 min. Cheap when nobody is absent.
export async function scheduleSubstitutions() {
  await substitutionQueue.add('planSubstitutions', {}, { repeat: { every: 15 * 60 * 1000 }, removeOnComplete: true, jobId: 'substitution-planner' });
  console.log('Substitution planner scheduled (every 15 min).');
}

// Payroll draft on the 25th at 10 AM IST, so the principal has days to review.
export async function schedulePayroll() {
  await payrollQueue.add('preparePayroll', {}, { repeat: { pattern: process.env.PAYROLL_CRON || '0 10 25 * *', tz: 'Asia/Kolkata' }, removeOnComplete: true, jobId: 'payroll-prepare' });
  console.log('Monthly payroll preparation scheduled (25th, 10 AM IST).');
}

export async function scheduleCertificates() {
  await certificateQueue.add('processCertificates', {}, { repeat: { every: 10 * 60 * 1000 }, removeOnComplete: true, jobId: 'certificate-issuing' });
  console.log('Certificate issuing scheduled (every 10 min).');
}

// AI automation roadmap, phases 1–2. Early-warning and note drafts run
// Sunday night after the week's data is in (and after the 8 PM drift / 8:30 PM
// class summary jobs); the principal's plan lands at 7:30 AM Monday–Saturday,
// before the 8 AM digest; approved parent notes are sent every 30 minutes
// (the sender itself only sends between 8 AM and 8 PM India time).
export async function scheduleAiAutomations() {
  const jobs = [
    ['weeklyEarlyWarning', { pattern: process.env.EARLY_WARNING_CRON || '0 21 * * 0', tz: CRON_TZ }, 'ai-weekly-early-warning'],
    ['dailyPrincipalPlan', { pattern: process.env.DAILY_PLAN_CRON || '30 7 * * 1-6', tz: CRON_TZ }, 'ai-daily-principal-plan'],
    ['draftProgressNotes', { pattern: process.env.PROGRESS_NOTES_CRON || '30 21 * * 0', tz: CRON_TZ }, 'ai-draft-progress-notes'],
    ['sendProgressNotes', { every: 30 * 60 * 1000 }, 'ai-send-progress-notes'],
  ];
  for (const [name, repeat, jobId] of jobs) {
    await aiAutomationQueue.add(name, {}, { repeat, removeOnComplete: true, jobId });
  }
  console.log('AI automations scheduled (early-warning, daily plan, parent notes).');
}
