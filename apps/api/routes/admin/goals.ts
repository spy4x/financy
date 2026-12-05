import { Hono } from "hono"
import type { MiddlewareHandler } from "hono"
import type { AdminGoalsOverview } from "@domain/goals"
import { readAdminGoals } from "@server/goals/admin-goals.ts"
import type { APIContext } from "../../_types.ts"
import type { AdminApiModule } from "./module.ts"

/** What the savings goals route calls. */
export interface AdminGoalsRouteDependencies {
  limit: MiddlewareHandler<APIContext>
  read(): Promise<AdminGoalsOverview>
}

/**
 * `GET /goals` answers the operator's {@link AdminGoalsOverview}: per household, how many goals it
 * has, how many reached their target and how many have a date. Never a name or an amount.
 */
export function createAdminGoalsRoutes(
  dependencies: AdminGoalsRouteDependencies,
): Hono<APIContext> {
  return new Hono<APIContext>()
    .get(`/goals`, dependencies.limit, async (c) => c.json(await dependencies.read()))
}

/** The savings goals module: Pursekin's goals counted across every household. */
export const goalsAdminModule: AdminApiModule = {
  id: `goals`,
  routes: ({ sql, limit }) => createAdminGoalsRoutes({ limit, read: () => readAdminGoals(sql) }),
}
