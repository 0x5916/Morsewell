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

-- Neither previous topic covered the full scope of either new choice.
-- Retirement is not a user withdrawal. Missing grants remain absent.
WITH retired AS (DELETE FROM email_consents RETURNING *)
INSERT INTO email_consent_history (id, user_id, email, topic, source, wording_version, created_at, end_reason)
SELECT id, user_id, email, topic, 'legacy', 'legacy', created_at, 'migration' FROM retired;

ALTER TABLE email_consents
    ADD COLUMN source text NOT NULL,
    ADD COLUMN wording_version text NOT NULL,
    ALTER COLUMN created_at SET NOT NULL,
    ADD CONSTRAINT valid_email_topic CHECK (topic IN ('service', 'learning'));
