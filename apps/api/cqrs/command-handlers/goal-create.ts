import { GoalCreateCommand } from "@domain/goals"
import type { CommandHandler } from "@spy4x/platform/cqrs"
import { createGoalCreateHandler } from "../../features/goals/handlers.ts"
import { goalDependencies } from "../goal-dependencies.ts"

export const goalCreateHandler: CommandHandler<GoalCreateCommand> = createGoalCreateHandler(
  goalDependencies,
)
