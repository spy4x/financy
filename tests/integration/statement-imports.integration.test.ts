/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import type { OutboxEvent } from "@spy4x/server/outbox"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { AccountKind } from "@domain/accounts"
import { type CategoryIcon, CategoryKind } from "@domain/categories"
import type { GroupRole } from "@domain/groups"
import type { Actor } from "@domain/identity"
import {
  ImportCheckQuery,
  ImportCommitCommand,
  ImportCreateCommand,
  ImportError,
  ImportGetQuery,
  ImportStatus,
  type ImportSummary,
  ImportUndoCommand,
  importUpload,
} from "@domain/imports"
import { TransactionKind } from "@domain/transactions"
import { PostgresAccountRepository } from "@server/accounts/postgres-account-repository.ts"
import { PostgresCategoryRepository } from "@server/categories/postgres-category-repository.ts"
import { PostgresGroupDataMover } from "@server/groups/postgres-group-data-mover.ts"
import { PostgresGroupPorter } from "@server/groups/postgres-group-porter.ts"
import { listAdminImports } from "@server/imports/admin-imports.ts"
import {
  deleteStaleImports,
  IMPORT_STALE_MS,
  importCommitJob,
  type ImportJobSetup,
  importReadJob,
} from "@server/imports/import-jobs.ts"
import { PostgresImportRepository } from "@server/imports/postgres-import-repository.ts"
import {
  SKIP_SAVED_BEFORE,
  SKIP_TRANSFER,
  statementImportKind,
} from "@server/transactions/statement-import.ts"
import { PostgresTransactionRepository } from "@server/transactions/postgres-transaction-repository.ts"
import { PostgresTransferRepository } from "@server/transfers/postgres-transfer-repository.ts"
import {
  createImportCheckHandler,
  createImportCommitHandler,
  createImportCreateHandler,
  createImportGetHandler,
  createImportUndoHandler,
  type ImportHandlerDependencies,
} from "../../apps/api/features/imports/handlers.ts"
import { Hono } from "hono"
import type { APIContext } from "../../apps/api/_types.ts"
import { apiError } from "../../apps/api/_testing/api-error.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import { createImportsRoute } from "../../apps/api/routes/imports.ts"
import { MOVABLE_AGGREGATES, PORTABLE_AGGREGATES } from "../../apps/api/services/db-base.ts"
import { holdMemberChange, stillWaiting, team, withSchema } from "./group-team.ts"

/**
 * The bank statement import against a real Postgres built from schema.sql: a preview that writes
 * nothing, a save of exactly the previewed rows, a second import of the same file that adds
 * nothing, rows that match a transfer, an undo of one batch only, the plan's read-only state, the
 * options a household may name, payee memory, and an admin list that holds no row content. Every statement is
 * synthetic (`tests/integration/statements/`). Needs "DB_HOST", "DB_USER", "DB_PASS" and "DB_NAME"
 * (recipe in docs/handoff.md); it fails when they are missing.
 */

const KINDS = [statementImportKind]
const NO_BILLING: ImportJobSetup = { kinds: KINDS, billingEnabled: false, graceDays: 0 }
const MAPPING = { date: 0, amount: 1, currency: 2, payee: 3, memo: 4, reference: 5 }
const FIXTURES = new URL(`./statements/`, import.meta.url)

const actor = (userId: number) => ({ userId }) as Actor
const job = (id: string) => ({ id: uuidV7(), aggregateId: id }) as OutboxEvent

async function fixture(name: string): Promise<Uint8Array<ArrayBuffer>> {
  return await Deno.readFile(new URL(name, FIXTURES))
}

function handlers(sql: postgres.Sql) {
  const dependencies: ImportHandlerDependencies = {
    roleOf: async (groupId, userId) =>
      (await sql<{ role: GroupRole }[]>`
        SELECT role FROM group_members WHERE group_id = ${groupId} AND user_id = ${userId}
      `)[0]?.role ?? null,
    imports: new PostgresImportRepository(sql, KINDS),
    kinds: KINDS,
  }
  return {
    create: createImportCreateHandler(dependencies),
    get: createImportGetHandler(dependencies),
    check: createImportCheckHandler(dependencies),
    commit: createImportCommitHandler(dependencies),
    undo: createImportUndoHandler(dependencies),
  }
}

/** The code of the `ImportError` that `run` rejects with, or `null` when it resolves. */
async function codeOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run()
    return null
  } catch (error) {
    if (error instanceof ImportError) return error.code
    throw error
  }
}

/** A household with a euro bank account, savings, and a category of each kind, made by its owner. */
async function household(sql: postgres.Sql) {
  const members = await team(sql)
  const accounts = new PostgresAccountRepository(sql)
  const categories = new PostgresCategoryRepository(sql)
  const account = async (name: string, currency = `EUR`) =>
    (await accounts.create({
      groupId: members.groupId,
      id: uuidV7(),
      name,
      kind: AccountKind.BANK,
      currency,
      startingBalance: 0,
      allowance: null,
    }, members.owner)).account.id
  const category = async (name: string, kind: CategoryKind) =>
    (await categories.create({
      groupId: members.groupId,
      id: uuidV7(),
      name,
      kind,
      icon: `utensils` as CategoryIcon,
      color: `#c2410c`,
      parentId: null,
      allowance: null,
    }, members.owner)).category.id
  const bank = await account(`Bank`)
  const savings = await account(`Savings`)
  const groceries = await category(`Groceries`, CategoryKind.EXPENSE)
  const shopping = await category(`Shopping`, CategoryKind.EXPENSE)
  const salary = await category(`Salary`, CategoryKind.INCOME)
  const options = { accountId: bank, expenseCategoryId: groceries, incomeCategoryId: salary }
  /** Each account's balance, by name. */
  const balances = async () =>
    Object.fromEntries(
      (await accounts.list(members.groupId, false)).map((row) => [row.name, row.balance]),
    )
  return { ...members, account, bank, savings, groceries, shopping, salary, options, balances }
}

type Household = Awaited<ReturnType<typeof household>>

/** Uploads `file` to the household's bank account as its editor and runs the read job. */
async function uploaded(
  sql: postgres.Sql,
  h: Household,
  file: Uint8Array,
  options: Record<string, string> = h.options,
): Promise<ImportSummary> {
  const api = handlers(sql)
  const created = await api.create(
    new ImportCreateCommand({
      actor: actor(h.editor),
      groupId: h.groupId,
      kind: `bank-statement`,
      // The format is read from the bytes, never the name: any accepted extension does.
      fileName: `statement.txt`,
      file: await importUpload(file),
      options,
    }),
  )
  await importReadJob(sql, KINDS)(job(created.id))
  return await get(sql, h, created.id)
}

async function get(sql: postgres.Sql, h: Household, importId: string) {
  return await handlers(sql).get(
    new ImportGetQuery({ actor: actor(h.editor), groupId: h.groupId, importId }),
  )
}

async function preview(sql: postgres.Sql, h: Household, importId: string) {
  return await handlers(sql).check(
    new ImportCheckQuery({
      actor: actor(h.editor),
      groupId: h.groupId,
      importId,
      mapping: MAPPING,
    }),
  )
}

/**
 * Confirms the import as its editor, with the rows to `keep` despite an overridable skip, and runs
 * the save job: the import, after it.
 */
async function confirm(
  sql: postgres.Sql,
  h: Household,
  importId: string,
  choices?: Record<string, Record<string, string>>,
  setup: ImportJobSetup = NO_BILLING,
  keep?: number[],
) {
  await handlers(sql).commit(
    new ImportCommitCommand({
      actor: actor(h.editor),
      groupId: h.groupId,
      importId,
      mapping: MAPPING,
      choices,
      keep,
    }),
  )
  await importCommitJob(sql, setup)(job(importId))
  return await get(sql, h, importId)
}

/** Uploads, previews and confirms `file`: the import, after it. */
async function imported(sql: postgres.Sql, h: Household, file: Uint8Array) {
  const read = await uploaded(sql, h, file)
  return await confirm(sql, h, read.id)
}

interface Entry {
  date: string
  amount: number
  kind: TransactionKind
  memo: string
  categoryId: string
  bankReference: string | null
}

/** The household's live entries, oldest first. */
async function entries(sql: postgres.Sql, groupId: string): Promise<Entry[]> {
  return await sql<Entry[]>`
    SELECT to_char(date, 'YYYY-MM-DD') AS date, amount::int AS amount, kind, memo,
      category_id::text AS "categoryId", bank_reference AS "bankReference"
    FROM transactions WHERE group_id = ${groupId} AND deleted_at IS NULL
    ORDER BY date, amount, memo
  `
}

Deno.test("statement imports: upload, preview and an unsaved import add no entry; Confirm adds exactly the previewed rows", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const file = await fixture(`signed.csv`)

    const left = await uploaded(sql, h, file)
    expect(left.status).toBe(ImportStatus.READY)
    await preview(sql, h, left.id)
    expect(await entries(sql, h.groupId)).toEqual([])
    // An import nobody confirms is cancelled by the cleanup a day later.
    const old = new Date(Date.now() - IMPORT_STALE_MS - 60_000)
    await sql`UPDATE imports SET created_at = ${old} WHERE id = ${left.id}`
    expect(await deleteStaleImports(sql)).toBe(1)
    expect(await entries(sql, h.groupId)).toEqual([])

    const read = await uploaded(sql, h, file)
    const checked = await preview(sql, h, read.id)
    expect(checked).toMatchObject({ rowCount: 3, valid: 3, withErrors: 0 })
    const previewed = checked.reviews!.filter((review) => review.skip === null)
    const done = await confirm(sql, h, read.id)

    expect(done).toMatchObject({ status: ImportStatus.COMMITTED, savedCount: previewed.length })
    expect(await entries(sql, h.groupId)).toEqual([
      {
        date: `2026-01-03`,
        amount: -8437,
        kind: TransactionKind.EXPENSE,
        memo: `Example Grocer`,
        categoryId: h.groceries,
        bankReference: null,
      },
      {
        date: `2026-01-03`,
        amount: -8437,
        kind: TransactionKind.EXPENSE,
        memo: `Example Grocer`,
        categoryId: h.groceries,
        bankReference: null,
      },
      {
        date: `2026-01-02`,
        amount: 250000,
        kind: TransactionKind.INCOME,
        memo: `Example Employer salary`,
        categoryId: h.salary,
        bankReference: null,
      },
    ].sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount))
    expect(previewed.map((review) => review.cells[1]).sort()).toEqual(
      [`-84.37`, `-84.37`, `2500.00`],
    )
  })
})

for (
  const [name, saved] of [
    [`signed.csv`, 3],
    [`statement.ofx`, 2],
    [`statement.qif`, 2],
    [`camt053.xml`, 2],
    [`statement.mt940.sta`, 2],
  ] as const
) {
  Deno.test(`statement imports: ${name} imports end to end, and a second import of it adds nothing`, async () => {
    await withSchema(async (sql) => {
      const h = await household(sql)
      const file = await fixture(name)

      const first = await imported(sql, h, file)
      expect(first).toMatchObject({ status: ImportStatus.COMMITTED, savedCount: saved })
      const after = await entries(sql, h.groupId)
      expect(after).toHaveLength(saved)

      const again = await uploaded(sql, h, file)
      const reviews = (await preview(sql, h, again.id)).reviews!
      expect(reviews.map((review) => review.skip)).toEqual(Array(saved).fill(SKIP_SAVED_BEFORE))
      const second = await confirm(sql, h, again.id)
      expect(second).toMatchObject({
        status: ImportStatus.COMMITTED,
        savedCount: 0,
        skippedCount: saved,
      })
      expect(await entries(sql, h.groupId)).toEqual(after)
    })
  })
}

Deno.test("statement imports: a bank's reference finds the saved entry even after its memo was edited", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const file = await fixture(`statement.ofx`)
    await imported(sql, h, file)
    await sql`UPDATE transactions SET memo = 'Edited by hand' WHERE group_id = ${h.groupId}`

    const again = await uploaded(sql, h, file)
    const reviews = (await preview(sql, h, again.id)).reviews!
    expect(reviews.map((review) => review.skip)).toEqual([SKIP_SAVED_BEFORE, SKIP_SAVED_BEFORE])
  })
})

Deno.test("statement imports: a row with a reference matches an entry without one by date, amount and memo, never one with another reference", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const file = await fixture(`statement.ofx`)
    await imported(sql, h, file)
    // The first entry lost its reference, as one brought back from an export does; the second
    // carries another bank's reference, so it is another payment that looks the same.
    await sql`
      UPDATE transactions SET bank_reference = NULL
      WHERE group_id = ${h.groupId} AND bank_reference = 'OFX-0001'
    `
    await sql`
      UPDATE transactions SET bank_reference = 'OTHER-0002'
      WHERE group_id = ${h.groupId} AND bank_reference = 'OFX-0002'
    `

    const again = await uploaded(sql, h, file)
    const reviews = (await preview(sql, h, again.id)).reviews!
    expect(reviews.map((review) => review.skip)).toEqual([SKIP_SAVED_BEFORE, null])
  })
})

Deno.test("statement imports: a file with one of two equal rows saved before saves only the other", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    await imported(sql, h, await fixture(`signed.csv`))
    const [one] = await sql<{ id: string }[]>`
      SELECT id FROM transactions WHERE group_id = ${h.groupId} AND amount = -8437 LIMIT 1
    `
    await sql`UPDATE transactions SET deleted_at = now() WHERE id = ${one.id}`

    const again = await uploaded(sql, h, await fixture(`signed.csv`))
    const done = await confirm(sql, h, again.id)
    expect(done).toMatchObject({ savedCount: 1, skippedCount: 2 })
    expect((await entries(sql, h.groupId)).filter((row) => row.amount === -8437)).toHaveLength(2)
  })
})

Deno.test("statement imports: an equal entry in another account of the household is not saved before", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const file = await fixture(`statement.ofx`)
    const intoSavings = await uploaded(sql, h, file, { ...h.options, accountId: h.savings })
    await confirm(sql, h, intoSavings.id)

    const read = await uploaded(sql, h, file)
    expect((await preview(sql, h, read.id)).reviews!.map((review) => review.skip)).toEqual(
      [null, null],
    )
  })
})

Deno.test("statement imports: an entry found by its reference does not also skip an equal row without one", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    await imported(sql, h, statement([[`2026-03-01`, `Coffee Bar`, -300, `REF-1`]]))

    const read = await uploaded(
      sql,
      h,
      statement([
        [`2026-03-01`, `Coffee Bar`, -300, `REF-1`],
        [`2026-03-01`, `Coffee Bar`, -300],
      ]),
    )
    expect((await preview(sql, h, read.id)).reviews!.map((review) => review.skip)).toEqual(
      [SKIP_SAVED_BEFORE, null],
    )
  })
})

Deno.test("statement imports: of two equal rows near one transfer side, only one is skipped", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    await new PostgresTransferRepository(sql).create(
      {
        groupId: h.groupId,
        id: uuidV7(),
        fromAccountId: h.savings,
        toAccountId: h.bank,
        sentAmount: 25_000,
        memo: ``,
        date: `2026-03-02`,
        allowance: null,
      } as Parameters<PostgresTransferRepository[`create`]>[0],
      h.owner,
    )

    const read = await uploaded(
      sql,
      h,
      statement([[`2026-03-01`, `From savings`, 25_000], [`2026-03-01`, `From savings`, 25_000]]),
    )
    expect((await preview(sql, h, read.id)).reviews!.map((review) => review.skip)).toEqual(
      [SKIP_TRANSFER, null],
    )
  })
})

Deno.test("statement imports: a row matching a side of a transfer within three days is skipped", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const transfer = (date: string) =>
      new PostgresTransferRepository(sql).create(
        {
          groupId: h.groupId,
          id: uuidV7(),
          fromAccountId: h.savings,
          toAccountId: h.bank,
          sentAmount: 250000,
          memo: ``,
          date,
          allowance: null,
        } as Parameters<PostgresTransferRepository[`create`]>[0],
        h.owner,
      )
    // The salary row is 2 January: 5 January is three days off, 6 January four.
    await transfer(`2026-01-06`)
    const far = await uploaded(sql, h, await fixture(`signed.csv`))
    expect((await preview(sql, h, far.id)).reviews!.map((review) => review.skip)).toEqual(
      [null, null, null],
    )

    await transfer(`2026-01-05`)
    const near = await uploaded(sql, h, await fixture(`signed.csv`))
    expect((await preview(sql, h, near.id)).reviews!.map((review) => review.skip)).toEqual(
      [SKIP_TRANSFER, null, null],
    )
    expect(await confirm(sql, h, near.id)).toMatchObject({ savedCount: 2, skippedCount: 1 })
  })
})

Deno.test("statement imports: undo of batch A after a manual entry and batch B removes only A's rows, and the balances return", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const before = await h.balances()
    const a = await imported(sql, h, await fixture(`statement.ofx`))
    await new PostgresTransactionRepository(sql).create(
      {
        groupId: h.groupId,
        id: uuidV7(),
        accountId: h.bank,
        categoryId: h.groceries,
        kind: TransactionKind.EXPENSE,
        amount: 1000,
        currency: `EUR`,
        memo: `Typed by hand`,
        date: `2026-01-07`,
        allowance: null,
      } as Parameters<PostgresTransactionRepository[`create`]>[0],
      h.owner,
    )
    await imported(sql, h, await fixture(`statement.qif`))
    const withB = await entries(sql, h.groupId)
    expect(withB).toHaveLength(5)

    const undone = await handlers(sql).undo(
      new ImportUndoCommand({ actor: actor(h.editor), groupId: h.groupId, importId: a.id }),
    )
    expect(undone.status).toBe(ImportStatus.UNDONE)
    expect((await entries(sql, h.groupId)).map((row) => row.memo).sort()).toEqual(
      [`Example Employer · January salary`, `Example Pharmacy`, `Typed by hand`],
    )
    const [{ count: tombstones }] = await sql<{ count: number }[]>`
      SELECT count(*)::int FROM group_change_tombstones WHERE group_id = ${h.groupId}
    `
    expect(tombstones).toBe(2)
    // Without A: the 10.00 typed by hand and B's 1250.00 in and 75.25 out, from a zero start.
    expect(before).toEqual({ Bank: 0, Savings: 0 })
    expect(await h.balances()).toEqual({ Bank: -10_00 + 1250_00 - 75_25, Savings: 0 })
  })
})

Deno.test("statement imports: a household whose plan lapsed saves no row and the import fails in words", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const read = await uploaded(sql, h, await fixture(`statement.ofx`))
    const done = await confirm(sql, h, read.id, undefined, {
      kinds: KINDS,
      billingEnabled: true,
      graceDays: 0,
    })
    expect(done.status).toBe(ImportStatus.FAILED)
    expect(await entries(sql, h.groupId)).toEqual([])
  })
})

Deno.test("statement imports: a row's category choice is saved, and a choice of the wrong kind fails the save", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const read = await uploaded(sql, h, await fixture(`statement.ofx`))
    const done = await confirm(sql, h, read.id, { "2": { category: h.shopping } })
    expect(done.savedCount).toBe(2)
    expect((await entries(sql, h.groupId)).map((row) => row.categoryId).sort()).toEqual(
      [h.salary, h.shopping].sort(),
    )

    const other = await household(sql)
    const wrong = await uploaded(sql, other, await fixture(`statement.ofx`))
    const failed = await confirm(sql, other, wrong.id, { "2": { category: other.salary } })
    expect(failed.status).toBe(ImportStatus.FAILED)
    expect(await entries(sql, other.groupId)).toEqual([])
  })
})

Deno.test("statement imports: an account or category of another household is not found, and a wrong category kind is refused", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await household(sql)
    const file = await fixture(`statement.ofx`)
    const upload = (options: Record<string, string>) => () => uploaded(sql, h, file, options)

    expect(await codeOf(upload({ ...h.options, accountId: other.bank }))).toBe(`ITEM_NOT_FOUND`)
    expect(await codeOf(upload({ ...h.options, expenseCategoryId: other.groceries }))).toBe(
      `ITEM_NOT_FOUND`,
    )
    expect(await codeOf(upload({ ...h.options, incomeCategoryId: other.salary }))).toBe(
      `ITEM_NOT_FOUND`,
    )
    expect(await codeOf(upload({ ...h.options, expenseCategoryId: h.salary }))).toBe(
      `INVALID_REQUEST`,
    )
    expect(await codeOf(upload({ ...h.options, incomeCategoryId: h.groceries }))).toBe(
      `INVALID_REQUEST`,
    )
    expect(await codeOf(upload({ accountId: h.bank }))).toBe(`INVALID_REQUEST`)
    const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int FROM imports`
    expect(count).toBe(0)
  })
})

Deno.test("statement imports: a statement in another currency than the account's saves nothing", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const dollars = await h.account(`Dollars`, `USD`)
    const read = await uploaded(sql, h, await fixture(`camt053.xml`), {
      ...h.options,
      accountId: dollars,
    })
    const checked = await preview(sql, h, read.id)
    expect(checked).toMatchObject({ valid: 0, withErrors: 2 })
    expect(checked.rows[0].errors).toEqual([`The statement is in EUR, but the account is in USD.`])
  })
})

Deno.test("statement imports: the admin list shows the kind and the counts, and no payee or memo", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    await imported(sql, h, await fixture(`camt053.xml`))
    const broken = new TextEncoder().encode(
      `Date,Description,Amount,Currency,Balance\n2026-01-02,Example Secret Payee,10.00,EUR,99.00\n` +
        `2026-01-03,Example Secret Shop,-1.00,EUR,1.00\n`,
    )
    const failed = await uploaded(sql, h, broken)
    expect(failed.status).toBe(ImportStatus.FAILED)

    const page = await listAdminImports(sql, { status: `all`, page: 1 })
    expect(page.imports.map((row) => row.kind)).toEqual([`bank-statement`, `bank-statement`])
    const text = JSON.stringify(page)
    for (const content of [`Example`, `Secret`, `Invoice`, `Licence`, `BANK-REF`]) {
      expect(text).not.toContain(content)
    }
  })
})

// #region Payee memory

/**
 * A QIF statement, one row per `[date, payee, amount in cents, bank reference?]`, the reference in
 * QIF's number field. QIF names the payee in a field of
 * its own; the built-in CSV layout of `signed.csv` has only a description, which is the memo.
 */
function statement(
  rows: readonly (readonly [string, string, number, string?])[],
): Uint8Array<ArrayBuffer> {
  const entries = rows.map(([date, payee, cents, reference]) => {
    const [year, month, day] = date.split(`-`)
    const number = reference === undefined ? `` : `N${reference}\n`
    return `D${month}/${day}'${year.slice(2)}\nT${
      (cents / 100).toFixed(2)
    }\n${number}P${payee}\n^\n`
  })
  return new TextEncoder().encode(`!Type:Bank\n${entries.join(``)}`)
}

/** The household's payee memory: each key and its category, by key. */
async function memory(sql: postgres.Sql, groupId: string) {
  return await sql<{ payeeKey: string; categoryId: string }[]>`
    SELECT payee_key, category_id::text AS category_id
    FROM payee_memory WHERE group_id = ${groupId} ORDER BY payee_key
  `
}

/** The category suggestion of each row of the preview of `file`, uploaded for `h`. */
async function suggested(sql: postgres.Sql, h: Household, file: Uint8Array) {
  const read = await uploaded(sql, h, file)
  const reviews = (await preview(sql, h, read.id)).reviews!
  return { id: read.id, categories: reviews.map((review) => review.suggestions.category ?? null) }
}

const FIRST = statement([
  [`2026-02-01`, `CARD 4111********1111 COFFEE BAR REF 99812345`, -450],
  [`2026-02-02`, `Example Employer`, 250_000],
  [`2026-02-03`, `99812345`, -100],
])

Deno.test("payee memory: a preview and a cancelled import remember nothing; a saved choice is suggested for the payee next time", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    // Cancelled: previewed, never confirmed, and removed by the cleanup.
    const left = await uploaded(sql, h, FIRST)
    await preview(sql, h, left.id)
    expect(await memory(sql, h.groupId)).toEqual([])
    const old = new Date(Date.now() - IMPORT_STALE_MS - 60_000)
    await sql`UPDATE imports SET created_at = ${old} WHERE id = ${left.id}`
    await deleteStaleImports(sql)
    expect(await memory(sql, h.groupId)).toEqual([])

    const read = await uploaded(sql, h, FIRST)
    // A choice on each row; the third payee is only a reference, so it leaves no key.
    await confirm(sql, h, read.id, {
      "1": { category: h.shopping },
      "2": { category: h.salary },
      "3": { category: h.shopping },
    })
    expect(await memory(sql, h.groupId)).toEqual([
      { payeeKey: `coffee bar`, categoryId: h.shopping },
      { payeeKey: `example employer`, categoryId: h.salary },
    ])

    const next = await suggested(
      sql,
      h,
      statement([
        [`2026-03-01`, `card 4111********2222 Coffee Bar ref 11223344`, -300],
        [`2026-03-02`, `Example Employer`, -2_000],
        [`2026-03-03`, `Unknown Shop`, -700],
        [`2026-03-04`, `99812345`, -100],
      ]),
    )
    // The employer's row is an expense now, and Salary is an income category: no suggestion.
    expect(next.categories).toEqual([h.shopping, null, null, null])
    await confirm(sql, h, next.id)
    const coffee = (await entries(sql, h.groupId)).find((row) => row.date === `2026-03-01`)
    expect(coffee?.categoryId).toBe(h.shopping)
  })
})

Deno.test("payee memory: a save without a category choice remembers nothing, and a later choice replaces an earlier one", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    await imported(sql, h, FIRST)
    expect(await memory(sql, h.groupId)).toEqual([])

    const read = await uploaded(sql, h, statement([[`2026-03-01`, `Coffee Bar`, -300]]))
    await confirm(sql, h, read.id, { "1": { category: h.shopping } })
    const later = await uploaded(sql, h, statement([[`2026-04-01`, `Coffee Bar`, -300]]))
    await confirm(sql, h, later.id, { "1": { category: h.groceries } })
    expect(await memory(sql, h.groupId)).toEqual([
      { payeeKey: `coffee bar`, categoryId: h.groceries },
    ])
  })
})

Deno.test("payee memory: a row skipped as saved before gets no suggestion", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const read = await uploaded(sql, h, FIRST)
    await confirm(sql, h, read.id, { "1": { category: h.shopping } })

    const again = await suggested(sql, h, FIRST)
    expect(again.categories).toEqual([null, null, null])
  })
})

Deno.test("payee memory: an archived category is not suggested", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const read = await uploaded(sql, h, FIRST)
    await confirm(sql, h, read.id, { "1": { category: h.shopping } })
    await sql`UPDATE categories SET archived_at = CURRENT_TIMESTAMP WHERE id = ${h.shopping}`

    const next = await suggested(sql, h, statement([[`2026-03-01`, `Coffee Bar`, -300]]))
    expect(next.categories).toEqual([null])
  })
})

Deno.test("payee memory: a choice of an archived category is saved on the entry and leaves the payee's live choice remembered", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const read = await uploaded(sql, h, statement([[`2026-03-01`, `Coffee Bar`, -300]]))
    await confirm(sql, h, read.id, { "1": { category: h.groceries } })
    await sql`UPDATE categories SET archived_at = CURRENT_TIMESTAMP WHERE id = ${h.shopping}`

    const later = await uploaded(sql, h, statement([[`2026-04-01`, `Coffee Bar`, -300]]))
    await confirm(sql, h, later.id, { "1": { category: h.shopping } })
    const saved = (await entries(sql, h.groupId)).find((row) => row.date === `2026-04-01`)
    expect(saved?.categoryId).toBe(h.shopping)
    expect(await memory(sql, h.groupId)).toEqual([
      { payeeKey: `coffee bar`, categoryId: h.groceries },
    ])
  })
})

Deno.test("payee memory: a payee with an invisible character past the memo's 500 characters is not remembered, and the household's export still reads", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    // The memo keeps the payee's first 500 characters, all card-like numbers, so the row passes;
    // the numbers drop out of the payee's key, which would hold the zero-width space.
    const payee = `${`1234 `.repeat(110)}shop​name`
    const read = await uploaded(sql, h, statement([[`2026-03-01`, payee, -300]]))
    const done = await confirm(sql, h, read.id, { "1": { category: h.shopping } })
    expect(done).toMatchObject({ status: ImportStatus.COMMITTED, savedCount: 1 })
    expect(await memory(sql, h.groupId)).toEqual([])

    const porter = new PostgresGroupPorter(sql, PORTABLE_AGGREGATES)
    const exported = await porter.exportGroup(h.groupId, h.owner)
    let text = ``
    for await (const piece of exported.chunks) text += piece
    const parts = porter.check(JSON.parse(text), {}).parts
    expect(parts.find((part) => part.kind === `transactions`)?.count).toBe(1)
  })
})

Deno.test("payee memory: a refused save remembers nothing", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const lapsed = await uploaded(sql, h, FIRST)
    const done = await confirm(sql, h, lapsed.id, { "1": { category: h.shopping } }, {
      kinds: KINDS,
      billingEnabled: true,
      graceDays: 0,
    })
    expect(done.status).toBe(ImportStatus.FAILED)
    // An expense in an income category fails the whole save, the other row's choice included.
    const wrong = await uploaded(sql, h, FIRST)
    const failed = await confirm(sql, h, wrong.id, {
      "1": { category: h.shopping },
      "3": { category: h.salary },
    })
    expect(failed.status).toBe(ImportStatus.FAILED)
    expect(await memory(sql, h.groupId)).toEqual([])
  })
})

Deno.test("payee memory: another household's memory never suggests a category", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const read = await uploaded(sql, h, FIRST)
    await confirm(sql, h, read.id, { "1": { category: h.shopping } })

    const other = await household(sql)
    const next = await suggested(sql, other, statement([[`2026-03-01`, `Coffee Bar`, -300]]))
    expect(next.categories).toEqual([null])
    await confirm(sql, other, next.id)
    expect((await entries(sql, other.groupId)).map((row) => row.categoryId)).toEqual([
      other.groceries,
    ])
    expect(await memory(sql, other.groupId)).toEqual([])
  })
})

Deno.test("payee memory: the admin list carries no remembered payee", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const read = await uploaded(sql, h, statement([[`2026-02-01`, `Example Secret Payee`, -450]]))
    await confirm(sql, h, read.id, { "1": { category: h.shopping } })
    expect(await memory(sql, h.groupId)).toEqual([
      { payeeKey: `example secret payee`, categoryId: h.shopping },
    ])

    const text = JSON.stringify(await listAdminImports(sql, { status: `all`, page: 1 }))
    expect(text).toContain(read.id)
    expect(text.toLowerCase()).not.toContain(`secret`)
  })
})
// #endregion Payee memory

// #region Transfers between the household's accounts

/** Types an entry into `accountId` by hand: its id. Money in is positive. */
async function typed(
  sql: postgres.Sql,
  h: Household,
  accountId: string,
  amount: number,
  date: string,
  currency = `EUR`,
): Promise<string> {
  const id = uuidV7()
  await new PostgresTransactionRepository(sql).create(
    {
      groupId: h.groupId,
      id,
      accountId,
      categoryId: amount < 0 ? h.groceries : h.salary,
      kind: amount < 0 ? TransactionKind.EXPENSE : TransactionKind.INCOME,
      amount: Math.abs(amount),
      currency,
      memo: `Typed by hand`,
      date,
      allowance: null,
    } as Parameters<PostgresTransactionRepository[`create`]>[0],
    h.owner,
  )
  return id
}

/** The household's live transfers, oldest first. */
async function transfers(sql: postgres.Sql, groupId: string) {
  return await sql<
    { from: string; to: string; sent: number; received: number; date: string; memo: string }[]
  >`
    SELECT from_account_id::text AS "from", to_account_id::text AS "to", sent_amount::int AS sent,
      received_amount::int AS received, to_char(date, 'YYYY-MM-DD') AS date, memo
    FROM transfers WHERE group_id = ${groupId} AND deleted_at IS NULL ORDER BY date
  `
}

/** One entry by id, deleted or not, as the household's devices and its trash see it. */
async function entryRow(sql: postgres.Sql, id: string) {
  const [row] = await sql<
    {
      date: string
      amount: number
      memo: string
      category: string
      live: boolean
      version: number
      replaced: string | null
    }[]
  >`
    SELECT to_char(date, 'YYYY-MM-DD') AS date, account_amount::int AS amount, memo,
      category_id::text AS category, deleted_at IS NULL AS live, version,
      replaced_by_import_id::text AS replaced
    FROM transactions WHERE id = ${id}
  `
  return row
}

/** The `transfer` suggestion and the skip of each row of the preview of `file`, uploaded for `h`. */
async function proposed(sql: postgres.Sql, h: Household, file: Uint8Array) {
  const read = await uploaded(sql, h, file)
  const reviews = (await preview(sql, h, read.id)).reviews!
  return {
    id: read.id,
    transfers: reviews.map((review) => review.suggestions.transfer ?? null),
    skips: reviews.map((review) => review.skip),
  }
}

const TO_SAVINGS = statement([
  [`2026-01-10`, `To savings`, -25_000],
  [`2026-01-11`, `Coffee Bar`, -450],
])

Deno.test("statement transfers: an accepted proposal saves one transfer out of the account, ignores the row's category and deletes the other entry; Undo brings the entry back", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    const before = await entryRow(sql, other)
    expect(await h.balances()).toEqual({ Bank: 0, Savings: 25_000 })

    const read = await proposed(sql, h, TO_SAVINGS)
    expect(read.transfers).toEqual([other, null])
    // A transfer row has no category: its choice, even one that names nothing, is ignored.
    const done = await confirm(sql, h, read.id, { "1": { category: uuidV7() } })
    expect(done).toMatchObject({ status: ImportStatus.COMMITTED, savedCount: 2 })
    expect(await transfers(sql, h.groupId)).toEqual([
      {
        from: h.bank,
        to: h.savings,
        sent: 25_000,
        received: 25_000,
        date: `2026-01-10`,
        memo: `To savings`,
      },
    ])
    // The savings entry went to the deleted list, marked by the import, and no entry was made for
    // the transfer's row: the money is counted once in each account.
    expect((await entries(sql, h.groupId)).map((row) => row.memo)).toEqual([`Coffee Bar`])
    expect(await entryRow(sql, other)).toMatchObject({
      live: false,
      version: 2,
      replaced: read.id,
    })
    const tombstones = await sql<{ id: string }[]>`
      SELECT entity_id::text AS id FROM group_change_tombstones
      WHERE group_id = ${h.groupId} AND kind = 'transactions'
    `
    expect(tombstones.map((row) => row.id)).toEqual([other])
    expect(await h.balances()).toEqual({ Bank: -25_000 - 450, Savings: 25_000 })

    await handlers(sql).undo(
      new ImportUndoCommand({ actor: actor(h.editor), groupId: h.groupId, importId: read.id }),
    )
    expect(await transfers(sql, h.groupId)).toEqual([])
    expect(await entryRow(sql, other)).toEqual({
      ...before,
      version: 3,
      replaced: null,
    })
    const [{ restored }] = await sql<{ restored: boolean }[]>`
      SELECT (SELECT change_sequence FROM transactions WHERE id = ${other}) >
        (SELECT max(change_sequence) FROM group_change_tombstones WHERE entity_id = ${other})
        AS restored
    `
    // Newer than its tombstone, so a device that saw the delete puts the entry back.
    expect(restored).toBe(true)
    expect(await h.balances()).toEqual({ Bank: 0, Savings: 25_000 })
  })
})

Deno.test("statement transfers: an accepted proposal for money in saves a transfer into the account, dated when the other account sent it, and teaches no payee memory", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await typed(sql, h, h.savings, -10_000, `2026-01-09`)
    const read = await proposed(sql, h, statement([[`2026-01-12`, `From savings`, 10_000]]))
    expect(read.transfers).toEqual([other])
    await confirm(sql, h, read.id, { "1": { category: h.salary } })
    expect(await memory(sql, h.groupId)).toEqual([])
    expect(await transfers(sql, h.groupId)).toMatchObject([
      { from: h.savings, to: h.bank, sent: 10_000, received: 10_000, date: `2026-01-09` },
    ])
    expect(await entries(sql, h.groupId)).toEqual([])
    expect(await h.balances()).toEqual({ Bank: 10_000, Savings: -10_000 })
  })
})

Deno.test("statement transfers: a rejected proposal saves the row as an entry and keeps the other one", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    const read = await proposed(sql, h, TO_SAVINGS)
    await confirm(sql, h, read.id, { "1": { transfer: `` } })
    expect(await transfers(sql, h.groupId)).toEqual([])
    expect((await entries(sql, h.groupId)).map((row) => row.memo)).toEqual([
      `To savings`,
      `Coffee Bar`,
      `Typed by hand`,
    ])
    expect(await entryRow(sql, other)).toMatchObject({ live: true, replaced: null })
  })
})

Deno.test("statement transfers: an entry is proposed to one row only, and each row takes the nearest", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const near = await typed(sql, h, h.savings, 25_000, `2026-01-12`)
    const far = await typed(sql, h, h.savings, 25_000, `2026-01-08`)
    // Two equal rows on the 12th and one entry within three days of them: one proposal.
    const one = await proposed(
      sql,
      h,
      statement([[`2026-01-12`, `To savings`, -25_000], [`2026-01-12`, `To savings`, -25_000]]),
    )
    expect(one.transfers).toEqual([near, null])
    const both = await proposed(
      sql,
      h,
      statement([[`2026-01-10`, `To savings`, -25_000], [`2026-01-12`, `To savings`, -25_000]]),
    )
    // The 10th is two days from either entry and takes the first; the 12th takes what is left.
    expect(both.transfers).toEqual([far, near])
  })
})

Deno.test("statement transfers: no proposal from an account in another currency, a deleted account, the same amount's sign, or past three days", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const dollars = await h.account(`Dollars`, `USD`)
    await typed(sql, h, dollars, 25_000, `2026-01-10`, `USD`)
    const closed = await h.account(`Closed`)
    await typed(sql, h, closed, 25_000, `2026-01-10`)
    await sql`UPDATE accounts SET deleted_at = CURRENT_TIMESTAMP WHERE id = ${closed}`
    await typed(sql, h, h.savings, -25_000, `2026-01-10`)
    await typed(sql, h, h.savings, 25_000, `2026-01-14`)
    // The import account's own entry is never its own other side.
    await typed(sql, h, h.bank, 25_000, `2026-01-09`)
    const read = await proposed(sql, h, statement([[`2026-01-10`, `To savings`, -25_000]]))
    expect(read.transfers).toEqual([null])
  })
})

Deno.test("statement transfers: a row saved before or matching a transfer gets no proposal; a later row of its amount does", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    const first = await proposed(sql, h, TO_SAVINGS)
    await confirm(sql, h, first.id, { "1": { transfer: `` } })
    // The entry is a day from both rows of -250.00; the first row was saved before.
    const again = await proposed(
      sql,
      h,
      statement([[`2026-01-10`, `To savings`, -25_000], [`2026-01-12`, `Again`, -25_000]]),
    )
    expect(again.skips).toEqual([SKIP_SAVED_BEFORE, null])
    expect(again.transfers).toEqual([null, other])

    const g = await household(sql)
    const theirs = await typed(sql, g, g.savings, 25_000, `2026-01-11`)
    await new PostgresTransferRepository(sql).create(
      {
        groupId: g.groupId,
        id: uuidV7(),
        fromAccountId: g.bank,
        toAccountId: await g.account(`Third`),
        sentAmount: 25_000,
        memo: ``,
        date: `2026-01-10`,
        allowance: null,
      } as Parameters<PostgresTransferRepository[`create`]>[0],
      g.owner,
    )
    const matched = await proposed(
      sql,
      g,
      statement([[`2026-01-10`, `To third`, -25_000], [`2026-01-12`, `Again`, -25_000]]),
    )
    expect(matched.skips).toEqual([SKIP_TRANSFER, null])
    expect(matched.transfers).toEqual([null, theirs])
  })
})

Deno.test("statement transfers: a row matching a transfer side is saved when kept, with its remembered category; a row saved before stays skipped", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    // The household remembers Shopping for the gym, from a payment nine days before the transfer.
    const first = await uploaded(sql, h, statement([[`2026-01-01`, `Gym Club`, -25_000]]))
    await confirm(sql, h, first.id, { "1": { category: h.shopping } })
    await new PostgresTransferRepository(sql).create(
      {
        groupId: h.groupId,
        id: uuidV7(),
        fromAccountId: h.bank,
        toAccountId: h.savings,
        sentAmount: 25_000,
        memo: ``,
        date: `2026-01-10`,
        allowance: null,
      } as Parameters<PostgresTransferRepository[`create`]>[0],
      h.owner,
    )
    const file = statement([[`2026-01-10`, `Gym Club`, -25_000], [
      `2026-01-11`,
      `Coffee Bar`,
      -450,
    ]])

    const read = await uploaded(sql, h, file)
    const reviews = (await preview(sql, h, read.id)).reviews!
    expect(reviews.map((review) => review.skip)).toEqual([SKIP_TRANSFER, null])
    expect(reviews.map((review) => review.overridable)).toEqual([true, false])
    expect(reviews[0].suggestions.category).toBe(h.shopping)
    expect(await confirm(sql, h, read.id, undefined, NO_BILLING, [1])).toMatchObject({
      savedCount: 2,
      skippedCount: 0,
    })
    const kept = (await entries(sql, h.groupId)).filter((row) => row.date === `2026-01-10`)
    expect(kept).toMatchObject([{ amount: -25_000, categoryId: h.shopping }])

    const again = await uploaded(sql, h, file)
    const twice = (await preview(sql, h, again.id)).reviews!
    expect(twice.map((review) => review.skip)).toEqual([SKIP_SAVED_BEFORE, SKIP_SAVED_BEFORE])
    expect(twice.map((review) => review.overridable)).toEqual([false, false])
    const before = (await entries(sql, h.groupId)).length
    expect(await confirm(sql, h, again.id, undefined, NO_BILLING, [1, 2])).toMatchObject({
      savedCount: 0,
      skippedCount: 2,
    })
    expect(await entries(sql, h.groupId)).toHaveLength(before)
  })
})

Deno.test("statement transfers: another household's matching entry is never proposed, and a choice naming it fails the save and writes nothing", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const stranger = await household(sql)
    const theirs = await typed(sql, stranger, stranger.savings, 25_000, `2026-01-11`)
    const read = await proposed(sql, h, TO_SAVINGS)
    expect(read.transfers).toEqual([null, null])
    const done = await confirm(sql, h, read.id, { "1": { transfer: theirs } })
    expect(done.status).toBe(ImportStatus.FAILED)
    expect(done.failure).toContain(`Entry not found`)
    expect(await entries(sql, h.groupId)).toEqual([])
    expect(await transfers(sql, h.groupId)).toEqual([])
    expect(await entryRow(sql, theirs)).toMatchObject({ live: true, version: 1 })
  })
})

Deno.test("statement transfers: a forged choice of an entry that is deleted, of the import account, in a closed account, of another amount or not an id fails the save and writes nothing", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const deleted = await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    await sql`UPDATE transactions SET deleted_at = CURRENT_TIMESTAMP WHERE id = ${deleted}`
    const own = await typed(sql, h, h.bank, 25_000, `2026-01-11`)
    const closedAccount = await h.account(`Closed`)
    const closed = await typed(sql, h, closedAccount, 25_000, `2026-01-11`)
    await sql`UPDATE accounts SET deleted_at = CURRENT_TIMESTAMP WHERE id = ${closedAccount}`
    const other = await typed(sql, h, h.savings, 24_999, `2026-01-11`)
    const late = await typed(sql, h, h.savings, 25_000, `2026-01-14`)
    const cases: [string, string][] = [
      [deleted, `Entry not found`],
      [own, `does not match`],
      [closed, `does not match`],
      [other, `does not match`],
      [late, `does not match`],
      [`not-an-id`, `must name an entry`],
    ]
    const live = await entries(sql, h.groupId)
    for (const [choice, failure] of cases) {
      const read = await uploaded(sql, h, TO_SAVINGS)
      const done = await confirm(sql, h, read.id, { "1": { transfer: choice } })
      expect({ choice, status: done.status, failure: done.failure?.includes(failure) }).toEqual({
        choice,
        status: ImportStatus.FAILED,
        failure: true,
      })
    }
    expect(await entries(sql, h.groupId)).toEqual(live)
    expect(await transfers(sql, h.groupId)).toEqual([])
  })
})

Deno.test("statement transfers: two rows naming one entry fail the save", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    const read = await proposed(
      sql,
      h,
      statement([[`2026-01-10`, `To savings`, -25_000], [`2026-01-11`, `To savings`, -25_000]]),
    )
    expect(read.transfers).toEqual([other, null])
    const done = await confirm(sql, h, read.id, { "2": { transfer: other } })
    expect(done.status).toBe(ImportStatus.FAILED)
    expect(done.failure).toContain(`two rows`)
    expect(await transfers(sql, h.groupId)).toEqual([])
  })
})

Deno.test("statement transfers: a household whose plan lapsed saves no transfer either, and the other entry stays", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    const read = await proposed(sql, h, statement([[`2026-01-10`, `To savings`, -25_000]]))
    expect(read.transfers).toEqual([other])
    const done = await confirm(sql, h, read.id, undefined, {
      kinds: KINDS,
      billingEnabled: true,
      graceDays: 0,
    })
    expect(done.status).toBe(ImportStatus.FAILED)
    expect(await transfers(sql, h.groupId)).toEqual([])
    expect(await entryRow(sql, other)).toMatchObject({ live: true, version: 1 })
  })
})

Deno.test("statement transfers: Undo does not bring back a replaced entry whose own import was undone since", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const intoSavings = await uploaded(
      sql,
      h,
      statement([[`2026-01-11`, `From bank`, 25_000]]),
      { ...h.options, accountId: h.savings },
    )
    await confirm(sql, h, intoSavings.id)
    const [{ id: saved }] = await sql<{ id: string }[]>`
      SELECT id::text FROM transactions WHERE import_batch_id = ${intoSavings.id}
    `
    const read = await proposed(sql, h, statement([[`2026-01-10`, `To savings`, -25_000]]))
    expect(read.transfers).toEqual([saved])
    await confirm(sql, h, read.id)
    const undo = (importId: string) =>
      handlers(sql).undo(
        new ImportUndoCommand({ actor: actor(h.editor), groupId: h.groupId, importId }),
      )
    await undo(intoSavings.id)
    await undo(read.id)
    expect(await entryRow(sql, saved)).toMatchObject({ live: false })
    expect(await transfers(sql, h.groupId)).toEqual([])
    expect(await h.balances()).toEqual({ Bank: 0, Savings: 0 })
  })
})

/** Undoes the import as the household's editor. */
async function undone(sql: postgres.Sql, h: Household, importId: string) {
  await handlers(sql).undo(
    new ImportUndoCommand({ actor: actor(h.editor), groupId: h.groupId, importId }),
  )
}

Deno.test("statement transfers: a deleted entry is never proposed", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    await new PostgresTransactionRepository(sql).delete(
      { groupId: h.groupId, id: other, expectedVersion: 1 },
      h.owner,
    )

    expect((await proposed(sql, h, TO_SAVINGS)).transfers).toEqual([null, null])
  })
})

Deno.test("statement transfers: an entry restored by hand and deleted again stays deleted after the import's Undo", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const entriesRepository = new PostgresTransactionRepository(sql)
    const other = await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    const read = await proposed(sql, h, TO_SAVINGS)
    await confirm(sql, h, read.id)
    expect(await entryRow(sql, other)).toMatchObject({ live: false, replaced: read.id })

    await entriesRepository.restore({ groupId: h.groupId, id: other, allowance: null }, h.owner)
    expect(await entryRow(sql, other)).toMatchObject({ live: true, replaced: null })
    // An entry restored by hand before the restore cleared the mark still carries it.
    await sql`UPDATE transactions SET replaced_by_import_id = ${read.id} WHERE id = ${other}`
    const { version } = await entryRow(sql, other)
    await entriesRepository.delete(
      { groupId: h.groupId, id: other, expectedVersion: version },
      h.owner,
    )

    await undone(sql, h, read.id)
    expect(await entryRow(sql, other)).toMatchObject({ live: false, replaced: null })
    expect(await transfers(sql, h.groupId)).toEqual([])
  })
})

Deno.test("statement transfers: Undo in the old household after a move of all its data leaves the moved entry deleted", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    const read = await proposed(sql, h, TO_SAVINGS)
    await confirm(sql, h, read.id)
    // The owner's own first household, where they are the owner too.
    const [{ home }] = await sql<{ home: string }[]>`
      SELECT group_id::text AS home FROM group_members
      WHERE user_id = ${h.owner} AND group_id <> ${h.groupId}
    `
    await new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES).moveAll(
      { fromGroupId: h.groupId, toGroupId: home },
      h.owner,
      {},
    )

    await undone(sql, h, read.id)
    expect(await entryRow(sql, other)).toMatchObject({ live: false, replaced: read.id })
  })
})

Deno.test("statement transfers: Undo deletes only its own import's transfers, even when its records name another's", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    await typed(sql, h, h.savings, 25_000, `2026-01-11`)
    await typed(sql, h, h.savings, 7_000, `2026-02-11`)
    const first = await proposed(sql, h, TO_SAVINGS)
    await confirm(sql, h, first.id)
    const second = await proposed(sql, h, statement([[`2026-02-10`, `To savings`, -7_000]]))
    await confirm(sql, h, second.id)
    const [{ id: secondTransfer }] = await sql<{ id: string }[]>`
      SELECT id::text FROM transfers WHERE import_batch_id = ${second.id}
    `
    await sql`
      INSERT INTO import_records (import_id, record_id) VALUES (${first.id}, ${secondTransfer})
    `

    await undone(sql, h, first.id)
    expect((await transfers(sql, h.groupId)).map((row) => row.sent)).toEqual([7_000])
  })
})
// #endregion Transfers between the household's accounts

// #region The route
// Imports travel over HTTP only, never the socket or `/api/call`: a file is an upload
// (`apps/api/routes/imports.ts`). These run the route on the real handlers and this database.

/** The imports route as `userId` sees it, on the real handlers over this database. */
function route(sql: postgres.Sql, userId: number) {
  const api = handlers(sql)
  const hono = new Hono<APIContext>()
  hono.use(`*`, async (c, next) => {
    c.set(`requestId`, `req-statement-1`)
    c.set(`auth`, buildAuthData({ user: { id: userId } }))
    await next()
  })
  hono.route(
    `/groups/:groupId/imports`,
    createImportsRoute({
      create: api.create,
      list: () => Promise.reject(new Error(`not used`)),
      get: api.get,
      check: api.check,
      commit: api.commit,
      undo: api.undo,
      options: () => Promise.reject(new Error(`not used`)),
    }),
  )
  return hono
}

/** POSTs `file` as a bank statement for the household's account, as `userId`. */
async function post(
  sql: postgres.Sql,
  h: Household,
  userId: number,
  file: Uint8Array<ArrayBuffer>,
  options: Record<string, string> = h.options,
) {
  const query = new URLSearchParams({
    kind: `bank-statement`,
    name: `statement.ofx`,
    options: JSON.stringify(options),
  })
  return await route(sql, userId).request(
    `http://local/groups/${h.groupId}/imports?${query}`,
    {
      method: `POST`,
      headers: {
        cookie: `sessionIdToken=1:token`,
        origin: `http://local`,
        "sec-fetch-site": `same-origin`,
      },
      body: file,
    },
  )
}

async function importCount(sql: postgres.Sql): Promise<number> {
  const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int FROM imports`
  return count
}

Deno.test("statement route: an editor's upload answers 201; a viewer is refused for the role", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const file = await fixture(`statement.ofx`)

    const viewer = await post(sql, h, h.viewer, file)
    expect([viewer.status, (await apiError(viewer)).reason]).toEqual([403, `ROLE_INSUFFICIENT`])
    expect(await importCount(sql)).toBe(0)

    const editor = await post(sql, h, h.editor, file)
    expect(editor.status).toBe(201)
    expect(await importCount(sql)).toBe(1)
  })
})

Deno.test("statement route: a removed member's upload answers that the group is not found", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    await sql`DELETE FROM group_members WHERE group_id = ${h.groupId} AND user_id = ${h.editor}`

    const response = await post(sql, h, h.editor, await fixture(`statement.ofx`))
    expect([response.status, (await apiError(response)).reason]).toEqual([404, `GROUP_NOT_FOUND`])
    expect(await importCount(sql)).toBe(0)
  })
})

Deno.test("statement route: an upload racing the uploader's removal waits for it, then stores nothing", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const file = await fixture(`statement.ofx`)
    const removal = await holdMemberChange(sql, h.groupId, h.owner, h.editor, `removal`)

    const upload = post(sql, h, h.editor, file)
    expect(await stillWaiting(upload)).toBe(true)
    removal.release()
    await removal.committed

    const response = await upload
    expect([response.status, (await apiError(response)).reason]).toEqual([404, `GROUP_NOT_FOUND`])
    expect(await importCount(sql)).toBe(0)
  })
})

Deno.test("statement route: a save racing the uploader's removal waits for it, then saves no entry", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const read = await uploaded(sql, h, await fixture(`statement.ofx`))
    await handlers(sql).commit(
      new ImportCommitCommand({
        actor: actor(h.editor),
        groupId: h.groupId,
        importId: read.id,
        mapping: MAPPING,
      }),
    )
    const removal = await holdMemberChange(sql, h.groupId, h.owner, h.editor, `removal`)

    const save = importCommitJob(sql, NO_BILLING)(job(read.id))
    expect(await stillWaiting(save)).toBe(true)
    removal.release()
    await removal.committed
    await save

    expect(await entries(sql, h.groupId)).toEqual([])
    const [row] = await sql<{ status: ImportStatus }[]>`
      SELECT status FROM imports WHERE id = ${read.id}
    `
    expect(row.status).toBe(ImportStatus.FAILED)
  })
})

Deno.test("statement route: an account of another household answers not found, naming the account", async () => {
  await withSchema(async (sql) => {
    const h = await household(sql)
    const other = await household(sql)

    const response = await post(sql, h, h.editor, await fixture(`statement.ofx`), {
      ...h.options,
      accountId: other.bank,
    })
    const error = await apiError(response)
    expect([response.status, error.reason, error.message]).toEqual([
      404,
      `ITEM_NOT_FOUND`,
      `Account not found`,
    ])
    expect(await importCount(sql)).toBe(0)
  })
})
// #endregion The route
