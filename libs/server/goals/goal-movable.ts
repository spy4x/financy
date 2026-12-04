import type postgres from "postgres"
import { assertGoalRoom } from "@domain/goals"
import type { MovableAggregate, MoveAllContext } from "@server/groups/movable.ts"

/**
 * Moves every live goal of the source household into the target, in the move's transaction, and
 * returns how many moved. Each keeps its id, its fields and its author; its version grows by one
 * and it is stamped with the target's change. A goal names no other row, so it moves in any order
 * with the other aggregates. Deleted goals stay behind and go with the source, as notes do.
 *
 * The target's cap (`GOAL_MAX_PER_GROUP`, the same on every plan) counts its live goals after the
 * move, under the lock on the target that a goal write there waits for. A move that would pass it
 * is refused whole with `GOAL_LIMIT_REACHED`, and the caller's transaction takes everything back.
 */
export async function moveAllGoalRows(
  transaction: postgres.TransactionSql,
  context: Pick<MoveAllContext, "fromGroupId" | "toGroupId" | "actorId" | "changeSequence">,
): Promise<number> {
  const moved = await transaction`
    UPDATE goals
    SET group_id = ${context.toGroupId},
        version = version + 1,
        updated_by_user_id = ${context.actorId},
        updated_at = CURRENT_TIMESTAMP,
        change_sequence = ${context.changeSequence}::bigint
    WHERE group_id = ${context.fromGroupId} AND deleted_at IS NULL
    RETURNING id
  `
  if (moved.length > 0) {
    const [{ count }] = await transaction<{ count: number }[]>`
      SELECT count(*)::int AS count FROM goals
      WHERE group_id = ${context.toGroupId} AND deleted_at IS NULL
    `
    assertGoalRoom(count)
  }
  return moved.length
}

/** Savings goals in "move all of a group's data". See {@link moveAllGoalRows}. */
export const goalMovable: MovableAggregate = {
  kind: "goals",
  moveAll: (transaction, context) => moveAllGoalRows(transaction, context),
}
