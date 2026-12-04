import type postgres from "postgres"
import {
  assertCanWriteGoals,
  assertGoalRoom,
  type Goal,
  GOAL_EVENTS,
  type GoalCreateInput,
  type GoalDeleteInput,
  GoalError,
  type GoalRepository,
  type GoalUpdateInput,
  GoalVersionConflictError,
  type GoalWriteResult,
} from "@domain/goals"
import {
  GroupNotActiveError,
  lockActorRole,
  recordGroupChange,
} from "@server/groups/group-change-log.ts"
import { recordTombstones } from "@server/groups/group-changes.ts"

/** A row as postgres.js reads it: the BIGINT amounts come as decimal text. */
interface GoalRow extends postgres.Row, Omit<Goal, "targetAmount" | "savedAmount"> {
  targetAmount: string
  savedAmount: string
}

/** Answers a group deleted since the handler's check as a missing group; the write rolls back. */
async function asGoalError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof GroupNotActiveError) {
      throw new GoalError("GROUP_NOT_FOUND", "Group not found")
    }
    throw error
  }
}

/** Checks, in the write's own transaction, that the actor may still change the goals. */
async function assertWriterNow(
  transaction: postgres.TransactionSql,
  groupId: string,
  actorId: number,
): Promise<void> {
  assertCanWriteGoals(await asGoalError(() => lockActorRole(transaction, groupId, actorId)))
}

/**
 * Goals in Postgres. Every write runs in one transaction that checks the actor's role on the
 * locked membership row (`lockActorRole`), then records the change on the group
 * (`recordGroupChange`): the group's sequence moves and an outbox row becomes every member's live
 * hint. Every statement names the group, so another household's goal id matches no row and answers
 * `GOAL_NOT_FOUND`.
 *
 * A household holds at most `GOAL_MAX_PER_GROUP` live goals. A create counts them after its
 * insert, in the same transaction: the group row `lockActorRole` locks makes a second create of the
 * same household wait for this one to commit, then count it.
 */
export class PostgresGoalRepository implements GoalRepository {
  constructor(private readonly sql: postgres.Sql) {}

  async list(groupId: string): Promise<Goal[]> {
    const rows = await this.sql<GoalRow[]>`
      SELECT ${this.columns()} FROM goals
      WHERE group_id = ${groupId} AND deleted_at IS NULL
      ORDER BY created_at, id
    `
    return rows.map(toGoal)
  }

  /** The group's live goals with `after < change_sequence <= through`, for the changes pull. */
  async listChanged(groupId: string, after: number, through: number): Promise<Goal[]> {
    const rows = await this.sql<GoalRow[]>`
      SELECT ${this.columns()} FROM goals
      WHERE group_id = ${groupId}
        AND deleted_at IS NULL
        AND change_sequence > ${after}
        AND change_sequence <= ${through}
      ORDER BY change_sequence, id
    `
    return rows.map(toGoal)
  }

  async create(input: GoalCreateInput, actorId: number): Promise<GoalWriteResult> {
    return await this.sql.begin(async (transaction: postgres.TransactionSql) => {
      const repository = new PostgresGoalRepository(transaction)
      await assertWriterNow(transaction, input.groupId, actorId)
      // The id is the primary key, so a retry of this request inserts nothing.
      const inserted = (
        await transaction<{ id: string }[]>`
          INSERT INTO goals (
            id, group_id, name, target_amount, saved_amount, currency, target_date,
            change_sequence, created_by_user_id, updated_by_user_id
          ) VALUES (
            ${input.id}, ${input.groupId}, ${input.name}, ${input.targetAmount},
            ${input.savedAmount}, ${input.currency}, ${input.targetDate}::date, 1, ${actorId},
            ${actorId}
          )
          ON CONFLICT (id) DO NOTHING
          RETURNING id
        `
      )[0]
      if (inserted) {
        const [{ count }] = await transaction<{ count: number }[]>`
          SELECT count(*)::int AS count FROM goals
          WHERE group_id = ${input.groupId} AND deleted_at IS NULL
        `
        assertGoalRoom(count)
        return { goal: await repository.stamp(input, actorId, GOAL_EVENTS.created), created: true }
      }
      // A retry of a create that landed answers its goal; any other use of the id is refused.
      const existing = await repository.find(input.groupId, input.id)
      if (
        existing && existing.deletedAt === null && existing.createdByUserId === actorId &&
        existing.name === input.name && existing.targetAmount === input.targetAmount &&
        existing.savedAmount === input.savedAmount && existing.currency === input.currency &&
        existing.targetDate === input.targetDate
      ) {
        return { goal: existing, created: false }
      }
      throw new GoalError("ID_ALREADY_EXISTS", "Goal id is already in use")
    })
  }

  async update(input: GoalUpdateInput, actorId: number): Promise<Goal> {
    return await this.sql.begin(async (transaction: postgres.TransactionSql) => {
      const repository = new PostgresGoalRepository(transaction)
      await assertWriterNow(transaction, input.groupId, actorId)
      const [row] = await transaction`
        UPDATE goals
        SET name = ${input.name},
            target_amount = ${input.targetAmount},
            saved_amount = ${input.savedAmount},
            currency = ${input.currency},
            target_date = ${input.targetDate}::date,
            version = version + 1,
            updated_by_user_id = ${actorId},
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ${input.id} AND group_id = ${input.groupId} AND deleted_at IS NULL
          AND version = ${input.expectedVersion}
        RETURNING id
      `
      if (!row) return await repository.refuseStaleWrite(input.groupId, input.id)
      return await repository.stamp(input, actorId, GOAL_EVENTS.updated)
    })
  }

  async delete(input: GoalDeleteInput, actorId: number): Promise<Goal> {
    return await this.sql.begin(async (transaction: postgres.TransactionSql) => {
      const repository = new PostgresGoalRepository(transaction)
      await assertWriterNow(transaction, input.groupId, actorId)
      const [row] = await transaction`
        UPDATE goals
        SET deleted_at = CURRENT_TIMESTAMP,
            version = version + 1,
            updated_by_user_id = ${actorId},
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ${input.id} AND group_id = ${input.groupId} AND deleted_at IS NULL
          AND version = ${input.expectedVersion}
        RETURNING id
      `
      if (!row) return await repository.refuseStaleWrite(input.groupId, input.id)
      const deleted = await repository.stamp(input, actorId, GOAL_EVENTS.deleted)
      await recordTombstones(
        transaction,
        input.groupId,
        `goals`,
        [input.id],
        deleted.changeSequence,
      )
      return deleted
    })
  }

  private async find(groupId: string, id: string): Promise<Goal | null> {
    const row = (
      await this.sql<GoalRow[]>`
        SELECT ${this.columns()} FROM goals WHERE id = ${id} AND group_id = ${groupId}
      `
    )[0]
    return row ? toGoal(row) : null
  }

  /**
   * Records the change of a goal written in this transaction on its group, stores the sequence on
   * the goal and returns the goal as it now reads.
   */
  private async stamp(
    input: { groupId: string; id: string },
    actorId: number,
    eventKind: string,
  ): Promise<Goal> {
    const sequence = await asGoalError(() =>
      recordGroupChange(this.sql as postgres.TransactionSql, input.groupId, actorId, eventKind)
    )
    const row = (
      await this.sql<GoalRow[]>`
        UPDATE goals SET change_sequence = ${sequence}::bigint
        WHERE id = ${input.id} AND group_id = ${input.groupId}
        RETURNING ${this.columns()}
      `
    )[0]
    if (!row) throw new Error(`Goal ${input.id} vanished while its change was being recorded`)
    return toGoal(row)
  }

  /** Explains why a write matched no row: the goal is gone, or it is at another version. */
  private async refuseStaleWrite(groupId: string, id: string): Promise<never> {
    const current = (
      await this.sql<{ version: number }[]>`
        SELECT version FROM goals
        WHERE id = ${id} AND group_id = ${groupId} AND deleted_at IS NULL
      `
    )[0]
    if (!current) throw new GoalError("GOAL_NOT_FOUND", "Goal not found")
    throw new GoalVersionConflictError(current.version)
  }

  private columns() {
    return this.sql`
      id,
      group_id,
      name,
      target_amount::text AS target_amount,
      saved_amount::text AS saved_amount,
      currency,
      to_char(target_date, 'YYYY-MM-DD') AS target_date,
      version,
      change_sequence::text AS change_sequence,
      created_by_user_id,
      updated_by_user_id,
      created_at,
      updated_at,
      deleted_at
    `
  }
}

/** An amount read as decimal text, as a number; the columns' `CHECK` keeps it a safe integer. */
function amountOf(text: string): number {
  const amount = Number(text)
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(`Amount ${text} is outside the safe-integer range`)
  }
  return amount
}

function toGoal(row: GoalRow): Goal {
  return {
    id: row.id,
    groupId: row.groupId,
    name: row.name,
    targetAmount: amountOf(row.targetAmount),
    savedAmount: amountOf(row.savedAmount),
    currency: row.currency,
    targetDate: row.targetDate,
    version: row.version,
    changeSequence: row.changeSequence,
    createdByUserId: row.createdByUserId,
    updatedByUserId: row.updatedByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  }
}
