import type { QueryHandler } from "@spy4x/platform/cqrs"
import { type ChatClient, chatJson, type SpendGuard } from "@spy4x/integrations/llm"
import { isoDateInTz } from "@spy4x/time/tz"
import { endOfMonth, shiftMonth, startOfMonth } from "@spy4x/time/date"
import { type BudgetMonth, BudgetMonthQuery } from "@domain/budgets"
import { groupTimeZone } from "@domain/groups"
import {
  type AiReviewCounter,
  buildInsightFacts,
  InsightError,
  type InsightsReviewQuery,
  type InsightsSource,
  pickFindings,
  reviewMessages,
  reviewReplySchema,
} from "@domain/insights"
import type { HouseholdSettings } from "@domain/money"
import type { GroupRoleLookup } from "@domain/notes"
import { assertCanReadTransactions, type Ledger } from "@domain/transactions"
import type { AiReviewCaps } from "@server/money/ai-setup.ts"

/** The cap on the reply's tokens: seven short findings, with room for a model that thinks first. */
export const REVIEW_MAX_TOKENS = 4_000

/**
 * What the review needs: the actor's role, the household's settings, the server's AI provider
 * (`null` when none is set), the spend counter, and the reads the overview and the budgets use.
 */
export interface InsightsHandlerDependencies {
  groups: GroupRoleLookup
  settings: { get(groupId: string): Promise<Pick<HouseholdSettings, `baseCurrency` | `aiReview`>> }
  ai: { client: ChatClient; review: AiReviewCaps } | null
  counter: AiReviewCounter
  source: InsightsSource
  /** `TransactionRepository.ledgerMonths`: one ledger per month of a run, from one read. */
  ledgerMonths(groupId: string, currency: string, from: string, to: string): Promise<Ledger[]>
  /** The `budget.month` handler, so a month's bars are the Budgets screen's. */
  budgetMonth(query: BudgetMonthQuery): Promise<{ budgets: BudgetMonth }>
  /** The household's time zone, the one its months are cut in. */
  timeZoneOf(groupId: string): Promise<string | null>
  /** The person's interface language from their preferences, `null` when it follows the device. */
  language(userId: number): Promise<string | null>
  /** Told the client's error code when a provider call fails: a fixed word, never the reply. */
  log?(message: string): void
  now: () => Date
}

/**
 * `insights.review`: one AI review of the household. In this order: the actor must read the ledger
 * (a stranger is told the household does not exist), the server must have a provider
 * (`AI_UNAVAILABLE`), the household's switch must be on (`AI_OFF`). Then the facts are computed;
 * none answers an empty review and sends nothing. Only then is the review counted against the
 * household's and the server's monthly caps (`HOUSEHOLD_LIMIT`, `SERVER_LIMIT`), before the one
 * call to the provider, which is never retried. A failed call keeps its count
 * (`PROVIDER_FAILED`).
 */
export function createInsightsReviewHandler(
  dependencies: InsightsHandlerDependencies,
): QueryHandler<InsightsReviewQuery> {
  const { groups, settings, ai, counter, source, now } = dependencies
  return async ({ data }) => {
    assertCanReadTransactions(await groups.roleOf(data.groupId, data.actor.userId))
    if (ai === null) {
      throw new InsightError(`AI_UNAVAILABLE`, `This server has no AI provider`)
    }
    const household = await settings.get(data.groupId)
    if (!household.aiReview) {
      throw new InsightError(`AI_OFF`, `The household has not turned on the AI review`)
    }

    const instant = now()
    const timeZone = groupTimeZone({ timeZone: await dependencies.timeZoneOf(data.groupId) })
    const today = isoDateInTz(instant, timeZone)
    const lastMonthStart = shiftMonth(startOfMonth(today), -1)
    const lastMonth = lastMonthStart.slice(0, 7)
    const sixMonths = Array.from(
      { length: 6 },
      (_, index) => shiftMonth(lastMonthStart, index - 5).slice(0, 7),
    )
    const [ledgers, budgets, categories, recurring] = await Promise.all([
      dependencies.ledgerMonths(
        data.groupId,
        household.baseCurrency,
        shiftMonth(lastMonthStart, -23),
        endOfMonth(lastMonthStart),
      ),
      Promise.all(
        sixMonths.map(async (month) =>
          (await dependencies.budgetMonth(
            new BudgetMonthQuery({ actor: data.actor, groupId: data.groupId, month }),
          )).budgets
        ),
      ),
      source.categories(data.groupId),
      source.recurringExpenses(data.groupId),
    ])
    const facts = buildInsightFacts({ lastMonth, today, ledgers, budgets, categories, recurring })
    if (facts.length === 0) return { findings: [] }

    const language = (await dependencies.language(data.actor.userId)) ?? data.language ?? `en`
    // The guard tells why it refused, which the client's `over-budget` does not.
    let refusal: `household` | `server` | null = null
    let guardFailure: unknown = null
    const guard: SpendGuard = {
      reserve: async () => {
        try {
          const answer = await counter.reserve(
            data.groupId,
            `${instant.toISOString().slice(0, 7)}-01`,
            ai.review,
          )
          refusal = answer === `ok` ? null : answer
          return answer === `ok`
        } catch (error) {
          guardFailure = error
          throw error
        }
      },
      record: () => Promise.resolve(),
    }
    const result = await chatJson(ai.client, {
      messages: reviewMessages(facts, language),
      schema: reviewReplySchema,
      maxTokens: REVIEW_MAX_TOKENS,
      guard,
    })
    if (guardFailure !== null) throw guardFailure
    if (!result.success) {
      if (refusal === `household`) {
        throw new InsightError(`HOUSEHOLD_LIMIT`, `The household used its AI reviews this month`)
      }
      if (refusal === `server`) {
        throw new InsightError(`SERVER_LIMIT`, `This server used its AI reviews this month`)
      }
      dependencies.log?.(`insights.review: the AI provider call failed (${result.error.code})`)
      throw new InsightError(`PROVIDER_FAILED`, `The AI provider did not give a review`)
    }
    return { findings: pickFindings(result.output.value, facts) }
  }
}
