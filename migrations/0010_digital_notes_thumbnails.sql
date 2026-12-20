-- Phase 6B: Digital Notes Management System (strictly additive)
-- Adds optional cover thumbnail URL for study materials / PDF notes and a composite
-- index to speed up active/published/branch-scoped library queries.

ALTER TABLE study_materials_v2 ADD COLUMN thumbnail_url TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_study_materials_status_branch
  ON study_materials_v2(archived, publish_status, branch_id);
