-- #111: the AI review of a household (docs/settings.md, "AI").
--
-- `household_settings.ai_review` is the household's own switch: while it is false, no review of
-- the household is ever sent to the server's AI provider. Off by default, and set by an admin or
-- the owner through `household.updateSettings`.
--
-- `ai_review_counts` counts the reviews asked for each household in each calendar month (UTC),
-- for the two monthly caps (`AI_REVIEWS_PER_HOUSEHOLD_MONTH`, `AI_REVIEWS_SERVER_MONTH`). A review
-- is counted before its call to the provider and never given back, because a call that failed may
-- still be billed. The server's total for a month is the sum of its rows. A household's rows leave
-- with the household.

ALTER TABLE household_settings ADD COLUMN ai_review BOOLEAN DEFAULT false NOT NULL;

CREATE TABLE ai_review_counts (
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    month DATE NOT NULL,
    reviews INT4 DEFAULT 0 NOT NULL,
    PRIMARY KEY (group_id, month),
    CONSTRAINT ai_review_counts_month_check CHECK (EXTRACT(DAY FROM month) = 1),
    CONSTRAINT ai_review_counts_reviews_check CHECK (reviews >= 0)
);

-- The server's total for a month sums every household's row of it.
CREATE INDEX idx_ai_review_counts_month ON ai_review_counts (month);
