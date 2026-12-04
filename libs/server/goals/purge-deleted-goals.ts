import type postgres from "postgres"
import { GOAL_RESTORE_DAYS } from "@domain/goals"

/** What one purge run did. */
export interface PurgeGoalsResult {
  /** Goals removed for good. */
  removed: number
}

/**
 * Removes for good every savings goal deleted more than {@link GOAL_RESTORE_DAYS} days before
 * `now`. A goal deleted exactly on the boundary stays until the next run. Nothing points at a goal,
 * so it can go in any order with the other purges.
 *
 * `now` is a parameter so a test sets the clock. The worker passes the current time.
 */
export async function purgeDeletedGoals(
  sql: postgres.Sql,
  now: Date = new Date(),
): Promise<PurgeGoalsResult> {
  const removed = await sql`
    DELETE FROM goals
    WHERE deleted_at < ${now}::timestamptz - make_interval(days => ${GOAL_RESTORE_DAYS})
    RETURNING id
  `
  return { removed: removed.length }
}
