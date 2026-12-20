-- Phase 5: Teacher Admin Lifecycle Management (strictly additive)
-- Adds audit/archive metadata columns for soft-deleting (archiving) and deactivating
-- teacher/staff accounts while preserving all historical academic, attendance, fee,
-- assignment, audit, and login history records.

ALTER TABLE auth_accounts ADD COLUMN archived_at TEXT;
ALTER TABLE auth_accounts ADD COLUMN deactivated_at TEXT;
ALTER TABLE auth_accounts ADD COLUMN status_reason TEXT;
ALTER TABLE auth_accounts ADD COLUMN status_updated_by_uid TEXT;

CREATE INDEX IF NOT EXISTS idx_auth_accounts_role_status ON auth_accounts(role, account_status);
