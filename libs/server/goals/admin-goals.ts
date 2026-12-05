/**
 * The operator area's read over savings goals: per household, how many live goals it has, how many
 * of them reached their target, how many have a target date, and the day of the latest goal
 * change. It reads only ids, `group_id`, whether `deleted_at` and `target_date` are null, whether
 * `saved_amount` reached `target_amount`, and `updated_at`/`deleted_at`: no name, amount,
 * currency or target date leaves here, since they say what a household saves for and how much
 * (product.md §5). Reads no environment and imports no singleton.
 *
 * A goal is live while `deleted_at` is null. A live goal is reached once its saved amount is at
 * least its target.
 *
 * @module
 */

import type postgres from "postgres"
import { ADMIN_GOALS_HOUSEHOLD_LIMIT, type AdminGoalsOverview } from "@domain/goals"

/** Counts every household's savings goals as {@link AdminGoalsOverview}. */
export async function readAdminGoals(sql: postgres.Sql): Promise<AdminGoalsOverview> {
  const [[totals], households] = await Promise.all([
    sql<Omit<AdminGoalsOverview, "topHouseholds">[]>`
      SELECT
        COUNT(DISTINCT group_id)::int AS households,
        COUNT(*)::int AS goals,
        (COUNT(*) FILTER (WHERE saved_amount >= target_amount))::int AS reached,
        (COUNT(*) FILTER (WHERE target_date IS NOT NULL))::int AS dated
      FROM goals
      WHERE deleted_at IS NULL
    `,
    sql<AdminGoalsOverview["topHouseholds"]>`
      SELECT
        r.group_id,
        g.name AS group_name,
        r.goals,
        r.reached,
        r.dated,
        to_char(r.last_change AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS last_change_date
      FROM (
        SELECT
          group_id,
          (COUNT(*) FILTER (WHERE deleted_at IS NULL))::int AS goals,
          (COUNT(*) FILTER (WHERE deleted_at IS NULL AND saved_amount >= target_amount))::int
            AS reached,
          (COUNT(*) FILTER (WHERE deleted_at IS NULL AND target_date IS NOT NULL))::int AS dated,
          GREATEST(MAX(updated_at), MAX(deleted_at)) AS last_change
        FROM goals
        GROUP BY group_id
      ) AS r
      JOIN groups g ON g.id = r.group_id
      ORDER BY r.goals DESC, r.group_id
      LIMIT ${ADMIN_GOALS_HOUSEHOLD_LIMIT}
    `,
  ])
  return {
    households: totals.households,
    goals: totals.goals,
    reached: totals.reached,
    dated: totals.dated,
    topHouseholds: households.map((
      { groupId, groupName, goals, reached, dated, lastChangeDate },
    ) => ({ groupId, groupName, goals, reached, dated, lastChangeDate })),
  }
}
