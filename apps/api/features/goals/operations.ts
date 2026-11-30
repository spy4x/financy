import {
  type Goal,
  GoalCreateCommand,
  goalCreatePayloadSchema,
  GoalDeleteCommand,
  goalDeletePayloadSchema,
  goalListPayloadSchema,
  GoalListQuery,
  GoalUpdateCommand,
  goalUpdatePayloadSchema,
  type GoalWriteResult,
  parseGoalRequest,
} from "@domain/goals"
import type { Actor } from "@domain/identity"
import type { Operations } from "@spy4x/realtime/operations"

/** What the goal requests need from the app: the buses. */
export interface GoalOperationDependencies {
  create(command: GoalCreateCommand): Promise<GoalWriteResult>
  update(command: GoalUpdateCommand): Promise<{ goal: Goal }>
  delete(command: GoalDeleteCommand): Promise<{ goal: Goal }>
  list(query: GoalListQuery): Promise<{ goals: Goal[] }>
}

/**
 * The goal commands and queries, listed once. The socket and `POST /api/call/<name>` both serve
 * this list. Each one parses its payload and dispatches on the bus; who may do what is decided in
 * the handlers.
 */
export function createGoalOperations(dependencies: GoalOperationDependencies): Operations<Actor> {
  return {
    "goal.create": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) => {
        const input = parseGoalRequest(goalCreatePayloadSchema, payload)
        return await dependencies.create(
          new GoalCreateCommand({ actor, ...input, requestId, idempotencyKey }),
        )
      },
    },
    "goal.update": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) => {
        const input = parseGoalRequest(goalUpdatePayloadSchema, payload)
        return await dependencies.update(
          new GoalUpdateCommand({ actor, ...input, requestId, idempotencyKey }),
        )
      },
    },
    "goal.delete": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) => {
        const input = parseGoalRequest(goalDeletePayloadSchema, payload)
        return await dependencies.delete(
          new GoalDeleteCommand({ actor, ...input, requestId, idempotencyKey }),
        )
      },
    },
    "goal.list": {
      kind: "query",
      handle: async ({ actor, payload }) => {
        const input = parseGoalRequest(goalListPayloadSchema, payload)
        return await dependencies.list(new GoalListQuery({ actor, ...input }))
      },
    },
  }
}
