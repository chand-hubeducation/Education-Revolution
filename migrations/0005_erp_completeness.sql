-- ERI Multi-Branch ERP Completeness Migration (Strictly Additive)
-- Stage 2-5 Columns & Ledger / Receipt / Media Support Tables

ALTER TABLE students ADD COLUMN mother_name TEXT;
ALTER TABLE students ADD COLUMN dob TEXT;
ALTER TABLE students ADD COLUMN gender TEXT;
ALTER TABLE students ADD COLUMN address TEXT;
ALTER TABLE students ADD COLUMN admission_date TEXT;
ALTER TABLE students ADD COLUMN assigned_teacher_uid TEXT;

ALTER TABLE admission_applications ADD COLUMN mother_name TEXT;
ALTER TABLE admission_applications ADD COLUMN dob TEXT;
ALTER TABLE admission_applications ADD COLUMN gender TEXT;
ALTER TABLE admission_applications ADD COLUMN address TEXT;
ALTER TABLE admission_applications ADD COLUMN admission_date TEXT;
ALTER TABLE admission_applications ADD COLUMN assigned_teacher_uid TEXT;

ALTER TABLE auth_accounts ADD COLUMN mother_name TEXT;
ALTER TABLE auth_accounts ADD COLUMN dob TEXT;
ALTER TABLE auth_accounts ADD COLUMN gender TEXT;
ALTER TABLE auth_accounts ADD COLUMN address TEXT;
ALTER TABLE auth_accounts ADD COLUMN admission_date TEXT;
ALTER TABLE auth_accounts ADD COLUMN assigned_teacher_uid TEXT;
ALTER TABLE auth_accounts ADD COLUMN qualification TEXT;
ALTER TABLE auth_accounts ADD COLUMN joining_date TEXT;
ALTER TABLE auth_accounts ADD COLUMN salary INTEGER;
ALTER TABLE auth_accounts ADD COLUMN assigned_classes_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE auth_accounts ADD COLUMN assigned_batches_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE fee_ledger ADD COLUMN due_date TEXT;

CREATE TABLE IF NOT EXISTS fee_transactions (
  tx_id TEXT PRIMARY KEY,
  ledger_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  student_uid TEXT,
  branch_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  payment_method TEXT NOT NULL,
  reference_no TEXT,
  idempotency_key TEXT UNIQUE,
  receipt_id TEXT NOT NULL,
  receipt_no TEXT NOT NULL,
  recorded_by_uid TEXT NOT NULL,
  notes TEXT,
  paid_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS receipts (
  receipt_id TEXT PRIMARY KEY,
  receipt_no TEXT UNIQUE NOT NULL,
  tx_id TEXT UNIQUE NOT NULL,
  ledger_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  student_uid TEXT,
  student_name TEXT NOT NULL,
  admission_number TEXT,
  class_id TEXT,
  batch_id TEXT,
  branch_id TEXT NOT NULL,
  billing_label TEXT NOT NULL,
  amount_paid INTEGER NOT NULL,
  total_net INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  payment_method TEXT NOT NULL,
  issued_by_uid TEXT NOT NULL,
  issued_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fee_tx_student ON fee_transactions(student_id, branch_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_receipts_student ON receipts(student_id, branch_id, issued_at DESC);
