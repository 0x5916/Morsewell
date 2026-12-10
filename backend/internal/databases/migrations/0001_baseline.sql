-- Morsewell schema baseline: the schema as created by the retired GORM AutoMigrate path.
-- Fresh installations apply this file; existing installations stamp it with "migrate adopt".

CREATE TABLE cw_settings (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    user_id uuid NOT NULL,
    char_wpm bigint NOT NULL,
    eff_wpm bigint NOT NULL,
    freq bigint NOT NULL,
    start_delay numeric NOT NULL,
    target_daily_minutes bigint
);
CREATE TABLE email_consents (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    topic text NOT NULL,
    email text NOT NULL,
    token uuid NOT NULL,
    created_at timestamp with time zone
);
CREATE TABLE email_otp (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    user_id uuid,
    email text NOT NULL,
    code text NOT NULL,
    expired_at timestamp with time zone NOT NULL,
    verified boolean DEFAULT false NOT NULL,
    failed_attempts bigint DEFAULT 0 NOT NULL
);
CREATE TABLE forum_replies (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    thread_id uuid NOT NULL,
    user_id uuid NOT NULL,
    parent_id uuid,
    body text NOT NULL
);
CREATE TABLE forum_threads (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    user_id uuid NOT NULL,
    category text NOT NULL,
    title text NOT NULL,
    body text NOT NULL
);
CREATE TABLE learning_evidence_changes (
    user_id uuid NOT NULL,
    revision bigint NOT NULL,
    kind text NOT NULL,
    record_id text NOT NULL,
    payload jsonb NOT NULL
);
CREATE TABLE learning_evidence_records (
    user_id uuid NOT NULL,
    record_id text NOT NULL,
    kind text NOT NULL,
    session_id text,
    profile_id text,
    presentation_id text,
    semantic_key text NOT NULL,
    policy_version text NOT NULL,
    payload jsonb NOT NULL,
    payload_hash bytea NOT NULL,
    client_id uuid NOT NULL,
    received_at timestamp with time zone NOT NULL,
    revision bigint NOT NULL
);
CREATE TABLE learning_evidence_sync_state (
    user_id uuid NOT NULL,
    last_revision bigint DEFAULT 0 NOT NULL,
    feed_epoch bigint DEFAULT 1 NOT NULL
);
CREATE TABLE lesson_progress (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    user_id uuid NOT NULL,
    lesson bigint NOT NULL,
    char_wpm bigint NOT NULL,
    eff_wpm bigint NOT NULL,
    accuracy numeric NOT NULL,
    client_created_at timestamp with time zone
);
CREATE TABLE owner_messages (
    id uuid NOT NULL,
    owner_id uuid NOT NULL,
    topic text,
    subject text,
    body text,
    sender text,
    reply_to text,
    footer text,
    unsubscribe_url text,
    created_at timestamp with time zone
);
CREATE TABLE owner_recipients (
    message_id uuid NOT NULL,
    user_id uuid NOT NULL,
    consent_id uuid,
    username text,
    email text,
    status text,
    reason text,
    next_attempt timestamp with time zone,
    first_attempt timestamp with time zone,
    attempts bigint,
    provider_id text
);
CREATE TABLE page_settings (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    user_id uuid NOT NULL,
    lang text NOT NULL,
    cur_lesson bigint NOT NULL
);
CREATE TABLE refresh_tokens (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    user_id uuid NOT NULL,
    token text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked boolean DEFAULT false NOT NULL
);
CREATE TABLE training_changes (
    user_id uuid NOT NULL,
    revision bigint NOT NULL,
    kind text NOT NULL,
    record_id text NOT NULL,
    payload jsonb NOT NULL
);
CREATE TABLE training_events (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    user_id uuid NOT NULL,
    event_id text NOT NULL,
    session_id text NOT NULL,
    prompt_id text NOT NULL,
    prompt_kind text NOT NULL,
    target_character text NOT NULL,
    entered_text text NOT NULL,
    is_correct boolean NOT NULL,
    classification text NOT NULL,
    latency_ms bigint NOT NULL,
    replay_count bigint NOT NULL,
    input_mode text NOT NULL,
    char_wpm bigint NOT NULL,
    eff_wpm bigint NOT NULL,
    freq_hz bigint NOT NULL,
    client_created_at timestamp with time zone NOT NULL,
    payload_hash bytea,
    sync_revision bigint DEFAULT 0 NOT NULL
);
CREATE TABLE training_profiles (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    user_id uuid NOT NULL,
    suggested_step bigint DEFAULT 1 NOT NULL,
    unlocked_step bigint DEFAULT 1 NOT NULL,
    last_active_at timestamp with time zone
);
CREATE TABLE training_sessions (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    session_id text NOT NULL,
    schema_version smallint NOT NULL,
    mode text,
    source_kind text NOT NULL,
    source_record_id uuid,
    client_id uuid,
    curriculum_version text NOT NULL,
    lesson bigint NOT NULL,
    status text NOT NULL,
    char_wpm bigint,
    eff_wpm bigint,
    freq_hz bigint,
    started_at timestamp with time zone,
    ended_at timestamp with time zone,
    occurred_at timestamp with time zone NOT NULL,
    occurred_at_source text NOT NULL,
    prompt_count bigint,
    attempt_count bigint,
    event_ids jsonb NOT NULL,
    scored_attempt_count bigint,
    correct_attempt_count bigint,
    accuracy numeric,
    scoring_version text NOT NULL,
    payload_hash bytea NOT NULL,
    sync_revision bigint NOT NULL,
    received_at timestamp with time zone NOT NULL
);
CREATE TABLE training_sync_state (
    user_id uuid NOT NULL,
    last_revision bigint DEFAULT 0 NOT NULL,
    feed_epoch bigint DEFAULT 1 NOT NULL,
    backfill_complete boolean DEFAULT false NOT NULL
);
CREATE TABLE user_identities (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    user_id uuid NOT NULL,
    provider text NOT NULL,
    issuer text NOT NULL,
    subject text NOT NULL,
    CONSTRAINT chk_user_identity_issuer CHECK (((octet_length(issuer) >= 1) AND (octet_length(issuer) <= 2048))),
    CONSTRAINT chk_user_identity_provider CHECK ((((octet_length(provider) >= 1) AND (octet_length(provider) <= 32)) AND (octet_length(provider) = char_length(provider)))),
    CONSTRAINT chk_user_identity_subject CHECK (((octet_length(subject) >= 1) AND (octet_length(subject) <= 255)))
);
CREATE TABLE users (
    id uuid NOT NULL,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    deleted_at timestamp with time zone,
    call_sign text,
    username text NOT NULL,
    email text NOT NULL,
    email_verified boolean DEFAULT false NOT NULL,
    password text NOT NULL
);
ALTER TABLE ONLY cw_settings
    ADD CONSTRAINT cw_settings_pkey PRIMARY KEY (id);
ALTER TABLE ONLY email_consents
    ADD CONSTRAINT email_consents_pkey PRIMARY KEY (id);
ALTER TABLE ONLY email_otp
    ADD CONSTRAINT email_otp_pkey PRIMARY KEY (id);
ALTER TABLE ONLY forum_replies
    ADD CONSTRAINT forum_replies_pkey PRIMARY KEY (id);
ALTER TABLE ONLY forum_threads
    ADD CONSTRAINT forum_threads_pkey PRIMARY KEY (id);
ALTER TABLE ONLY learning_evidence_changes
    ADD CONSTRAINT learning_evidence_changes_pkey PRIMARY KEY (user_id, revision);
ALTER TABLE ONLY learning_evidence_records
    ADD CONSTRAINT learning_evidence_records_pkey PRIMARY KEY (user_id, record_id);
ALTER TABLE ONLY learning_evidence_sync_state
    ADD CONSTRAINT learning_evidence_sync_state_pkey PRIMARY KEY (user_id);
ALTER TABLE ONLY lesson_progress
    ADD CONSTRAINT lesson_progress_pkey PRIMARY KEY (id);
ALTER TABLE ONLY owner_messages
    ADD CONSTRAINT owner_messages_pkey PRIMARY KEY (id);
ALTER TABLE ONLY owner_recipients
    ADD CONSTRAINT owner_recipients_pkey PRIMARY KEY (message_id, user_id);
ALTER TABLE ONLY page_settings
    ADD CONSTRAINT page_settings_pkey PRIMARY KEY (id);
ALTER TABLE ONLY refresh_tokens
    ADD CONSTRAINT refresh_tokens_pkey PRIMARY KEY (id);
ALTER TABLE ONLY training_changes
    ADD CONSTRAINT training_changes_pkey PRIMARY KEY (user_id, revision);
ALTER TABLE ONLY training_events
    ADD CONSTRAINT training_events_pkey PRIMARY KEY (id);
ALTER TABLE ONLY training_profiles
    ADD CONSTRAINT training_profiles_pkey PRIMARY KEY (id);
ALTER TABLE ONLY training_sessions
    ADD CONSTRAINT training_sessions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY training_sync_state
    ADD CONSTRAINT training_sync_state_pkey PRIMARY KEY (user_id);
ALTER TABLE ONLY user_identities
    ADD CONSTRAINT user_identities_pkey PRIMARY KEY (id);
ALTER TABLE ONLY users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);
CREATE INDEX idx_cw_settings_deleted_at ON cw_settings USING btree (deleted_at);
CREATE UNIQUE INDEX idx_cw_settings_user_id ON cw_settings USING btree (user_id);
CREATE UNIQUE INDEX idx_email_consent_topic ON email_consents USING btree (user_id, topic);
CREATE UNIQUE INDEX idx_email_consents_token ON email_consents USING btree (token);
CREATE INDEX idx_email_otp_deleted_at ON email_otp USING btree (deleted_at);
CREATE INDEX idx_email_otp_email ON email_otp USING btree (email);
CREATE INDEX idx_email_otp_user_id ON email_otp USING btree (user_id);
CREATE INDEX idx_forum_replies_deleted_at ON forum_replies USING btree (deleted_at);
CREATE INDEX idx_forum_replies_parent_id ON forum_replies USING btree (parent_id);
CREATE INDEX idx_forum_replies_thread_id ON forum_replies USING btree (thread_id);
CREATE INDEX idx_forum_replies_user_id ON forum_replies USING btree (user_id);
CREATE INDEX idx_forum_threads_category ON forum_threads USING btree (category);
CREATE INDEX idx_forum_threads_created_at_id ON forum_threads USING btree (created_at DESC, id DESC) WHERE (deleted_at IS NULL);
CREATE INDEX idx_forum_threads_deleted_at ON forum_threads USING btree (deleted_at);
CREATE INDEX idx_forum_threads_user_id ON forum_threads USING btree (user_id);
CREATE UNIQUE INDEX idx_learning_presentation ON learning_evidence_records USING btree (user_id, presentation_id);
CREATE INDEX idx_learning_profile ON learning_evidence_records USING btree (user_id, kind, profile_id);
CREATE UNIQUE INDEX idx_learning_semantic ON learning_evidence_records USING btree (user_id, semantic_key);
CREATE INDEX idx_learning_session ON learning_evidence_records USING btree (user_id, kind, session_id);
CREATE INDEX idx_lesson_progress_client_created_at ON lesson_progress USING btree (client_created_at);
CREATE INDEX idx_lesson_progress_deleted_at ON lesson_progress USING btree (deleted_at);
CREATE INDEX idx_lesson_progress_user_id ON lesson_progress USING btree (user_id);
CREATE INDEX idx_owner_mail_due ON owner_recipients USING btree (status, next_attempt);
CREATE INDEX idx_owner_messages_owner_id ON owner_messages USING btree (owner_id);
CREATE INDEX idx_page_settings_deleted_at ON page_settings USING btree (deleted_at);
CREATE UNIQUE INDEX idx_page_settings_user_id ON page_settings USING btree (user_id);
CREATE INDEX idx_refresh_tokens_deleted_at ON refresh_tokens USING btree (deleted_at);
CREATE UNIQUE INDEX idx_refresh_tokens_token ON refresh_tokens USING btree (token);
CREATE INDEX idx_refresh_tokens_user_id ON refresh_tokens USING btree (user_id);
CREATE UNIQUE INDEX idx_training_changes_user_kind_record ON training_changes USING btree (user_id, kind, record_id);
CREATE INDEX idx_training_events_deleted_at ON training_events USING btree (deleted_at);
CREATE INDEX idx_training_events_user_created ON training_events USING btree (user_id, client_created_at);
CREATE UNIQUE INDEX idx_training_events_user_event ON training_events USING btree (user_id, event_id);
CREATE INDEX idx_training_events_user_session ON training_events USING btree (user_id, session_id);
CREATE INDEX idx_training_profiles_deleted_at ON training_profiles USING btree (deleted_at);
CREATE UNIQUE INDEX idx_training_profiles_user_id ON training_profiles USING btree (user_id);
CREATE INDEX idx_training_sessions_filter ON training_sessions USING btree (user_id, mode, status, occurred_at DESC, id DESC);
CREATE INDEX idx_training_sessions_history ON training_sessions USING btree (user_id, occurred_at DESC, id DESC);
CREATE UNIQUE INDEX idx_training_sessions_legacy_source ON training_sessions USING btree (user_id, source_kind, source_record_id);
CREATE UNIQUE INDEX idx_training_sessions_user_session ON training_sessions USING btree (user_id, session_id);
CREATE UNIQUE INDEX idx_user_identities_active_provider ON user_identities USING btree (user_id, provider) WHERE (deleted_at IS NULL);
CREATE INDEX idx_user_identities_deleted_at ON user_identities USING btree (deleted_at);
CREATE UNIQUE INDEX idx_user_identities_issuer_subject ON user_identities USING btree (issuer, subject);
CREATE INDEX idx_user_identities_user_id ON user_identities USING btree (user_id);
CREATE UNIQUE INDEX idx_users_call_sign ON users USING btree (call_sign);
CREATE INDEX idx_users_deleted_at ON users USING btree (deleted_at);
CREATE INDEX idx_users_email ON users USING btree (email);
CREATE UNIQUE INDEX idx_users_username ON users USING btree (username);
CREATE UNIQUE INDEX idx_users_verified_email ON users USING btree (email) WHERE ((email_verified = true) AND (deleted_at IS NULL));
ALTER TABLE ONLY email_consents
    ADD CONSTRAINT fk_email_consents_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY forum_replies
    ADD CONSTRAINT fk_forum_replies_parent FOREIGN KEY (parent_id) REFERENCES forum_replies(id) ON DELETE SET NULL;
ALTER TABLE ONLY forum_replies
    ADD CONSTRAINT fk_forum_replies_thread FOREIGN KEY (thread_id) REFERENCES forum_threads(id) ON DELETE CASCADE;
ALTER TABLE ONLY forum_replies
    ADD CONSTRAINT fk_forum_replies_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY forum_threads
    ADD CONSTRAINT fk_forum_threads_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY learning_evidence_changes
    ADD CONSTRAINT fk_learning_evidence_changes_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY learning_evidence_records
    ADD CONSTRAINT fk_learning_evidence_records_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY learning_evidence_sync_state
    ADD CONSTRAINT fk_learning_evidence_sync_state_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY lesson_progress
    ADD CONSTRAINT fk_lesson_progress_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY owner_recipients
    ADD CONSTRAINT fk_owner_recipients_message FOREIGN KEY (message_id) REFERENCES owner_messages(id) ON DELETE CASCADE;
ALTER TABLE ONLY refresh_tokens
    ADD CONSTRAINT fk_refresh_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY training_changes
    ADD CONSTRAINT fk_training_changes_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY training_events
    ADD CONSTRAINT fk_training_events_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY training_profiles
    ADD CONSTRAINT fk_training_profiles_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY training_sessions
    ADD CONSTRAINT fk_training_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY training_sync_state
    ADD CONSTRAINT fk_training_sync_state_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY user_identities
    ADD CONSTRAINT fk_user_identities_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY cw_settings
    ADD CONSTRAINT fk_users_cw_settings FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY page_settings
    ADD CONSTRAINT fk_users_page_settings FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
