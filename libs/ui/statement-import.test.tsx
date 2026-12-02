/**
 * The bank statement kind's parts of the import pages, drawn in a browser DOM (happy-dom): the
 * form above the picker, which account and categories it offers and when it is ready, and the
 * controls "Check the rows" shows per row for the category and the proposed transfer.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { type ComponentChildren, render } from "preact"
import { act } from "preact/test-utils"
import { AccountKind } from "@domain/accounts"
import { CategoryKind } from "@domain/categories"
import { GroupRole } from "@domain/groups"
import type { ImportRowReview } from "@domain/imports"
import { TRANSACTION_RESTORE_DAYS } from "@domain/transactions"
import {
  type ImportChoiceProps,
  importKindView,
  type ImportOptions,
  withLinkedOptions,
} from "./import-kinds.ts"
import {
  type StatementAccount,
  type StatementImportData,
  statementImportView,
} from "./statement-import.tsx"
import type { TransactionCategory } from "./transaction-parts.tsx"

const window = new Window({ url: "http://app.localhost/" })
const own = { document: globalThis.document }

beforeAll(() => {
  Object.assign(globalThis, { document: window.document })
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

let root: HTMLElement | null = null

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ""
  root = null
})

async function mount(node: ComponentChildren): Promise<HTMLElement> {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ""
  root = document.createElement("div")
  document.body.append(root)
  await act(() => render(node, root!))
  return root
}

function find<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector(selector)
  if (!element) throw new Error(`nothing matches ${selector}`)
  return element as unknown as T
}

function options(selector: string): string[] {
  return [...find<HTMLSelectElement>(selector).querySelectorAll("option")].map((option) =>
    option.getAttribute("value")!
  )
}

function account(id: string, patch: Partial<StatementAccount> = {}): StatementAccount {
  return {
    id,
    name: id,
    currency: `EUR`,
    kind: AccountKind.BANK,
    archived: false,
    isDefault: false,
    ...patch,
  }
}

function category(
  id: string,
  kind: CategoryKind,
  patch: Partial<TransactionCategory> = {},
): TransactionCategory {
  return { id, name: id, parentId: null, kind, archived: false, ...patch }
}

const CATEGORIES = [
  category(`groceries`, CategoryKind.EXPENSE),
  category(`old-expense`, CategoryKind.EXPENSE, { archived: true }),
  category(`salary`, CategoryKind.INCOME),
]

function data(patch: Partial<StatementImportData> = {}): StatementImportData {
  return { accounts: [account(`main`), account(`card`)], categories: CATEGORIES, ...patch }
}

/** Draws the kind's form with `value`, recording every change the form makes. */
async function form(view = statementImportView(data()), value?: ImportOptions) {
  const changes: ImportOptions[] = []
  await mount(
    view.options!.render({
      value: value ?? view.options!.initial,
      onChange: (next) => changes.push(next),
      disabled: false,
    }),
  )
  return changes
}

function row(amount: string, suggestions: Record<string, string> = {}): ImportRowReview {
  return {
    row: 1,
    cells: [`2026-01-02`, amount, `EUR`, `Shop`, ``, ``, ``, ``],
    skip: null,
    suggestions,
    overridable: false,
  }
}

function choice(
  field: string,
  view: ReturnType<typeof statementImportView>,
  patch: Partial<ImportChoiceProps> & { row: ImportRowReview },
) {
  const changes: string[] = []
  const node = view.review!.choice!(field, {
    value: ``,
    suggestion: undefined,
    onChange: (value) => changes.push(value),
    disabled: false,
    id: `choice-${field}`,
    label: `${field}, line 1`,
    ...patch,
  })
  return { node, changes }
}

/** Sets the select's `value`, or ticks the checkbox (`on`) or clears it (`off`), then `change`. */
async function change(selector: string, value: string): Promise<void> {
  const element = find<HTMLInputElement>(selector)
  await act(() => {
    if (element.type === `checkbox`) element.checked = value === `on`
    else element.value = value
    element.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event)
  })
}

describe("the bank statement import kind", () => {
  it("is the kind the import pages draw for bank-statement, editors and up only", () => {
    const view = importKindView(`bank-statement`, { notes: false })!
    expect(view.limits.id).toBe(`bank-statement`)
    expect(view.restoreDays).toBe(TRANSACTION_RESTORE_DAYS)
    expect(view.canCreate(GroupRole.VIEWER)).toBe(false)
    expect(view.canCreate(GroupRole.EDITOR)).toBe(true)
  })

  it("shows the removed entries in the deleted transactions after an undo", () => {
    const view = importKindView(`bank-statement`, { notes: false })!
    expect(view.removed).toEqual({ href: `/transactions?deleted=1` })
  })

  it("starts on the account the link names, else the default one, else the only one", () => {
    const linked = withLinkedOptions(
      statementImportView(
        data({ accounts: [account(`main`, { isDefault: true }), account(`card`)] }),
      ),
      new URLSearchParams(`kind=bank-statement&accountId=card`),
    )
    expect(linked.options!.initial.accountId).toBe(`card`)
    const fallback = data({ accounts: [account(`main`), account(`card`, { isDefault: true })] })
    expect(statementImportView(fallback).options!.initial.accountId).toBe(`card`)
    expect(statementImportView(data({ accounts: [account(`main`)] })).options!.initial.accountId)
      .toBe(`main`)
    expect(statementImportView(data()).options!.initial.accountId).toBe(``)
  })

  it("never starts on a crypto or archived account by itself", () => {
    const accounts = [
      account(`coin`, { kind: AccountKind.CRYPTO, isDefault: true }),
      account(`closed`, { archived: true }),
      account(`main`),
    ]
    expect(statementImportView(data({ accounts })).options!.initial.accountId).toBe(`main`)
  })

  it("is ready only once the account and both categories are chosen", () => {
    const { ready } = statementImportView(data()).options!
    const full = { accountId: `main`, expenseCategoryId: `groceries`, incomeCategoryId: `salary` }
    expect(ready(full)).toBe(true)
    for (const key of Object.keys(full)) expect(ready({ ...full, [key]: `` }), key).toBe(false)
  })

  it("offers live accounts of a currency and live categories of each kind", async () => {
    const accounts = [
      account(`main`),
      account(`coin`, { kind: AccountKind.CRYPTO }),
      account(`closed`, { archived: true }),
    ]
    await form(statementImportView(data({ accounts })))
    expect(options(`[data-e2e=statement-account]`)).toEqual([``, `main`])
    expect(options(`[data-e2e=statement-expense-category]`)).toEqual([``, `groceries`])
    expect(options(`[data-e2e=statement-income-category]`)).toEqual([``, `salary`])
    expect(document.querySelector(`[data-e2e=statement-no-accounts]`)).toBeNull()
    expect(document.querySelector(`[data-e2e=statement-no-categories]`)).toBeNull()
  })

  it("passes each choice in the form on with the others kept", async () => {
    const changes = await form()
    await change(`[data-e2e=statement-expense-category]`, `groceries`)
    expect(changes).toEqual([{
      accountId: ``,
      expenseCategoryId: `groceries`,
      incomeCategoryId: ``,
    }])
  })

  it("tells a household with no account a statement can go into to add one", async () => {
    await form(
      statementImportView(data({ accounts: [account(`coin`, { kind: AccountKind.CRYPTO })] })),
    )
    expect(find(`[data-e2e=statement-no-accounts] a`).getAttribute(`href`)).toBe(`/accounts/new`)
  })

  it("tells a household with no income category to add one", async () => {
    await form(
      statementImportView(data({ categories: [category(`groceries`, CategoryKind.EXPENSE)] })),
    )
    expect(find(`[data-e2e=statement-no-categories]`).textContent).toContain(`income category`)
  })
})

describe("the bank statement rows to check", () => {
  const saved = { expenseCategoryId: `groceries`, incomeCategoryId: `salary` }

  it("offers money out its expense categories, led by the upload's default", async () => {
    const { node } = choice(`category`, statementImportView(data({ saved })), {
      row: row(`-12.50`),
    })
    await mount(node)
    expect(find(`[data-e2e=statement-row-category] option`).textContent).toBe(`groceries (default)`)
    expect(options(`[data-e2e=statement-row-category]`)).toEqual([``, `groceries`])
  })

  it("offers money in its income categories and expense categories as a refund", async () => {
    const { node, changes } = choice(`category`, statementImportView(data({ saved })), {
      row: row(`25.00`),
    })
    await mount(node)
    expect(find(`[data-e2e=statement-row-category] option`).textContent).toBe(`salary (default)`)
    expect(options(`[data-e2e=statement-row-category]`)).toEqual([``, `salary`, `groceries`])
    expect(find(`[data-e2e=statement-row-category] optgroup`).getAttribute(`label`)).toBe(
      `Refund to an expense category`,
    )
    await change(`[data-e2e=statement-row-category]`, `groceries`)
    expect(changes).toEqual([`groceries`])
  })

  it("draws no transfer control for a row the review proposed no transfer for", () => {
    expect(choice(`transfer`, statementImportView(data()), { row: row(`-5`) }).node).toBeNull()
  })

  it("accepts a proposed transfer when ticked and saves the row as an entry when cleared", async () => {
    const view = statementImportView(
      data({ entryAccount: (id) => (id === `entry-1` ? `Savings` : null) }),
    )
    const proposed = { row: row(`-100`, { transfer: `entry-1` }), suggestion: `entry-1` }
    const accepted = choice(`transfer`, view, { ...proposed, value: `entry-1` })
    await mount(accepted.node)
    const box = find<HTMLInputElement>(
      `[data-e2e=statement-row-transfer] input, input[data-e2e=statement-row-transfer]`,
    )
    expect(box.checked).toBe(true)
    expect(box.getAttribute(`aria-label`)).toBe(`transfer, line 1: Transfer with Savings`)
    await change(`input[type=checkbox]`, `off`)
    expect(accepted.changes).toEqual([``])

    const rejected = choice(`transfer`, view, proposed)
    await mount(rejected.node)
    await change(`input[type=checkbox]`, `on`)
    expect(rejected.changes).toEqual([`entry-1`])
  })
})
