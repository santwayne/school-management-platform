-- ============================================================
-- School Management Platform — Full Schema
-- Multi-tenant: every table is scoped by school_id (directly or
-- via a parent FK chain) so queries must always filter on it.
-- ============================================================

-- ---------- Core entities ----------
CREATE TABLE IF NOT EXISTS schools (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE schools ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';
ALTER TABLE schools ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(20);

CREATE TABLE IF NOT EXISTS super_admins (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS teachers (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    phone VARCHAR(20) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'teacher', -- 'teacher' | 'principal' | 'accountant' | 'librarian' | 'operator'
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS classes (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    name VARCHAR(50) NOT NULL
);

CREATE TABLE IF NOT EXISTS subjects (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    UNIQUE (school_id, name)
);

CREATE TABLE IF NOT EXISTS class_subject_teachers (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject_id INT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    UNIQUE (class_id, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_cst_teacher ON class_subject_teachers(teacher_id);

CREATE TABLE IF NOT EXISTS parents (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    phone VARCHAR(20) NOT NULL,
    preferred_language VARCHAR(10) DEFAULT 'hi', -- 'hi' | 'pa' | 'en'
    opt_in_status VARCHAR(20) NOT NULL DEFAULT 'OPTED_OUT', -- hard compliance gate
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS students (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT REFERENCES classes(id),
    parent_id INT REFERENCES parents(id),
    name VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Lightweight student portal login (no email — students log in with a short
-- login_id, e.g. roll number, plus a 4-6 digit PIN). Added via ALTER so the
-- migration also works against an already-deployed students table.
ALTER TABLE students ADD COLUMN IF NOT EXISTS login_id VARCHAR(20) UNIQUE;
ALTER TABLE students ADD COLUMN IF NOT EXISTS pin_hash VARCHAR(255);
ALTER TABLE students ADD COLUMN IF NOT EXISTS grade VARCHAR(20);

-- ---------- Attendance & escalation (Phase 1) ----------
CREATE TABLE IF NOT EXISTS attendance (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    status VARCHAR(20) NOT NULL, -- 'present' | 'absent' | 'late'
    marked_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (student_id, date)
);

CREATE TABLE IF NOT EXISTS notification_log (
    id SERIAL PRIMARY KEY,
    attendance_id INT REFERENCES attendance(id) ON DELETE CASCADE,
    parent_id INT REFERENCES parents(id),
    type VARCHAR(20) NOT NULL, -- 'whatsapp' | 'voice'
    status VARCHAR(50) NOT NULL DEFAULT 'SENT', -- SENT | FAILED | REPLIED | ESCALATED
    replied_at TIMESTAMP,
    sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS call_outcomes (
    id SERIAL PRIMARY KEY,
    notification_log_id INT REFERENCES notification_log(id) ON DELETE CASCADE,
    vapi_call_id VARCHAR(255),
    outcome VARCHAR(50), -- 'answered' | 'no_answer' | 'voicemail' | 'failed'
    transcript TEXT,
    duration_seconds INT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------- Teacher guidance & performance (Phase 3) ----------
CREATE TABLE IF NOT EXISTS syllabus_calendar (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id),
    subject_id VARCHAR(50) NOT NULL,
    chapter_id VARCHAR(50) NOT NULL,
    target_start_date DATE NOT NULL,
    target_end_date DATE NOT NULL
);
ALTER TABLE syllabus_calendar ADD COLUMN IF NOT EXISTS teacher_id INT REFERENCES teachers(id);
ALTER TABLE syllabus_calendar ADD COLUMN IF NOT EXISTS chapter_name VARCHAR(255);

CREATE TABLE IF NOT EXISTS syllabus_progress (
    id SERIAL PRIMARY KEY,
    chapter_id VARCHAR(50) NOT NULL,
    class_id INT NOT NULL REFERENCES classes(id),
    teacher_id INT REFERENCES teachers(id),
    marked_complete_date DATE
);

CREATE TABLE IF NOT EXISTS homework_suggestions (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    chapter_id VARCHAR(50) NOT NULL,
    suggested_text TEXT NOT NULL,
    source VARCHAR(20) NOT NULL DEFAULT 'ai', -- 'ai' | 'admin'
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS performance_snapshots (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT REFERENCES classes(id),
    teacher_id INT REFERENCES teachers(id), -- nullable: class-level snapshot
    subject_id VARCHAR(50),
    period VARCHAR(20) NOT NULL, -- e.g. '2026-W27'
    metrics JSONB NOT NULL DEFAULT '{}',
    flagged BOOLEAN NOT NULL DEFAULT FALSE,
    flag_reason TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------- AI Home Tutor sessions (web/mobile "Ask for Help" panel) ----------
-- Separate from student_doubts (which is the WhatsApp single-shot hint flow).
-- Each row is one homework session with the full back-and-forth so the
-- tutor keeps context (what step the student is on, what they already tried).
CREATE TABLE IF NOT EXISTS tutor_sessions (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    subject VARCHAR(100),
    grade VARCHAR(20),
    conversation_history JSONB NOT NULL DEFAULT '[]',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_tutor_sessions_student ON tutor_sessions(student_id);


ALTER TABLE teachers ADD COLUMN IF NOT EXISTS whatsapp_number VARCHAR(20);
ALTER TABLE teachers ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS whatsapp_opt_in_status VARCHAR(20) NOT NULL DEFAULT 'OPTED_OUT';

CREATE TABLE IF NOT EXISTS class_notes (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id),
    subject_id INT REFERENCES subjects(id),
    teacher_id INT NOT NULL REFERENCES teachers(id),
    title VARCHAR(255) NOT NULL,
    body_text TEXT,
    attachment_url TEXT,
    sent_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS class_note_deliveries (
    id SERIAL PRIMARY KEY,
    note_id INT NOT NULL REFERENCES class_notes(id) ON DELETE CASCADE,
    parent_id INT NOT NULL REFERENCES parents(id),
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED_NOT_OPTED_IN'
    sent_at TIMESTAMP
);

-- ---------- School bus GPS tracking (multi-vendor) ----------
CREATE TABLE IF NOT EXISTS buses (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    route_name VARCHAR(100),
    vehicle_number VARCHAR(50),
    driver_name VARCHAR(255),
    driver_phone VARCHAR(20),
    gps_vendor VARCHAR(50), -- free text, e.g. 'generic_poll' | 'trackmybus' | 'traxroot'
    vendor_device_id VARCHAR(100),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
-- ---------- Transport GPS — production connection details ----------
-- webhook_token is real per-bus auth for push vendors (previously the
-- webhook route reused vendor_device_id as the "token", which meant anyone
-- who knew a bus's device id could post fake locations — this closes that).
-- The vendor_api_* / vendor_field_* columns back a generic REST-polling
-- adapter that works with most vendors' "get current location" endpoints
-- without needing bespoke code per vendor.
ALTER TABLE buses ADD COLUMN IF NOT EXISTS webhook_token VARCHAR(64);
ALTER TABLE buses ADD COLUMN IF NOT EXISTS vendor_api_base_url TEXT;
ALTER TABLE buses ADD COLUMN IF NOT EXISTS vendor_api_key TEXT;
ALTER TABLE buses ADD COLUMN IF NOT EXISTS vendor_lat_path VARCHAR(100) DEFAULT 'lat';
ALTER TABLE buses ADD COLUMN IF NOT EXISTS vendor_lng_path VARCHAR(100) DEFAULT 'lng';
ALTER TABLE buses ADD COLUMN IF NOT EXISTS vendor_speed_path VARCHAR(100);
ALTER TABLE buses ADD COLUMN IF NOT EXISTS vendor_timestamp_path VARCHAR(100);
ALTER TABLE buses ADD COLUMN IF NOT EXISTS last_poll_status VARCHAR(20); -- 'ok' | 'error'
ALTER TABLE buses ADD COLUMN IF NOT EXISTS last_poll_error TEXT;
ALTER TABLE buses ADD COLUMN IF NOT EXISTS last_poll_at TIMESTAMP;

CREATE TABLE IF NOT EXISTS bus_location_log (
    id SERIAL PRIMARY KEY,
    bus_id INT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
    latitude NUMERIC(9,6) NOT NULL,
    longitude NUMERIC(9,6) NOT NULL,
    speed_kmh NUMERIC(5,1),
    recorded_at TIMESTAMP NOT NULL,
    raw_payload JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bus_location_bus_time ON bus_location_log(bus_id, recorded_at DESC);

-- ---------- Teacher biometric attendance (multi-vendor) ----------
CREATE TABLE IF NOT EXISTS biometric_devices (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    vendor VARCHAR(50) NOT NULL, -- 'zkteco' | 'csv_import' | etc — free text, no enum, so new vendors need no migration
    device_serial VARCHAR(100),
    label VARCHAR(100), -- e.g. "Main Gate"
    webhook_token VARCHAR(100) NOT NULL, -- shared secret the device/bridge script sends back, since devices can't hold a JWT
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS teacher_device_mapping (
    id SERIAL PRIMARY KEY,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    device_id INT NOT NULL REFERENCES biometric_devices(id) ON DELETE CASCADE,
    device_internal_id VARCHAR(100) NOT NULL, -- the enrollment/card ID the device itself uses
    UNIQUE (device_id, device_internal_id)
);

CREATE TABLE IF NOT EXISTS teacher_punch_events (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    device_id INT REFERENCES biometric_devices(id) ON DELETE SET NULL,
    punch_time TIMESTAMP NOT NULL,
    punch_type VARCHAR(10), -- 'in' | 'out' | 'unknown'
    raw_payload JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_punch_teacher_date ON teacher_punch_events(teacher_id, punch_time);

CREATE TABLE IF NOT EXISTS teacher_attendance_daily (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    date DATE NOT NULL,
    first_punch TIMESTAMP,
    last_punch TIMESTAMP,
    status VARCHAR(20) NOT NULL DEFAULT 'present', -- 'present' | 'absent' | 'half_day' | 'manual_override'
    corrected_by INT REFERENCES teachers(id),
    UNIQUE (teacher_id, date)
);

-- ---------- Homework & doubt solving (Phase 2) ----------
CREATE TABLE IF NOT EXISTS student_doubts (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    parent_id INT REFERENCES parents(id),
    student_id INT REFERENCES students(id),
    original_query TEXT,
    ai_response_hint TEXT,
    chapter_tag VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------- Fee / salary / petty cash (Phase 4, Tier 2) ----------
CREATE TABLE IF NOT EXISTS student_payment (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    amount_due NUMERIC(10,2) NOT NULL DEFAULT 0,
    amount_paid NUMERIC(10,2) NOT NULL DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (student_id)
);

CREATE TABLE IF NOT EXISTS student_payment_history (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    amount_paid NUMERIC(10,2) NOT NULL,
    payment_mode VARCHAR(50) NOT NULL,
    remarks TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
-- Cash-counter payment photo proof, for disputes ("I paid but it's not showing")
ALTER TABLE student_payment_history ADD COLUMN IF NOT EXISTS proof_photo_url TEXT;
ALTER TABLE student_payment_history ADD COLUMN IF NOT EXISTS collected_by INT REFERENCES teachers(id);

CREATE TABLE IF NOT EXISTS teacher_salary (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    monthly_amount NUMERIC(10,2) NOT NULL,
    UNIQUE (teacher_id)
);

CREATE TABLE IF NOT EXISTS teacher_salary_history (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    period VARCHAR(20) NOT NULL, -- e.g. '2026-07'
    amount_paid NUMERIC(10,2) NOT NULL,
    paid_on DATE,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- PENDING | PAID
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
-- The route's own NOT EXISTS check is a TOCTOU race — two /payroll/run
-- requests close together (e.g. an impatient double-click) could both pass
-- it before either commits, creating duplicate salary rows for the same
-- teacher+period. A real unique index closes that at the DB level;
-- CREATE UNIQUE INDEX IF NOT EXISTS also retrofits it onto an existing
-- table that was created before this constraint existed.
CREATE UNIQUE INDEX IF NOT EXISTS idx_salary_history_teacher_period ON teacher_salary_history(teacher_id, period);

CREATE TABLE IF NOT EXISTS petty_cash (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    requested_by VARCHAR(255) NOT NULL,
    amount NUMERIC(10,2) NOT NULL,
    purpose TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- PENDING | APPROVED | REJECTED
    approved_by VARCHAR(255),
    actioned_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
-- Receipt photo for a petty cash expense. Same convention as
-- student_payment_history.proof_photo_url: holds a base64 data string, not a
-- real URL, when it comes from the WhatsApp intake path (routes/whatsapp.js)
-- since there's no S3/file storage wired up for cash intake anywhere yet.
ALTER TABLE petty_cash ADD COLUMN IF NOT EXISTS receipt_photo_url TEXT;

CREATE TABLE IF NOT EXISTS petty_cash_history (
    id SERIAL PRIMARY KEY,
    petty_cash_id INT NOT NULL REFERENCES petty_cash(id) ON DELETE CASCADE,
    action VARCHAR(20) NOT NULL,
    actioned_by VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Optional per spec 8.3 — link only, no video storage
CREATE TABLE IF NOT EXISTS cctv_footage_url (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    label VARCHAR(255),
    url TEXT NOT NULL,
    recorded_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------- Premium AI add-on (Phase 5, Tier 3) ----------
CREATE TABLE IF NOT EXISTS generated_tests (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    subject_id VARCHAR(50) NOT NULL,
    chapter_id VARCHAR(50) NOT NULL,
    difficulty VARCHAR(20) NOT NULL,
    questions JSONB NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS test_rubrics (
    id SERIAL PRIMARY KEY,
    test_id INT NOT NULL REFERENCES generated_tests(id) ON DELETE CASCADE,
    question_num INT NOT NULL,
    correct_answer TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_graded_submissions (
    id SERIAL PRIMARY KEY,
    student_id INT NOT NULL REFERENCES students(id),
    test_id INT NOT NULL REFERENCES generated_tests(id),
    question_num INT NOT NULL,
    extracted_text TEXT,
    score NUMERIC(4,1),
    justification TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------- Indexes for the multi-tenant + hot-path queries ----------
CREATE INDEX IF NOT EXISTS idx_students_school ON students(school_id);
CREATE INDEX IF NOT EXISTS idx_parents_phone ON parents(phone);
CREATE INDEX IF NOT EXISTS idx_attendance_school_date ON attendance(school_id, date);
CREATE INDEX IF NOT EXISTS idx_notification_log_status ON notification_log(status);
CREATE INDEX IF NOT EXISTS idx_performance_flagged ON performance_snapshots(school_id, flagged);
CREATE INDEX IF NOT EXISTS idx_doubts_school ON student_doubts(school_id);

-- ---------- Billing (school-level plan view) ----------
ALTER TABLE schools ADD COLUMN IF NOT EXISTS plan VARCHAR(20) NOT NULL DEFAULT 'starter'; -- 'starter' | 'growth' | 'district'
ALTER TABLE schools ADD COLUMN IF NOT EXISTS plan_renews_at DATE;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS student_limit INT NOT NULL DEFAULT 100;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS accountant_seat_limit INT NOT NULL DEFAULT 0;
-- Real Razorpay Subscriptions billing (routes/billing.js POST /subscribe).
-- billing_status is informational only per product decision — a lapsed/
-- failed payment is surfaced to Super Admin, NOT auto-enforced (no access
-- restriction on 'past_due' in v1).
ALTER TABLE schools ADD COLUMN IF NOT EXISTS razorpay_subscription_id VARCHAR(100);
ALTER TABLE schools ADD COLUMN IF NOT EXISTS billing_status VARCHAR(20) NOT NULL DEFAULT 'active'; -- 'active' | 'pending_activation' | 'past_due' | 'cancelled'

-- ---------- Settings (branding, WhatsApp business number, notification prefs) ----------
CREATE TABLE IF NOT EXISTS school_settings (
    school_id INT PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE,
    logo_url TEXT,
    whatsapp_business_number VARCHAR(20),
    whatsapp_connected BOOLEAN NOT NULL DEFAULT FALSE,
    notify_attendance BOOLEAN NOT NULL DEFAULT TRUE,
    notify_homework BOOLEAN NOT NULL DEFAULT TRUE,
    notify_fees BOOLEAN NOT NULL DEFAULT TRUE,
    notify_payroll BOOLEAN NOT NULL DEFAULT TRUE,
    petty_cash_accountant_limit NUMERIC(10,2) NOT NULL DEFAULT 5000,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------- Communications (WhatsApp broadcast log) ----------
CREATE TABLE IF NOT EXISTS broadcasts (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    audience VARCHAR(50) NOT NULL, -- 'all_parents' | 'all_staff' | 'class:<id>' | 'student:<id>'
    audience_label VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    sent_by INT REFERENCES teachers(id),
    recipient_count INT NOT NULL DEFAULT 0,
    delivered_count INT NOT NULL DEFAULT 0,
    failed_count INT NOT NULL DEFAULT 0,
    sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_broadcasts_school ON broadcasts(school_id);

-- ---------- Reports (lightweight generation log for audit trail) ----------
CREATE TABLE IF NOT EXISTS report_generations (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    report_type VARCHAR(50) NOT NULL, -- 'attendance' | 'fees' | 'payroll'
    generated_by INT REFERENCES teachers(id),
    date_from DATE,
    date_to DATE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------- Grading (extend existing ai_graded_submissions with human review) ----------
ALTER TABLE ai_graded_submissions ADD COLUMN IF NOT EXISTS teacher_confirmed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ai_graded_submissions ADD COLUMN IF NOT EXISTS final_score NUMERIC(4,1);
ALTER TABLE ai_graded_submissions ADD COLUMN IF NOT EXISTS confirmed_by INT REFERENCES teachers(id);
ALTER TABLE ai_graded_submissions ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMP;

-- ---------- AI Grading — production hardening ----------
-- Rubrics now carry their own marks-out-of so scoring isn't hardcoded to /10.
ALTER TABLE test_rubrics ADD COLUMN IF NOT EXISTS max_marks NUMERIC(4,1) NOT NULL DEFAULT 10;
-- Tests need a title + class scoping to be manageable from a real UI list
-- (subject_id/chapter_id alone aren't enough to tell tests apart at a glance).
ALTER TABLE generated_tests ADD COLUMN IF NOT EXISTS title VARCHAR(255);
ALTER TABLE generated_tests ADD COLUMN IF NOT EXISTS class_id INT REFERENCES classes(id) ON DELETE SET NULL;
ALTER TABLE generated_tests ADD COLUMN IF NOT EXISTS created_by INT REFERENCES teachers(id);
-- Submissions store the actual answer-sheet image (base64) alongside the
-- OCR text so a teacher reviewing an AI score can see the original writing,
-- not just trust the extraction blind.
ALTER TABLE ai_graded_submissions ADD COLUMN IF NOT EXISTS answer_image_base64 TEXT;
ALTER TABLE ai_graded_submissions ADD COLUMN IF NOT EXISTS max_marks NUMERIC(4,1) NOT NULL DEFAULT 10;
ALTER TABLE ai_graded_submissions ADD COLUMN IF NOT EXISTS ocr_confidence VARCHAR(10); -- 'high' | 'medium' | 'low'
CREATE INDEX IF NOT EXISTS idx_graded_submissions_test ON ai_graded_submissions(test_id);

-- ---------- Student Portal: Homework, Notes, Progress, Rewards ----------
CREATE TABLE IF NOT EXISTS homework (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject_id VARCHAR(50) NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    due_date DATE,
    created_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_homework_class ON homework(class_id);

CREATE TABLE IF NOT EXISTS homework_completions (
    id SERIAL PRIMARY KEY,
    homework_id INT NOT NULL REFERENCES homework(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    completed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (homework_id, student_id)
);

CREATE TABLE IF NOT EXISTS student_notes (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL DEFAULT 'Untitled note',
    subject_id VARCHAR(50),
    content TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_student_notes_student ON student_notes(student_id);

-- ---------- Fee collectors + WhatsApp cash intake ----------
CREATE TABLE IF NOT EXISTS fee_collectors (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    whatsapp_number VARCHAR(20) NOT NULL UNIQUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Nothing here is ever auto-marked as a real payment. AI reads the slip photo
-- and proposes an amount/student match; a human (Accountant/Principal) must
-- confirm before it becomes a real student_payment_history row.
CREATE TABLE IF NOT EXISTS whatsapp_cash_intake (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    fee_collector_id INT NOT NULL REFERENCES fee_collectors(id),
    photo_base64 TEXT NOT NULL,
    ai_extracted_amount NUMERIC(10,2),
    ai_extracted_student_hint VARCHAR(255),
    matched_student_id INT REFERENCES students(id),
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- PENDING | CONFIRMED | REJECTED
    confirmed_amount NUMERIC(10,2),
    confirmed_by INT REFERENCES teachers(id),
    confirmed_at TIMESTAMP,
    payment_history_id INT REFERENCES student_payment_history(id),
    received_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_cash_school ON whatsapp_cash_intake(school_id);

-- ---------- Online fee payment links (Razorpay) ----------
-- reference_id is what makes "which parent paid" answerable — it's embedded
-- in the Razorpay link and comes back on the webhook, so payments never need
-- manual matching even when amounts collide.
CREATE TABLE IF NOT EXISTS fee_payment_links (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    amount NUMERIC(10,2) NOT NULL,
    reference_id VARCHAR(100) UNIQUE NOT NULL,
    razorpay_link_id VARCHAR(100),
    razorpay_link_url TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'CREATED', -- CREATED | PAID | EXPIRED | CANCELLED
    payment_history_id INT REFERENCES student_payment_history(id),
    created_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    paid_at TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fee_links_school ON fee_payment_links(school_id);

-- ---------- Staff leave management ----------
-- Balances are tracked per-teacher-per-year so a new academic year just
-- inserts a fresh row rather than needing a reset migration each time.
CREATE TABLE IF NOT EXISTS staff_leave_balances (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    year INT NOT NULL,
    leave_type VARCHAR(20) NOT NULL, -- 'casual' | 'sick' | 'earned'
    total_days NUMERIC(4,1) NOT NULL DEFAULT 0,
    used_days NUMERIC(4,1) NOT NULL DEFAULT 0,
    UNIQUE (teacher_id, year, leave_type)
);

CREATE TABLE IF NOT EXISTS staff_leave_requests (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    leave_type VARCHAR(20) NOT NULL, -- 'casual' | 'sick' | 'earned'
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    days_count NUMERIC(4,1) NOT NULL,
    reason TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- PENDING | APPROVED | REJECTED | CANCELLED
    reviewed_by INT REFERENCES teachers(id),
    reviewed_at TIMESTAMP,
    review_note TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_leave_requests_school ON staff_leave_requests(school_id);
CREATE INDEX IF NOT EXISTS idx_leave_requests_teacher ON staff_leave_requests(teacher_id);

-- ---------- Class timetable ----------
-- One row per (class, day, period). teacher_id/subject_id nullable so a
-- principal can lay out the grid (say, "Period 3") before assigning who
-- teaches it — matches how schools actually build a timetable in practice.
CREATE TABLE IF NOT EXISTS timetable_slots (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    day_of_week SMALLINT NOT NULL, -- 1=Monday .. 6=Saturday
    period_number SMALLINT NOT NULL,
    start_time TIME,
    end_time TIME,
    subject_id INT REFERENCES subjects(id) ON DELETE SET NULL,
    teacher_id INT REFERENCES teachers(id) ON DELETE SET NULL,
    room VARCHAR(50),
    UNIQUE (class_id, day_of_week, period_number)
);
CREATE INDEX IF NOT EXISTS idx_timetable_school ON timetable_slots(school_id);
CREATE INDEX IF NOT EXISTS idx_timetable_teacher ON timetable_slots(teacher_id);

-- ---------- School event calendar ----------
CREATE TABLE IF NOT EXISTS school_events (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    event_date DATE NOT NULL,
    end_date DATE, -- null for single-day events
    event_type VARCHAR(30) NOT NULL DEFAULT 'general', -- 'holiday' | 'exam' | 'ptm' | 'general' | 'sports' | 'other'
    audience VARCHAR(20) NOT NULL DEFAULT 'all', -- 'all' | 'staff' | 'students' | 'parents'
    created_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_events_school_date ON school_events(school_id, event_date);

-- ---------- Library management ----------
CREATE TABLE IF NOT EXISTS library_books (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    author VARCHAR(255),
    isbn VARCHAR(30),
    category VARCHAR(100),
    total_copies INT NOT NULL DEFAULT 1,
    available_copies INT NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_library_books_school ON library_books(school_id);

CREATE TABLE IF NOT EXISTS library_issues (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    book_id INT NOT NULL REFERENCES library_books(id) ON DELETE CASCADE,
    student_id INT REFERENCES students(id) ON DELETE CASCADE,
    teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE,
    issued_date DATE NOT NULL DEFAULT CURRENT_DATE,
    due_date DATE NOT NULL,
    returned_date DATE,
    fine_amount NUMERIC(8,2) DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'ISSUED', -- ISSUED | RETURNED | OVERDUE | LOST
    CHECK (student_id IS NOT NULL OR teacher_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_library_issues_school ON library_issues(school_id);
CREATE INDEX IF NOT EXISTS idx_library_issues_book ON library_issues(book_id);

-- Library contacts (librarian) — mirrors fee_collectors: no login, just a
-- registered WhatsApp number that receives AI-generated due/overdue alerts.
-- Registered by the Principal from the Library admin screen.
CREATE TABLE IF NOT EXISTS library_contacts (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    whatsapp_number VARCHAR(20) NOT NULL UNIQUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------- AI Tutor — Voice (Vapi) ----------
-- Single global row: super admin wires up the Vapi account once here, then
-- flips voice_tutor_enabled per school below as a plan feature — mirrors how
-- WayneRing's assistant config works, reused rather than rebuilt per-product.
CREATE TABLE IF NOT EXISTS ai_voice_tutor_config (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1), -- singleton row
    vapi_api_key TEXT,
    vapi_phone_number_id VARCHAR(100),
    assistant_id_english VARCHAR(100),
    assistant_id_hindi VARCHAR(100),
    assistant_id_punjabi VARCHAR(100),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ai_voice_tutor_call_log (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT REFERENCES students(id) ON DELETE SET NULL,
    phone VARCHAR(20) NOT NULL,
    subject VARCHAR(100),
    language VARCHAR(10) NOT NULL DEFAULT 'en',
    vapi_call_id VARCHAR(100),
    status VARCHAR(20) NOT NULL DEFAULT 'INITIATED', -- INITIATED | FAILED
    error TEXT,
    initiated_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_voice_tutor_log_school ON ai_voice_tutor_call_log(school_id);

ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS voice_tutor_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- ---------- WhatsApp connection — real verification instead of a checkbox ----------
-- whatsapp_connected now only flips TRUE once the entered number has proven
-- it can receive a message from our own WhatsApp Business number (OTP-style),
-- rather than the moment someone types a number into the settings form.
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS whatsapp_verify_code VARCHAR(10);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS whatsapp_verify_expires_at TIMESTAMP;

-- ---------- Communication (Feature Group 3) ----------
-- 3.1 Messages — extends the existing `broadcasts` log (rather than a
-- parallel table) into threaded class/individual messaging. `audience`
-- already used the 'class:<id>' / 'student:<id>' shape in its comment even
-- before anything sent to those targets, so thread_key just mirrors that
-- same value for rows that represent an addressable, replayable thread.
-- Mass blasts ('all_parents' / 'all_staff') stay thread_key = NULL — they're
-- one-off campaigns, not a conversation with a single class or family, and
-- keeping them out of thread_key keeps the Messages thread list from being
-- cluttered with entries nobody would click into as a "thread".
ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS thread_key VARCHAR(50);
CREATE INDEX IF NOT EXISTS idx_broadcasts_thread ON broadcasts(school_id, thread_key);

-- 3.2 Notifications — superseded by dashboard_notifications/
-- notification_templates (feature/whatsapp-notifications, see further down
-- this file) which landed a more complete generic notification center with
-- WhatsApp template integration. This branch's own `notifications` table
-- was never wired to anything after reconciling the two — intentionally not
-- created here to avoid an orphaned, unused table.

-- ---------- Lesson plans ----------
-- A teacher's per-class/subject lesson plan. attachment_url follows the same
-- convention as class_notes — a plain URL string, not real upload infra.
-- timetable_slot_id is a nullable link to a specific (day, period) cell so a
-- plan CAN be tied to a scheduled period, but most plans won't map 1:1 to a
-- slot, so it's optional. ON DELETE SET NULL keeps the plan intact if the
-- principal later reshapes the timetable grid.
CREATE TABLE IF NOT EXISTS lesson_plans (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject_id INT REFERENCES subjects(id) ON DELETE SET NULL,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    content TEXT,
    attachment_url TEXT,
    timetable_slot_id INT REFERENCES timetable_slots(id) ON DELETE SET NULL,
    plan_date DATE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_lesson_plans_school ON lesson_plans(school_id);
CREATE INDEX IF NOT EXISTS idx_lesson_plans_teacher ON lesson_plans(teacher_id);
CREATE INDEX IF NOT EXISTS idx_lesson_plans_class ON lesson_plans(class_id);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS whatsapp_pending_number VARCHAR(20);

-- ============================================================
-- Student & Teacher Profiles — shared master data (Phase 6)
-- ============================================================
-- These are ADDITIVE profile tables, not a replacement for students/teachers
-- (which stay the identity/login/FK anchor). Every other module should read
-- display data (photo, DOB, blood group, etc.) through profileService.js
-- rather than keeping its own copy.

-- One class can have a designated homeroom teacher, used to gate access to
-- a student's sensitive profile fields (blood group, medical notes, parent
-- contact) to that teacher specifically, not every teacher in the school.
ALTER TABLE classes ADD COLUMN IF NOT EXISTS class_teacher_id INT REFERENCES teachers(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS student_profiles (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL UNIQUE REFERENCES students(id) ON DELETE CASCADE,
    photo_url TEXT,
    date_of_birth DATE,
    gender VARCHAR(20),
    blood_group VARCHAR(10),
    address JSONB DEFAULT '{}',
    emergency_contact_phone VARCHAR(20),
    medical_notes TEXT, -- free text, e.g. allergies — optional, sensitive
    admission_date DATE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_student_profiles_school ON student_profiles(school_id);

-- A student can have 2+ rows here (father + mother, or a guardian). This is
-- deliberately separate from the existing `parents` table, which stays the
-- WhatsApp/notification identity (single row, opt_in_status, phone used for
-- the webhook lookup) — parent_profiles is richer display-only detail and
-- must never be joined into the compliance-gated whatsapp flows.
CREATE TABLE IF NOT EXISTS parent_profiles (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    relation VARCHAR(20) NOT NULL DEFAULT 'guardian', -- 'father' | 'mother' | 'guardian'
    name VARCHAR(255) NOT NULL,
    photo_url TEXT,
    phone VARCHAR(20),
    email VARCHAR(255),
    occupation VARCHAR(255),
    is_primary_contact BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_parent_profiles_student ON parent_profiles(student_id);

CREATE TABLE IF NOT EXISTS teacher_profiles (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL UNIQUE REFERENCES teachers(id) ON DELETE CASCADE,
    photo_url TEXT,
    date_of_birth DATE,
    gender VARCHAR(20),
    blood_group VARCHAR(10),
    address JSONB DEFAULT '{}',
    emergency_contact_phone VARCHAR(20),
    qualifications JSONB DEFAULT '[]',
    subjects_taught JSONB DEFAULT '[]',
    joining_date DATE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_teacher_profiles_school ON teacher_profiles(school_id);

-- ============================================================
-- Unified Notification Service (Phase 7)
-- ============================================================
-- IMPORTANT ADAPTATION FROM THE ORIGINAL SPEC: Waynur has no parent web
-- login (parents table has no password_hash — parents only ever interact via
-- WhatsApp). So for recipient_type='parent' the WhatsApp send *is* the
-- notification; there is no separate "parent dashboard feed" to build.
-- dashboard_notifications rows are still written for parents (so a future
-- parent portal wouldn't need a backfill), but the bell/feed UI only needs
-- wiring into the Staff (teacher/principal/accountant) and Student shells.
--
-- This is a NEW, general-purpose table — it is intentionally separate from
-- the existing `notification_log` table, which stays exactly as-is (it's
-- the attendance-specific absence-alert -> voice-escalation pipeline used by
-- workers/attendanceWorker.js and the WhatsApp webhook's REPLIED update;
-- don't repoint those at this new table).

CREATE TABLE IF NOT EXISTS notification_templates (
    id SERIAL PRIMARY KEY,
    school_id INT REFERENCES schools(id) ON DELETE CASCADE, -- NULL = global default, used when no school-specific override exists
    trigger_event VARCHAR(50) NOT NULL, -- 'attendance_marked' | 'fee_due' | 'fee_payment_confirmed' | 'homework_assigned' | 'exam_result' | 'activity_shared' | 'salary_credited'
    channel VARCHAR(20) NOT NULL DEFAULT 'both', -- 'whatsapp' | 'dashboard' | 'both'
    name VARCHAR(255) NOT NULL,
    -- Meta requires a pre-approved template for the first outbound message in
    -- a WhatsApp conversation window (see workers/attendanceWorker.js) — so
    -- whatsapp_template_name must match a template already approved in the
    -- WhatsApp Business Manager, and whatsapp_param_order lists the
    -- variable keys in the exact order that template's {{1}} {{2}} ... expect.
    whatsapp_template_name VARCHAR(100),
    whatsapp_param_order JSONB NOT NULL DEFAULT '[]',
    -- Dashboard copy uses our own {{var}} named placeholders (no Meta
    -- approval needed since it's just rendered in-app, not sent as a message).
    dashboard_title_template TEXT,
    dashboard_body_template TEXT,
    media_supported BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
-- Postgres treats every NULL as distinct under a plain UNIQUE constraint, so
-- a single UNIQUE(school_id, trigger_event) would silently allow duplicate
-- global (school_id IS NULL) templates. Two indexes instead: one for real
-- per-school overrides, one partial index enforcing exactly one global
-- default per trigger_event.
CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_templates_school_trigger
  ON notification_templates(school_id, trigger_event) WHERE school_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_templates_global_trigger
  ON notification_templates(trigger_event) WHERE school_id IS NULL;

-- One row per (notification attempt, recipient) — this single table doubles
-- as both the delivery log AND the dashboard bell feed (recipient_type +
-- recipient_id + is_read is exactly what the feed query needs), so we don't
-- need a separate notification_recipients table for the simple single-send
-- case. Batch sends (Activities module) just insert multiple rows sharing
-- a batch_key.
CREATE TABLE IF NOT EXISTS dashboard_notifications (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    template_id INT REFERENCES notification_templates(id) ON DELETE SET NULL,
    trigger_event VARCHAR(50) NOT NULL,
    recipient_type VARCHAR(20) NOT NULL, -- 'parent' | 'student' | 'staff'
    recipient_id INT NOT NULL, -- parents.id | students.id | teachers.id depending on recipient_type
    student_id INT REFERENCES students(id) ON DELETE CASCADE, -- context, nullable (e.g. staff salary notice has no student)
    channel_used VARCHAR(20) NOT NULL DEFAULT 'dashboard',
    title TEXT,
    body TEXT,
    payload_sent JSONB NOT NULL DEFAULT '{}',
    whatsapp_status VARCHAR(20) NOT NULL DEFAULT 'not_applicable', -- 'not_applicable' | 'queued' | 'sent' | 'failed'
    whatsapp_message_id VARCHAR(255),
    error_message TEXT,
    batch_key VARCHAR(100), -- e.g. 'activity:42' — groups a fan-out send for reporting
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    read_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    sent_at TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_dashboard_notif_recipient ON dashboard_notifications(school_id, recipient_type, recipient_id, is_read);
CREATE INDEX IF NOT EXISTS idx_dashboard_notif_batch ON dashboard_notifications(batch_key);

-- Deep-link target for the notification bell (e.g. a specific message
-- thread) — without this, every non-student-context notification fell back
-- to a generic /dashboard link regardless of what it was actually about.
ALTER TABLE dashboard_notifications ADD COLUMN IF NOT EXISTS link TEXT;

-- Seed a dashboard-only template for the Messages feature's principal ping
-- (feature/communication-messages-notifications) — no WhatsApp side, this
-- notification is purely an in-app "someone sent a message" alert.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, dashboard_title_template, dashboard_body_template)
SELECT NULL, 'new_message', 'dashboard', 'New Message', 'New message', '{{sender_name}} sent a message to {{audience_label}}'
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'new_message'
);

-- Seed dashboard-only templates for student leave approval (Feature Group 1)
-- — the class incharge gets pinged on submission, the student gets pinged
-- on approve/decline. Neither needs WhatsApp; both are in-app only.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, dashboard_title_template, dashboard_body_template)
SELECT NULL, 'student_leave_submitted', 'dashboard', 'Student Leave Submitted', 'New leave request', '{{student_name}} requested leave from {{from_date}} to {{to_date}}'
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'student_leave_submitted'
);
INSERT INTO notification_templates (school_id, trigger_event, channel, name, dashboard_title_template, dashboard_body_template)
SELECT NULL, 'student_leave_status_changed', 'dashboard', 'Leave Request Reviewed', 'Leave request {{status}}', 'Your leave request was {{status}}. {{review_note}}'
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'student_leave_status_changed'
);

-- Upgrade both student-leave events to dual-channel (dashboard + WhatsApp) so
-- the parent — added as a recipient in studentLeave.js — actually gets
-- pinged, per Item 2 of the Waynur build spec. UPDATE rather than a fresh
-- INSERT because idx_notif_templates_global_trigger only allows one global
-- row per trigger_event, and the dashboard-only row above may already exist
-- from an earlier run of this file. whatsapp_template_name strings need to
-- be pre-approved in WhatsApp Business Manager before they'll actually send,
-- same as every other template here.
UPDATE notification_templates
SET channel = 'both',
    whatsapp_template_name = 'leave_submitted_alert',
    whatsapp_param_order = '["student_name","from_date","to_date"]'::jsonb
WHERE school_id IS NULL AND trigger_event = 'student_leave_submitted' AND whatsapp_template_name IS NULL;

UPDATE notification_templates
SET channel = 'both',
    whatsapp_template_name = 'leave_status_update_alert',
    whatsapp_param_order = '["student_name","from_date","to_date","status"]'::jsonb
WHERE school_id IS NULL AND trigger_event = 'student_leave_status_changed' AND whatsapp_template_name IS NULL;

-- Fix for databases seeded with the old order: the approved Meta template
-- reads "leave request from {{2}} to {{3}} has been {{4}}", so status must
-- be the last parameter, not the second.
UPDATE notification_templates
SET whatsapp_param_order = '["student_name","from_date","to_date","status"]'::jsonb
WHERE whatsapp_template_name = 'leave_status_update_alert'
  AND whatsapp_param_order = '["student_name","status","from_date","to_date"]'::jsonb;

-- Seed global default templates for the two modules retrofitted first
-- (fees + homework) to prove the pattern, per the build spec. School-level
-- overrides can be added later via SuperAdmin CRUD (same table, school_id set).
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, v.trigger_event, v.channel, v.name, v.whatsapp_template_name, v.whatsapp_param_order::jsonb, v.dashboard_title_template, v.dashboard_body_template, v.media_supported
FROM (VALUES
  ('homework_assigned', 'both', 'Homework Assigned',
   'homework_assigned_alert', '["student_name","subject","title","due_date"]',
   'New homework: {{title}}', '{{subject}} — due {{due_date}}. {{description}}', FALSE),
  ('fee_payment_confirmed', 'both', 'Fee Payment Confirmed',
   'fee_payment_confirmed_alert', '["student_name","amount"]',
   'Payment received', 'We received ₹{{amount}} for {{student_name}}. Thank you!', FALSE)
) AS v(trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = v.trigger_event
);

-- ============================================================
-- Transport — split driver payout from student fee collection (Phase 8)
-- ============================================================
-- ADAPTATION FROM THE ORIGINAL SPEC: this platform has no separate
-- drivers/vehicles/routes tables — `buses` already IS route+vehicle+driver
-- combined (one row per bus, with driver_name/driver_phone/route_name
-- fields). Rather than fork a parallel driver/vehicle/route model, this
-- extends `buses` with payout fields and keys everything off bus_id.
ALTER TABLE buses ADD COLUMN IF NOT EXISTS rate_per_km NUMERIC(6,2);
ALTER TABLE buses ADD COLUMN IF NOT EXISTS driver_bank_details JSONB DEFAULT '{}';

-- km per trip/day. `gps_auto` rows are computed by transportPayoutService.js
-- (haversine distance summed over that bus's bus_location_log pings for the
-- day) — no new GPS infra needed, it reuses pings already being collected.
-- `manual_entry` is the fallback for routes with no GPS vendor connected yet
-- (see buses.gps_vendor / last_poll_status).
CREATE TABLE IF NOT EXISTS driver_trip_logs (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    bus_id INT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
    trip_date DATE NOT NULL,
    km_logged NUMERIC(6,2) NOT NULL,
    km_source VARCHAR(20) NOT NULL DEFAULT 'manual_entry', -- 'gps_auto' | 'manual_entry'
    logged_by INT REFERENCES teachers(id), -- set only for manual_entry
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (bus_id, trip_date) -- one consolidated km figure per bus per day
);
CREATE INDEX IF NOT EXISTS idx_driver_trip_logs_bus ON driver_trip_logs(bus_id, trip_date);

CREATE TABLE IF NOT EXISTS driver_payouts (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    bus_id INT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    total_km NUMERIC(8,2) NOT NULL,
    rate_per_km NUMERIC(6,2) NOT NULL,
    calculated_amount NUMERIC(10,2) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'paid'
    approved_by INT REFERENCES teachers(id),
    paid_date DATE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_driver_payouts_bus ON driver_payouts(bus_id);
CREATE INDEX IF NOT EXISTS idx_driver_payouts_school ON driver_payouts(school_id, status);

-- Per-student transport fee, independent of driver_payouts (acceptance
-- criteria: editing/deleting one must never touch the other's records —
-- the only shared link is bus_id, used for the route-profitability report,
-- never for storage). billing_month keyed so "Generate Payout"/collection
-- runs are idempotent per month, same convention as teacher_salary_history.
CREATE TABLE IF NOT EXISTS student_transport_fees (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    bus_id INT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
    pickup_point VARCHAR(255),
    monthly_fee NUMERIC(8,2) NOT NULL,
    billing_month VARCHAR(7) NOT NULL, -- e.g. '2026-08'
    collection_status VARCHAR(20) NOT NULL DEFAULT 'pending', -- 'pending' | 'collected'
    -- NOTE: student_payment/student_payment_history (existing Billing module)
    -- store a single cumulative amount_due/amount_paid per student — there is
    -- no itemized fee_type breakdown anywhere in the platform yet. Collecting
    -- a transport fee inserts into student_payment_history same as any other
    -- collection (tagged in `remarks`) and links back here via
    -- payment_history_id; a true itemized-ledger fee_type column is a larger
    -- Billing-module refactor, out of scope for this feature.
    payment_history_id INT REFERENCES student_payment_history(id),
    collected_date TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (student_id, billing_month)
);
CREATE INDEX IF NOT EXISTS idx_student_transport_fees_school ON student_transport_fees(school_id);
CREATE INDEX IF NOT EXISTS idx_student_transport_fees_bus ON student_transport_fees(bus_id, billing_month);

-- ============================================================
-- Activities module (Phase 9)
-- ============================================================
-- ADAPTATIONS FROM THE ORIGINAL SPEC:
-- 1. This platform has no "section" entity — only `classes` (e.g. one row
--    per "Grade 8", no "8-A"/"8-B" split). So visibility_scope only supports
--    'all' | 'class' | 'individual', not 'section'.
-- 2. No parent web portal exists (see the notification_templates comment
--    above) — the "parent dashboard feed" from the spec is realized as the
--    WhatsApp message itself for parents, and as a real feed tab on the
--    STUDENT portal instead (students do have a web login).
CREATE TABLE IF NOT EXISTS activities (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    activity_date DATE NOT NULL DEFAULT CURRENT_DATE,
    created_by INT REFERENCES teachers(id),
    visibility_scope VARCHAR(20) NOT NULL DEFAULT 'all', -- 'all' | 'class' | 'individual'
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_activities_school ON activities(school_id, activity_date DESC);

CREATE TABLE IF NOT EXISTS activity_media (
    id SERIAL PRIMARY KEY,
    activity_id INT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    media_url TEXT NOT NULL,
    media_type VARCHAR(10) NOT NULL DEFAULT 'photo', -- 'photo' | 'video'
    thumbnail_url TEXT,
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_activity_media_activity ON activity_media(activity_id);

-- Recipients are resolved to actual student rows AT SEND TIME (per
-- acceptance criteria: a student added to the class later must never
-- retroactively see old activities) — this table stores the resolved list,
-- not the scope, so nothing here changes after creation.
CREATE TABLE IF NOT EXISTS activity_recipients (
    id SERIAL PRIMARY KEY,
    activity_id INT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (activity_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_activity_recipients_student ON activity_recipients(student_id);

-- New trigger_event for the shared NotificationService (see notification_templates
-- above) — media_supported = TRUE so notificationService.send() attaches photos.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'activity_shared', 'both', 'Activity Shared',
       'activity_shared_alert', '["student_name","title"]'::jsonb,
       '{{title}}', '{{description}}', TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'activity_shared'
);

-- Item 3 of the Waynur build spec: exam_result was already anticipated in
-- the trigger_event comment above but never seeded until now — publishing an
-- exam (POST /api/exams/:id/publish-result) fires this once per student.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'exam_result', 'both', 'Exam Result Published',
       'exam_result_alert', '["student_name","exam_name","percentage"]'::jsonb,
       'Result published: {{exam_name}}', 'You scored {{percentage}}% in {{exam_name}}.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'exam_result'
);

-- New trigger_event for the shared NotificationService (see notification_templates
-- above) — fired once when the principal's "Add Student" bulk-upsert flow
-- (routes/studentRecords.js) creates a brand-new student and generates a
-- login_id + PIN, so the parent gets the credentials on WhatsApp instead of
-- them only ever appearing in the API response. whatsapp_template_name still
-- needs to be created + approved in WhatsApp Business Manager before this
-- will actually send (same as every other whatsapp_template_name here) —
-- until then notificationService.send() safely no-ops on the WhatsApp leg
-- and only writes the dashboard_notifications row.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'student_credentials', 'both', 'Student Login Credentials Created',
       'student_portal_welcome', '["student_name","login_id"]'::jsonb,
       'Login created for {{student_name}}', 'Login ID: {{login_id}} · PIN: {{pin}} — keep this safe.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'student_credentials'
);

-- Meta refuses any Utility template that carries a PIN/login code (it insists
-- on the Authentication category, whose fixed OTP format cannot hold a name +
-- login ID). The template approved on Meta is therefore `student_portal_welcome`
-- with two parameters only: {{1}} student name, {{2}} login ID. The PIN is no
-- longer sent over WhatsApp - the school hands it to the family. This also
-- fixes databases seeded with the old name / three-parameter order.
UPDATE notification_templates
SET whatsapp_template_name = 'student_portal_welcome',
    whatsapp_param_order = '["student_name","login_id"]'::jsonb
WHERE trigger_event = 'student_credentials'
  AND whatsapp_template_name = 'student_credentials_alert';

-- ---------- Teacher Management additions: Optional Subjects + Student Leave ----------
-- `classes` had no section column at all — sections aren't modeled anywhere
-- else in the schema (each class name like "Class 8A" already implies its
-- own roster/class row), so this is added as free-text rather than a new
-- sections table, per the spec's guidance for this ambiguous case.
ALTER TABLE classes ADD COLUMN IF NOT EXISTS section VARCHAR(20);

-- `students` had no admission number either. Nullable — real schools need
-- this field, but existing/legacy rows shouldn't be forced to backfill it.
ALTER TABLE students ADD COLUMN IF NOT EXISTS admission_number VARCHAR(50);

CREATE TABLE IF NOT EXISTS optional_subjects (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (school_id, name)
);

-- `section` here is a denormalized copy of classes.section at assignment
-- time (free text, matching the classes table — see above), not a
-- section_id FK, since there is no sections table to reference.
CREATE TABLE IF NOT EXISTS student_optional_subject_assignments (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    subject_id INT NOT NULL REFERENCES optional_subjects(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    section VARCHAR(20),
    assigned_by INT REFERENCES teachers(id),
    assigned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (student_id, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_optional_subject_assignments_school ON student_optional_subject_assignments(school_id);
CREATE INDEX IF NOT EXISTS idx_optional_subject_assignments_class ON student_optional_subject_assignments(class_id);

-- Student leave approval — distinct from staff_leave_requests above (that's
-- for teaching/admin staff; this is students applying to their class
-- teacher/principal). Both principal and the student's class teacher(s) can
-- review — see backend/routes/studentLeave.js for the access rule.
CREATE TABLE IF NOT EXISTS student_leave_requests (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    class_id INT REFERENCES classes(id),
    from_date DATE NOT NULL,
    to_date DATE NOT NULL,
    reason TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- PENDING | APPROVED | DECLINED
    reviewed_by INT REFERENCES teachers(id),
    reviewed_at TIMESTAMP,
    review_note TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_student_leave_requests_school ON student_leave_requests(school_id);
CREATE INDEX IF NOT EXISTS idx_student_leave_requests_student ON student_leave_requests(student_id);
CREATE INDEX IF NOT EXISTS idx_student_leave_requests_class ON student_leave_requests(class_id);

-- ---------- Student Records & Documents ----------
-- Leaving-certificate letterhead/signatory text, configurable per school so a
-- principal can edit it without a code deploy (feature 4.3). One generic PDF
-- layout is shared across schools — only this text is per-tenant.
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS leaving_cert_letterhead_text TEXT;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS leaving_cert_signatory_name VARCHAR(255);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS leaving_cert_signatory_designation VARCHAR(255);

-- Generic document/ID-card request queue (features 4.4 and 4.7 share this
-- table). request_type is a free-text VARCHAR rather than an enum so new
-- request kinds (e.g. 'transfer_certificate') can be added later without a
-- migration — the admin queue UI is parameterized by request_type instead of
-- needing a new table + a near-duplicate queue component per type.
CREATE TABLE IF NOT EXISTS document_requests (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    request_type VARCHAR(50) NOT NULL, -- 'leaving_certificate' | 'bonafide' | 'id_card' | ...
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- PENDING | APPROVED | REJECTED | READY
    requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    reviewed_by INT REFERENCES teachers(id),
    reviewed_at TIMESTAMP,
    review_note TEXT,
    document_url TEXT -- NULL for certs regenerated client-side on demand; set if a real file/data-URL was stored
);
CREATE INDEX IF NOT EXISTS idx_document_requests_school ON document_requests(school_id, request_type, status);
CREATE INDEX IF NOT EXISTS idx_document_requests_student ON document_requests(student_id);

-- Teacher-logged behavioral/academic notes against a student (feature 4.6).
-- created_at doubles as the observation date — no separate date column needed.
CREATE TABLE IF NOT EXISTS student_observations (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    note TEXT NOT NULL,
    visible_to_student BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_student_observations_student ON student_observations(student_id);

-- ---------- Academic Evaluation System (AES) — Marks Entry & Report Cards ----------
-- Deliberately separate from generated_tests/test_rubrics/ai_graded_submissions
-- (the AI-assisted OCR test-grading prototype in grading.js/AIGrading.jsx).
-- This is plain manual marks entry per exam/term (e.g. a teacher typing in a
-- student's Mid-Term Maths score) — the two systems are not merged here.
CREATE TABLE IF NOT EXISTS exams (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL, -- e.g. 'Mid-Term 2026'
    term VARCHAR(50),
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_exams_school_class ON exams(school_id, class_id);

-- Publish flow (Item 3 of the Waynur build spec) — NULL until the principal
-- publishes once for the whole exam. Marks get entered subject-by-subject
-- over time via POST /:id/marks with no notification; this timestamp is what
-- gates the one-time "result_published" notification fan-out plus the
-- student-portal results list (WHERE result_published_at IS NOT NULL).
ALTER TABLE exams ADD COLUMN IF NOT EXISTS result_published_at TIMESTAMP;

CREATE TABLE IF NOT EXISTS exam_marks (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    exam_id INT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    subject_id INT NOT NULL REFERENCES subjects(id),
    marks_obtained NUMERIC(5,2) NOT NULL,
    max_marks NUMERIC(5,2) NOT NULL DEFAULT 100,
    entered_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (exam_id, student_id, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_exam_marks_exam ON exam_marks(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_marks_student ON exam_marks(student_id);

-- ---------- Fee Structure (Item 5 of the QA fix list) ----------
-- Fixes the Fee Dashboard always showing Rs 0 Expected/Unpaid: student_payment
-- .amount_due (above) is never written by any real route — there was simply
-- no screen to configure an expected fee amount anywhere. This is
-- deliberately ONE amount per class (no per-term/fee-type breakdown), same
-- level of simplicity as student_payment itself (see its "no itemized
-- fee_type breakdown anywhere in the platform yet" comment further up this
-- file) — a real school does have per-term fee schedules, but adding that
-- here would mean inventing an academic-year/term concept this schema
-- doesn't have anywhere else (the closest precedent, exams.term, is just a
-- free-text label, not a structural concept queries rely on). If per-term
-- amounts are needed later, this table is the natural place to add a
-- nullable `term` column.
-- amount_due is intentionally NOT backfilled into student_payment from this
-- table — finance.js's dashboard query joins fee_structures live instead, so
-- the numbers never go stale when a fee amount changes or a student moves
-- classes. amount_due itself is dead going forward but left in place since
-- dropping a column is riskier than just not writing to it.
CREATE TABLE IF NOT EXISTS fee_structures (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    amount NUMERIC(10,2) NOT NULL DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (school_id, class_id)
);
CREATE INDEX IF NOT EXISTS idx_fee_structures_school ON fee_structures(school_id);

-- Item 16 of the QA fix list: petty_cash.requested_by was plain free text
-- with no link to the teachers table at all — hand-typed by whoever (the
-- Accountant/Principal) was logging the request on a staff member's behalf,
-- which is how a typo ("sant" instead of the real name) got saved. Nullable
-- FK added rather than replacing requested_by outright — the text column
-- stays as the display value (now always populated from the resolved
-- teacher's real name server-side, never hand-typed) so every existing
-- reader of petty_cash.requested_by keeps working unchanged.
ALTER TABLE petty_cash ADD COLUMN IF NOT EXISTS requested_by_teacher_id INT REFERENCES teachers(id) ON DELETE SET NULL;

-- ---------- Bus proximity alerts (Item 18 — new feature, not a bug fix) ----------
-- "Notify parent by WhatsApp when the bus is near home." Nullable — most
-- families won't set this immediately, and a student with no home location
-- (or no bus assignment) is simply never checked, never an error.
ALTER TABLE students ADD COLUMN IF NOT EXISTS home_latitude NUMERIC(9,6);
ALTER TABLE students ADD COLUMN IF NOT EXISTS home_longitude NUMERIC(9,6);

-- School-level default "how close counts as near" — same config pattern as
-- petty_cash_accountant_limit above. No per-route override in this MVP
-- (routes/buses have no distinct identity beyond the bus itself — see the
-- direction note on bus_proximity_alerts below).
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS proximity_alert_radius_meters INT NOT NULL DEFAULT 500;

-- Dedup/state table so a lingering-nearby bus doesn't re-notify a parent on
-- every ~30s GPS poll. One row per (bus, student, day, direction) —
-- inserted the first time that combination crosses into radius; a second
-- crossing on the same day+direction hits the UNIQUE constraint and is
-- silently skipped (checkBusProximityAndNotify treats "no row inserted" as
-- "already notified").
--
-- NOTE on `direction`: this schema has no trip/route/session entity at all
-- (checked buses, bus_location_log, student_transport_fees, transport.js,
-- AdminTransport.jsx) — one `buses` row is one physical vehicle with a
-- single free-text route_name, and it does BOTH the morning pickup and
-- afternoon drop-off run; bus_location_log is one continuous GPS stream per
-- bus with no trip-boundary markers. Rather than bolt a static direction
-- onto `buses` (wrong — a bus isn't only ever "pickup" or only "dropoff")
-- or duplicate bus rows per direction (fragments the one real GPS stream
-- across two logical records and touches every existing buses/
-- bus_location_log consumer), direction is derived per GPS ping from time
-- of day (see services/busProximityService.js) and recorded here, on the
-- event/notification record, rather than on the bus. A real production
-- version should replace the time-of-day heuristic with actual configured
-- pickup/drop-off windows once this schema has a real trip concept.
CREATE TABLE IF NOT EXISTS bus_proximity_alerts (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    bus_id INT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    trip_date DATE NOT NULL,
    direction VARCHAR(10) NOT NULL, -- 'pickup' | 'dropoff'
    notified_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (bus_id, student_id, trip_date, direction)
);
CREATE INDEX IF NOT EXISTS idx_bus_proximity_alerts_school ON bus_proximity_alerts(school_id);

-- New trigger_event for the shared NotificationService (see notification_templates
-- further up this file) — fired by services/busProximityService.js when a
-- bus first crosses into a student's home radius for a given day+direction.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'bus_approaching', 'both', 'Bus Approaching Home',
       'bus_approaching_alert', '["student_name","direction_label"]'::jsonb,
       'Bus approaching', '{{student_name}}''s school bus is near home for {{direction_label}}.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'bus_approaching'
);

-- ---------- Automated fee-payment reminders ----------
-- Converts the "Send payment link" flow (routes/paymentLinks.js,
-- FeeCollectionHub.jsx) from something an accountant has to manually
-- trigger per student into a daily automatic reminder — see the audit in
-- workers/feeReminderWorker.js's header comment for why this was the
-- clearest "should become automatic" candidate at scale (a school can have
-- thousands of students; one accountant clicking Send per unpaid student
-- doesn't scale).
--
-- DEPENDS ON the fee_structures table from the QA fix list's Item 5 (Fee
-- Structure config) — that fix made "expected amount per class" a real,
-- populated value for the first time (previously nothing ever wrote
-- student_payment.amount_due, so there was no reliable source of "what is
-- this student expected to pay" to build an automatic reminder against).
-- This migration only adds new columns/tables of its own; it does not
-- re-create fee_structures — apply the Item 5 migration first if these two
-- pieces of work land in a database separately from each other.
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS fee_reminder_grace_days INT NOT NULL DEFAULT 7;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS fee_reminder_interval_days INT NOT NULL DEFAULT 7;

-- One row per reminder actually sent — lets the worker space reminders out
-- (fee_reminder_interval_days apart) instead of re-messaging the same
-- parent every single day. "Stop once paid" needs no separate flag here:
-- the worker's candidate query re-checks the real outstanding balance
-- live on every run, so a student who's paid simply stops matching and
-- naturally drops out — no explicit unsent/cancelled state to manage.
CREATE TABLE IF NOT EXISTS fee_reminder_log (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    payment_link_id INT REFERENCES fee_payment_links(id) ON DELETE SET NULL,
    sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fee_reminder_log_student ON fee_reminder_log(student_id, sent_at DESC);

-- New trigger_event for the shared NotificationService — a worker-driven
-- send (no human composing anything) so it goes through sendTemplateMessage
-- (an approved Meta template), not the free-form sendTextMessage the manual
-- "Send payment link" flow uses today, since a worker can't assume it's
-- inside an open 24h WhatsApp conversation window with that parent.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'fee_payment_reminder', 'both', 'Fee Payment Reminder',
       'fee_payment_reminder_alert', '["student_name","amount","link_url"]'::jsonb,
       'Fee payment reminder', 'A payment of ₹{{amount}} is due for {{student_name}}. Pay here: {{link_url}}', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'fee_payment_reminder'
);

-- ---------- Automated petty-cash pending reminders ----------
-- Second finding from the same automated-parent-notifications audit:
-- unlike fee reminders, there was no reminder AT ALL (manual or automatic)
-- when a petty cash request sat pending — a principal/accountant only ever
-- found out by opening the Petty Cash tab. Lower volume than fee reminders
-- (one request, not one per student) and self-resolving once seen, so a
-- single one-time nudge is enough — no repeat-spacing log table needed,
-- just a timestamp on the row itself so it's never sent twice.
ALTER TABLE petty_cash ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMP;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS petty_cash_reminder_days INT NOT NULL DEFAULT 2;

INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'petty_cash_pending_reminder', 'both', 'Petty Cash Pending Reminder',
       'petty_cash_pending_review_alert', '["requested_by","amount","pending_label"]'::jsonb,
       'Petty cash awaiting approval', 'A ₹{{amount}} petty cash request from {{requested_by}} has been pending for {{pending_label}}.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'petty_cash_pending_reminder'
);

-- ---------- Automated per-student library due-date reminders ----------
-- workers/libraryDueDateWorker.js already ran daily and already sent
-- WhatsApp — but only an AGGREGATE COUNT digest ("3 due soon, 1 overdue")
-- to library_contacts (librarian/staff numbers registered in Settings).
-- No parent and no student ever learned WHICH book, or that it was THEIR
-- child/themselves at all — the per-recipient piece was simply missing,
-- not just unwired. That digest is left as-is (still useful for staff
-- awareness) and this adds the actual per-loan notification on top of it,
-- reusing the same shared NotificationService + dashboard_notifications
-- pattern as every other automated reminder in this file (fee/petty-cash/
-- bus-proximity) — 'student' recipients land in the student portal's
-- existing notification bell (frontend/src/components/StudentShell.jsx's
-- StudentNotificationBell, GET /api/notifications) with zero frontend
-- changes needed, since that feed is already generic.
--
-- last_reminder_sent_at is per-LOAN (not per-day) dedup: a book due
-- tomorrow gets exactly one "due soon" nudge, and once overdue gets nudged
-- again no more than every 3 days (checked in the worker) rather than once
-- for every daily digest run it happens to still be overdue for.
ALTER TABLE library_issues ADD COLUMN IF NOT EXISTS last_reminder_sent_at TIMESTAMP;

INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'library_book_reminder', 'both', 'Library Book Due/Overdue',
       'library_book_reminder_alert', '["book_title","status_label","due_date"]'::jsonb,
       'Library book {{status_label}}', '"{{book_title}}" is {{status_label}} (due {{due_date}}).', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'library_book_reminder'
);

-- ---------- Automated staff-leave pending reminder ----------
-- Third finding from the broader "what else should be autonomous" audit
-- (see SUMMARY.md): routes/staffLeave.js's POST /requests (teacher applies)
-- and PUT /requests/:id (principal approves/rejects) send NO notification
-- at all today, in either direction — confirmed by reading the whole file,
-- not assumed. This adds only the piece the user explicitly asked for
-- (nudge the principal when a request has sat PENDING too long) — same
-- shape as petty_cash_pending_reminder just above (one-time nudge, no
-- batching needed at this volume). A separate, still-open gap: neither
-- approval nor rejection notifies the requesting teacher either — flagged
-- in SUMMARY.md as a related but distinct candidate, not built here to
-- keep this commit scoped to what was actually asked.
ALTER TABLE staff_leave_requests ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMP;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS staff_leave_reminder_days INT NOT NULL DEFAULT 2;

INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'staff_leave_pending_reminder', 'both', 'Staff Leave Pending Reminder',
       'staff_leave_pending_review_alert', '["teacher_name","leave_type","days_label","start_date","end_date"]'::jsonb,
       'Leave request awaiting approval', '{{teacher_name}}''s {{leave_type}} leave request ({{days_label}}, {{start_date}} to {{end_date}}) is pending approval.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'staff_leave_pending_reminder'
);

-- ---------- Automated "what am I teaching next" reminder for teachers ----------
-- NOTE: there is already a workers/dailyGuidanceWorker.js + GuidanceQueue
-- ("daily what to teach today nudge") — but reading it closely, it is NOT
-- what this feature needs and appears to be effectively dead in practice
-- today: it joins class_subject_teachers.subject_id (an INT, the real
-- subjects.id) to syllabus_calendar.subject_id (a free-text curriculum
-- code like "MATH101" — see SyllabusManager.jsx's own CSV template) via
-- `cst.subject_id::text = sc.subject_id`, which only matches if a school
-- happens to type the literal numeric subjects.id into that free-text
-- field instead of a code, which the UI itself doesn't ask for or expect.
-- That's a pre-existing bug found while reading this code for this
-- feature, left as-is (not what was asked here — flagged in SUMMARY.md).
-- It's also daily, not period-aware, so it wouldn't meet "reminded before
-- MY period starts" even if the join worked.
--
-- Rather than route through syllabus_calendar's unreliable identity, this
-- feature is built on the two properly-typed data sources: timetable_slots
-- (real subjects.id, real start_time/day_of_week) for WHEN + WHAT CLASS,
-- and lesson_plans (also real subjects.id, has plan_date and an optional
-- timetable_slot_id link) for the topic, when a teacher has actually
-- logged one for today. There is no reliable "current chapter" pointer
-- anywhere in this schema that's safe to join automatically — see the
-- syllabus_calendar note above — so when no matching lesson plan exists,
-- the reminder is scoped down to just class + subject + time, with no
-- fabricated chapter name. A real "current chapter per class+subject"
-- pointer (settable by the teacher/principal, keyed on the real
-- subjects.id) is the natural follow-up once this data model gap is
-- addressed on purpose rather than worked around.
--
-- One row per (teacher, timetable_slot, day) so a period only ever
-- triggers one reminder, even though the worker's poll window (next 15
-- min) overlaps across consecutive 10-minute poll runs by design.
CREATE TABLE IF NOT EXISTS teaching_reminder_log (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    timetable_slot_id INT NOT NULL REFERENCES timetable_slots(id) ON DELETE CASCADE,
    class_date DATE NOT NULL,
    notified_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (teacher_id, timetable_slot_id, class_date)
);
CREATE INDEX IF NOT EXISTS idx_teaching_reminder_log_school ON teaching_reminder_log(school_id);

-- Teachers already receive automated WhatsApp via the shared
-- NotificationService's 'staff' recipient type (teachers.whatsapp_number /
-- whatsapp_opt_in_status — same channel used for petty_cash_pending_reminder
-- and payroll alerts), so this reuses it rather than assuming a new channel.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'upcoming_class_reminder', 'both', 'Upcoming Class Reminder',
       'upcoming_class_alert', '["class_name","subject_name","topic"]'::jsonb,
       'Upcoming class', '{{class_name}} — {{subject_name}} starting soon. Topic: {{topic}}.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'upcoming_class_reminder'
);
-- {{topic}} is now only what follows "Topic:" (e.g. "Fractions (covering for
-- A. Singh)" or "not logged yet") and carries no full stop of its own, to fit
-- the approved WhatsApp template. Bring the in-app text in line with that.
UPDATE notification_templates
SET dashboard_body_template = '{{class_name}} — {{subject_name}} starting soon. Topic: {{topic}}.'
WHERE trigger_event = 'upcoming_class_reminder'
  AND dashboard_body_template = '{{class_name}} — {{subject_name}} starting soon. {{topic}}';

-- ---------- Staff-leave decision notification (audit candidate #1, built) ----------
-- routes/staffLeave.js's PUT /requests/:id (approve/reject) sent no
-- notification to the requesting teacher in either direction before this
-- — confirmed by reading the route, not assumed. One trigger_event for
-- both outcomes (status is a template variable) rather than two separate
-- events, matching the same "one event, vary content via variables"
-- pattern as library_book_reminder's status_label — DECISION MADE WITHOUT
-- ASKING (see SUMMARY.md's "Decisions made without asking" section): kept
-- as one event instead of splitting into staff_leave_approved /
-- staff_leave_rejected, since a school customizing notification copy would
-- otherwise have to configure two near-identical template rows for what
-- is really one event with two outcomes.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'staff_leave_decision', 'both', 'Staff Leave Decision',
       'staff_leave_decision_alert', '["leave_type","status","start_date","end_date"]'::jsonb,
       'Leave request {{status}}', 'Your {{leave_type}} leave request ({{start_date}} to {{end_date}}) has been {{status}}.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'staff_leave_decision'
);

-- ---------- Low-attendance rolling-threshold parent alert (audit candidate #2, built) ----------
-- The existing attendanceWorker.js alert is same-day-absence-only — no
-- rolling "below X% over the last N days" concept existed anywhere before
-- this. The original audit table listed this as needing "a real product
-- decision on the threshold/window" before building. Per the new standing
-- rule (decide sensibly, document, don't block), the following were
-- picked without asking — see SUMMARY.md's "Decisions made without
-- asking":
--   - Default threshold 75% — the common minimum-attendance bar used by
--     Indian CBSE/state-board schools for exam eligibility, so it reads as
--     a real school policy number rather than an arbitrary pick.
--   - Default rolling window 30 days — long enough to smooth over a
--     single bad week (a cold going around a class) without waiting a
--     full term to flag a real pattern.
--   - Minimum 5 recorded attendance days before a student is even
--     considered — a brand-new enrollment with 1-2 days on record
--     shouldn't get flagged off a tiny sample.
--   - Re-notify no more than every half the window (15 days by default)
--     while still below threshold — same "space it out, don't spam"
--     shape as every other reminder built in this round, tuned to the
--     window instead of a fixed separately-configurable interval to keep
--     the settings UI to one card, two numbers.
-- Both the threshold and window are configurable per school in Settings,
-- same pattern as every other reminder timing added this round. Reuses
-- the EXISTING notify_attendance toggle (already wired for the same-day
-- absence alert) rather than adding a second toggle for what is still
-- conceptually "attendance notifications."
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS low_attendance_threshold_percent INT NOT NULL DEFAULT 75;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS low_attendance_window_days INT NOT NULL DEFAULT 30;

CREATE TABLE IF NOT EXISTS low_attendance_alert_log (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    attendance_percent NUMERIC(5,1) NOT NULL,
    sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_low_attendance_alert_log_student ON low_attendance_alert_log(student_id, sent_at DESC);

INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'low_attendance_alert', 'both', 'Low Attendance Alert',
       'low_attendance_threshold_alert', '["student_name","attendance_percent","window_days","threshold_percent"]'::jsonb,
       'Low attendance', '{{student_name}}''s attendance over the last {{window_days}} days is {{attendance_percent}}% — below the school''s minimum of {{threshold_percent}}%.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'low_attendance_alert'
);

-- ---------- Upcoming events/exams reminder to parents (audit candidate #3, built) ----------
-- school_events already has an `audience` field ('all'|'staff'|'students'
-- |'parents') and routes/events.js, but sent nothing on creation or
-- beforehand — confirmed by reading the whole file. Decisions made
-- without asking (see SUMMARY.md):
--   - Default 2 days before event_date — enough notice for a PTM/exam
--     without feeling like spam for a same-week reminder.
--   - Every student in the school is a recipient when audience is 'all'
--     or 'parents' — school_events has no class/grade targeting at all
--     (checked: no class_id column), so "every family" is the only
--     correct scope without inventing a targeting concept that doesn't
--     exist. audience='staff'/'students' events are skipped for this
--     parent-facing reminder — no channel is being built for those here.
--   - Reminds once, before the event's start (event_date) only — a
--     multi-day event's end_date does not get a second reminder, to keep
--     this to one reminder per event rather than a full run-up campaign.
-- One row per event ever sent, not per-day, since this fires once and is
-- done — no repeat-spacing needed, unlike the reminders above.
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS event_reminder_days_before INT NOT NULL DEFAULT 2;

CREATE TABLE IF NOT EXISTS event_reminder_log (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    event_id INT NOT NULL REFERENCES school_events(id) ON DELETE CASCADE,
    sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (event_id)
);

INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'upcoming_event_reminder', 'both', 'Upcoming Event Reminder',
       'upcoming_event_reminder_alert', '["event_title","event_date","days_before"]'::jsonb,
       'Upcoming: {{event_title}}', '{{event_title}} is coming up on {{event_date}}, in {{days_before}} days.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'upcoming_event_reminder'
);

-- ---------- Fix dailyGuidanceWorker.js's dead join (found while building the above) ----------
-- syllabus_calendar.subject_id is a free-text curriculum code (e.g.
-- "MATH101" — see SyllabusManager.jsx's own CSV template), not the real
-- integer subjects.id used everywhere else in this schema
-- (class_subject_teachers, timetable_slots, lesson_plans, exam_marks).
-- workers/dailyGuidanceWorker.js's join
-- (`cst.subject_id::text = sc.subject_id`) compares those two different
-- identity systems and only ever matches by coincidence, making that
-- worker's "what to teach today" nudge effectively dead in practice.
--
-- Fix: add a nullable, properly-typed FK alongside the existing free-text
-- code rather than replacing it — subject_id stays as the display/import
-- value (so the existing CSV import format keeps working unchanged), and
-- subject_ref_id is the new reliable join target once a row is tagged
-- with a real subject. Additive and non-destructive: existing rows get
-- subject_ref_id = NULL and simply don't match the guidance worker's join
-- (the same "doesn't match" behavior they have today) until someone
-- re-saves them via the updated SyllabusManager.jsx form, which now lets
-- a principal optionally pick the real subject. This does NOT retroactively
-- fix historical data — only rows tagged going forward will actually
-- trigger the daily guidance nudge.
ALTER TABLE syllabus_calendar ADD COLUMN IF NOT EXISTS subject_ref_id INT REFERENCES subjects(id) ON DELETE SET NULL;

-- ---------- Weekly class-progress summary for parents (AI roadmap #4, built) ----------
-- Nothing like this existed before — every parent-facing notification in
-- this codebase is single-event (one homework, one exam, one absence),
-- never a rolled-up digest. Decisions made without asking (see SUMMARY.md):
--   - CLASS-level, not per-student — "summarize a class's weekly
--     progress" (the actual ask) reads as one summary per class, and it's
--     far more scalable: one Claude call per class per week instead of
--     one per student (a school with 2,000 students is 2,000 calls/week
--     under a per-student design, ~60-100 under a per-class one). A
--     personalized per-student version is a natural follow-up, not what
--     was asked here.
--   - New notify_weekly_summary toggle, not reusing notify_homework —
--     this covers attendance + homework + exam performance together, not
--     just homework, so folding it into an existing single-domain toggle
--     would be misleading about what it controls.
--   - Sent identically to every parent in the class (same content, not
--     personalized) — same "one message, many recipients" shape as the
--     existing library digest / broadcast composer, not a new pattern.
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS notify_weekly_summary BOOLEAN NOT NULL DEFAULT TRUE;

-- One row per class per week actually sent — prevents a re-run of the
-- same week's job (e.g. after a crash/restart) from sending twice.
CREATE TABLE IF NOT EXISTS weekly_progress_summary_log (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    period VARCHAR(20) NOT NULL,
    sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (class_id, period)
);

INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'weekly_class_progress_summary', 'both', 'Weekly Class Progress Summary',
       'weekly_progress_summary_alert', '["class_name","summary_text"]'::jsonb,
       'This week in {{class_name}}', '{{summary_text}}', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'weekly_class_progress_summary'
);

-- ---------- At-risk flagging: reworked to per-student (AI roadmap #1, revised) ----------
-- The first pass of performanceDriftWorker.js computed class+subject-level
-- snapshots, matching performance_snapshots' pre-existing shape (no
-- student_id column at the time). A follow-up spec explicitly asked for a
-- risk signal PER STUDENT — "a principal/teacher needs to trust and act
-- on it" reads as needing to know WHICH student, not just which class.
-- Added additively: student_id is nullable, so it doesn't retroactively
-- break anything, and a school could in principle have both class-level
-- and student-level rows in history (the worker itself now only writes
-- student-level going forward — see performanceDriftWorker.js).
ALTER TABLE performance_snapshots ADD COLUMN IF NOT EXISTS student_id INT REFERENCES students(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_performance_snapshots_student ON performance_snapshots(student_id);

-- ---------- Recurring-doubt push notification to teachers (AI roadmap #2, revised) ----------
-- The first pass only surfaced recurring doubts on a dashboard card a
-- teacher has to remember to check (a pull, not a push). Follow-up spec
-- explicitly asked to "reuse whatever notification channel teachers
-- already get" — so this adds a real notification on top of (not instead
-- of) that card, via the same 'staff' NotificationService channel used
-- for staff_leave_pending_reminder/upcoming_class_reminder.
--
-- Notifies every teacher assigned to the class (via class_subject_teachers,
-- any subject) rather than trying to pinpoint one exact subject teacher —
-- chapter_tag is a plain chapter name matched from syllabus_calendar,
-- which (per the dailyGuidanceWorker.js fix earlier in this branch) has no
-- reliably-populated real subject link for most rows yet, so guessing a
-- single "the" subject teacher from it would mean guessing, not reading.
-- Documented simplification, not silently narrowed.
CREATE TABLE IF NOT EXISTS recurring_doubt_notification_log (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    chapter_tag VARCHAR(255) NOT NULL,
    period VARCHAR(20) NOT NULL,
    sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (class_id, chapter_tag, period)
);

INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'recurring_doubt_signal', 'both', 'Recurring Doubt Signal',
       'recurring_doubt_class_update', '["chapter_tag","class_name","student_count"]'::jsonb,
       'Recurring doubt: {{chapter_tag}}', '{{student_count}} students in {{class_name}} asked about {{chapter_tag}} this week — worth a quick re-cap.', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'recurring_doubt_signal'
);

-- QA fix (T-3): dailyGuidanceWorker.js called whatsappService.sendTemplateMessage
-- directly, with only a console.log on success/failure — nothing was ever
-- persisted, so there was no way for a teacher or principal to see whether
-- the "what to teach today" digest had actually run. Routing it through the
-- shared NotificationService (same as upcoming_class_reminder) gives it a
-- dashboard_notifications row every send — visible in the Teacher Portal's
-- NotificationBell — on top of the WhatsApp attempt, whether or not the
-- template below is Meta-approved yet.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'daily_teaching_guidance', 'both', 'Daily Teaching Guidance',
       'daily_teaching_guidance', '["teacher_name","class_name","chapter_name","suggestion"]'::jsonb,
       'Today''s teaching plan: {{class_name}}', '{{chapter_name}} — {{suggestion}}', FALSE
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'daily_teaching_guidance'
);

-- QA fix (Group 1 / P-3, T-2): broadcasts.delivered_count/failed_count were
-- only ever set from whether the synchronous Graph API call was accepted —
-- Meta returning 200 there means "queued for delivery", not "delivered to
-- the phone". There was no per-recipient record and no handling of Meta's
-- async `statuses` webhook callbacks, so a broadcast could show "delivered"
-- and still never arrive, with no way to see which number failed (P-7).
-- broadcast_recipients gives one row per attempted send, updated to
-- DELIVERED/READ/FAILED when the real status webhook event arrives.
CREATE TABLE IF NOT EXISTS broadcast_recipients (
    id SERIAL PRIMARY KEY,
    broadcast_id INT NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
    phone VARCHAR(20) NOT NULL,
    recipient_label VARCHAR(255),
    status VARCHAR(20) NOT NULL DEFAULT 'SENT', -- 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'
    wa_message_id VARCHAR(100),
    error_message TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_broadcast ON broadcast_recipients(broadcast_id);
CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_wa_message_id ON broadcast_recipients(wa_message_id) WHERE wa_message_id IS NOT NULL;

-- Staff/parents with no WhatsApp number on file were previously silently
-- included in recipient_count and then counted as a send failure (T-2) —
-- this tracks them as a distinct, honest category instead.
ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS no_number_count INT NOT NULL DEFAULT 0;

-- delivered_count/failed_count stay what they always were — the SYNCHRONOUS
-- send-time outcome (did Meta accept the API call). confirmed_delivered_count
-- is the count of recipients whose broadcast_recipients row has actually
-- reached DELIVERED/READ via a real Meta status webhook callback — kept as
-- a separate column rather than overwriting delivered_count so an in-flight
-- broadcast (accepted, not yet confirmed) never misleadingly LOOKS like it
-- regressed to a lower delivered number while webhook events are still
-- trickling in.
ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS confirmed_delivered_count INT NOT NULL DEFAULT 0;

-- QA fix (P-4): Super Admin's "Demo accounts" button (routes/superAdmin.js's
-- POST /schools/:id/test-users) inserted a brand new Principal/Teacher/
-- Student every click with no way to tell those rows apart from real staff/
-- students afterwards — repeated clicks left multiple Principal accounts
-- and orphaned students with no class/parent, and DELETE /teachers/:id's
-- role='teacher' guard (deliberately there to stop a Principal deleting
-- their own account) meant none of the extra Principal rows could be
-- removed via the Staff tab either. Tagging demo-generated rows lets the
-- endpoint delete its own previous output before creating a fresh set,
-- turning the button into an actual reset instead of an accumulator.
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE students ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

-- QA fix (P-10): the onboarding wizard's "Attendance method" question
-- (biometric vs. manual, via teachers) was collected and submitted to
-- POST /api/onboarding, but that route destructured `attendance` from the
-- body and never did anything with it — nowhere was it persisted, so the
-- choice had no visible effect anywhere afterwards.
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS attendance_method VARCHAR(20) NOT NULL DEFAULT 'biometric';

-- ============================================================
-- Phase 1: Operator Control Center
-- (health monitoring + exception inbox + daily digest + audit log)
-- One operator runs the school by watching this instead of watching every
-- module. Everything an automation or AI step could not finish lands in
-- ops_exceptions; every automation reports into automation_runs so a silent
-- failure (the PR #21 class of bug) becomes visible within minutes.
-- ============================================================

-- One row per known automation. last_* columns are updated on EVERY run
-- (cheap heartbeat); automation_runs only keeps a row per run for
-- low-frequency jobs, and for high-frequency ones (GPS every 30s) only
-- failures plus one row per record_every_minutes, so the table doesn't
-- grow by thousands of rows a day.
CREATE TABLE IF NOT EXISTS automation_registry (
    automation_key VARCHAR(80) PRIMARY KEY,
    display_name VARCHAR(120) NOT NULL,
    category VARCHAR(40) NOT NULL, -- 'attendance' | 'fees' | 'communication' | 'academics' | 'transport' | 'admin' | 'ai' | 'ops'
    expected_interval_minutes INT, -- NULL = event-driven, no staleness check
    critical BOOLEAN NOT NULL DEFAULT false,
    queue_name VARCHAR(80), -- BullMQ queue, enables "Run now"
    job_name VARCHAR(80),
    record_every_minutes INT, -- NULL = record every run
    last_run_at TIMESTAMP,
    last_status VARCHAR(20),
    last_success_at TIMESTAMP,
    last_error TEXT
);

CREATE TABLE IF NOT EXISTS automation_runs (
    id BIGSERIAL PRIMARY KEY,
    school_id INT REFERENCES schools(id) ON DELETE CASCADE, -- NULL = platform-wide job
    automation_key VARCHAR(80) NOT NULL,
    status VARCHAR(20) NOT NULL, -- 'success' | 'partial' | 'failed' | 'skipped'
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMP,
    items_total INT DEFAULT 0,
    items_succeeded INT DEFAULT 0,
    items_failed INT DEFAULT 0,
    error_summary TEXT,
    meta JSONB DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_automation_runs_key_time ON automation_runs(automation_key, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_runs_school_time ON automation_runs(school_id, started_at DESC);

CREATE TABLE IF NOT EXISTS integration_health (
    id SERIAL PRIMARY KEY,
    school_id INT REFERENCES schools(id) ON DELETE CASCADE, -- NULL = platform-wide (postgres, redis, anthropic, whatsapp token)
    integration VARCHAR(40) NOT NULL, -- 'postgres' | 'redis' | 'whatsapp' | 'anthropic' | 'razorpay' | 'vapi' | 's3' | 'gps' | 'biometric'
    status VARCHAR(20) NOT NULL, -- 'ok' | 'degraded' | 'down' | 'not_configured'
    detail TEXT,
    checked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_integration_health ON integration_health((COALESCE(school_id, 0)), integration);

-- The operator's inbox. Named ops_exceptions (not "exceptions") to avoid
-- confusion with JS/SQL exception handling in grep results.
CREATE TABLE IF NOT EXISTS ops_exceptions (
    id BIGSERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    source VARCHAR(60) NOT NULL, -- 'automation_failure' | 'integration' | 'attendance' | 'ocr_grading' | 'fee_reconciliation' | 'parent_assistant' | 'admission' | ...
    severity VARCHAR(10) NOT NULL DEFAULT 'medium', -- 'low' | 'medium' | 'high' | 'critical'
    title VARCHAR(255) NOT NULL,
    body TEXT,
    entity_type VARCHAR(40),
    entity_id INT,
    suggested_action JSONB, -- { "label": "...", "action": "registered.action.key", "params": {...} }
    status VARCHAR(20) NOT NULL DEFAULT 'open', -- 'open' | 'snoozed' | 'resolved' | 'dismissed'
    occurrences INT NOT NULL DEFAULT 1,
    last_seen_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    snoozed_until TIMESTAMP,
    resolved_by INT REFERENCES teachers(id),
    resolved_at TIMESTAMP,
    resolution_note TEXT,
    dedupe_key VARCHAR(200),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ops_exceptions_open_dedupe ON ops_exceptions(school_id, dedupe_key)
    WHERE status IN ('open', 'snoozed') AND dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ops_exceptions_inbox ON ops_exceptions(school_id, status, severity, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
    id BIGSERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    actor_type VARCHAR(20) NOT NULL, -- 'system' | 'ai' | 'user'
    actor_id INT,
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(40),
    entity_id INT,
    detail JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_audit_log_school_time ON audit_log(school_id, created_at DESC);

ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS operator_digest_phone VARCHAR(20);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS principal_digest_phone VARCHAR(20);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS digest_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS digest_language VARCHAR(10) NOT NULL DEFAULT 'hinglish'; -- 'en' | 'hinglish'

-- Idempotent registry seed. Intervals are the defaults in workers/scheduler.js;
-- if a school overrides a *_CRON env var, update expected_interval_minutes too.
INSERT INTO automation_registry (automation_key, display_name, category, expected_interval_minutes, critical, queue_name, job_name, record_every_minutes) VALUES
  ('attendance_alert',            'Absence alerts to parents (on marking)',  'attendance',    NULL,  true,  NULL, NULL, NULL),
  ('attendance_escalation',       'Absence voice-call escalation',           'attendance',    NULL,  true,  'AttendanceQueue', NULL, NULL),
  ('daily_guidance',              'Daily teacher guidance nudge',            'academics',     1440,  false, 'GuidanceQueue', 'dailyNudge', NULL),
  ('teacher_attendance_rollup',   'Teacher biometric attendance roll-up',    'attendance',    1440,  false, 'TeacherAttendanceQueue', 'aggregateDaily', NULL),
  ('gps_poll',                    'Bus GPS polling',                         'transport',     5,     true,  'GpsPollQueue', 'pollBuses', 15),
  ('library_digest',              'Library due/overdue digest',              'admin',         1440,  false, 'LibraryQueue', 'dailyLibraryDigest', NULL),
  ('fee_reminder',                'Fee reminders with payment links',        'fees',          1440,  true,  'FeeReminderQueue', 'dailyFeeReminders', NULL),
  ('petty_cash_reminder',         'Petty cash approval reminders',           'fees',          1440,  false, 'PettyCashReminderQueue', 'dailyPettyCashReminders', NULL),
  ('staff_leave_reminder',        'Staff leave approval reminders',          'admin',         1440,  false, 'StaffLeaveReminderQueue', 'dailyStaffLeaveReminders', NULL),
  ('teaching_reminder',           'Upcoming-period teacher reminders',       'academics',     10,    false, 'TeachingReminderQueue', 'checkUpcomingClasses', 60),
  ('low_attendance_alert',        'Weekly low-attendance alerts',            'attendance',    10080, false, 'LowAttendanceAlertQueue', 'weeklyLowAttendanceCheck', NULL),
  ('event_reminder',              'Event reminders',                         'communication', 1440,  false, 'EventReminderQueue', 'dailyEventReminders', NULL),
  ('performance_drift',           'Weekly student performance drift (AI)',   'ai',            10080, false, 'PerformanceDriftQueue', 'weeklyPerformanceSnapshot', NULL),
  ('weekly_progress_summary',     'Weekly class progress summaries (AI)',    'ai',            10080, false, 'WeeklyProgressSummaryQueue', 'weeklyClassSummaries', NULL),
  ('recurring_doubt',             'Recurring doubt alerts',                  'ai',            10080, false, 'RecurringDoubtQueue', 'weeklyRecurringDoubtCheck', NULL),
  ('ops_health_check',            'Control Center health check',             'ops',           10,    true,  NULL, NULL, 60),
  ('ops_daily_digest',            'Operator daily digest',                   'ops',           1440,  false, 'OpsDigestQueue', 'dailyDigest', NULL)
ON CONFLICT (automation_key) DO NOTHING;

-- ============================================================
-- Phase 2: Admission enquiry automation
-- Enquiry (web form / WhatsApp / walk-in) → AI qualifies on WhatsApp →
-- campus visit booked → application → approval → converted to a student.
--
-- School attribution: the platform shares one WhatsApp number across all
-- schools, so a message from an unknown number is attributed by, in order:
-- (1) the receiving phone_number_id, if the school has its own number;
-- (2) the school's admission code in the message (the click-to-chat link
--     on the school's website pre-fills it, e.g. "Admission enquiry DPS01");
-- (3) the only active school, on a single-school deployment.
-- ============================================================

ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS whatsapp_phone_number_id VARCHAR(40);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS admission_code VARCHAR(20);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS public_slug VARCHAR(80);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS admissions_open BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS admission_followup_days VARCHAR(20) NOT NULL DEFAULT '1,3,7';
CREATE UNIQUE INDEX IF NOT EXISTS uq_school_settings_admission_code ON school_settings(UPPER(admission_code)) WHERE admission_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_school_settings_public_slug ON school_settings(public_slug) WHERE public_slug IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_school_settings_wa_phone_id ON school_settings(whatsapp_phone_number_id) WHERE whatsapp_phone_number_id IS NOT NULL;
ALTER TABLE classes ADD COLUMN IF NOT EXISTS seat_capacity INT;

CREATE TABLE IF NOT EXISTS admission_enquiries (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    source VARCHAR(30) NOT NULL, -- 'web_form' | 'whatsapp' | 'walk_in' | 'phone' | 'meta_lead'
    phone VARCHAR(20) NOT NULL, -- E.164
    parent_name VARCHAR(150),
    email VARCHAR(150),
    child_name VARCHAR(150),
    child_dob DATE,
    applying_class_text VARCHAR(50), -- what the parent typed ("3rd", "UKG")
    applying_grade VARCHAR(20), -- normalised key ("3", "UKG")
    locality VARCHAR(150),
    needs_transport BOOLEAN,
    stage VARCHAR(30) NOT NULL DEFAULT 'new', -- new | qualifying | qualified | visit_booked | visited | applied | approved | admitted | lost
    lost_reason VARCHAR(100),
    whatsapp_consent BOOLEAN NOT NULL DEFAULT FALSE,
    consent_at TIMESTAMP,
    opted_out BOOLEAN NOT NULL DEFAULT FALSE,
    ai_paused_until TIMESTAMP, -- operator took over the conversation
    convo_state JSONB NOT NULL DEFAULT '{}'::jsonb, -- { awaiting: 'child_name', offered_slot_ids: [..] }
    last_inbound_at TIMESTAMP, -- WhatsApp 24h free-form window
    last_outbound_at TIMESTAMP,
    next_followup_at TIMESTAMP,
    followup_count INT NOT NULL DEFAULT 0,
    converted_student_id INT REFERENCES students(id) ON DELETE SET NULL,
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- One open enquiry per phone per school (a parent with two children
-- usually asks in one conversation; siblings are handled as notes).
CREATE UNIQUE INDEX IF NOT EXISTS uq_enquiry_open_phone ON admission_enquiries(school_id, phone)
    WHERE stage NOT IN ('admitted', 'lost');
CREATE INDEX IF NOT EXISTS idx_enquiries_school_stage ON admission_enquiries(school_id, stage, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_enquiries_followup ON admission_enquiries(next_followup_at) WHERE next_followup_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS enquiry_messages (
    id BIGSERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    enquiry_id INT NOT NULL REFERENCES admission_enquiries(id) ON DELETE CASCADE,
    direction VARCHAR(5) NOT NULL, -- 'in' | 'out'
    body TEXT,
    template_name VARCHAR(80),
    sent_by VARCHAR(10) NOT NULL DEFAULT 'ai', -- 'ai' | 'staff' | 'system' | 'parent'
    wa_message_id VARCHAR(100),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_enquiry_messages_enquiry ON enquiry_messages(enquiry_id, id);
-- Meta retries webhooks; the same inbound message must never be processed twice.
CREATE UNIQUE INDEX IF NOT EXISTS uq_enquiry_messages_wamid ON enquiry_messages(wa_message_id) WHERE wa_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS campus_visit_slots (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    slot_start TIMESTAMP NOT NULL, -- IST wall-clock
    slot_end TIMESTAMP NOT NULL,
    capacity INT NOT NULL DEFAULT 3,
    booked INT NOT NULL DEFAULT 0,
    CHECK (booked >= 0 AND booked <= capacity),
    UNIQUE (school_id, slot_start)
);

CREATE TABLE IF NOT EXISTS campus_visits (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    enquiry_id INT NOT NULL REFERENCES admission_enquiries(id) ON DELETE CASCADE,
    slot_id INT NOT NULL REFERENCES campus_visit_slots(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL DEFAULT 'booked', -- booked | attended | no_show | cancelled
    reminded_24h BOOLEAN NOT NULL DEFAULT FALSE,
    reminded_2h BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_campus_visit_active ON campus_visits(enquiry_id) WHERE status = 'booked';

CREATE TABLE IF NOT EXISTS admission_applications (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    enquiry_id INT NOT NULL UNIQUE REFERENCES admission_enquiries(id) ON DELETE CASCADE,
    public_token VARCHAR(64) NOT NULL UNIQUE,
    form_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    status VARCHAR(20) NOT NULL DEFAULT 'draft', -- draft | submitted | approved | rejected
    submitted_at TIMESTAMP,
    decided_by INT REFERENCES teachers(id),
    decided_at TIMESTAMP,
    decision_note TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- School-controlled facts the admission assistant may quote. The AI is
-- never allowed to answer from anything else (no invented fees/timings).
CREATE TABLE IF NOT EXISTS school_knowledge_base (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    topic VARCHAR(60) NOT NULL, -- 'timings' | 'board' | 'facilities' | 'transport_areas' | 'admission_process' | 'documents_required' | 'address' | 'custom'
    answer TEXT NOT NULL,
    audience VARCHAR(20) NOT NULL DEFAULT 'all', -- 'enquiry' | 'parent' | 'all'
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (school_id, topic)
);

INSERT INTO automation_registry (automation_key, display_name, category, expected_interval_minutes, critical, queue_name, job_name, record_every_minutes) VALUES
  ('admission_assistant', 'Admission enquiry replies (AI)',      'admissions', NULL, true,  NULL, NULL, 60),
  ('admission_followup',  'Admission follow-ups & visit reminders', 'admissions', 30, false, 'AdmissionFollowupQueue', 'admissionFollowups', 120)
ON CONFLICT (automation_key) DO NOTHING;
ALTER TABLE enquiry_messages ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(10) NOT NULL DEFAULT 'sent'; -- 'sent' | 'failed' | 'received'

-- ============================================================
-- Phase 3: Parent WhatsApp assistant
-- Opted-in parents' messages are routed by intent (fee, homework,
-- attendance, bus, holidays, leave, certificate, talk to teacher, safety)
-- instead of every message being treated as a homework doubt. Facts come
-- from SQL scoped to the parent's own children; the model never states a
-- number. Homework questions still go to the existing doubt pipeline.
-- ============================================================

CREATE TABLE IF NOT EXISTS parent_conversations (
    parent_id INT PRIMARY KEY REFERENCES parents(id) ON DELETE CASCADE,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    active_student_id INT REFERENCES students(id) ON DELETE SET NULL,
    state JSONB NOT NULL DEFAULT '{}'::jsonb, -- { pending_intent, awaiting, pending_text }
    state_expires_at TIMESTAMP,
    human_takeover_until TIMESTAMP,
    last_inbound_at TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS parent_messages (
    id BIGSERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    parent_id INT NOT NULL REFERENCES parents(id) ON DELETE CASCADE,
    student_id INT REFERENCES students(id) ON DELETE SET NULL,
    direction VARCHAR(5) NOT NULL, -- 'in' | 'out'
    body TEXT,
    intent VARCHAR(40),
    handled_by VARCHAR(20), -- 'assistant' | 'doubt_bot' | 'staff' | 'escalated' | 'fallback'
    delivery_status VARCHAR(10) NOT NULL DEFAULT 'sent', -- 'received' | 'sent' | 'failed'
    wa_message_id VARCHAR(100),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_parent_messages_parent ON parent_messages(parent_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_parent_messages_school_time ON parent_messages(school_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_parent_messages_wamid ON parent_messages(wa_message_id) WHERE wa_message_id IS NOT NULL;

INSERT INTO automation_registry (automation_key, display_name, category, expected_interval_minutes, critical, queue_name, job_name, record_every_minutes) VALUES
  ('parent_assistant', 'Parent WhatsApp assistant', 'communication', NULL, true, NULL, NULL, 30)
ON CONFLICT (automation_key) DO NOTHING;

-- ============================================================
-- Phase 4a: Automatic teacher substitution
-- A teacher on approved leave, or with no biometric punch by the cutoff,
-- has each of that day's periods assigned to the best free teacher
-- (same subject > teaches that class > fewest substitutions this week),
-- within a daily cap. Unfilled periods go to the Control Center inbox.
-- ============================================================
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS max_substitutions_per_day INT NOT NULL DEFAULT 2;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS substitution_cutoff_time TIME NOT NULL DEFAULT '08:15';
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS auto_substitution BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS substitutions (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    date DATE NOT NULL,
    timetable_slot_id INT NOT NULL REFERENCES timetable_slots(id) ON DELETE CASCADE,
    absent_teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    substitute_teacher_id INT REFERENCES teachers(id) ON DELETE SET NULL, -- NULL = unfilled
    status VARCHAR(20) NOT NULL DEFAULT 'assigned', -- assigned | unfilled | cancelled
    reason VARCHAR(20) NOT NULL, -- 'leave' | 'no_punch' | 'manual'
    score_detail JSONB,
    assigned_by INT REFERENCES teachers(id), -- NULL = automatic
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- One live substitution per period per day (cancelled rows don't block re-planning).
CREATE UNIQUE INDEX IF NOT EXISTS uq_substitution_slot_date ON substitutions(timetable_slot_id, date) WHERE status <> 'cancelled';
CREATE INDEX IF NOT EXISTS idx_substitutions_school_date ON substitutions(school_id, date);

-- Operator marks a teacher absent for a day without a leave request.
CREATE TABLE IF NOT EXISTS teacher_absence_marks (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    date DATE NOT NULL,
    marked_by INT REFERENCES teachers(id),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (teacher_id, date)
);

INSERT INTO automation_registry (automation_key, display_name, category, expected_interval_minutes, critical, queue_name, job_name, record_every_minutes) VALUES
  ('substitution', 'Teacher substitution planner', 'academics', 15, true, 'SubstitutionQueue', 'planSubstitutions', 60)
ON CONFLICT (automation_key) DO NOTHING;

-- ============================================================
-- Phase 4d: Automatic payroll + payslips
-- Monthly: compute each staff member's pay (base, allowances, deductions,
-- loss of pay for unapproved absence), flag anomalies, and put ONE approval
-- in the principal's inbox. On approval: payslips (PDF on demand), staff
-- notified, teacher_salary_history rows written for the existing
-- mark-paid flow, bank CSV for the accountant. Nothing is paid automatically.
-- ============================================================
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS bank_account_name VARCHAR(150);
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS bank_account_number VARCHAR(30);
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS bank_ifsc VARCHAR(15);

CREATE TABLE IF NOT EXISTS salary_components (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT REFERENCES teachers(id) ON DELETE CASCADE, -- NULL = everyone
    name VARCHAR(60) NOT NULL,
    kind VARCHAR(10) NOT NULL, -- 'earning' | 'deduction'
    calc VARCHAR(20) NOT NULL, -- 'fixed' | 'percent_of_base'
    value NUMERIC(10,2) NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    CHECK (kind IN ('earning', 'deduction')),
    CHECK (calc IN ('fixed', 'percent_of_base'))
);

CREATE TABLE IF NOT EXISTS payroll_runs (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    period VARCHAR(7) NOT NULL, -- 'YYYY-MM'
    status VARCHAR(20) NOT NULL DEFAULT 'draft', -- draft | approved
    working_days INT NOT NULL,
    totals JSONB NOT NULL DEFAULT '{}'::jsonb,
    anomalies JSONB NOT NULL DEFAULT '[]'::jsonb,
    approved_by INT REFERENCES teachers(id),
    approved_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (school_id, period)
);

CREATE TABLE IF NOT EXISTS payslips (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    payroll_run_id INT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    breakdown JSONB NOT NULL,
    gross NUMERIC(10,2) NOT NULL,
    deductions NUMERIC(10,2) NOT NULL,
    net_pay NUMERIC(10,2) NOT NULL,
    notified_at TIMESTAMP,
    UNIQUE (payroll_run_id, teacher_id)
);

INSERT INTO automation_registry (automation_key, display_name, category, expected_interval_minutes, critical, queue_name, job_name, record_every_minutes) VALUES
  ('payroll_prepare', 'Monthly payroll preparation', 'fees', NULL, false, 'PayrollQueue', 'preparePayroll', NULL)
ON CONFLICT (automation_key) DO NOTHING;

-- ============================================================
-- Phase 4c: Certificates issued automatically
-- Bonafide / character certificates for active students, and fee
-- certificates when nothing is due, are issued without anyone touching
-- them. Transfer certificates always need the principal's one-click
-- approval and are blocked while fees are due. Each certificate has a
-- gap-free serial per school/type/year and a public verification code;
-- the data printed on it is frozen at issue time.
-- ============================================================
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS principal_name VARCHAR(150);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS affiliation_number VARCHAR(60);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS board_name VARCHAR(60);

CREATE TABLE IF NOT EXISTS certificate_counters (
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    cert_type VARCHAR(40) NOT NULL,
    year INT NOT NULL,
    last_number INT NOT NULL DEFAULT 0,
    PRIMARY KEY (school_id, cert_type, year)
);

CREATE TABLE IF NOT EXISTS issued_certificates (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    request_id INT REFERENCES document_requests(id) ON DELETE SET NULL,
    cert_type VARCHAR(40) NOT NULL,
    serial VARCHAR(40) NOT NULL,
    verify_code VARCHAR(16) NOT NULL UNIQUE,
    data JSONB NOT NULL, -- snapshot printed on the certificate
    issued_by INT REFERENCES teachers(id), -- NULL = automatic
    issued_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMP,
    UNIQUE (school_id, serial)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_issued_cert_request ON issued_certificates(request_id) WHERE request_id IS NOT NULL;

INSERT INTO automation_registry (automation_key, display_name, category, expected_interval_minutes, critical, queue_name, job_name, record_every_minutes) VALUES
  ('certificates', 'Certificate issuing', 'admin', 10, false, 'CertificateQueue', 'processCertificates', 120)
ON CONFLICT (automation_key) DO NOTHING;

-- ============================================================
-- Phase 4b: Timetable generator
-- The school enters what each class needs (subject, teacher, periods per
-- week) and when teachers are unavailable; the solver produces a draft with
-- zero clashes; the principal publishes it. Publishing updates existing
-- timetable_slots rows in place (keeping their ids, so lesson plans and
-- substitution history stay attached) and a backup of the previous
-- timetable is kept as a draft for rollback.
-- ============================================================
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS periods_per_day INT NOT NULL DEFAULT 8;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS working_days VARCHAR(20) NOT NULL DEFAULT '1,2,3,4,5,6';
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS period_times JSONB; -- [{"start":"08:00","end":"08:40"}, ...]

CREATE TABLE IF NOT EXISTS timetable_requirements (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject_id INT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    teacher_id INT REFERENCES teachers(id) ON DELETE SET NULL,
    periods_per_week SMALLINT NOT NULL CHECK (periods_per_week BETWEEN 1 AND 20),
    heavy BOOLEAN NOT NULL DEFAULT FALSE, -- keep out of the last period
    UNIQUE (class_id, subject_id)
);

CREATE TABLE IF NOT EXISTS teacher_unavailability (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    day_of_week SMALLINT NOT NULL,
    period_number SMALLINT NOT NULL,
    UNIQUE (teacher_id, day_of_week, period_number)
);

CREATE TABLE IF NOT EXISTS timetable_drafts (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    slots JSONB NOT NULL,
    unplaced JSONB NOT NULL DEFAULT '[]'::jsonb,
    penalty NUMERIC NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'draft', -- draft | published | backup | discarded
    created_by INT REFERENCES teachers(id),
    published_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- Refresh tokens (Priority 1 gap): access JWTs expire hard at 12h with
-- no way to renew short of a full re-login. This adds a long-lived,
-- rotating refresh token per session so the frontend can silently mint
-- a new access token instead of forcing the user back to the login
-- screen every 12 hours.
--
-- Only the SHA-256 hash is stored, never the raw token (same principle
-- as password_hash) — a DB leak alone can't be replayed. subject_type/
-- subject_id is polymorphic (teacher | student | super_admin) rather
-- than three separate tables, matching the actor_type/actor_id pattern
-- audit_log already uses for the same reason.
--
-- Rotation: /auth/refresh deletes the row it consumed and inserts a new
-- one for the same subject inside one transaction, so a refresh token
-- can only be used once — a stolen-and-replayed old token simply stops
-- working the moment the legitimate client rotates past it.
-- ============================================================
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id BIGSERIAL PRIMARY KEY,
    subject_type VARCHAR(20) NOT NULL, -- 'teacher' | 'student' | 'super_admin'
    subject_id INT NOT NULL,
    school_id INT REFERENCES schools(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_subject ON refresh_tokens(subject_type, subject_id);

-- Certificate PDFs were only ever generated on the fly for the download
-- button — never persisted anywhere, so there was nothing stable to WhatsApp
-- to the family directly (only a text notification with the serial number
-- went out). This stores the exact PDF generated at issuance time in S3, so
-- the same bytes can be re-served instantly and handed to sendMediaMessage.
ALTER TABLE issued_certificates ADD COLUMN IF NOT EXISTS pdf_url TEXT;

-- Opt-in statutory payroll deductions. Off by default: not every school
-- wants these auto-applied on day one, and turning them on silently would
-- change already-approved-looking draft numbers underneath an accountant.
-- Formulas are the standard statutory ones (PF: 12% of basic capped at the
-- ₹15,000 wage ceiling; ESI: 0.75% of gross, only when gross <= ₹21,000/mo —
-- above that an employee is outside the scheme entirely, not just capped).
-- TDS is deliberately NOT auto-calculated here: correct TDS needs each
-- employee's projected annual income and investment declarations, which
-- this system doesn't collect — an accountant enters it manually as a fixed
-- deduction via the existing salary_components mechanism instead.
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS pf_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS esi_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- ============================================================
-- Timetable: rooms as a real constraint. Previously the solver only ever
-- checked class/teacher availability — two classes needing the same lab in
-- the same period could both get placed there with nothing to stop it.
-- room_id on a requirement is optional: a subject with no room requirement
-- (most of them — a home-class lesson needs no dedicated room) is placed
-- exactly as before, so this is purely additive for schools that use it.
-- ============================================================
CREATE TABLE IF NOT EXISTS rooms (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    name VARCHAR(60) NOT NULL,
    room_type VARCHAR(20) NOT NULL DEFAULT 'classroom', -- 'classroom' | 'lab' | 'other'
    capacity INT,
    UNIQUE (school_id, name)
);
ALTER TABLE timetable_requirements ADD COLUMN IF NOT EXISTS room_id INT REFERENCES rooms(id) ON DELETE SET NULL;
ALTER TABLE timetable_slots ADD COLUMN IF NOT EXISTS room_id INT REFERENCES rooms(id) ON DELETE SET NULL;

-- ============================================================
-- Admissions: an online application fee, paid the same way student fees
-- already are (a Razorpay payment link, sent over WhatsApp, reconciled by
-- the existing webhook). Mirrors fee_payment_links exactly, but keyed to an
-- enquiry instead of a student_id — there is no student row yet at
-- application stage, that's only created on "Admit".
-- ============================================================
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS admission_fee_amount NUMERIC(10,2);
CREATE TABLE IF NOT EXISTS admission_payment_links (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    enquiry_id INT NOT NULL REFERENCES admission_enquiries(id) ON DELETE CASCADE,
    amount NUMERIC(10,2) NOT NULL,
    reference_id VARCHAR(80) NOT NULL UNIQUE,
    razorpay_link_id VARCHAR(80),
    razorpay_link_url TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'CREATED', -- CREATED | PAID
    paid_at TIMESTAMP,
    created_by INT REFERENCES teachers(id),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admission_payment_links_enquiry ON admission_payment_links(enquiry_id);

-- ---------- Waynur plan billing v2 (Razorpay Subscriptions) ----------
-- Plan catalog lives in the DB now instead of a hardcoded object in
-- routes/billing.js. price_paise is the PRE-GST list price shown to schools;
-- the Razorpay Plan referenced by razorpay_plan_id must be created at the
-- GST-inclusive amount (price × 1.18) since Razorpay charges exactly the
-- plan amount. razorpay_plan_id NULL → that plan can't be bought online.
CREATE TABLE IF NOT EXISTS plans (
    code VARCHAR(20) PRIMARY KEY,
    name VARCHAR(50) NOT NULL,
    price_paise BIGINT NOT NULL,
    yearly_price_paise BIGINT,
    student_limit INT NOT NULL,
    accountant_seats INT NOT NULL,
    razorpay_plan_id VARCHAR(100),
    rank INT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO plans (code, name, price_paise, yearly_price_paise, student_limit, accountant_seats, rank) VALUES
  ('starter',  'Starter',   499900,  4999000, 100,    0,  1),
  ('growth',   'Growth',   1299900, 12999000, 500,    2,  2),
  ('district', 'District', 2999900, 29999000, 999999, 10, 3)
ON CONFLICT (code) DO NOTHING;

-- Super Admin edits to the plan catalog (price, limits, Razorpay plan ID).
-- Separate from audit_log because that table is per-school.
CREATE TABLE IF NOT EXISTS plan_audit (
    id SERIAL PRIMARY KEY,
    plan_code VARCHAR(20) NOT NULL,
    actor_id INT,
    action VARCHAR(50) NOT NULL,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subscriptions (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    plan_code VARCHAR(20) NOT NULL REFERENCES plans(code),
    billing_cycle VARCHAR(10) NOT NULL DEFAULT 'monthly',      -- 'monthly' (Razorpay subscription) | 'yearly' (one-time order)
    kind VARCHAR(12) NOT NULL DEFAULT 'new',                   -- 'new' | 'upgrade' | 'downgrade' | 'renewal'
    razorpay_subscription_id VARCHAR(100) UNIQUE,
    razorpay_order_id VARCHAR(100) UNIQUE,
    status VARCHAR(20) NOT NULL DEFAULT 'created',             -- created | authenticated | active | pending | halted | cancelled | completed | expired
    current_period_start TIMESTAMPTZ,
    current_period_end TIMESTAMPTZ,
    replaces_subscription_id INT REFERENCES subscriptions(id),
    cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
    halted_at TIMESTAMPTZ,
    created_by INT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_school ON subscriptions(school_id, created_at DESC);

-- The school row stays the denormalised "current state" every other route
-- already reads (plan, billing_status, plan_renews_at); subscriptions is the
-- history. pending_plan_code = a downgrade booked for the next cycle.
ALTER TABLE schools ADD COLUMN IF NOT EXISTS pending_plan_code VARCHAR(20);
ALTER TABLE schools ADD COLUMN IF NOT EXISTS current_subscription_id INT;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS current_period_end TIMESTAMPTZ;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS billing_grace_until TIMESTAMPTZ;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS billing_gstin VARCHAR(15);
ALTER TABLE schools ADD COLUMN IF NOT EXISTS billing_legal_name VARCHAR(255);
ALTER TABLE schools ADD COLUMN IF NOT EXISTS billing_address TEXT;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS billing_state_code VARCHAR(2); -- GST state code, e.g. '03' Punjab
ALTER TABLE schools ALTER COLUMN billing_status TYPE VARCHAR(24);

-- Every webhook delivery, verbatim. UNIQUE razorpay_event_id = idempotency:
-- Razorpay retries deliveries, so the same event can arrive several times.
CREATE TABLE IF NOT EXISTS billing_events (
    id BIGSERIAL PRIMARY KEY,
    razorpay_event_id VARCHAR(100) UNIQUE NOT NULL,
    event VARCHAR(60) NOT NULL,
    payload JSONB NOT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'received',             -- received | processed | ignored | failed
    attempts INT NOT NULL DEFAULT 0,
    error TEXT,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_billing_events_pending ON billing_events(status, received_at) WHERE status IN ('received', 'failed');

-- GST tax invoices for plan payments. Numbering is gap-free and sequential
-- per financial year (row lock on invoice_counters), as GST rules require.
CREATE TABLE IF NOT EXISTS invoice_counters (
    fy VARCHAR(7) PRIMARY KEY,          -- '2026-27'
    last_seq INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS invoices (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE RESTRICT,
    subscription_id INT REFERENCES subscriptions(id),
    invoice_number VARCHAR(30) UNIQUE NOT NULL,
    fy VARCHAR(7) NOT NULL,
    seq INT NOT NULL,
    razorpay_payment_id VARCHAR(100) UNIQUE,
    plan_code VARCHAR(20),
    description TEXT NOT NULL,
    sac_code VARCHAR(10) NOT NULL DEFAULT '998314',
    taxable_paise BIGINT NOT NULL,
    cgst_paise BIGINT NOT NULL DEFAULT 0,
    sgst_paise BIGINT NOT NULL DEFAULT 0,
    igst_paise BIGINT NOT NULL DEFAULT 0,
    total_paise BIGINT NOT NULL,
    place_of_supply VARCHAR(2),
    buyer_name VARCHAR(255),
    buyer_gstin VARCHAR(15),
    buyer_address TEXT,
    period_start TIMESTAMPTZ,
    period_end TIMESTAMPTZ,
    issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (fy, seq)
);
CREATE INDEX IF NOT EXISTS idx_invoices_school ON invoices(school_id, issued_at DESC);

-- ------------------------------------------------------------------
-- Website blog (waynur.com/blog), managed from the standalone /blog-admin
-- panel. Not school data: no school_id, and not tied to teachers or
-- super_admins — see routes/blog.js.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS blog_posts (
    id SERIAL PRIMARY KEY,
    slug VARCHAR(120) UNIQUE NOT NULL,
    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,                    -- sanitised HTML article body
    meta_title VARCHAR(255) NOT NULL,
    meta_description VARCHAR(500) NOT NULL DEFAULT '',
    tags TEXT[] NOT NULL DEFAULT '{}',
    image_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_blog_posts_created ON blog_posts(created_at DESC);
-- Old slug -> new slug, written automatically when a post's slug is changed in
-- /blog-admin, so backlinks to the old URL get a 301 instead of a 404.
CREATE TABLE IF NOT EXISTS blog_slug_redirects (
    old_slug VARCHAR(120) PRIMARY KEY,
    new_slug VARCHAR(120) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------- Per-school WhatsApp Business connection (added by Super Admin) ----------
-- Each school sends from its own number. The number + Phone Number ID stay on
-- school_settings (already there); the access token lives in its own table so
-- it can never ride along on a `SELECT * FROM school_settings`, and is stored
-- encrypted (utils/secretBox.js). Only a Super Admin can write these.
CREATE TABLE IF NOT EXISTS school_whatsapp_credentials (
    school_id INT PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE,
    access_token_enc TEXT NOT NULL,
    token_hint VARCHAR(20),
    waba_id VARCHAR(40),
    connected_by INT REFERENCES super_admins(id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS whatsapp_verified_name VARCHAR(255);
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS whatsapp_connected_at TIMESTAMP;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS whatsapp_connection_emailed_at TIMESTAMP;
-- Before this, whatsapp_connected only meant "the principal verified a number
-- by OTP" while every school actually sent from one shared platform number.
-- A school is connected now only if a Super Admin has saved its own keys.
UPDATE school_settings ss SET whatsapp_connected = FALSE
 WHERE whatsapp_connected = TRUE
   AND NOT EXISTS (SELECT 1 FROM school_whatsapp_credentials c WHERE c.school_id = ss.school_id);

-- ============================================================
-- Staff automation + homework fixes (Oct 2026)
-- ============================================================

-- homework.subject_id has always been shown to students and parents as-is
-- (the Student Portal and the WhatsApp parent assistant both print it), so
-- it holds the subject's NAME. subject_ref_id is the real link to subjects,
-- the same split syllabus_calendar uses (subject_id text + subject_ref_id FK).
ALTER TABLE homework ADD COLUMN IF NOT EXISTS subject_ref_id INT REFERENCES subjects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_homework_created_by ON homework(created_by);

-- A substitution can be planned days ahead (leave approved in advance), but
-- the approved WhatsApp template says "you have a substitution today". So
-- the WhatsApp goes out on the day itself; notify_pending marks rows whose
-- substitute still has to be told. Existing rows default to FALSE: they
-- were already notified by the old plan-time send.
ALTER TABLE substitutions ADD COLUMN IF NOT EXISTS notify_pending BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_substitutions_notify_pending ON substitutions(school_id, date) WHERE notify_pending;

-- One guidance nudge per teacher, chapter and day, however many times the
-- job runs (restart, manual "Run now"). Same insert-as-dedupe pattern as
-- teaching_reminder_log.
CREATE TABLE IF NOT EXISTS daily_guidance_log (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    teacher_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    syllabus_calendar_id INT NOT NULL REFERENCES syllabus_calendar(id) ON DELETE CASCADE,
    guidance_date DATE NOT NULL,
    notified_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (teacher_id, syllabus_calendar_id, guidance_date)
);
CREATE INDEX IF NOT EXISTS idx_daily_guidance_log_school ON daily_guidance_log(school_id);

-- ============================================================
-- Per-school Razorpay account (added by Super Admin) — Oct 2026
-- ============================================================
-- School fee money must land in the SCHOOL's own bank account, not Waynur's.
-- So fee payment links, fee reminders and admission application-fee links are
-- created with the school's own Razorpay keys, and that Razorpay account posts
-- its payment webhooks to a per-school URL
--   /api/payment-links/webhook/school/<school_id>
-- signed with the school's own webhook secret.
-- Waynur's platform keys (RAZORPAY_KEY_ID / _SECRET in .env) are used ONLY for
-- Waynur's own plan billing (subscriptions / orders) from here on.
-- Secrets are stored encrypted (utils/secretBox.js), in their own table so
-- they can never ride along on a `SELECT * FROM school_settings`. Only a
-- Super Admin can write them; no API ever returns them.
CREATE TABLE IF NOT EXISTS school_razorpay_credentials (
    school_id INT PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE,
    key_id VARCHAR(64) NOT NULL,
    key_secret_enc TEXT NOT NULL,
    secret_hint VARCHAR(20),
    webhook_secret_enc TEXT NOT NULL,
    webhook_hint VARCHAR(20),
    mode VARCHAR(8) NOT NULL, -- 'live' | 'test' (from the key id prefix)
    connected_by INT REFERENCES super_admins(id) ON DELETE SET NULL,
    last_webhook_at TIMESTAMP, -- last correctly signed webhook from this account
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Which Razorpay account a link was created in. A link may only be marked
-- paid by a webhook from that same account: 'platform' rows (everything
-- created before this change) by the platform webhook, 'school' rows by that
-- school's own webhook.
ALTER TABLE fee_payment_links ADD COLUMN IF NOT EXISTS razorpay_account VARCHAR(10) NOT NULL DEFAULT 'platform';
ALTER TABLE admission_payment_links ADD COLUMN IF NOT EXISTS razorpay_account VARCHAR(10) NOT NULL DEFAULT 'platform';

-- ---------- School branding on its own documents (Oct 2026) ----------
-- logo_url has been on school_settings from the start; this is the one theme
-- colour the principal picks in Settings -> Branding ('#rrggbb'). Both are
-- printed on the school's certificates and payslips
-- (services/schoolBranding.js). NULL = the neutral look used before.
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS brand_color VARCHAR(7);

-- ---------- WhatsApp templates reworded after the 7-8 Oct template test ----------
-- An approved Meta template cannot gain a variable or change category in
-- place without every send failing in between (the number of values sent must
-- equal the number of {{n}} in the template). So each reworded template is a
-- NEW template name on Meta, and these rows move to it. Until this runs, the
-- old names keep working untouched.
--
-- Each UPDATE only touches a row still on the old global template, so it runs
-- once and leaves a school's own override alone. This file is applied on
-- every boot: DEPLOY ONLY AFTER the five templates below are approved in
-- WhatsApp Manager for every WhatsApp account in use, otherwise these five
-- messages fail until they are. Exact wording: backend/docs/WhatsApp_Templates_Oct_2026.md
--
-- recurring_doubt_class_update: same three variables; the old template was
-- filed under Marketing by Meta, and a category cannot be edited.
UPDATE notification_templates
SET whatsapp_template_name = 'recurring_doubt_class_update'
WHERE school_id IS NULL AND trigger_event = 'recurring_doubt_signal'
  AND whatsapp_template_name = 'recurring_doubt_signal_alert';

-- staff_leave_pending_review_alert: adds the dates; "3 days" replaces "3.0 day(s)".
UPDATE notification_templates
SET whatsapp_template_name = 'staff_leave_pending_review_alert',
    whatsapp_param_order = '["teacher_name","leave_type","days_label","start_date","end_date"]'::jsonb,
    dashboard_body_template = '{{teacher_name}}''s {{leave_type}} leave request ({{days_label}}, {{start_date}} to {{end_date}}) is pending approval.'
WHERE school_id IS NULL AND trigger_event = 'staff_leave_pending_reminder'
  AND whatsapp_template_name = 'staff_leave_pending_reminder_alert';

-- petty_cash_pending_review_alert: the real wait instead of "a few days".
UPDATE notification_templates
SET whatsapp_template_name = 'petty_cash_pending_review_alert',
    whatsapp_param_order = '["requested_by","amount","pending_label"]'::jsonb,
    dashboard_body_template = 'A ₹{{amount}} petty cash request from {{requested_by}} has been pending for {{pending_label}}.'
WHERE school_id IS NULL AND trigger_event = 'petty_cash_pending_reminder'
  AND whatsapp_template_name = 'petty_cash_pending_reminder_alert';

-- low_attendance_threshold_alert: states the school's minimum.
UPDATE notification_templates
SET whatsapp_template_name = 'low_attendance_threshold_alert',
    whatsapp_param_order = '["student_name","attendance_percent","window_days","threshold_percent"]'::jsonb,
    dashboard_body_template = '{{student_name}}''s attendance over the last {{window_days}} days is {{attendance_percent}}% — below the school''s minimum of {{threshold_percent}}%.'
WHERE school_id IS NULL AND trigger_event = 'low_attendance_alert'
  AND whatsapp_template_name = 'low_attendance_alert';

-- upcoming_event_reminder_alert was edited in place on Meta on 8 Oct (same
-- three variables: "... on {{2}}, in {{3}} days."). Only the in-app text
-- needs to follow.
UPDATE notification_templates
SET dashboard_body_template = '{{event_title}} is coming up on {{event_date}}, in {{days_before}} days.'
WHERE trigger_event = 'upcoming_event_reminder'
  AND dashboard_body_template = '{{event_title}} is coming up on {{event_date}} ({{days_before}} day(s) from now).';

-- ---------- Delivery reports for every WhatsApp message, not only broadcasts ----------
-- Meta reports "failed" after it has accepted a message. Broadcasts already
-- recorded that; notifications and absence alerts stayed "sent". The webhook
-- now finds both by Meta's message id (routes/whatsapp.js recordDeliveryStatus).
-- dashboard_notifications.whatsapp_status gains 'delivered' and 'read'.
ALTER TABLE notification_log ADD COLUMN IF NOT EXISTS wa_message_id VARCHAR(100);
ALTER TABLE notification_log ADD COLUMN IF NOT EXISTS delivery_error TEXT;
CREATE INDEX IF NOT EXISTS idx_notification_log_wa_message_id ON notification_log(wa_message_id) WHERE wa_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dashboard_notifications_wa_message_id ON dashboard_notifications(whatsapp_message_id) WHERE whatsapp_message_id IS NOT NULL;

-- ---------- Homework & lesson plans: media attachments + one-time class share (Oct 2026) ----------
-- A teacher can attach an image/document and share the item to the whole class
-- exactly once. shared_at is the one-time latch: the share endpoints claim it
-- with "UPDATE ... WHERE shared_at IS NULL", so a double-tap, a retry or a
-- second device can never message the class twice.
-- Homework used to notify the class the moment it was created, so rows that
-- already exist are marked as shared (only on the run that adds the column).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'homework' AND column_name = 'shared_at') THEN
    ALTER TABLE homework ADD COLUMN shared_at TIMESTAMP;
    UPDATE homework SET shared_at = created_at;
  END IF;
END $$;
ALTER TABLE homework ADD COLUMN IF NOT EXISTS attachment_url TEXT;
ALTER TABLE homework ADD COLUMN IF NOT EXISTS attachment_name VARCHAR(255);
ALTER TABLE homework ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'portal'; -- 'portal' | 'whatsapp'
ALTER TABLE lesson_plans ADD COLUMN IF NOT EXISTS attachment_name VARCHAR(255);
ALTER TABLE lesson_plans ADD COLUMN IF NOT EXISTS shared_at TIMESTAMP;
ALTER TABLE lesson_plans ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'portal';

-- Homework photos/PDFs go out as WhatsApp media after the template message.
UPDATE notification_templates SET media_supported = TRUE
WHERE trigger_event = 'homework_assigned' AND media_supported = FALSE;

-- Lesson plan shared with a class. Dashboard (Student Portal) only until a
-- WhatsApp template is approved on Meta — set whatsapp_template_name and
-- whatsapp_param_order on this row to switch WhatsApp on.
INSERT INTO notification_templates (school_id, trigger_event, channel, name, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'lesson_plan_shared', 'both', 'Lesson Plan Shared',
       'Lesson plan: {{title}}', '{{subject}} — {{description}}', TRUE
WHERE NOT EXISTS (SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'lesson_plan_shared');

-- ---------- Exam syllabus + study plan (Oct 2026) ----------
-- Each exam can carry its own syllabus (chapters per subject). The planner
-- (utils/studyPlan.js) splits it across the days before the exam into lesson
-- plans, homework, chapter tests and revision; plan rows can be turned into
-- draft homework / lesson plans with one click.
CREATE TABLE IF NOT EXISTS exam_syllabus_items (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    exam_id INT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    subject_id INT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    chapter_name VARCHAR(255) NOT NULL,
    topics TEXT,
    weight INT NOT NULL DEFAULT 1,
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_exam_syllabus_exam ON exam_syllabus_items(exam_id);

CREATE TABLE IF NOT EXISTS exam_plan_items (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    exam_id INT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    subject_id INT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    chapter_name VARCHAR(255) NOT NULL,
    activity_type VARCHAR(20) NOT NULL, -- 'lesson_plan' | 'homework' | 'test' | 'revision'
    title VARCHAR(255) NOT NULL,
    planned_date DATE NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    homework_id INT REFERENCES homework(id) ON DELETE SET NULL,
    lesson_plan_id INT REFERENCES lesson_plans(id) ON DELETE SET NULL,
    created_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_exam_plan_exam ON exam_plan_items(exam_id, planned_date);
ALTER TABLE exams ADD COLUMN IF NOT EXISTS exam_date DATE;

-- ---------- Student supporting documents (Oct 2026) ----------
-- Photos, certificates, ID proofs shown on the complete student profile.
-- The file lives under a private S3 key and is only served through
-- GET /api/profiles/students/:id/documents/:docId/file (authorised).
CREATE TABLE IF NOT EXISTS student_documents (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    doc_type VARCHAR(30) NOT NULL, -- photo | birth_certificate | id_proof | transfer_certificate | marksheet | medical | address_proof | other
    title VARCHAR(255) NOT NULL,
    file_key TEXT NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    size_bytes INT NOT NULL,
    uploaded_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_student_documents_student ON student_documents(student_id);

-- ---------- Role-based salary structure (Oct 2026) ----------
-- One monthly base salary per staff ROLE (teacher, accountant, ...). A staff
-- member's own teacher_salary row, when present, overrides it; otherwise they
-- get their role's amount. salary_components.role scopes an allowance/deduction
-- to one role (NULL = everyone, as before).
CREATE TABLE IF NOT EXISTS role_salary_structures (
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    role VARCHAR(20) NOT NULL,
    monthly_amount NUMERIC(10,2) NOT NULL CHECK (monthly_amount >= 0),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (school_id, role)
);
ALTER TABLE salary_components ADD COLUMN IF NOT EXISTS role VARCHAR(20);

-- ---------- AI Assistant for principal / operator (Oct 2026) ----------
-- A conversational assistant that answers from the school's own records
-- (read-only tools, always scoped to the caller's school), drafts documents,
-- and can only PROPOSE changes: every proposed action waits in
-- assistant_actions for a human click. assistant_memory is its "brain" — what
-- it has been told to remember or has learned; the user can review and delete.
CREATE TABLE IF NOT EXISTS assistant_conversations (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    user_id INT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    title VARCHAR(200),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_assistant_conv_user ON assistant_conversations(school_id, user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS assistant_messages (
    id BIGSERIAL PRIMARY KEY,
    conversation_id INT NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    role VARCHAR(10) NOT NULL, -- 'user' | 'assistant'
    content JSONB NOT NULL,    -- Anthropic content blocks, replayed to the model
    text TEXT,                 -- what the person sees
    tools_used JSONB,          -- names of tools called for this answer
    rating SMALLINT,           -- 1 = helpful, -1 = not helpful
    feedback TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_assistant_msgs_conv ON assistant_messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS assistant_memory (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    kind VARCHAR(20) NOT NULL DEFAULT 'fact', -- 'fact' | 'preference' | 'policy' | 'lesson'
    content TEXT NOT NULL,
    source VARCHAR(20) NOT NULL DEFAULT 'user', -- 'user' (asked to remember) | 'assistant' | 'review' (weekly self-review)
    status VARCHAR(10) NOT NULL DEFAULT 'active', -- 'active' | 'pending' (needs approval) | 'archived'
    created_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_assistant_memory_school ON assistant_memory(school_id, status);

CREATE TABLE IF NOT EXISTS assistant_actions (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    conversation_id INT REFERENCES assistant_conversations(id) ON DELETE SET NULL,
    action_key VARCHAR(80) NOT NULL, -- must be a registered action (opsService.registerAction)
    params JSONB NOT NULL DEFAULT '{}'::jsonb,
    summary TEXT NOT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected' | 'failed'
    result TEXT,
    decided_by INT REFERENCES teachers(id),
    decided_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_assistant_actions_school ON assistant_actions(school_id, status);

CREATE TABLE IF NOT EXISTS assistant_documents (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    conversation_id INT REFERENCES assistant_conversations(id) ON DELETE SET NULL,
    title VARCHAR(200) NOT NULL,
    body TEXT NOT NULL,
    created_by INT REFERENCES teachers(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Weekly self-review output: ideas for making the software better. The
-- assistant cannot change code or settings itself — these are for the team.
CREATE TABLE IF NOT EXISTS assistant_suggestions (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    category VARCHAR(30) NOT NULL DEFAULT 'general', -- 'automation' | 'data_quality' | 'workflow' | 'feature' | 'general'
    title VARCHAR(200) NOT NULL,
    detail TEXT,
    evidence TEXT,
    status VARCHAR(12) NOT NULL DEFAULT 'new', -- 'new' | 'accepted' | 'dismissed'
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_assistant_suggestions_school ON assistant_suggestions(school_id, status);

-- ---------- Student learning memory (Oct 2026) ----------
-- What the AI Home Tutor has learned about each student from their tutoring
-- sessions (plus teacher observations and exam marks): strengths, what they
-- struggle with, interests, pace and engagement. The tutor reads it at the
-- start of every session so it knows the student like a regular teacher does;
-- teachers and the principal can read, correct or clear it. Learning-related
-- only — never family, health or other personal details.
CREATE TABLE IF NOT EXISTS student_learning_profiles (
    student_id INT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    summary TEXT,
    strengths JSONB NOT NULL DEFAULT '[]'::jsonb,
    struggles JSONB NOT NULL DEFAULT '[]'::jsonb,
    interests JSONB NOT NULL DEFAULT '[]'::jsonb,
    engagement TEXT,   -- pace, persistence, how they respond to hints
    next_steps JSONB NOT NULL DEFAULT '[]'::jsonb, -- what would help them next
    sessions_reviewed INT NOT NULL DEFAULT 0,
    edited_by INT REFERENCES teachers(id), -- last human edit, if any
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE tutor_sessions ADD COLUMN IF NOT EXISTS memory_reviewed_len INT NOT NULL DEFAULT 0;

-- ============================================================
-- AI automation roadmap, phases 1–2 (Oct 2026)
--   A1 student early-warning, B1 principal's daily plan,
--   A2 parent weekly progress notes.
-- Rules for all three: facts come from SQL, the AI only phrases and
-- prioritises; anything that messages a parent needs a person's approval;
-- children's data stays learning-related. All additive and re-runnable.
-- ============================================================

-- ---------- A1: weekly "needs attention" list ----------
-- One row per student per ISO week when the combined signals cross the
-- threshold. signals holds the evidence that was used (shown to staff).
CREATE TABLE IF NOT EXISTS student_attention_flags (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    class_id INT REFERENCES classes(id) ON DELETE SET NULL,
    period VARCHAR(20) NOT NULL, -- ISO week, e.g. '2026-W42'
    score INT NOT NULL,
    signals JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{key, label, evidence, weight, principal_only}]
    reason TEXT NOT NULL,      -- plain-English why
    first_step TEXT,           -- suggested first thing to try
    status VARCHAR(20) NOT NULL DEFAULT 'open', -- 'open' | 'acted' | 'false_alarm' | 'dismissed'
    action_note TEXT,
    decided_by INT REFERENCES teachers(id),
    decided_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (student_id, period)
);
CREATE INDEX IF NOT EXISTS idx_attention_flags_school ON student_attention_flags(school_id, period, status);

-- ---------- B1: principal's daily plan ----------
-- items: [{key, title, why, evidence, link, action_id, feedback}]
CREATE TABLE IF NOT EXISTS principal_daily_plans (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    plan_date DATE NOT NULL,
    items JSONB NOT NULL DEFAULT '[]'::jsonb,
    summary TEXT,
    generated_by VARCHAR(10) NOT NULL DEFAULT 'rules', -- 'ai' | 'rules'
    whatsapp_sent INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (school_id, plan_date)
);

-- Where an approval request came from, so the plan's approval rate can be
-- measured even after a plan is rebuilt.
ALTER TABLE assistant_actions ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'assistant'; -- 'assistant' | 'daily_plan'

-- ---------- A2: parent weekly progress notes ----------
-- Consent for AI-written learning notes, separate from WhatsApp opt-in.
-- 'unknown' until the school records the parent's answer.
ALTER TABLE parents ADD COLUMN IF NOT EXISTS ai_notes_consent VARCHAR(10) NOT NULL DEFAULT 'unknown'; -- 'unknown' | 'granted' | 'declined'
ALTER TABLE parents ADD COLUMN IF NOT EXISTS ai_notes_consent_at TIMESTAMP;
ALTER TABLE parents ADD COLUMN IF NOT EXISTS ai_notes_consent_by INT REFERENCES teachers(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS parent_progress_notes (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    class_id INT REFERENCES classes(id) ON DELETE SET NULL,
    parent_id INT REFERENCES parents(id) ON DELETE SET NULL,
    period VARCHAR(20) NOT NULL,
    language VARCHAR(10) NOT NULL DEFAULT 'en', -- 'en' | 'hi' | 'pa' | 'hinglish'
    note TEXT NOT NULL,
    facts JSONB NOT NULL DEFAULT '{}'::jsonb, -- exactly what the note was written from
    generated_by VARCHAR(10) NOT NULL DEFAULT 'rules', -- 'ai' | 'rules'
    edited BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(12) NOT NULL DEFAULT 'draft', -- 'draft' | 'approved' | 'rejected' | 'sending' | 'sent' | 'failed' | 'expired'
    approved_by INT REFERENCES teachers(id),
    approved_at TIMESTAMP,
    sent_at TIMESTAMP,
    send_started_at TIMESTAMP, -- set when a sender claims it; guards against double sends
    error TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (student_id, period)
);
CREATE INDEX IF NOT EXISTS idx_progress_notes_school ON parent_progress_notes(school_id, period, status);

-- Per-school switches. Notes are OFF until the school turns them on (they
-- need a Meta template and a consent decision first).
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS early_warning_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS daily_plan_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS progress_notes_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS progress_notes_consent_mode VARCHAR(12) NOT NULL DEFAULT 'explicit'; -- 'explicit' (only granted) | 'opt_out' (all except declined)
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS progress_notes_approver VARCHAR(16) NOT NULL DEFAULT 'class_teacher'; -- 'class_teacher' | 'principal'
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS progress_notes_language VARCHAR(10) NOT NULL DEFAULT 'parent'; -- 'parent' | 'en' | 'hinglish'

-- Template to create and get approved in Meta (Utility, language en; add hi/pa later):
--   name: student_progress_note
--   body: "Weekly note about {{1}} from school: {{2}} Reply STOP to stop school messages."
INSERT INTO notification_templates (school_id, trigger_event, channel, name, whatsapp_template_name, whatsapp_param_order, dashboard_title_template, dashboard_body_template, media_supported)
SELECT NULL, 'parent_progress_note', 'both', 'Parent Weekly Progress Note',
       'student_progress_note', '["student_name","note"]'::jsonb,
       'Weekly note about {{student_name}}', '{{note}}', FALSE
WHERE NOT EXISTS (SELECT 1 FROM notification_templates nt WHERE nt.school_id IS NULL AND nt.trigger_event = 'parent_progress_note');

INSERT INTO automation_registry (automation_key, display_name, category, expected_interval_minutes, critical, queue_name, job_name, record_every_minutes) VALUES
  ('student_early_warning',  'Weekly student early-warning (AI)',      'ai', 10080, false, 'AiAutomationQueue', 'weeklyEarlyWarning', NULL),
  ('principal_daily_plan',   'Principal''s daily plan (AI)',           'ai', 1440,  false, 'AiAutomationQueue', 'dailyPrincipalPlan', NULL),
  ('progress_notes_draft',   'Parent progress notes: weekly drafts (AI)', 'ai', 10080, false, 'AiAutomationQueue', 'draftProgressNotes', NULL),
  ('progress_notes_send',    'Parent progress notes: send approved',   'communication', 30, false, 'AiAutomationQueue', 'sendProgressNotes', 180)
ON CONFLICT (automation_key) DO NOTHING;

-- ---------- AI usage metering (AI Tutor cost reduction PR) ----------
-- One row per metered AI call. Used for the Super Admin AI cost report and
-- for the per-student monthly AI Tutor quota (TUTOR_MONTHLY_TOKEN_CAP).
CREATE TABLE IF NOT EXISTS ai_usage_log (
    id BIGSERIAL PRIMARY KEY,
    school_id INT REFERENCES schools(id) ON DELETE CASCADE,
    student_id INT REFERENCES students(id) ON DELETE SET NULL,
    feature VARCHAR(40) NOT NULL,              -- 'tutor', 'doubt_hint', ...
    model VARCHAR(60) NOT NULL,
    input_tokens INT NOT NULL DEFAULT 0,
    output_tokens INT NOT NULL DEFAULT 0,
    cache_write_tokens INT NOT NULL DEFAULT 0,
    cache_read_tokens INT NOT NULL DEFAULT 0,
    cost_inr NUMERIC(12,4) NOT NULL DEFAULT 0,
    ref_id INT,                                -- e.g. tutor_sessions.id
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_student_month ON ai_usage_log(student_id, feature, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_school_month ON ai_usage_log(school_id, created_at);
-- ---------- Core (₹400) / AI (₹650) per-student plans — manual billing ----------
-- Price per student per YEAR, before GST, with a yearly minimum per school.
-- Payment is collected outside Waynur and recorded by the Super Admin.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS per_student_yearly_paise BIGINT;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS min_yearly_paise BIGINT;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS includes_ai BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS billing_mode VARCHAR(12) NOT NULL DEFAULT 'razorpay'; -- 'razorpay' | 'manual'
INSERT INTO plans (code, name, price_paise, yearly_price_paise, student_limit, accountant_seats, rank, per_student_yearly_paise, min_yearly_paise, includes_ai, billing_mode) VALUES
  ('core', 'Waynur Core', 0, NULL, 999999, 999999, 10, 40000, 2500000, FALSE, 'manual'),
  ('ai',   'Waynur AI',   0, NULL, 999999, 999999, 11, 65000, 3500000, TRUE,  'manual')
ON CONFLICT (code) DO NOTHING;
-- Old size-based plans are retired: no new sales. Schools still on them keep
-- working (plan_state 'legacy') until the Super Admin moves them to Core/AI.
UPDATE plans SET active = FALSE WHERE code IN ('starter', 'growth', 'district') AND active;

ALTER TABLE schools ADD COLUMN IF NOT EXISTS plan_state VARCHAR(12) NOT NULL DEFAULT 'legacy'; -- none | demo | paid | expired | legacy
ALTER TABLE schools ALTER COLUMN plan_state SET DEFAULT 'none';  -- existing rows got 'legacy' above, new schools start 'none'
ALTER TABLE schools ALTER COLUMN plan SET DEFAULT 'core';
ALTER TABLE schools ADD COLUMN IF NOT EXISTS demo_started_at TIMESTAMPTZ;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS demo_ends_at TIMESTAMPTZ;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS paid_until DATE;
ALTER TABLE schools ADD COLUMN IF NOT EXISTS licensed_students INT;

-- Every plan action on a school: demo, payment, upgrade, downgrade, expiry.
CREATE TABLE IF NOT EXISTS school_plan_events (
    id SERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    action VARCHAR(30) NOT NULL,      -- demo_started | demo_extended | payment_recorded | upgraded | downgrade_scheduled | downgrade_cancelled | downgrade_applied | expired | plan_set
    from_plan VARCHAR(20),
    to_plan VARCHAR(20),
    students INT,
    amount_paise BIGINT,              -- before GST
    gst_paise BIGINT,
    period_start DATE,
    period_end DATE,
    method VARCHAR(20),               -- bank | upi | cheque | cash | razorpay_link | comp
    reference VARCHAR(120),
    note TEXT,
    actor_id INT,                     -- super_admins.id (NULL = system sweep)
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_school_plan_events_school ON school_plan_events(school_id, created_at DESC);

-- ---------- Daily plan: per-number WhatsApp delivery result (QA Oct 16) ----------
ALTER TABLE principal_daily_plans ADD COLUMN IF NOT EXISTS whatsapp_result JSONB;
ALTER TABLE principal_daily_plans ADD COLUMN IF NOT EXISTS whatsapp_sent_at TIMESTAMP;
-- The daily plan runs Mon–Sat, so Saturday → Monday is 48h. With a 1440-minute
-- interval it showed as stale/overdue every Sunday and Monday morning.
UPDATE automation_registry SET expected_interval_minutes = 2160 WHERE automation_key = 'principal_daily_plan' AND expected_interval_minutes = 1440;
-- ---------- AI grading: tests are generated in the background (QA Oct 16) ----------
-- Free-text subject / chapter longer than 50 characters made the insert fail
-- after the AI call; widened. status: generating | ready | failed.
ALTER TABLE generated_tests ALTER COLUMN subject_id TYPE VARCHAR(255);
ALTER TABLE generated_tests ALTER COLUMN chapter_id TYPE VARCHAR(255);
ALTER TABLE generated_tests ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'ready';
ALTER TABLE generated_tests ADD COLUMN IF NOT EXISTS error TEXT;
ALTER TABLE generated_tests ADD COLUMN IF NOT EXISTS requested_questions INT;

-- ============================================================
-- WhatsApp fixes (Dec 2026): parent assistant + operator notifications
-- ============================================================

-- Every WhatsApp message to / from a staff number (class teacher, principal,
-- operator): daily report, today's plan, inbox alerts, parent-message alerts
-- and the replies. Meta's status webhook updates status, so "did it arrive?"
-- is answered per message (W-10), and the delivery watchdog checks
-- "delivered", not "job ran" (W-01 / W-06).
CREATE TABLE IF NOT EXISTS staff_whatsapp_messages (
    id BIGSERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    direction VARCHAR(4) NOT NULL DEFAULT 'out',      -- 'out' | 'in'
    phone VARCHAR(20) NOT NULL,                       -- E.164
    recipient_role VARCHAR(20),                       -- class_teacher | principal | operator | staff
    recipient_teacher_id INT REFERENCES teachers(id) ON DELETE SET NULL,
    kind VARCHAR(40) NOT NULL,                        -- daily_report | daily_plan | ops_alert | ops_digest | parent_alert | reply | inbound
    template VARCHAR(80),
    body TEXT,
    wa_message_id VARCHAR(255),
    status VARCHAR(12) NOT NULL DEFAULT 'sent',       -- sent | delivered | read | failed | received
    error TEXT,
    audit_id BIGINT,
    ref_type VARCHAR(30),
    ref_id INT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_staff_wa_msg_wamid ON staff_whatsapp_messages(wa_message_id) WHERE wa_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_staff_wa_msg_school_kind ON staff_whatsapp_messages(school_id, kind, created_at DESC);

-- What the last WhatsApp list to a staff number contained, so "approve 2"
-- means item 2 of the list they are looking at; plus a pending
-- confirmation ("Approve Nov payroll ₹27,200? Reply YES") (W-02 / W-09).
CREATE TABLE IF NOT EXISTS ops_whatsapp_menus (
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    phone VARCHAR(20) NOT NULL,
    items JSONB NOT NULL DEFAULT '[]'::jsonb,         -- [{ type: 'exception'|'plan_item'|'action', id, title }]
    pending JSONB,                                    -- { op, item, summary } waiting for YES
    pending_expires_at TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (school_id, phone)
);

-- Instant push for high / critical inbox items (W-03 / W-04).
ALTER TABLE ops_exceptions ADD COLUMN IF NOT EXISTS whatsapp_pushed_at TIMESTAMP;
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS ops_alerts_enabled BOOLEAN NOT NULL DEFAULT TRUE;
-- Open inbox items not seen again for this many days close themselves (W-07).
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS ops_item_expiry_days INT NOT NULL DEFAULT 21;

INSERT INTO automation_registry (automation_key, display_name, category, expected_interval_minutes, critical, queue_name, job_name, record_every_minutes) VALUES
  ('ops_alert_push',      'Instant WhatsApp alerts to the operator',  'ops', NULL, true,  NULL, NULL, 60),
  ('ops_midday_digest',   'Operator 1 PM / 6 PM WhatsApp round-up',    'ops', 2160,  false, 'OpsDigestQueue', 'mediumDigest', NULL),
  ('attendance_not_marked', 'Attendance-not-marked check (10 AM)',     'attendance', NULL, false, NULL, NULL, NULL),
  ('staff_parent_alert',  'Parent messages forwarded to staff WhatsApp', 'communication', NULL, false, NULL, NULL, 60),
  ('voice_note_stt',      'Parent voice notes (speech to text)',       'communication', NULL, false, NULL, NULL, 60)
ON CONFLICT (automation_key) DO NOTHING;

-- W-07: "Approve payroll for <month>: 0 staff, ₹0" items left from before the
-- empty-payroll fix have nothing to approve. Close them once.
UPDATE ops_exceptions SET status = 'resolved', resolved_at = NOW(), resolution_note = 'Closed automatically: empty payroll (0 staff, ₹0), nothing to approve'
 WHERE status IN ('open', 'snoozed') AND source = 'payslip' AND title ~ ': 0 staff, ₹0$';

-- Dec 10 staff WhatsApp fixes ----------------------------------------------
-- Bug 1/2: a staff member's own STOP is remembered, so "opt in everyone" and
-- automatic opt-in on their first message never override it.
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS whatsapp_opted_out_self BOOLEAN NOT NULL DEFAULT FALSE;
-- Bug 2: a staff member who messages the school number is opted in automatically.
ALTER TABLE school_settings ADD COLUMN IF NOT EXISTS staff_auto_opt_in BOOLEAN NOT NULL DEFAULT TRUE;
-- Staff opted in without a WhatsApp number get their phone, so every sender
-- finds a number.
UPDATE teachers SET whatsapp_number = phone
 WHERE whatsapp_opt_in_status = 'OPTED_IN' AND whatsapp_number IS NULL AND phone IS NOT NULL;
-- Bug 2: admission enquiries created because a teacher's "hello" reached the
-- admission assistant. Close them so no follow-ups go to the teacher.
UPDATE admission_enquiries e
   SET stage = 'lost', lost_reason = 'staff number', next_followup_at = NULL, updated_at = NOW(),
       notes = CONCAT_WS(E'\n', e.notes, 'Closed automatically: this number belongs to a staff member.')
 WHERE e.stage IN ('new', 'qualifying') AND e.converted_student_id IS NULL AND e.source = 'whatsapp'
   AND EXISTS (SELECT 1 FROM teachers t WHERE t.school_id = e.school_id AND (t.phone = e.phone OR t.whatsapp_number = e.phone));

-- AI operator (Dec 12) ------------------------------------------------------
-- Learns from how the operator handles each kind of inbox item. A kind the
-- operator keeps dismissing without acting can close by itself, and a kind
-- whose one-tap action the operator always runs can be done automatically,
-- but only after the operator approves that once in the inbox or on
-- WhatsApp. Every change is written to ai_operator_log.
CREATE TABLE IF NOT EXISTS ai_operator_patterns (
    id BIGSERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    pattern_key VARCHAR(200) NOT NULL,
    source VARCHAR(60) NOT NULL,
    sample_title VARCHAR(255),
    mode VARCHAR(10) NOT NULL DEFAULT 'watch', -- 'watch' | 'quiet' | 'auto'
    mode_until TIMESTAMP,
    auto_action VARCHAR(80),
    decided_by INT REFERENCES teachers(id) ON DELETE SET NULL,
    decided_at TIMESTAMP,
    asked_kind VARCHAR(10), -- 'quiet' | 'auto' while a question is waiting
    asked_at TIMESTAMP,
    ask_exception_id BIGINT,
    declined_until TIMESTAMP,
    auto_failures INT NOT NULL DEFAULT 0,
    stats JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (school_id, pattern_key)
);

CREATE TABLE IF NOT EXISTS ai_operator_log (
    id BIGSERIAL PRIMARY KEY,
    school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
    pattern_key VARCHAR(200),
    kind VARCHAR(30) NOT NULL, -- 'asked' | 'quiet_on' | 'auto_on' | 'declined' | 'back_to_watch' | 'auto_done' | 'auto_failed' | 'demoted' | 'quiet_ended'
    detail TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_operator_log_school ON ai_operator_log(school_id, created_at DESC);

INSERT INTO automation_registry (automation_key, display_name, category, expected_interval_minutes, critical, queue_name, job_name, record_every_minutes) VALUES
  ('ai_operator', 'AI operator (learns from your inbox choices)', 'ops', 180, false, NULL, NULL, 360)
ON CONFLICT (automation_key) DO NOTHING;
