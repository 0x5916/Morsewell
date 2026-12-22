-- Active grants stay in email_consents. Retain evidence, never bearer
-- tokens, when a grant ends. Deleting the account erases both tables.
CREATE TABLE email_consent_history (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email text NOT NULL,
    topic text NOT NULL,
    source text NOT NULL,
    wording_version text NOT NULL,
    created_at timestamp with time zone,
    ended_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
    end_reason text NOT NULL
);
CREATE INDEX idx_email_consent_history_user ON email_consent_history (user_id);

-- Preserve both original grants before consolidating their permissions.
-- Retirement is not a user withdrawal. Missing grants remain absent.
WITH retired AS (DELETE FROM email_consents RETURNING *)
INSERT INTO email_consent_history (id, user_id, email, topic, source, wording_version, created_at, end_reason)
SELECT id, user_id, email, topic, 'legacy', 'legacy', created_at, 'migration' FROM retired;

ALTER TABLE email_consents
    ADD COLUMN source text NOT NULL,
    ADD COLUMN wording_version text NOT NULL,
    ADD CONSTRAINT email_consent_timestamp CHECK (created_at IS NOT NULL OR source = 'migration'),
    ADD CONSTRAINT valid_email_topic CHECK (topic IN ('service', 'learning'));

-- Only the intersection carries forward, for the same account and address.
-- The later grant established the overlap. Leave unknown dates unknown.
INSERT INTO email_consents (id, user_id, email, topic, token, source, wording_version, created_at)
SELECT gen_random_uuid(), h.user_id, h.email, 'service', gen_random_uuid(), 'migration', 'legacy',
       CASE WHEN count(h.created_at) = 2 THEN max(h.created_at) END
FROM email_consent_history h
JOIN users u ON u.id = h.user_id AND u.email = h.email AND u.deleted_at IS NULL
WHERE h.topic IN ('support', 'product')
GROUP BY h.user_id, h.email
HAVING count(DISTINCT h.topic) = 2;
