import { type GoalExportEntry, goalExportProblems, parseGoalExportEntry } from "@domain/goals"
import { portable } from "@server/groups/portable.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"

/**
 * Savings goals in a household's export file: every live goal with its name, target and saved
 * amounts, currency, target date and when it was written. Deleted goals stay behind. A goal names
 * no other entity, so it can be written in any order. On import each goal gets a new id and the
 * importer as its author. A file holds at most `GOAL_MAX_PER_GROUP` goals, the household's own cap,
 * so the whole list goes in one statement. Goals have no spreadsheet yet, so the ZIP's
 * `README.txt` lists them.
 */
export const goalPortable = portable<GoalExportEntry>({
  kind: `goals`,
  one: `goal`,
  other: `goals`,
  parse: parseGoalExportEntry,
  check: goalExportProblems,
  async *read(sql, groupId) {
    const rows = await sql<
      (Omit<GoalExportEntry, `targetAmount` | `savedAmount`> & {
        targetAmount: string
        savedAmount: string
      })[]
    >`
      SELECT id, name, target_amount::text AS target_amount, saved_amount::text AS saved_amount,
        currency, to_char(target_date, 'YYYY-MM-DD') AS target_date, created_at, updated_at
      FROM goals WHERE group_id = ${groupId} AND deleted_at IS NULL
      ORDER BY created_at, id
    `
    yield rows.map((row) => ({
      ...row,
      targetAmount: Number(row.targetAmount),
      savedAmount: Number(row.savedAmount),
    }))
  },
  async write(sql, goals, context) {
    const ids = new Map<string, string>()
    if (goals.length === 0) return ids
    const rows = goals.map((goal) => {
      const id = uuidV7()
      ids.set(goal.id, id)
      return {
        id,
        group_id: context.groupId,
        name: goal.name,
        target_amount: goal.targetAmount,
        saved_amount: goal.savedAmount,
        currency: goal.currency,
        target_date: goal.targetDate,
        version: 1,
        change_sequence: context.changeSequence,
        created_by_user_id: context.actorId,
        updated_by_user_id: context.actorId,
        created_at: goal.createdAt,
        updated_at: goal.updatedAt,
      }
    })
    await sql`INSERT INTO goals ${sql(rows)}`
    return ids
  },
})
