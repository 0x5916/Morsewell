-- Reliable learning-reset metadata. A reset transaction records its own
-- server timestamp on both feed generation rows; later preference or page
-- settings changes cannot move the boundary. Existing generations are
-- backfilled once from the legacy page-settings stamp as a best effort.
ALTER TABLE training_sync_state ADD COLUMN reset_at timestamp with time zone;
ALTER TABLE learning_evidence_sync_state ADD COLUMN reset_at timestamp with time zone;
UPDATE training_sync_state s
SET reset_at = p.updated_at
FROM page_settings p
WHERE p.user_id = s.user_id
  AND s.feed_epoch > 1
  AND s.reset_at IS NULL
  AND p.updated_at > '0001-01-01T00:00:00Z';
UPDATE learning_evidence_sync_state e
SET reset_at = p.updated_at
FROM page_settings p
WHERE p.user_id = e.user_id
  AND e.feed_epoch > 1
  AND e.reset_at IS NULL
  AND p.updated_at > '0001-01-01T00:00:00Z';
