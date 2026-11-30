import type postgres from "postgres"
import { TransactionKind } from "@domain/transactions"
import type {
  AiReviewCounter,
  InsightCategory,
  InsightRecurringRule,
  InsightsSource,
} from "@domain/insights"

/**
 * The key of the transaction-scoped advisory lock every review's count takes, so the server's
 * monthly total is read and raised by one review at a time. Any fixed number works; this one is
 * the issue's.
 */
const COUNT_LOCK = 111_0001

/**
 * The review's monthly counts in `ai_review_counts`. A reservation locks the counts, reads the
 * household's and the server's count for the month, and adds one only when both are under their
 * caps, all in one transaction: two reviews at once cannot both take the last slot. A count is
 * never given back.
 */
export class PostgresAiReviewCounter implements AiReviewCounter {
  constructor(private readonly sql: postgres.Sql) {}

  async reserve(
    groupId: string,
    month: string,
    caps: { perHousehold: number; server: number },
  ): Promise<`ok` | `household` | `server`> {
    return await this.sql.begin(async (transaction: postgres.TransactionSql) => {
      await transaction`SELECT pg_advisory_xact_lock(${COUNT_LOCK})`
      const [row] = await transaction<{ household: number; server: number }[]>`
        SELECT
          COALESCE(sum(reviews) FILTER (WHERE group_id = ${groupId}), 0)::int AS household,
          COALESCE(sum(reviews), 0)::int AS server
        FROM ai_review_counts WHERE month = ${month}::date
      `
      if (row.household >= caps.perHousehold) return `household`
      if (row.server >= caps.server) return `server`
      await transaction`
        INSERT INTO ai_review_counts (group_id, month, reviews)
        VALUES (${groupId}, ${month}::date, 1)
        ON CONFLICT (group_id, month) DO UPDATE SET reviews = ai_review_counts.reviews + 1
      `
      return `ok`
    })
  }
}

/**
 * The review's reads of names and repeating expenses. Each one selects only the columns a fact
 * needs: never a memo, an account or a person.
 */
export class PostgresInsightsSource implements InsightsSource {
  constructor(private readonly sql: postgres.Sql) {}

  async categories(groupId: string): Promise<InsightCategory[]> {
    return await this.sql<InsightCategory[]>`
      SELECT id, name, parent_id FROM categories WHERE group_id = ${groupId}
    `
  }

  async recurringExpenses(groupId: string): Promise<InsightRecurringRule[]> {
    const rows = await this.sql<(Omit<InsightRecurringRule, `amount`> & { amount: string })[]>`
      SELECT
        category_id, amount::text AS amount, currency, rrule,
        to_char(start_date, 'YYYY-MM-DD') AS start_date,
        to_char(end_date, 'YYYY-MM-DD') AS end_date,
        count,
        ARRAY(SELECT to_char(day, 'YYYY-MM-DD') FROM unnest(skipped_dates) AS day ORDER BY day)
          AS skipped_dates,
        to_char(made_through, 'YYYY-MM-DD') AS made_through
      FROM recurring_rules
      WHERE group_id = ${groupId} AND deleted_at IS NULL AND paused_reason IS NULL
        AND kind = ${TransactionKind.EXPENSE}
    `
    return rows.map((row) => ({ ...row, amount: Number(row.amount) }))
  }
}
