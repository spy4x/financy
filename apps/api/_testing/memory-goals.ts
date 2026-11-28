import {
  assertGoalRoom,
  type Goal,
  type GoalCreateInput,
  type GoalDeleteInput,
  GoalError,
  type GoalRepository,
  type GoalUpdateInput,
  GoalVersionConflictError,
  type GoalWriteResult,
} from "@domain/goals"

/**
 * Goals in memory, with the Postgres repository's rules: a retried create answers the goal it made,
 * a household holds at most `GOAL_MAX_PER_GROUP` live goals, a write at another version is refused
 * with the current one, and a delete keeps the row with `deletedAt` set.
 */
export class MemoryGoalRepository implements GoalRepository {
  readonly goals = new Map<string, Goal>()
  writes = 0
  #sequence = 1

  list(groupId: string): Promise<Goal[]> {
    return Promise.resolve(this.#live(groupId))
  }

  create(input: GoalCreateInput, actorId: number): Promise<GoalWriteResult> {
    const existing = this.goals.get(input.id)
    if (existing) {
      const { groupId: _groupId, id: _id, ...fields } = input
      const same = existing.groupId === input.groupId && existing.deletedAt === null &&
        existing.createdByUserId === actorId &&
        Object.entries(fields).every(([key, value]) => existing[key as keyof Goal] === value)
      if (same) return Promise.resolve({ goal: existing, created: false })
      throw new GoalError("ID_ALREADY_EXISTS", "taken")
    }
    assertGoalRoom(this.#live(input.groupId).length + 1)
    const at = new Date("2026-11-29T10:00:00.000Z")
    const goal: Goal = {
      ...input,
      version: 1,
      changeSequence: String(this.#sequence++),
      createdByUserId: actorId,
      updatedByUserId: actorId,
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
    }
    this.goals.set(goal.id, goal)
    this.writes++
    return Promise.resolve({ goal, created: true })
  }

  update(input: GoalUpdateInput, actorId: number): Promise<Goal> {
    const { expectedVersion, ...fields } = input
    return Promise.resolve(this.#write(input.groupId, input.id, expectedVersion, actorId, fields))
  }

  delete(input: GoalDeleteInput, actorId: number): Promise<Goal> {
    return Promise.resolve(
      this.#write(input.groupId, input.id, input.expectedVersion, actorId, {
        deletedAt: new Date("2026-11-29T11:00:00.000Z"),
      }),
    )
  }

  #live(groupId: string): Goal[] {
    return [...this.goals.values()].filter((goal) =>
      goal.groupId === groupId && goal.deletedAt === null
    )
  }

  #write(
    groupId: string,
    id: string,
    expectedVersion: number,
    actorId: number,
    change: Partial<Goal>,
  ): Goal {
    const goal = this.goals.get(id)
    if (!goal || goal.groupId !== groupId || goal.deletedAt !== null) {
      throw new GoalError("GOAL_NOT_FOUND", "gone")
    }
    if (goal.version !== expectedVersion) throw new GoalVersionConflictError(goal.version)
    const next: Goal = {
      ...goal,
      ...change,
      version: goal.version + 1,
      changeSequence: String(this.#sequence++),
      updatedByUserId: actorId,
    }
    this.goals.set(id, next)
    this.writes++
    return next
  }
}
