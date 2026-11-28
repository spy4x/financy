import { GoalDeleteCommand } from "@domain/goals"
import type { CommandHandler } from "@spy4x/platform/cqrs"
import { createGoalDeleteHandler } from "../../features/goals/handlers.ts"
import { goalDependencies } from "../goal-dependencies.ts"

export const goalDeleteHandler: CommandHandler<GoalDeleteCommand> = createGoalDeleteHandler(
  goalDependencies,
)
