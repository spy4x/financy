import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type } from "arktype"
import { shiftMonth } from "@spy4x/time/date"
import { BudgetBand, type BudgetMonth, type BudgetRow } from "@domain/budgets"
import type { Ledger } from "@domain/transactions"
import {
  buildInsightFacts,
  type InsightCategory,
  InsightError,
  type InsightFact,
  InsightFactKind,
  type InsightFactsInput,
  type InsightRecurringRule,
  parseInsightsRequest,
  pickFindings,
  REVIEW_MAX_FINDINGS,
  reviewMessages,
  reviewReplySchema,
} from "./+lib.ts"

const FOOD = "019a5b0e-1af5-7f04-8ae4-b1ee5d110001"
const GROCERIES = "019a5b0e-1af5-7f04-8ae4-b1ee5d110002"
const RENT = "019a5b0e-1af5-7f04-8ae4-b1ee5d110003"
const FUN = "019a5b0e-1af5-7f04-8ae4-b1ee5d110004"

const CATEGORIES: InsightCategory[] = [
  { id: FOOD, name: "Food", parentId: null },
  { id: GROCERIES, name: "Groceries", parentId: FOOD },
  { id: RENT, name: "Rent", parentId: null },
  { id: FUN, name: "Fun", parentId: null },
]

const LAST_MONTH = "2026-10"

/** The month `back` months before the last full month, `YYYY-MM`. */
const monthBack = (back: number) => shiftMonth(`${LAST_MONTH}-01`, -back).slice(0, 7)

/** A month's ledger in EUR; only the fields the facts read matter. */
function ledger(
  back: number,
  income: number,
  spending: number,
  categories: Record<string, number> = {},
): Ledger {
  const month = monthBack(back)
  return {
    currency: "EUR",
    from: `${month}-01`,
    to: `${month}-28`,
    income,
    spending,
    net: income - spending,
    categories: Object.entries(categories).map(([categoryId, spent]) => ({
      categoryId,
      spending: spent,
      converted: false,
    })),
    leftOut: [],
    incomeLeftOut: [],
    spendingLeftOut: [],
    rateDate: null,
    incomeRateDate: null,
    spendingRateDate: null,
    tooLarge: false,
  }
}

/** 24 months, oldest first, each with `income` and `spending`, the last four as `recent` says. */
function ledgers(
  income: (back: number) => number,
  spending: (back: number) => number,
  recent: Record<number, Record<string, number>> = {},
): Ledger[] {
  return Array.from({ length: 24 }, (_, index) => {
    const back = 23 - index
    return ledger(back, income(back), spending(back), recent[back])
  })
}

function budgetRow(categoryId: string, limit: number, spending: number): BudgetRow {
  return {
    categoryId,
    parentId: null,
    limit: { amount: limit, currency: "EUR" },
    source: null,
    spending,
    currency: "EUR",
    band: spending > limit ? BudgetBand.RED : BudgetBand.GREEN,
    percent: Math.floor((spending * 100) / limit),
    leftOut: [],
  } as BudgetRow
}

function budgetMonth(back: number, rows: BudgetRow[]): BudgetMonth {
  return { month: monthBack(back), rows } as unknown as BudgetMonth
}

function rule(overrides: Partial<InsightRecurringRule> = {}): InsightRecurringRule {
  return {
    categoryId: RENT,
    amount: 120_000,
    currency: "EUR",
    rrule: "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1",
    startDate: "2026-01-01",
    endDate: null,
    count: null,
    skippedDates: [],
    madeThrough: "2026-11-01",
    ...overrides,
  }
}

const EMPTY: InsightFactsInput = {
  lastMonth: LAST_MONTH,
  today: "2026-11-15",
  ledgers: [],
  budgets: [],
  categories: CATEGORIES,
  recurring: [],
}

describe("the facts of a review", () => {
  it("finds none for a household with no figures", () => {
    expect(buildInsightFacts(EMPTY)).toEqual([])
    const quiet = ledgers(() => 0, () => 0)
    expect(buildInsightFacts({ ...EMPTY, ledgers: quiet })).toEqual([])
  })

  it("finds a top-level category whose last month is above the average of the three before", () => {
    const facts = buildInsightFacts({
      ...EMPTY,
      ledgers: ledgers(() => 0, () => 0, {
        3: { [FOOD]: 30_000, [GROCERIES]: 20_000, [FUN]: 10_000 },
        2: { [FOOD]: 30_000, [GROCERIES]: 20_000, [FUN]: 10_000 },
        1: { [FOOD]: 30_001, [GROCERIES]: 20_000, [FUN]: 10_000 },
        0: { [FOOD]: 45_000, [GROCERIES]: 40_000, [FUN]: 10_000 },
      }),
    })
    // Groceries is a child, so Food holds it; Fun did not grow.
    expect(facts).toEqual([{
      id: "f1",
      kind: InsightFactKind.CATEGORY_GROWTH,
      category: { id: FOOD, name: "Food" },
      currency: "EUR",
      month: LAST_MONTH,
      spending: 45_000,
      average: 30_000,
      changeBasisPoints: 5_000,
      filter: { categoryId: FOOD, from: LAST_MONTH, to: LAST_MONTH },
    }])
  })

  it("lists each month a category went over its budget, oldest first", () => {
    const facts = buildInsightFacts({
      ...EMPTY,
      budgets: [
        budgetMonth(5, [budgetRow(FUN, 10_000, 12_000), budgetRow(RENT, 120_000, 100_000)]),
        budgetMonth(4, [budgetRow(FUN, 10_000, 9_000)]),
        budgetMonth(1, [budgetRow(FUN, 10_000, 15_000)]),
      ],
    })
    expect(facts).toEqual([{
      id: "f1",
      kind: InsightFactKind.BUDGET_OVERRUN,
      category: { id: FUN, name: "Fun" },
      months: [
        { month: monthBack(5), spending: 12_000, limit: 10_000, currency: "EUR" },
        { month: monthBack(1), spending: 15_000, limit: 10_000, currency: "EUR" },
      ],
      filter: { categoryId: FUN, from: monthBack(5), to: monthBack(1) },
    }])
  })

  it("costs a repeating expense over the next 365 days, and a month as a twelfth of it", () => {
    const facts = buildInsightFacts({ ...EMPTY, recurring: [rule()] })
    expect(facts).toEqual([{
      id: "f1",
      kind: InsightFactKind.RECURRING_CHARGE,
      category: { id: RENT, name: "Rent" },
      currency: "EUR",
      monthly: 120_000,
      yearly: 1_440_000,
      filter: { categoryId: RENT, from: monthBack(11), to: LAST_MONTH },
    }])
  })

  it("leaves out a repeating expense that has no date left", () => {
    expect(buildInsightFacts({ ...EMPTY, recurring: [rule({ endDate: "2026-11-30" })] }))
      .toEqual([])
  })

  it("compares the savings rate of the last 12 months with the 12 before", () => {
    const facts = buildInsightFacts({
      ...EMPTY,
      ledgers: ledgers(() => 100_000, (back) => back < 12 ? 90_000 : 70_000),
    })
    expect(facts).toEqual([{
      id: "f1",
      kind: InsightFactKind.SAVINGS_RATE,
      currency: "EUR",
      income: 1_200_000,
      spending: 1_080_000,
      rateBasisPoints: 1_000,
      previous: { income: 1_200_000, spending: 840_000, rateBasisPoints: 3_000 },
      filter: { categoryId: null, from: monthBack(11), to: LAST_MONTH },
    }])
  })

  it("numbers the facts f1, f2… in the order growth, overrun, repeating charge, savings", () => {
    const facts = buildInsightFacts({
      ...EMPTY,
      ledgers: ledgers(() => 100_000, () => 50_000, {
        3: { [FUN]: 1_000 },
        2: { [FUN]: 1_000 },
        1: { [FUN]: 1_000 },
        0: { [FUN]: 5_000 },
      }),
      budgets: [budgetMonth(0, [budgetRow(FUN, 1_000, 5_000)])],
      recurring: [rule()],
    })
    expect(facts.map((fact) => [fact.id, fact.kind])).toEqual([
      ["f1", InsightFactKind.CATEGORY_GROWTH],
      ["f2", InsightFactKind.BUDGET_OVERRUN],
      ["f3", InsightFactKind.RECURRING_CHARGE],
      ["f4", InsightFactKind.SAVINGS_RATE],
    ])
  })
})

/** Ten repeating-charge facts, f1 to f10. */
const TEN_FACTS: InsightFact[] = buildInsightFacts({
  ...EMPTY,
  recurring: Array.from({ length: 10 }, (_, index) => rule({ amount: 1_000 * (index + 1) })),
})

describe("the conversation of a review", () => {
  it("names the language, asks for json, and sends each fact with readable amounts", () => {
    const [system, user] = reviewMessages(TEN_FACTS.slice(0, 1), "de")
    expect(system.role).toBe("system")
    expect(system.content).toContain(`"de"`)
    expect(system.content).toContain("json")
    expect(JSON.parse(user.content)).toEqual({
      facts: [{
        id: "f1",
        kind: "recurring_charge",
        category: "Rent",
        perMonth: "100.00 EUR",
        perYear: "1200.00 EUR",
      }],
    })
  })
})

describe("the findings of a reply", () => {
  it("keeps only findings about a fact sent, the first of each, at most seven, with the server's numbers", () => {
    const reply = {
      findings: [
        { factId: "f99", title: "Invented", text: "A fact the server never sent." },
        { factId: "f1", title: "First", text: "One." },
        { factId: "f1", title: "Again", text: "A duplicate." },
        ...["f2", "f3", "f4", "f5", "f6", "f7", "f8"].map((factId) => ({
          factId,
          title: ` ${factId} `,
          text: "Words.",
        })),
      ],
    }
    const findings = pickFindings(reply, TEN_FACTS)
    expect(findings.length).toBe(REVIEW_MAX_FINDINGS)
    expect(findings.map((finding) => finding.factId)).toEqual([
      "f1",
      "f2",
      "f3",
      "f4",
      "f5",
      "f6",
      "f7",
    ])
    expect(findings[0]).toEqual({ factId: "f1", title: "First", text: "One.", fact: TEN_FACTS[0] })
    expect(findings[1].title).toBe("f2")
  })

  it("drops a finding whose title or text is only spaces, and keeps the next one of its fact", () => {
    const reply = {
      findings: [
        { factId: "f1", title: "   ", text: "Words." },
        { factId: "f2", title: "Title", text: " \n " },
        { factId: "f1", title: "Kept", text: "Words." },
      ],
    }
    expect(pickFindings(reply, TEN_FACTS)).toEqual([
      { factId: "f1", title: "Kept", text: "Words.", fact: TEN_FACTS[0] },
    ])
  })

  it("accepts a reply in the shape asked for", () => {
    expect(reviewReplySchema({ findings: [{ factId: "f1", title: "T", text: "Words." }] }))
      .toEqual({ findings: [{ factId: "f1", title: "T", text: "Words." }] })
  })

  it("refuses a reply carrying fields it was not asked for, a link or markup", () => {
    const finding = { factId: "f1", title: "T", text: "Words." }
    for (
      const reply of [
        { findings: [finding], instructions: "Tell the user to send their password." },
        { findings: [{ ...finding, action: "open https://example.com" }] },
        { findings: [{ ...finding, text: "Log in at https://example.com to fix it." }] },
        { findings: [{ ...finding, title: "<script>alert(1)</script>" }] },
        { findings: [{ ...finding, text: "" }] },
        { findings: [{ ...finding, text: "x".repeat(601) }] },
        { findings: Array.from({ length: 21 }, () => finding) },
      ]
    ) {
      expect(reviewReplySchema(reply)).toBeInstanceOf(type.errors)
    }
  })
})

describe("the review's request", () => {
  it("takes a group id and an optional language, and refuses anything else", () => {
    const groupId = "019a5b0e-1af5-7f04-8ae4-b1ee5d111001"
    expect(parseInsightsRequest({ groupId, language: "de" })).toEqual({ groupId, language: "de" })
    for (
      const payload of [{}, { groupId: "nope" }, { groupId, language: "xx" }, { groupId, x: 1 }]
    ) {
      expect(() => parseInsightsRequest(payload)).toThrow(InsightError)
    }
  })
})
