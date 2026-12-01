import type postgres from "postgres"
import type { MovableAggregate, MoveAllContext } from "@server/groups/movable.ts"

/**
 * Keeps the entries' tags through "move all of a group's data". The tags' move (`tagMovable`)
 * deletes a source tag whose name the target has already, compared without regard to case, and
 * the foreign key would take its `transaction_tags` links with it. So this runs first, in the
 * move's transaction: every link of a source entry, deleted ones included, to such a tag gets a
 * twin pointing at the target's tag of that name. A tag that changes group keeps its id, so its
 * links need nothing. Every entry moves (`transactionMovable`), so no link ends up crossing
 * households.
 *
 * It moves no row of its own and returns 0, so the move's total counts entries, not links.
 */
export async function relinkTransactionTags(
  transaction: postgres.TransactionSql,
  context: Pick<MoveAllContext, "fromGroupId" | "toGroupId">,
): Promise<number> {
  const { fromGroupId, toGroupId } = context
  await transaction`
    INSERT INTO transaction_tags (transaction_id, tag_id)
    SELECT links.transaction_id, target.id
    FROM transaction_tags links
    INNER JOIN transactions ON transactions.id = links.transaction_id
      AND transactions.group_id = ${fromGroupId}
    INNER JOIN tags source ON source.id = links.tag_id AND source.group_id = ${fromGroupId}
    INNER JOIN tags target
      ON target.group_id = ${toGroupId} AND lower(target.name) = lower(source.name)
    ON CONFLICT DO NOTHING
  `
  return 0
}

/**
 * Entries' tags in "move all of a group's data", registered before `tagMovable`. See
 * {@link relinkTransactionTags}.
 */
export const transactionTagMovable: MovableAggregate = {
  kind: "transactionTags",
  moveAll: (transaction, context) => relinkTransactionTags(transaction, context),
}
