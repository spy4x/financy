import { GoalUpdateCommand } from "@domain/goals"
import type { CommandHandler } from "@spy4x/platform/cqrs"
import { createGoalUpdateHandler } from "../../features/goals/handlers.ts"
import { goalDependencies } from "../goal-dependencies.ts"

export const goalUpdateHandler: CommandHandler<GoalUpdateCommand> = createGoalUpdateHandler(
  goalDependencies,
)
