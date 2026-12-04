import type { ChangesAggregate } from "@server/groups/group-changes.ts"
import { PostgresGoalRepository } from "./postgres-goal-repository.ts"

/**
 * Savings goals in the changes pull of a household: the live goals written after the cursor, in
 * the shape a list returns. A deleted goal is a tombstone (`group_change_tombstones`), never a row,
 * so a deleted goal's name and amounts never reach a device through it. "Move all data" moves
 * every live goal at once and makes the source's cursors too old instead (`forgetChangesBefore`).
 * The kind is the table's name, as for the other aggregates, and the one the goal's delete records.
 */
export const goalChanges: ChangesAggregate = {
  kind: `goals`,
  sequences: (sql, groupId, after) =>
    sql`
      SELECT change_sequence AS sequence FROM goals
      WHERE group_id = ${groupId} AND deleted_at IS NULL AND change_sequence > ${after}
    `,
  rows: (sql, groupId, after, through) =>
    new PostgresGoalRepository(sql).listChanged(groupId, after, through),
}
