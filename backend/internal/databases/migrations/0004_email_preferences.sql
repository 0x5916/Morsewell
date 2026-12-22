-- Active grants stay in email_consents. Retain evidence, never bearer
-- tokens, when a grant ends. Deleting the account erases both tables.
CREATE TABLE email_consent_history (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email text NOT NULL,
    topic text NOT NULL,
    source text NOT NULL,
    wording_version text NOT NULL,
    legacy_token_hash bytea,
    created_at timestamp with time zone,
    ended_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
    end_reason text NOT NULL
);
CREATE INDEX idx_email_consent_history_user ON email_consent_history (user_id);
CREATE UNIQUE INDEX idx_email_legacy_token ON email_consent_history (legacy_token_hash)
    WHERE legacy_token_hash IS NOT NULL;

-- Preserve both original grants before consolidating their permissions.
-- Retirement is not a user withdrawal. Missing grants remain absent.
WITH retired AS (DELETE FROM email_consents RETURNING *)
INSERT INTO email_consent_history (id, user_id, email, topic, source, wording_version, created_at, end_reason, legacy_token_hash)
SELECT id, user_id, email, topic, 'legacy', 'legacy', created_at, 'migration', sha256(uuid_send(token)) FROM retired;

ALTER TABLE email_consents
    ADD COLUMN source text NOT NULL,
    ADD COLUMN wording_version text NOT NULL,
    ADD CONSTRAINT email_consent_timestamp CHECK (created_at IS NOT NULL OR source = 'migration'),
    ADD CONSTRAINT valid_email_topic CHECK (topic IN ('service', 'learning'));

-- One active service grant per current address. The archived topics limit
-- its scope until the user withdraws it. Never infer learning consent.
INSERT INTO email_consents (id, user_id, email, topic, token, source, wording_version, created_at)
SELECT gen_random_uuid(), h.user_id, h.email, 'service', gen_random_uuid(), 'migration', 'legacy',
       CASE WHEN count(h.created_at) = count(*) THEN max(h.created_at) END
FROM email_consent_history h
JOIN users u ON u.id = h.user_id AND u.email = h.email AND u.deleted_at IS NULL
WHERE h.topic IN ('support', 'product')
GROUP BY h.user_id, h.email;
