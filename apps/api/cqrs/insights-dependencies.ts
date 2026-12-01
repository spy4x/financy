import { preferencesDefinition } from "@domain/identity"
import type { InsightsHandlerDependencies } from "../features/insights/handlers.ts"
import {
  PostgresAiReviewCounter,
  PostgresInsightsSource,
} from "@server/money/postgres-insights-repository.ts"
import { config } from "../services/config.ts"
import { db, sql } from "../services/db.ts"
import { log } from "../services/log.ts"
import { budgetMonthHandler } from "./query-handlers/budget-month.ts"

/**
 * What the AI review runs on: the actor's role read from Postgres, the household's settings, the
 * server's AI provider from the environment (`config.ai`), the review counts, the ledger read the
 * overview uses and the `budget.month` handler, so its figures are the app's own.
 */
export const insightsDependencies: InsightsHandlerDependencies = {
  groups: {
    roleOf: async (groupId, userId) => (await db.group.getForMember(groupId, userId))?.role ?? null,
  },
  settings: db.householdSettings,
  ai: config.ai,
  counter: new PostgresAiReviewCounter(sql),
  source: new PostgresInsightsSource(sql),
  ledgerMonths: (groupId, currency, from, to) =>
    db.transaction.ledgerMonths(groupId, currency, from, to),
  budgetMonth: (query) => budgetMonthHandler(query),
  timeZoneOf: (groupId) => db.budget.timeZoneOf(groupId),
  language: async (userId) =>
    preferencesDefinition.resolve(await db.preferences.store.read(String(userId))).value.language,
  log: (message) => log(`error: ${message}`),
  now: () => new Date(),
}
