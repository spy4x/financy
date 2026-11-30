import { GoalListQuery } from "@domain/goals"
import type { QueryHandler } from "@spy4x/platform/cqrs"
import { createGoalListHandler } from "../../features/goals/handlers.ts"
import { goalDependencies } from "../goal-dependencies.ts"

export const goalListHandler: QueryHandler<GoalListQuery> = createGoalListHandler(
  goalDependencies,
)
