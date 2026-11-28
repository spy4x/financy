-- Savings goals: what a household saves towards and how much it has saved (docs/aggregates.md,
-- spy4x/financy#35). The saved amount is typed by hand; no account feeds it.
--
-- Both amounts are the currency's smallest unit within Number.MAX_SAFE_INTEGER, so they cross JSON
-- as exact numbers: the target above zero, the saved amount zero or more and free to pass the
-- target. `currency` is an ISO 4217 code; `target_date` is optional. A delete sets `deleted_at` and
-- keeps the row; a group's delete removes its goals through the cascade.
CREATE TABLE goals (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    name VARCHAR(80) NOT NULL,
    target_amount BIGINT NOT NULL,
    saved_amount BIGINT DEFAULT 0 NOT NULL,
    currency TEXT NOT NULL,
    target_date DATE,
    version INT4 DEFAULT 1 NOT NULL,
    change_sequence BIGINT NOT NULL,
    created_by_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    updated_by_user_id INT4 REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
    deleted_at TIMESTAMPTZ(3),
    CONSTRAINT goals_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 80),
    CONSTRAINT goals_target_amount_check CHECK (target_amount BETWEEN 1 AND 9007199254740991),
    CONSTRAINT goals_saved_amount_check CHECK (saved_amount BETWEEN 0 AND 9007199254740991),
    CONSTRAINT goals_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
    CONSTRAINT goals_version_check CHECK (version >= 1),
    CONSTRAINT goals_change_sequence_check CHECK (change_sequence >= 1)
);

-- The list: a household's live goals.
CREATE INDEX idx_goals_group_live ON goals (group_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_goals_group_change_sequence ON goals (group_id, change_sequence);
CREATE INDEX idx_goals_created_by ON goals (created_by_user_id);
CREATE INDEX idx_goals_updated_by ON goals (updated_by_user_id);
