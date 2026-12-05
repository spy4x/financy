/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import { AccountKind } from "@domain/accounts"
import { type CategoryIcon, CategoryKind } from "@domain/categories"
import { type Actor, UserMFAStatus } from "@domain/identity"
import { InsightFactKind, type InsightFinding, InsightsReviewQuery } from "@domain/insights"
import { TransactionKind } from "@domain/transactions"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { createBudgetMonthHandler } from "../../apps/api/features/budgets/handlers.ts"
import { createInsightsReviewHandler } from "../../apps/api/features/insights/handlers.ts"
import { PostgresAccountRepository } from "@server/accounts/postgres-account-repository.ts"
import { PostgresBudgetRepository } from "@server/budgets/postgres-budget-repository.ts"
import { PostgresCategoryRepository } from "@server/categories/postgres-category-repository.ts"
import { PostgresGroupRepository } from "@server/groups/postgres-group-repository.ts"
import { purgeDeletedGroups } from "@server/groups/purge-deleted-groups.ts"
import { readAiSetup } from "@server/money/ai-setup.ts"
import { PostgresHouseholdSettingsRepository } from "@server/money/postgres-household-settings-repository.ts"
import {
  PostgresAiReviewCounter,
  PostgresInsightsSource,
} from "@server/money/postgres-insights-repository.ts"
import { PostgresRateRepository } from "@server/money/postgres-rate-repository.ts"
import { PostgresRecurringRuleRepository } from "@server/recurring/postgres-recurring-rule-repository.ts"
import { PostgresTransactionRepository } from "@server/transactions/postgres-transaction-repository.ts"
import { team, withSchema } from "./group-team.ts"

/**
 * The AI review against a real Postgres built from schema.sql: the monthly counts under two
 * reviews at once, the facts from the household's own figures, and a request that carries none
 * of the household's private text. The provider is a fake `fetch` that records what it is sent.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when
 * they are missing rather than skipping.
 */

const MONTH = `2026-11-01`

Deno.test(`AI review counts: of ten reviews at once with three slots left, exactly three are counted`, async () => {
  await withSchema(async (sql) => {
    const { groupId } = await team(sql)
    const counter = new PostgresAiReviewCounter(sql)
    const caps = { perHousehold: 3, server: 500 }
    const answers = await Promise.all(
      Array.from({ length: 10 }, () => counter.reserve(groupId, MONTH, caps)),
    )
    expect(answers.filter((answer) => answer === `ok`).length).toBe(3)
    expect(answers.filter((answer) => answer === `household`).length).toBe(7)
    expect(await sql`SELECT reviews FROM ai_review_counts WHERE group_id = ${groupId}`).toEqual([
      { reviews: 3 },
    ])
  })
})

Deno.test(`AI review counts: the server's cap holds across households at once, and a new month starts again`, async () => {
  await withSchema(async (sql) => {
    const groups = [(await team(sql)).groupId, (await team(sql)).groupId, (await team(sql)).groupId]
    const counter = new PostgresAiReviewCounter(sql)
    const caps = { perHousehold: 10, server: 2 }
    const answers = await Promise.all(groups.map((id) => counter.reserve(id, MONTH, caps)))
    expect(answers.filter((answer) => answer === `ok`).length).toBe(2)
    expect(answers.filter((answer) => answer === `server`).length).toBe(1)
    expect(await counter.reserve(groups[0], `2026-12-01`, caps)).toBe(`ok`)
  })
})

Deno.test(`AI review counts: a household purged for good still counts against the server's cap that month`, async () => {
  await withSchema(async (sql) => {
    const first = (await team(sql)).groupId
    const second = (await team(sql)).groupId
    const counter = new PostgresAiReviewCounter(sql)
    const caps = { perHousehold: 10, server: 2 }
    expect(await counter.reserve(first, MONTH, caps)).toBe(`ok`)
    expect(await counter.reserve(first, MONTH, caps)).toBe(`ok`)
    expect(await counter.reserve(second, MONTH, caps)).toBe(`server`)
    await sql`UPDATE groups SET deleted_at = now() - interval '30 days' WHERE id = ${first}`
    expect(await purgeDeletedGroups(sql)).toEqual({ removed: 1, kept: 0 })
    expect(await sql`SELECT id FROM groups WHERE id = ${first}`).toEqual([])
    expect(await counter.reserve(second, MONTH, caps)).toBe(`server`)
  })
})

const MARKERS = {
  account: `MARKER-ACCOUNT-7f3a`,
  memo: `MARKER-MEMO-7f3a`,
  bankReference: `MARKER-BANKREF-7f3a`,
  payee: `MARKER-PAYEE-7f3a`,
  ruleMemo: `MARKER-RULE-7f3a`,
}

/**
 * A household in euros, as of 15 November 2026: salary of 3000.00 each month for two years, food
 * of 100.00 in July to September and 300.00 in October over a 150.00 budget, and a 1200.00 rent
 * each month. Every entry, rule, account and payee carries a marker string.
 */
async function household(sql: postgres.Sql) {
  const members = await team(sql)
  const { groupId, owner } = members
  const account = (await new PostgresAccountRepository(sql).create({
    groupId,
    id: uuidV7(),
    name: MARKERS.account,
    kind: AccountKind.BANK,
    currency: `EUR`,
    startingBalance: 0,
    allowance: null,
  }, owner)).account
  const categories = new PostgresCategoryRepository(sql)
  const category = async (name: string, kind: CategoryKind) =>
    (await categories.create({
      groupId,
      id: uuidV7(),
      name,
      kind,
      icon: `utensils` as CategoryIcon,
      color: `#c2410c`,
      parentId: null,
      allowance: null,
    }, owner)).category.id
  const food = await category(`Food`, CategoryKind.EXPENSE)
  const rent = await category(`Rent`, CategoryKind.EXPENSE)
  const salary = await category(`Salary`, CategoryKind.INCOME)
  const transactions = new PostgresTransactionRepository(sql)
  const add = (categoryId: string, kind: TransactionKind, amount: number, date: string) =>
    transactions.create({
      groupId,
      id: uuidV7(),
      accountId: account.id,
      categoryId,
      kind,
      amount,
      currency: `EUR`,
      memo: MARKERS.memo,
      date,
      allowance: null,
    }, owner)
  for (let index = 0; index < 24; index++) {
    const year = 2024 + Math.floor((10 + index) / 12)
    const month = String(((10 + index) % 12) + 1).padStart(2, `0`)
    await add(salary, TransactionKind.INCOME, 300_000, `${year}-${month}-05`)
  }
  for (const month of [`07`, `08`, `09`]) {
    await add(food, TransactionKind.EXPENSE, 10_000, `2026-${month}-10`)
  }
  await add(food, TransactionKind.EXPENSE, 30_000, `2026-10-10`)
  await sql`UPDATE transactions SET bank_reference = ${MARKERS.bankReference}
    WHERE group_id = ${groupId}`
  await sql`INSERT INTO payee_memory (id, group_id, payee_key, category_id)
    VALUES (${uuidV7()}, ${groupId}, ${MARKERS.payee}, ${food})`
  await new PostgresBudgetRepository(sql).set({
    groupId,
    categoryId: food,
    month: `2026-10`,
    amount: 15_000,
    currency: `EUR`,
    expectedVersion: null,
  }, owner)
  await new PostgresRecurringRuleRepository(sql).create({
    groupId,
    id: uuidV7(),
    accountId: account.id,
    categoryId: rent,
    kind: TransactionKind.EXPENSE,
    amount: 120_000,
    currency: `EUR`,
    accountAmount: null,
    memo: MARKERS.ruleMemo,
    rrule: `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1`,
    startDate: `2026-12-01`,
    endDate: null,
    count: null,
    allowance: null,
  }, owner)
  await new PostgresHouseholdSettingsRepository(sql).update(
    { groupId, baseCurrency: `EUR`, expectedVersion: 0, aiReview: true },
    owner,
  )
  return { ...members, food, rent }
}

Deno.test(`AI review: the facts come from the household's figures, and the request carries no memo, bank reference, payee or account name`, async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const sent: string[] = []
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const body = await request.text()
      sent.push(body)
      const ids = [...body.matchAll(/\\"id\\":\\"(f\d+)\\"/g)].map((match) => match[1])
      return Response.json({
        choices: [{
          index: 0,
          finish_reason: `stop`,
          message: {
            role: `assistant`,
            content: JSON.stringify({
              findings: ids.map((factId) => ({ factId, title: `About ${factId}`, text: `Words.` })),
            }),
          },
        }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    }
    const ai = readAiSetup(
      {
        get: (name) =>
          ({ AI_PROVIDER: `deepseek`, AI_API_KEY: `sk-test`, AI_MODEL: `test-model` })[name],
      },
      fetch,
    )
    const groups = new PostgresGroupRepository(sql)
    const roleOf = async (group: string, user: number) =>
      (await groups.getForMember(group, user))?.role ?? null
    const settings = new PostgresHouseholdSettingsRepository(sql)
    const transactions = new PostgresTransactionRepository(sql)
    const budgets = new PostgresBudgetRepository(sql)
    const rates = new PostgresRateRepository(sql)
    const now = () => new Date(`2026-11-15T10:00:00.000Z`)
    const budgetMonth = createBudgetMonthHandler({
      budgets,
      groups: { roleOf },
      settings,
      ledger: (groupId, currency, from, to) => transactions.ledger(groupId, currency, from, to),
      ledgerMonths: (groupId, currency, from, to) =>
        transactions.ledgerMonths(groupId, currency, from, to),
      rate: async (base, quote, date) => {
        const lookup = await rates.lookup(base, quote, date)
        return lookup.found ? lookup.rate : null
      },
      rateRun: (codes, quote, from, to) => rates.lookupRun(codes, quote, from, to),
      now,
    })
    const review = createInsightsReviewHandler({
      groups: { roleOf },
      settings,
      ai,
      counter: new PostgresAiReviewCounter(sql),
      source: new PostgresInsightsSource(sql),
      ledgerMonths: (groupId, currency, from, to) =>
        transactions.ledgerMonths(groupId, currency, from, to),
      budgetMonth: (query) => budgetMonth(query),
      timeZoneOf: (groupId) => budgets.timeZoneOf(groupId),
      language: () => Promise.resolve(null),
      now,
    })
    const actor: Actor = {
      userId: h.viewer,
      userMfa: UserMFAStatus.NOT_CONFIGURED,
      sessionSecondFactor: SecondFactorStatus.NotRequired,
    }
    const { findings } = await review(new InsightsReviewQuery({ actor, groupId: h.groupId }))

    expect(sent.length).toBe(1)
    for (const marker of Object.values(MARKERS)) expect(sent[0]).not.toContain(marker)
    expect(sent[0]).toContain(`Food`)

    const facts = findings.map((finding: InsightFinding) => finding.fact)
    expect(facts).toContainEqual(expect.objectContaining({
      kind: InsightFactKind.CATEGORY_GROWTH,
      category: { id: h.food, name: `Food` },
      month: `2026-10`,
      spending: 30_000,
      average: 10_000,
      changeBasisPoints: 20_000,
    }))
    expect(facts).toContainEqual(expect.objectContaining({
      kind: InsightFactKind.BUDGET_OVERRUN,
      category: { id: h.food, name: `Food` },
      months: [{ month: `2026-10`, spending: 30_000, limit: 15_000, currency: `EUR` }],
    }))
    expect(facts).toContainEqual(expect.objectContaining({
      kind: InsightFactKind.RECURRING_CHARGE,
      category: { id: h.rent, name: `Rent` },
      monthly: 120_000,
      yearly: 1_440_000,
    }))
    expect(facts).toContainEqual(expect.objectContaining({
      kind: InsightFactKind.SAVINGS_RATE,
      income: 3_600_000,
      spending: 60_000,
      previous: { income: 3_600_000, spending: 0, rateBasisPoints: 10_000 },
    }))
    expect(await sql`SELECT reviews FROM ai_review_counts WHERE group_id = ${h.groupId}`).toEqual([
      { reviews: 1 },
    ])
  })
})
