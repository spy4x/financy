import type { GoalHandlerDependencies } from "../features/goals/handlers.ts"
import { db } from "../services/db.ts"

/**
 * What the goal handlers run on: the goals table, the actor's role read from the group's
 * membership in Postgres (never from a cache, since it decides who may write), and the household's
 * base currency.
 */
export const goalDependencies: GoalHandlerDependencies = {
  goals: db.goal,
  groups: {
    roleOf: async (groupId, userId) => (await db.group.getForMember(groupId, userId))?.role ?? null,
  },
  settings: db.householdSettings,
}
