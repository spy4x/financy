import type { CommandHandler, QueryHandler } from "@spy4x/platform/cqrs"
import {
  assertCanReadGoals,
  assertCanWriteGoals,
  GoalCreateCommand,
  GoalDeleteCommand,
  GoalListQuery,
  type GoalRepository,
  GoalUpdateCommand,
} from "@domain/goals"
import type { HouseholdSettings } from "@domain/money"
import type { GroupRoleLookup } from "@domain/notes"

/** What the goal handlers need: the goals, the actor's role, and the household's base currency. */
export interface GoalHandlerDependencies {
  goals: GoalRepository
  groups: GroupRoleLookup
  settings: { get(groupId: string): Promise<Pick<HouseholdSettings, "baseCurrency">> }
}

/**
 * The goal handlers. Each one decides who may act before it touches a goal: every member reads,
 * an editor or above writes, and a stranger is told the household does not exist. The repository
 * checks the role again inside the write's transaction, so a write that races a removal or a
 * demotion is refused too. A create that names no currency takes the household's base currency.
 */
export function createGoalCreateHandler(
  { goals, groups, settings }: GoalHandlerDependencies,
): CommandHandler<GoalCreateCommand> {
  return async ({ data }) => {
    assertCanWriteGoals(await groups.roleOf(data.groupId, data.actor.userId))
    const currency = data.currency ?? (await settings.get(data.groupId)).baseCurrency
    return await goals.create(
      {
        groupId: data.groupId,
        id: data.id,
        name: data.name,
        targetAmount: data.targetAmount,
        savedAmount: data.savedAmount,
        currency,
        targetDate: data.targetDate ?? null,
      },
      data.actor.userId,
    )
  }
}

export function createGoalUpdateHandler(
  { goals, groups }: GoalHandlerDependencies,
): CommandHandler<GoalUpdateCommand> {
  return async ({ data }) => {
    assertCanWriteGoals(await groups.roleOf(data.groupId, data.actor.userId))
    const goal = await goals.update(
      {
        groupId: data.groupId,
        id: data.id,
        name: data.name,
        targetAmount: data.targetAmount,
        savedAmount: data.savedAmount,
        currency: data.currency,
        targetDate: data.targetDate,
        expectedVersion: data.version,
      },
      data.actor.userId,
    )
    return { goal }
  }
}

export function createGoalDeleteHandler(
  { goals, groups }: GoalHandlerDependencies,
): CommandHandler<GoalDeleteCommand> {
  return async ({ data }) => {
    assertCanWriteGoals(await groups.roleOf(data.groupId, data.actor.userId))
    const goal = await goals.delete(
      { groupId: data.groupId, id: data.id, expectedVersion: data.version },
      data.actor.userId,
    )
    return { goal }
  }
}

export function createGoalListHandler(
  { goals, groups }: GoalHandlerDependencies,
): QueryHandler<GoalListQuery> {
  return async ({ data }) => {
    assertCanReadGoals(await groups.roleOf(data.groupId, data.actor.userId))
    return { goals: await goals.list(data.groupId) }
  }
}
