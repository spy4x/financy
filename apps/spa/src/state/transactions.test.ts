import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { ConnectionLostError, RealtimeRequestError } from "@spy4x/realtime"
import { CategoryKind } from "@domain/categories"
import { TransactionKind } from "@domain/transactions"
import {
  createTransactionsStore,
  prefillEntry,
  TRANSACTION_MESSAGES,
  type TransactionItem,
  type TransactionsDependencies,
} from "./transactions.ts"

const groupId = "g-1"
const ACCOUNTS = new Map([["a-usd", "USD"], ["a-eur", "EUR"]])
const CATEGORIES = new Map([
  ["c-food", CategoryKind.EXPENSE],
  ["c-salary", CategoryKind.INCOME],
])

function entry(id: string, overrides: Partial<TransactionItem> = {}): TransactionItem {
  return {
    id,
    groupId,
    accountId: "a-usd",
    categoryId: "c-food",
    kind: TransactionKind.EXPENSE,
    accountAmount: -1200,
    amount: -1200,
    currency: "USD",
    converted: false,
    memo: "",
    date: "2026-11-10",
    tagIds: [],
    version: 1,
    changeSequence: "1",
    createdByUserId: 1,
    updatedByUserId: 1,
    createdAt: "2026-11-10T08:00:00.000Z",
    updatedAt: "2026-11-10T08:00:00.000Z",
    deletedAt: null,
    ...overrides,
  }
}

function refused(code: string, details: Record<string, unknown> = {}) {
  return new RealtimeRequestError("conflict", "refused", { code, ...details })
}

/** A store over a server the test plays; `calls` records each write's input. */
function harness(overrides: Partial<TransactionsDependencies> = {}, list = [entry("t-1")]) {
  const calls: { name: string; input: object }[] = []
  let ids = 0
  const dependencies: TransactionsDependencies = {
    fetchList: () => Promise.resolve(list),
    fetchDeleted: () => Promise.resolve([]),
    create(input) {
      calls.push({ name: "create", input })
      return Promise.resolve({ transaction: entry(input.id, { memo: input.memo }) })
    },
    update(input) {
      calls.push({ name: "update", input })
      return Promise.resolve({ transaction: entry(input.id, { version: input.version + 1 }) })
    },
    delete(input) {
      calls.push({ name: "delete", input })
      return Promise.resolve()
    },
    restore: (input) => Promise.resolve({ transaction: entry(input.id, { version: 3 }) }),
    newId: () => `new-${++ids}`,
    ...overrides,
  }
  const store = createTransactionsStore(dependencies, {
    accountCurrency: (id) => ACCOUNTS.get(id),
    categoryKind: (id) => CATEGORIES.get(id),
  })
  return { store, calls }
}

const blank = {
  kind: TransactionKind.EXPENSE,
  amount: null,
  currency: "USD",
  accountAmount: null,
  accountId: "a-usd",
  categoryId: "c-food",
  date: "2026-11-12",
  memo: "",
  tagIds: [] as string[],
}

async function newEntry(overrides: Partial<TransactionsDependencies> = {}) {
  const harnessed = harness(overrides)
  await harnessed.store.open(groupId)
  harnessed.store.startCreate(blank)
  harnessed.store.change({ amount: 450 })
  return harnessed
}

const accounts = [
  { id: "a-eur", currency: "EUR", isDefault: false, archivedAt: null },
  { id: "a-usd", currency: "USD", isDefault: true, archivedAt: null },
]

describe("prefillEntry", () => {
  it("takes kind, account, currency, category and date from the person's last entry, not its memo or tags", () => {
    const value = prefillEntry({
      accounts,
      userId: 1,
      today: "2026-11-13",
      transactions: [
        entry("old", { createdAt: "2026-11-01T00:00:00.000Z", categoryId: "c-old" }),
        entry("last", {
          createdAt: "2026-11-11T00:00:00.000Z",
          accountId: "a-eur",
          currency: "JPY",
          categoryId: "c-salary",
          kind: TransactionKind.INCOME,
          date: "2026-11-09",
          memo: "kept out",
          tagIds: ["tag-trip"],
        }),
        entry("theirs", { createdAt: "2026-11-12T00:00:00.000Z", createdByUserId: 2 }),
      ],
    })

    expect(value).toEqual({
      kind: TransactionKind.INCOME,
      amount: null,
      currency: "JPY",
      accountAmount: null,
      accountId: "a-eur",
      categoryId: "c-salary",
      date: "2026-11-09",
      memo: "",
      tagIds: [],
    })
  })

  it("starts from the default account, its currency, today, Expense and no category without one", () => {
    const value = prefillEntry({ accounts, userId: 1, today: "2026-11-13", transactions: [] })

    expect(value).toEqual({
      kind: TransactionKind.EXPENSE,
      amount: null,
      currency: "USD",
      accountAmount: null,
      accountId: "a-usd",
      categoryId: null,
      date: "2026-11-13",
      memo: "",
      tagIds: [],
    })
  })

  it("starts from the default account when the last entry's account is archived", () => {
    const value = prefillEntry({
      accounts: [{ ...accounts[0], archivedAt: "2026-11-12T00:00:00.000Z" }, accounts[1]],
      userId: 1,
      today: "2026-11-13",
      transactions: [entry("last", { accountId: "a-eur", currency: "EUR" })],
    })

    expect([value.accountId, value.currency, value.categoryId]).toEqual(["a-usd", "USD", null])
  })
})

describe("text typed in the search palette", () => {
  const fields = (store: ReturnType<typeof harness>["store"]) => {
    const form = store.form.value
    return form && { memo: form.memo, amount: form.amount, currency: form.currency }
  }

  it("fills the next new entry's memo and amount, read in its prefilled currency", () => {
    const usd = harness().store
    const jpy = harness().store
    usd.fillTyped("coffee 4,50", groupId)
    jpy.fillTyped("coffee 4,50", groupId)

    usd.startCreate(blank)
    jpy.startCreate({ ...blank, currency: "JPY" })

    expect(fields(usd)).toEqual({ memo: "coffee", amount: 450, currency: "USD" })
    // The yen has no decimals, so `4,50` is no amount in it and stays in the memo.
    expect(fields(jpy)).toEqual({ memo: "coffee 4,50", amount: null, currency: "JPY" })
  })

  it("fills only the memo when the text has no amount", () => {
    const { store } = harness()
    store.fillTyped("coffee with Ann", groupId)

    store.startCreate({ ...blank, amount: null })

    expect(fields(store)).toEqual({ memo: "coffee with Ann", amount: null, currency: "USD" })
  })

  it("fills a new entry already open at once, keeping what else was typed there", async () => {
    const { store } = await newEntry()
    store.change({ categoryId: null })

    store.fillTyped("coffee 4.50", groupId)

    expect(fields(store)).toEqual({ memo: "coffee", amount: 450, currency: "USD" })
    expect(store.form.value?.categoryId).toBe(null)
  })

  it("reaches the new group's quick entry past a new entry left open in the group before", async () => {
    const { store } = await newEntry()

    store.fillTyped("coffee 4.50", "g-2")
    await store.open("g-2")
    store.startCreate(blank)

    expect(fields(store)).toEqual({ memo: "coffee", amount: 450, currency: "USD" })
  })

  it("does not leak into a later plain new entry", () => {
    const { store } = harness()
    store.fillTyped("coffee 4.50", groupId)
    store.startCreate(blank)
    store.closeForm()

    store.startCreate(blank)

    expect(fields(store)).toEqual({ memo: "", amount: null, currency: "USD" })
  })
})

describe("reading the list", () => {
  it("keeps the entries it has and says so when a later read fails", async () => {
    let fail = false
    const { store } = harness({
      fetchList: () => fail ? Promise.reject(new Error("down")) : Promise.resolve([entry("t-1")]),
    })
    await store.open(groupId)
    fail = true

    await store.refresh()

    expect(store.listError.value).toBe(TRANSACTION_MESSAGES.load)
    expect(store.transactions.value.map((row) => row.id)).toEqual(["t-1"])
  })
})

describe("the transaction editor", () => {
  it("clears an income category when the kind switches to Expense", async () => {
    const { store } = await newEntry()
    store.change({ kind: TransactionKind.INCOME, categoryId: "c-salary" })

    store.change({ kind: TransactionKind.EXPENSE })

    expect(store.form.value?.categoryId).toBe(null)
  })

  it("keeps an expense category when the kind switches to Income: the entry is a refund", async () => {
    const { store } = await newEntry()

    store.change({ kind: TransactionKind.INCOME })

    expect(store.form.value?.categoryId).toBe("c-food")
  })

  it("switches the currency to the new account's when the account changes", async () => {
    const { store } = await newEntry()

    store.change({ accountId: "a-eur" })

    expect(store.form.value?.currency).toBe("EUR")
  })

  it("keeps a currency the person picked apart from the old account's when the account changes", async () => {
    const { store } = await newEntry()
    store.change({ currency: "JPY" })

    store.change({ accountId: "a-eur" })

    expect(store.form.value?.currency).toBe("JPY")
  })

  it("drops a stated account amount when the account changes", async () => {
    const { store } = await newEntry()
    store.change({ currency: "JPY" })
    store.change({ accountAmount: 999 })

    store.change({ accountId: "a-eur" })

    expect(store.form.value?.accountAmount).toBe(null)
  })

  it("keeps the currency when the new account's currency is unknown", async () => {
    const { store } = await newEntry()

    store.change({ accountId: "a-unknown" })

    expect(store.form.value?.currency).toBe("USD")
  })

  it("sends no account amount in the account's own currency", async () => {
    const { store, calls } = await newEntry()
    store.change({ accountAmount: 999 })

    await store.save()

    expect(calls[0].input).not.toHaveProperty("accountAmount")
    expect(calls[0].input).toMatchObject({ amount: 450, currency: "USD", accountCurrency: "USD" })
  })

  it("sends a stated account amount for another currency, and none to let the server convert", async () => {
    const { store, calls } = await newEntry()
    store.change({ currency: "EUR" })
    await store.save()
    store.startCreate(blank)
    store.change({ amount: 450, currency: "EUR", accountAmount: 488 })

    await store.save()

    expect(calls.map((call) => (call.input as { accountAmount?: number }).accountAmount))
      .toEqual([undefined, 488])
  })

  it("asks for the account amount when the server has no rate for the date", async () => {
    const { store, calls } = await newEntry({
      create: () => Promise.reject(refused("NO_RATE")),
    })
    store.change({ currency: "EUR" })

    await store.save()
    expect(store.formErrors.value.noRate).toBe(true)
    expect(store.formErrors.value.accountAmount).not.toBe(null)

    expect(await store.save()).toBe(null)
    expect(calls).toEqual([])
    store.change({ date: "2026-11-11" })
    expect(store.formErrors.value.noRate).toBe(false)
  })

  it("refuses to send without an amount or a category, or with a memo too long", async () => {
    const { store, calls } = harness()
    await store.open(groupId)
    store.startCreate({ ...blank, categoryId: null, memo: "x".repeat(501) })

    expect(await store.save()).toBe(null)

    expect(store.formErrors.value).toMatchObject({
      amount: TRANSACTION_MESSAGES.amountRequired,
      category: TRANSACTION_MESSAGES.categoryRequired,
      memo: { key: `TransactionMessages.memoTooLong`, values: { max: 500, count: 501 } },
    })
    expect(calls).toEqual([])
  })

  it("asks for an account and a category, and sends nothing, when the entry's ones were deleted", async () => {
    const { store, calls } = harness()
    await store.open(groupId)
    store.startCreate({ ...blank, amount: 450, accountId: "a-gone", categoryId: "c-gone" })

    expect(await store.save()).toBe(null)

    expect(store.formErrors.value).toMatchObject({
      account: TRANSACTION_MESSAGES.accountRequired,
      category: TRANSACTION_MESSAGES.categoryRequired,
    })
    expect(calls).toEqual([])
  })

  it("refuses a memo with a hidden character", async () => {
    const { store } = await newEntry()
    store.change({ memo: "Coffee‮" })

    await store.save()

    expect(store.formErrors.value.memo).toBe(TRANSACTION_MESSAGES.memoUnsafe)
  })

  for (
    const [code, field, message] of [
      ["ACCOUNT_NOT_FOUND", "account", TRANSACTION_MESSAGES.accountGone],
      ["CATEGORY_NOT_FOUND", "category", TRANSACTION_MESSAGES.categoryGone],
      ["CATEGORY_KIND_MISMATCH", "category", TRANSACTION_MESSAGES.categoryKind],
      ["ROLE_INSUFFICIENT", "form", TRANSACTION_MESSAGES.role],
      ["ID_ALREADY_EXISTS", "form", TRANSACTION_MESSAGES.create],
    ] as const
  ) {
    it(`shows ${code} under the ${field} and keeps what was typed`, async () => {
      const { store } = await newEntry({ create: () => Promise.reject(refused(code)) })

      await store.save()

      expect(store.formErrors.value[field]).toBe(message)
      expect(store.form.value?.amount).toBe(450)
    })
  }

  it("sends a new id after the server says the draft's id is taken", async () => {
    let fail = true
    const ids: string[] = []
    const { store } = await newEntry({
      create(input) {
        ids.push(input.id)
        if (fail) return (fail = false, Promise.reject(refused("ID_ALREADY_EXISTS")))
        return Promise.resolve({ transaction: entry(input.id) })
      },
    })

    await store.save()
    await store.save()

    expect(ids).toEqual(["new-1", "new-2"])
  })

  it("shows the plan's refusal and keeps what was typed", async () => {
    const plan = {
      code: "PLAN_LIMIT_REACHED",
      entitlement: "maxTransactions",
      limit: 500,
      canUpgrade: true,
    }
    const { store } = await newEntry({
      create: () => Promise.reject(new RealtimeRequestError("forbidden", "No plan", plan)),
    })

    await store.save()

    expect(store.formErrors.value.plan).toEqual(plan)
    expect(store.form.value?.amount).toBe(450)
  })

  it("shows the entry as it is now after another member changed it", async () => {
    const { store } = harness(
      { update: () => Promise.reject(refused("VERSION_CONFLICT")) },
      [entry("t-1", { memo: "Theirs", version: 2 })],
    )
    await store.open(groupId)
    store.startEdit("t-1")
    store.change({ memo: "Mine" })

    await store.save()

    expect(store.form.value).toMatchObject({ memo: "Theirs", version: 2 })
    expect(store.formErrors.value.form).toBe(TRANSACTION_MESSAGES.conflict)
  })

  it("closes the editor of an entry another member deleted", async () => {
    let rows = [entry("t-1")]
    const { store } = harness({
      fetchList: () => Promise.resolve(rows),
      update: () => Promise.reject(refused("TRANSACTION_NOT_FOUND")),
    })
    await store.open(groupId)
    store.startEdit("t-1")
    store.change({ memo: "Mine" })
    rows = []

    await store.save()

    expect(store.form.value).toBe(null)
    expect(store.formErrors.value.form).toBe(TRANSACTION_MESSAGES.gone)
  })

  it("opens a converted entry with the account amount empty, so an unchanged save keeps it", async () => {
    const { store, calls } = harness({}, [
      entry("t-1", { currency: "EUR", amount: -450, accountAmount: -488, converted: true }),
    ])
    await store.open(groupId)
    store.startEdit("t-1")

    expect(store.form.value?.accountAmount).toBe(null)
    expect(store.unsaved.value).toBe(false)
    await store.save()
    expect(calls[0].input).not.toHaveProperty("accountAmount")
  })

  it("opens an entry with the person's own rate with that account amount", async () => {
    const { store } = harness({}, [
      entry("t-1", { currency: "EUR", amount: -450, accountAmount: -500, converted: false }),
    ])
    await store.open(groupId)

    store.startEdit("t-1")

    expect(store.form.value?.accountAmount).toBe(500)
  })

  it("opens an entry with its tags, counts a tag change as unsaved, and sends the whole set", async () => {
    const { store, calls } = harness({}, [entry("t-1", { tagIds: ["tag-trip"] })])
    await store.open(groupId)
    store.startEdit("t-1")

    expect(store.form.value?.tagIds).toEqual(["tag-trip"])
    expect(store.unsaved.value).toBe(false)
    store.change({ tagIds: ["tag-work", "tag-trip"] })
    expect(store.unsaved.value).toBe(true)
    store.change({ tagIds: ["tag-trip"] })
    expect(store.unsaved.value).toBe(false)
    store.change({ tagIds: ["tag-trip", "tag-work"] })
    await store.save()

    expect(calls[0].input).toMatchObject({ id: "t-1", tagIds: ["tag-trip", "tag-work"] })
  })
})

describe("deleting an entry", () => {
  it("takes it off the list and offers Undo, which brings it back", async () => {
    const { store } = harness()
    await store.open(groupId)

    expect(await store.remove("t-1")).toBe(true)
    expect(store.transactions.value).toEqual([])
    expect(store.undo.value?.id).toBe("t-1")

    expect(await store.undoDelete()).toBe(true)
    expect(store.transactions.value.map((row) => row.id)).toEqual(["t-1"])
    expect(store.undo.value).toBe(null)
  })

  it("keeps an entry another member changed, says so, and reads the list again", async () => {
    let reads = 0
    const { store } = harness({
      fetchList: () => (reads++, Promise.resolve([entry("t-1", { version: 2 })])),
      delete: () => Promise.reject(refused("VERSION_CONFLICT")),
    })
    await store.open(groupId)

    expect(await store.remove("t-1")).toBe(false)

    expect(store.listError.value).toBe(TRANSACTION_MESSAGES.conflict)
    expect(store.undo.value).toBe(null)
    expect(reads).toBe(2)
    expect(store.transactions.value.map((row) => row.version)).toEqual([2])
  })

  it("says an entry another member deleted first is gone, and drops it from the list", async () => {
    let rows = [entry("t-1")]
    const { store } = harness({
      fetchList: () => Promise.resolve(rows),
      delete: () => Promise.reject(refused("TRANSACTION_NOT_FOUND")),
    })
    await store.open(groupId)
    rows = []

    expect(await store.remove("t-1")).toBe(false)

    expect(store.listError.value).toBe(TRANSACTION_MESSAGES.gone)
    expect(store.transactions.value).toEqual([])
  })

  it("shows the plan's refusal of a restore instead of an error", async () => {
    const plan = {
      code: "PLAN_LIMIT_REACHED",
      entitlement: "maxTransactions",
      limit: 500,
      canUpgrade: true,
    }
    const { store } = harness({
      restore: () => Promise.reject(new RealtimeRequestError("forbidden", "No plan", plan)),
    })
    await store.open(groupId)

    expect(await store.restore("t-1")).toBe(null)

    expect(store.listPlan.value).toEqual(plan)
    expect(store.listError.value).toBe(null)
  })

  it("says a restore needs the server when it cannot be reached", async () => {
    const { store } = harness({
      restore: () => Promise.reject(new ConnectionLostError("offline")),
    })
    await store.open(groupId)

    expect(await store.restore("t-1")).toBe(null)

    expect(store.listError.value).toBe(TRANSACTION_MESSAGES.restoreOffline)
  })

  it("says an entry is no longer among the deleted ones when the server has purged it", async () => {
    const { store } = harness({
      restore: () => Promise.reject(refused("TRANSACTION_NOT_FOUND")),
    })
    await store.open(groupId)

    await store.restore("t-1")

    expect(store.listError.value).toBe(TRANSACTION_MESSAGES.restoreGone)
  })
})
