/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { PlanError } from "@domain/billing"
import {
  type AuditDetails,
  GROUP_EXPORT_VERSION,
  GROUP_FILE_EVENTS,
  GroupError,
  GroupImportError,
  GroupRole,
} from "@domain/groups"
import { writeAuditEvent } from "@server/groups/audit.ts"
import { PostgresGroupRepository } from "@server/groups/postgres-group-repository.ts"
import { PostgresGroupPorter } from "@server/groups/postgres-group-porter.ts"
import { readAdminGroup } from "@server/groups/admin-groups.ts"
import { portable } from "@server/groups/portable.ts"
import { PostgresNoteRepository } from "@server/notes/postgres-note-repository.ts"
import { PostgresTagRepository } from "@server/tags/postgres-tag-repository.ts"
import { PostgresAccountRepository } from "@server/accounts/postgres-account-repository.ts"
import { AccountKind } from "@domain/accounts"
import { PostgresCategoryRepository } from "@server/categories/postgres-category-repository.ts"
import { type CategoryIcon, CategoryKind } from "@domain/categories"
import { tagPortable } from "@server/tags/tag-portable.ts"
import { GOAL_MAX_PER_GROUP, GOAL_NAME_MAX_LENGTH } from "@domain/goals"
import { PostgresGoalRepository } from "@server/goals/postgres-goal-repository.ts"
import { notePortable } from "@server/notes/note-portable.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { UserMFAStatus } from "@domain/identity"
import { GroupExportCommand, type GroupExportOptions } from "@domain/groups"
import { unzipSync } from "fflate"
import { parseCsv } from "@spy4x/platform/universal/csv"
import { createGroupExportHandler } from "../../apps/api/features/groups/files.ts"
import { AppDbBase, PORTABLE_AGGREGATES } from "../../apps/api/services/db-base.ts"
import { PostgresHouseholdSettingsRepository } from "@server/money/postgres-household-settings-repository.ts"
import { NOTES_OFF } from "@server/notes/setup.ts"
import { insertUser, withSchema } from "./group-team.ts"

/**
 * A group's export file and the import of one against a real Postgres: the round trip under new
 * ids into a group the importer owns, the owner-only export, and nothing written for a file the
 * import refuses or an import that fails halfway. Needs `DB_*` (recipe in docs/handoff.md); it
 * fails when they are missing.
 */

const NO_CAP = { maxNotes: null }

/** The aggregates a product added to Seed's notes and tags; a file carries a key for each. */
const PRODUCT_AGGREGATES = PORTABLE_AGGREGATES.filter((aggregate) =>
  aggregate.kind !== "notes" && aggregate.kind !== "tags"
)

async function seed(sql: postgres.Sql) {
  const groups = new PostgresGroupRepository(sql)
  const notes = new PostgresNoteRepository(sql)
  const tags = new PostgresTagRepository(sql)
  const owner = await insertUser(sql)
  const groupId = uuidV7()
  await groups.create(
    { id: groupId, name: "Family", description: "Our home", color: "#15803d", emoji: "🏡" },
    owner,
  )
  const home = uuidV7()
  const work = uuidV7()
  await tags.create({ groupId, id: home, name: "Home", color: "#1d4ed8" }, owner)
  await tags.create({ groupId, id: work, name: "Work", color: "#b91c1c" }, owner)
  const noteIds = [uuidV7(), uuidV7(), uuidV7(), uuidV7()]
  await notes.create(
    { groupId, id: noteIds[0], title: "Groceries", body: "Milk", tagIds: [home] },
    owner,
    null,
  )
  await notes.create(
    { groupId, id: noteIds[1], title: "Plan", body: "Q4", tagIds: [home, work] },
    owner,
    null,
  )
  await notes.create({ groupId, id: noteIds[2], title: "Plain", body: "" }, owner, null)
  await notes.create({ groupId, id: noteIds[3], title: "Gone", body: "" }, owner, null)
  await notes.delete({ groupId, id: noteIds[3], expectedVersion: 1 }, owner)
  // A default bank account, an archived cash one in a currency without decimals, and one in the
  // trash, which stays behind.
  const accounts = new PostgresAccountRepository(sql)
  const accountIds = [uuidV7(), uuidV7(), uuidV7()]
  const account = (
    id: string,
    name: string,
    kind: AccountKind,
    currency: string,
    balance: number,
    aliases: string[] = [],
  ) =>
    accounts.create(
      { groupId, id, name, kind, currency, startingBalance: balance, aliases, allowance: null },
      owner,
    )
  await account(accountIds[0], "Main", AccountKind.BANK, "USD", 1234, ["Checking", "Текущий"])
  await account(accountIds[1], "Trip cash", AccountKind.CASH, "JPY", 500)
  await account(accountIds[2], "Closed", AccountKind.CARD, "EUR", -99)
  await accounts.setDefault(
    { groupId, id: accountIds[0], isDefault: true, expectedVersion: 1 },
    owner,
  )
  await accounts.archive({ groupId, id: accountIds[1], archived: true, expectedVersion: 1 }, owner)
  await accounts.delete({ groupId, id: accountIds[2], expectedVersion: 1 }, owner)
  // A parent with a child, and an archived income category.
  const categories = new PostgresCategoryRepository(sql)
  const categoryIds = [uuidV7(), uuidV7(), uuidV7()]
  const category = (
    id: string,
    name: string,
    kind: CategoryKind,
    parentId: string | null,
    aliases: string[] = [],
  ) =>
    categories.create(
      {
        groupId,
        id,
        name,
        kind,
        icon: "tag" as CategoryIcon,
        color: "#c2410c",
        parentId,
        aliases,
        allowance: null,
      },
      owner,
    )
  await category(categoryIds[0], "Food", CategoryKind.EXPENSE, null, ["Meals", "Еда"])
  await category(categoryIds[1], "Groceries", CategoryKind.EXPENSE, categoryIds[0])
  await category(categoryIds[2], "Bonus", CategoryKind.INCOME, null)
  await categories.archive(
    { groupId, id: categoryIds[2], archived: true, expectedVersion: 1, allowance: null },
    owner,
  )
  // A converted expense, an income in the account's own currency in an archived category, a refund
  // (an income in an expense category), and one in the trash.
  const entryIds = [uuidV7(), uuidV7(), uuidV7(), uuidV7()]
  const entry = (
    id: string,
    accountId: string,
    categoryId: string,
    kind: number,
    amounts: { amount: number; currency: string; accountAmount: number; converted: boolean },
    memo: string,
    deleted = false,
  ) =>
    sql`
      INSERT INTO transactions (id, group_id, account_id, category_id, kind, account_amount,
        amount, currency, converted, memo, date, change_sequence, created_by_user_id,
        updated_by_user_id, deleted_at)
      VALUES (${id}, ${groupId}, ${accountId}, ${categoryId}, ${kind}, ${amounts.accountAmount},
        ${amounts.amount}, ${amounts.currency}, ${amounts.converted}, ${memo}, '2026-11-02', 1,
        ${owner}, ${owner}, ${deleted ? new Date() : null})
    `
  const converted = { amount: -1330, currency: "EUR", accountAmount: -1450, converted: true }
  await entry(entryIds[0], accountIds[0], categoryIds[1], 1, converted, "Lunch\nwith Sam")
  await entry(entryIds[1], accountIds[1], categoryIds[2], 2, {
    amount: 500,
    currency: "JPY",
    accountAmount: 500,
    converted: false,
  }, "")
  await entry(entryIds[2], accountIds[0], categoryIds[0], 2, {
    amount: 250,
    currency: "USD",
    accountAmount: 250,
    converted: false,
  }, "Refund")
  await entry(entryIds[3], accountIds[0], categoryIds[0], 1, converted, "Binned", true)
  // Tags on two live entries and on the one in the trash, which stays behind with them.
  await sql`
    INSERT INTO transaction_tags (transaction_id, tag_id) VALUES
      (${entryIds[0]}, ${home}), (${entryIds[0]}, ${work}), (${entryIds[2]}, ${work}),
      (${entryIds[3]}, ${home})
  `
  // A converted transfer, one whose received amount the person stated, and one in the trash.
  const transferIds = [uuidV7(), uuidV7(), uuidV7()]
  const transfer = (
    id: string,
    fromAccountId: string,
    toAccountId: string,
    amounts: { sent: number; received: number; converted: boolean },
    memo: string,
    deleted = false,
  ) =>
    sql`
      INSERT INTO transfers (id, group_id, from_account_id, to_account_id, sent_amount,
        received_amount, converted, memo, date, change_sequence, created_by_user_id,
        updated_by_user_id, deleted_at)
      VALUES (${id}, ${groupId}, ${fromAccountId}, ${toAccountId}, ${amounts.sent},
        ${amounts.received}, ${amounts.converted}, ${memo}, '2026-11-03', 1, ${owner}, ${owner},
        ${deleted ? new Date() : null})
    `
  const trip = { sent: 10000, received: 15000, converted: true }
  await transfer(transferIds[0], accountIds[0], accountIds[1], trip, "Trip money")
  await transfer(transferIds[1], accountIds[1], accountIds[0], {
    sent: 300,
    received: 199,
    converted: false,
  }, "Leftover yen")
  await transfer(transferIds[2], accountIds[0], accountIds[1], trip, "Binned", true)
  return {
    owner,
    groupId,
    tagIds: [home, work],
    noteIds,
    accountIds,
    categoryIds,
    entryIds,
    transferIds,
  }
}

/** What the owner downloads, through the handler: the file's name, media type and pieces. */
Deno.test("an export imported by another person gives the same payee memory under new ids, naming the copy's categories; a repeated payee or a missing category writes nothing", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const [food, groceries] = source.categoryIds
    await sql`
      INSERT INTO payee_memory (id, group_id, payee_key, category_id, updated_by_user_id)
      VALUES (${uuidV7()}, ${source.groupId}, 'coffee bar', ${food}, ${source.owner}),
        (${uuidV7()}, ${source.groupId}, 'example grocer', ${groceries}, ${source.owner})
    `
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    const remembered = async (groupId: string) => [
      ...await sql`
        SELECT p.payee_key, c.name AS category
        FROM payee_memory p JOIN categories c ON c.id = p.category_id AND c.group_id = p.group_id
        WHERE p.group_id = ${groupId} ORDER BY p.payee_key
      `,
    ]

    const importer = await insertUser(sql)
    const porter = new PostgresGroupPorter(sql, PORTABLE_AGGREGATES)
    const result = await porter.importGroup({ file, name: null }, importer, NO_CAP)
    const copy = result.group.id
    expect(result.parts.find((part) => part.kind === "payeeMemory")?.count).toBe(2)
    expect(await remembered(copy)).toEqual([
      { payeeKey: "coffee bar", category: "Food" },
      { payeeKey: "example grocer", category: "Groceries" },
    ])
    const fileIds = file.aggregates.payeeMemory.map((entry) => entry.id)
    for (const row of await sql`SELECT id FROM payee_memory WHERE group_id = ${copy}`) {
      expect(fileIds).not.toContain(row.id)
    }

    const [entry] = file.aggregates.payeeMemory
    const before = await counts(sql)
    const refusedWith = async (payeeMemory: unknown[]) => {
      const refused = await porter.importGroup(
        { file: { ...file, aggregates: { ...file.aggregates, payeeMemory } }, name: null },
        importer,
        NO_CAP,
      ).then(() => null, (error) => error)
      expect(refused).toBeInstanceOf(GroupImportError)
      expect(await counts(sql)).toEqual(before)
      return (refused as GroupImportError).problems.map((problem) =>
        problem.kind === "invalid" && [problem.where, problem.place, problem.issue]
      )
    }
    const [repeated] = await refusedWith([entry, { ...entry, id: uuidV7() }])
    expect(repeated && repeated.slice(0, 2)).toEqual([
      "Remembered payee 2",
      { part: "payeeMemory", index: 2 },
    ])
    expect(
      await refusedWith([entry, { ...entry, id: uuidV7(), payeeKey: "x", categoryId: uuidV7() }]),
    )
      .toEqual([[
        "Remembered payee 2",
        { part: "payeeMemory", index: 2 },
        { code: "notFound", field: "categoryId" },
      ]])
  })
})

async function download(
  sql: postgres.Sql,
  groupId: string,
  userId: number,
  options: GroupExportOptions = {},
) {
  const groups = new PostgresGroupRepository(sql)
  const handler = createGroupExportHandler({
    roleOf: async (id, user) => (await groups.getForMember(id, user))?.role ?? null,
    porter: new PostgresGroupPorter(sql, PORTABLE_AGGREGATES),
    newGroupAllowances: () => NO_CAP,
  })
  return await handler(
    new GroupExportCommand({
      actor: {
        userId,
        userMfa: UserMFAStatus.NOT_CONFIGURED,
        sessionSecondFactor: SecondFactorStatus.NotRequired,
      },
      groupId,
      requestId: "req-export",
      ...options,
    }),
  )
}

/** The export file the owner downloads, through the handler, as the parsed JSON. */
async function exportAs(sql: postgres.Sql, groupId: string, userId: number): Promise<unknown> {
  const file = await download(sql, groupId, userId)
  let text = ""
  for await (const piece of file.chunks) text += piece
  return JSON.parse(text)
}

/** The spreadsheets the owner downloads, through the handler: each file's text by name. */
async function spreadsheetsAs(
  sql: postgres.Sql,
  groupId: string,
  userId: number,
  language?: string,
): Promise<Record<string, string>> {
  const file = await download(sql, groupId, userId, { format: "csv", language })
  expect(file.contentType).toBe("application/zip")
  expect(file.fileName).toMatch(/^family-\d{4}-\d{2}-\d{2}\.zip$/)
  const pieces: BlobPart[] = []
  for await (const piece of file.chunks) pieces.push(piece as BlobPart)
  const zip = new Uint8Array(await new Blob(pieces).arrayBuffer())
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
  return Object.fromEntries(
    Object.entries(unzipSync(zip)).map(([name, bytes]) => [name, decoder.decode(bytes)]),
  )
}

/** What a group holds, in a shape two groups can be compared by: notes with their tags' names. */
async function contents(sql: postgres.Sql, groupId: string) {
  const notes = await sql<{ title: string; body: string; tags: string[] }[]>`
    SELECT n.title, n.body,
      COALESCE(array_agg(t.name ORDER BY t.name) FILTER (WHERE t.id IS NOT NULL), '{}') AS tags
    FROM notes n
    LEFT JOIN note_tags nt ON nt.note_id = n.id
    LEFT JOIN tags t ON t.id = nt.tag_id
    WHERE n.group_id = ${groupId} AND n.deleted_at IS NULL
    GROUP BY n.id ORDER BY n.title
  `
  const tags = await sql<{ name: string; color: string }[]>`
    SELECT name, color FROM tags WHERE group_id = ${groupId} ORDER BY name
  `
  const accounts = await sql<
    { name: string; kind: number; currency: string; balance: string; archived: boolean }[]
  >`
    SELECT name, kind, currency, starting_balance::text AS balance, aliases,
      archived_at IS NOT NULL AS archived, is_default
    FROM accounts WHERE group_id = ${groupId} AND deleted_at IS NULL ORDER BY name
  `
  const categories = await sql<{ name: string; parent: string | null }[]>`
    SELECT c.name, c.kind, c.icon, c.color, c.aliases, p.name AS parent, c.archived_at IS NOT NULL AS archived
    FROM categories c LEFT JOIN categories p ON p.id = c.parent_id
    WHERE c.group_id = ${groupId} ORDER BY c.name
  `
  // Entries by what they name, since their ids and those of their account and category are new.
  // A tag counts only in the entry's own group, so a link to the source's tag shows as none.
  const entries = await sql`
    SELECT a.name AS account, c.name AS category, e.kind, e.amount::text AS amount, e.currency,
      e.account_amount::text AS account_amount, e.converted, e.memo,
      to_char(e.date, 'YYYY-MM-DD') AS date, e.created_at,
      COALESCE((
        SELECT array_agg(t.name ORDER BY t.name) FROM transaction_tags et
        JOIN tags t ON t.id = et.tag_id AND t.group_id = e.group_id
        WHERE et.transaction_id = e.id
      ), '{}') AS tags
    FROM transactions e
    JOIN accounts a ON a.id = e.account_id AND a.group_id = e.group_id
    JOIN categories c ON c.id = e.category_id AND c.group_id = e.group_id
    WHERE e.group_id = ${groupId} AND e.deleted_at IS NULL ORDER BY e.memo
  `
  // Transfers by the names of their accounts, as entries.
  const transfers = await sql`
    SELECT f.name AS from_account, t.name AS to_account, r.sent_amount::text AS sent_amount,
      r.received_amount::text AS received_amount, r.converted, r.memo,
      to_char(r.date, 'YYYY-MM-DD') AS date, r.created_at
    FROM transfers r
    JOIN accounts f ON f.id = r.from_account_id AND f.group_id = r.group_id
    JOIN accounts t ON t.id = r.to_account_id AND t.group_id = r.group_id
    WHERE r.group_id = ${groupId} AND r.deleted_at IS NULL ORDER BY r.memo
  `
  return {
    notes: [...notes],
    tags: [...tags],
    accounts: [...accounts],
    categories: [...categories],
    entries: [...entries],
    transfers: [...transfers],
  }
}

async function counts(sql: postgres.Sql) {
  const [row] = await sql<
    {
      groups: number
      notes: number
      tags: number
      links: number
      accounts: number
      transactions: number
      transfers: number
      budgetRows: number
      payees: number
      rules: number
      goals: number
    }[]
  >`
    SELECT
      (SELECT count(*)::int FROM groups) AS groups,
      (SELECT count(*)::int FROM transactions) AS transactions,
      (SELECT count(*)::int FROM transfers) AS transfers,
      (SELECT count(*)::int FROM budgets) + (SELECT count(*)::int FROM budget_methods) +
        (SELECT count(*)::int FROM budget_moves) AS budget_rows,
      (SELECT count(*)::int FROM payee_memory) AS payees,
      (SELECT count(*)::int FROM recurring_rules) AS rules,
      (SELECT count(*)::int FROM goals) AS goals,
      (SELECT count(*)::int FROM accounts) AS accounts,
      (SELECT count(*)::int FROM notes) AS notes,
      (SELECT count(*)::int FROM tags) AS tags,
      (SELECT count(*)::int FROM note_tags) AS links
  `
  return row
}

Deno.test("an export imported by another person gives the same notes, tags, accounts, category tree, entries and transfers under new ids", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      version: number
      aggregates: { notes: unknown[] }
    }
    expect(file.version).toBe(GROUP_EXPORT_VERSION)
    // The deleted note stays behind.
    expect(file.aggregates.notes).toHaveLength(3)

    const importer = await insertUser(sql)
    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: null, requestId: "req-import" },
      importer,
      NO_CAP,
    )
    const copy = result.group.id
    expect(copy).not.toBe(source.groupId)
    expect(result.group.role).toBe(GroupRole.OWNER)
    // The parts come by kind: every product aggregate has a part, and this group's are its two
    // accounts; the others have no entries.
    const parts = result.parts.map((part) => [part.kind, part.count] as const)
    expect(new Map(parts)).toEqual(
      new Map([
        ["notes", 3],
        ["tags", 2],
        ...PRODUCT_AGGREGATES.map((aggregate) => [aggregate.kind, 0] as const),
        ["accounts", 2],
        ["categories", 3],
        ["transactions", 3],
        ["transfers", 2],
      ]),
    )
    expect(await contents(sql, copy)).toEqual(await contents(sql, source.groupId))
    // The default and the archived account keep their state and each its aliases; the one in the
    // trash stays behind.
    expect((await contents(sql, copy)).accounts).toEqual([
      {
        name: "Main",
        kind: AccountKind.BANK,
        currency: "USD",
        balance: "1234",
        aliases: ["Checking", "Текущий"],
        archived: false,
        isDefault: true,
      },
      {
        name: "Trip cash",
        kind: AccountKind.CASH,
        currency: "JPY",
        balance: "500",
        aliases: [],
        archived: true,
        isDefault: false,
      },
    ])

    // The child sits under the copy's own parent, the archived category stays archived, and each
    // keeps its aliases.
    expect((await contents(sql, copy)).categories).toEqual([
      {
        name: "Bonus",
        kind: CategoryKind.INCOME,
        icon: "tag",
        color: "#c2410c",
        aliases: [],
        parent: null,
        archived: true,
      },
      {
        name: "Food",
        kind: CategoryKind.EXPENSE,
        icon: "tag",
        color: "#c2410c",
        aliases: ["Meals", "Еда"],
        parent: null,
        archived: false,
      },
      {
        name: "Groceries",
        kind: CategoryKind.EXPENSE,
        icon: "tag",
        color: "#c2410c",
        aliases: [],
        parent: "Food",
        archived: false,
      },
    ])
    const [{ crossed }] = await sql<{ crossed: number }[]>`
      SELECT count(*)::int AS crossed FROM categories c JOIN categories p ON p.id = c.parent_id
      WHERE c.group_id = ${copy} AND p.group_id <> ${copy}
    `
    expect(crossed).toBe(0)

    // Each live entry keeps both amounts, its currency and its conversion flag as stored, and names
    // the copy's own account and category; the one in the trash stays behind.
    expect((await contents(sql, copy)).entries.map(({ createdAt: _, ...entry }) => entry)).toEqual(
      [
        {
          account: "Trip cash",
          category: "Bonus",
          kind: 2,
          amount: "500",
          currency: "JPY",
          accountAmount: "500",
          converted: false,
          memo: "",
          date: "2026-11-02",
          tags: [],
        },
        {
          account: "Main",
          category: "Groceries",
          kind: 1,
          amount: "-1330",
          currency: "EUR",
          accountAmount: "-1450",
          converted: true,
          memo: "Lunch\nwith Sam",
          date: "2026-11-02",
          // The copy's own tags, under new ids: `contents` counts a tag in the entry's group only.
          tags: ["Home", "Work"],
        },
        {
          account: "Main",
          category: "Food",
          kind: 2,
          amount: "250",
          currency: "USD",
          accountAmount: "250",
          converted: false,
          memo: "Refund",
          date: "2026-11-02",
          tags: ["Work"],
        },
      ],
    )

    // Each live transfer keeps both amounts and its conversion flag as stored, and names the copy's
    // own accounts; the one in the trash stays behind.
    expect((await contents(sql, copy)).transfers.map(({ createdAt: _, ...row }) => row)).toEqual([
      {
        fromAccount: "Trip cash",
        toAccount: "Main",
        sentAmount: "300",
        receivedAmount: "199",
        converted: false,
        memo: "Leftover yen",
        date: "2026-11-03",
      },
      {
        fromAccount: "Main",
        toAccount: "Trip cash",
        sentAmount: "10000",
        receivedAmount: "15000",
        converted: true,
        memo: "Trip money",
        date: "2026-11-03",
      },
    ])

    const [group] = await sql<
      { name: string; description: string; color: string; emoji: string; ownerUserId: number }[]
    >`
      SELECT name, description, color, emoji, owner_user_id, created_by_user_id, imported_at
      FROM groups WHERE id = ${copy}
    `
    expect(group).toMatchObject({
      name: "Family",
      description: "Our home",
      color: "#15803d",
      emoji: "🏡",
      ownerUserId: importer,
      createdByUserId: importer,
    })
    expect((group as unknown as { importedAt: Date | null }).importedAt).toBeInstanceOf(Date)
    const members = await sql`SELECT user_id, role FROM group_members WHERE group_id = ${copy}`
    expect([...members]).toEqual([{ userId: importer, role: GroupRole.OWNER }])

    // Every entity has a new id: none of the source's ids is in the copy.
    const ids = await sql<{ id: string }[]>`
      SELECT id FROM notes WHERE group_id = ${copy} UNION ALL SELECT id FROM tags WHERE group_id = ${copy}
      UNION ALL SELECT id FROM accounts WHERE group_id = ${copy}
      UNION ALL SELECT id FROM categories WHERE group_id = ${copy}
      UNION ALL SELECT id FROM transactions WHERE group_id = ${copy}
      UNION ALL SELECT id FROM transfers WHERE group_id = ${copy}
    `
    expect(ids).toHaveLength(15)
    const sourceIds = [
      ...source.noteIds,
      ...source.tagIds,
      ...source.accountIds,
      ...source.categoryIds,
      ...source.entryIds,
      ...source.transferIds,
    ]
    for (const { id } of ids) {
      expect(sourceIds).not.toContain(id)
      expect(id[14]).toBe("7")
    }

    // The source is untouched and its log says who exported it; the copy's log says who imported.
    expect((await contents(sql, source.groupId)).notes).toHaveLength(3)
    const exported = await sql`
      SELECT actor_user_id, request_id, details FROM audit_events
      WHERE group_id = ${source.groupId} AND event_kind = 'group.exported'
    `
    expect([...exported]).toEqual([
      { actorUserId: source.owner, requestId: "req-export", details: { format: "json" } },
    ])
    const imported = await sql`
      SELECT actor_user_id, details FROM audit_events
      WHERE group_id = ${copy} AND event_kind = 'group.imported'
    `
    expect([...imported]).toEqual([
      {
        actorUserId: importer,
        details: {
          notes: 3,
          tags: 2,
          ...Object.fromEntries(PRODUCT_AGGREGATES.map((aggregate) => [aggregate.kind, 0])),
          accounts: 2,
          categories: 3,
          transactions: 3,
          transfers: 2,
          count: 15,
        },
      },
    ])
    const outbox = await sql`SELECT 1 FROM outbox_events WHERE group_id = ${copy}`
    expect(outbox.length).toBe(1)

    // The admin panel says the copy was imported, and by whom; the source was created empty.
    expect((await readAdminGroup(sql, copy))?.imported?.by?.id).toBe(importer)
    expect((await readAdminGroup(sql, source.groupId))?.imported).toBe(null)
  })
})

Deno.test("an export carries the group's time zone, and the import keeps it", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    await new PostgresGroupRepository(sql).updateDetails(
      source.groupId,
      { description: "Our home", color: "#15803d", emoji: "🏡", timeZone: "Asia/Tokyo" },
      source.owner,
    )
    const file = await exportAs(sql, source.groupId, source.owner) as {
      group: { timeZone?: string }
    }
    expect(file.group.timeZone).toBe("Asia/Tokyo")

    const importer = await insertUser(sql)
    await sql`
      INSERT INTO user_preferences (user_id, value)
      VALUES (${importer}, ${sql.json({ timeZone: "Europe/Berlin" })})
    `
    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: null },
      importer,
      NO_CAP,
    )
    expect(result.group.timeZone).toBe("Asia/Tokyo")
  })
})

Deno.test("a file exported before categories had aliases imports with none", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    const older = file.aggregates.categories.map(({ aliases: _, ...category }) => category)
    const importer = await insertUser(sql)

    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file: { ...file, aggregates: { ...file.aggregates, categories: older } }, name: null },
      importer,
      NO_CAP,
    )

    const aliases = await sql<{ aliases: string[] }[]>`
      SELECT aliases FROM categories WHERE group_id = ${result.group.id}
    `
    expect(aliases.map((row) => row.aliases)).toEqual([[], [], []])
  })
})

Deno.test("an import drops an entry's tag id the file has no tag for, and reads a file written before entries had tags", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    const entries = file.aggregates.transactions
    expect(entries.map((entry) => (entry.tagIds as string[]).length).sort()).toEqual([0, 1, 2])
    const unknown = uuidV7()
    const changed = entries.map(({ tagIds, ...entry }) =>
      entry.memo === "Refund" ? { ...entry, tagIds: [unknown, ...(tagIds as string[])] } : entry
    )
    const importer = await insertUser(sql)

    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file: { ...file, aggregates: { ...file.aggregates, transactions: changed } }, name: null },
      importer,
      NO_CAP,
    )

    const tagged = (await contents(sql, result.group.id)).entries.map(({ memo, tags }) => ({
      memo,
      tags,
    }))
    // The refund keeps its known tag; the other entries came without `tagIds`, so carry none.
    expect(tagged).toEqual([
      { memo: "", tags: [] },
      { memo: "Lunch\nwith Sam", tags: [] },
      { memo: "Refund", tags: ["Work"] },
    ])
  })
})

Deno.test("a file exported before accounts had aliases imports with none", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    const older = file.aggregates.accounts.map(({ aliases: _, ...account }) => account)
    const importer = await insertUser(sql)

    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file: { ...file, aggregates: { ...file.aggregates, accounts: older } }, name: null },
      importer,
      NO_CAP,
    )

    const aliases = await sql<{ aliases: string[] }[]>`
      SELECT aliases FROM accounts WHERE group_id = ${result.group.id}
    `
    expect(aliases.map((row) => row.aliases)).toEqual([[], []])
  })
})

Deno.test("an export carries the household's main currency and AI review switch, and the import keeps both", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const plain = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, unknown[]>
    }
    expect(plain.aggregates.household ?? []).toEqual([])

    await new PostgresHouseholdSettingsRepository(sql).update(
      { groupId: source.groupId, baseCurrency: "JPY", expectedVersion: 0, aiReview: true },
      source.owner,
    )
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, unknown[]>
    }
    expect(file.aggregates.household).toEqual([
      { id: source.groupId, baseCurrency: "JPY", chosen: true, aiReview: true },
    ])

    const importer = await insertUser(sql)
    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: null },
      importer,
      NO_CAP,
    )
    expect(await new PostgresHouseholdSettingsRepository(sql).get(result.group.id)).toMatchObject({
      baseCurrency: "JPY",
      chosen: true,
      aiReview: true,
    })
  })
})

Deno.test("a main currency nobody chose here stays unchosen through an import and the next export", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, unknown[]>
    }
    // A file from before the AI review switch has none; the import keeps it off.
    file.aggregates.household = [{ id: source.groupId, baseCurrency: "GBP", chosen: false }]
    const importer = await insertUser(sql)
    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: null },
      importer,
      NO_CAP,
    )
    expect(await new PostgresHouseholdSettingsRepository(sql).get(result.group.id)).toMatchObject({
      baseCurrency: "GBP",
      chosen: false,
      aiReview: false,
    })
    const again = await exportAs(sql, result.group.id, importer) as {
      aggregates: Record<string, unknown[]>
    }
    expect(again.aggregates.household).toEqual([
      { id: result.group.id, baseCurrency: "GBP", chosen: false, aiReview: false },
    ])
  })
})

Deno.test("an import takes the name the person gave instead of the file's", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner)
    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: "  Family copy " },
      source.owner,
      NO_CAP,
    )
    expect(result.group.name).toBe("Family copy")
  })
})

Deno.test("only the owner exports, and another tenant's group cannot be exported", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const admin = await insertUser(sql)
    await sql`
      INSERT INTO group_members (group_id, user_id, role, added_by_user_id)
      VALUES (${source.groupId}, ${admin}, ${GroupRole.ADMIN}, ${source.owner})
    `
    const stranger = await insertUser(sql)
    await new PostgresGroupRepository(sql).create({ id: uuidV7(), name: "Theirs" }, stranger)

    const refused = async (userId: number) => {
      try {
        await exportAs(sql, source.groupId, userId)
      } catch (error) {
        return error instanceof GroupError ? error.code : String(error)
      }
      return "exported"
    }
    expect(await refused(admin)).toBe("ROLE_INSUFFICIENT")
    expect(await refused(stranger)).toBe("GROUP_NOT_FOUND")
    const refusedSpreadsheets = async (userId: number) => {
      try {
        await spreadsheetsAs(sql, source.groupId, userId)
      } catch (error) {
        return error instanceof GroupError ? error.code : String(error)
      }
      return "exported"
    }
    expect(await refusedSpreadsheets(admin)).toBe("ROLE_INSUFFICIENT")
    expect(await refusedSpreadsheets(stranger)).toBe("GROUP_NOT_FOUND")
    const audits = await sql`SELECT 1 FROM audit_events WHERE event_kind = 'group.exported'`
    expect(audits.length).toBe(0)
  })
})

Deno.test("the owner's spreadsheets hold the live notes under headings in the asked language", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const files = await spreadsheetsAs(sql, source.groupId, source.owner, "ru")
    expect(Object.keys(files).sort()).toEqual([
      "README.txt",
      "accounts.csv",
      "budgets.csv",
      "categories.csv",
      "notes.csv",
      "transactions.csv",
      "transfers.csv",
    ])
    expect(files["README.txt"]).toContain("\n- tags\n")
    // Goals have no spreadsheet yet, so the README names them.
    expect(files["README.txt"]).toContain("\n- goals\n")
    expect(files["notes.csv"].startsWith("\uFEFF")).toBe(true)
    const parsed = parseCsv(files["notes.csv"])
    if (!parsed.ok) throw new Error("notes.csv is not a CSV file")
    const [headings, ...rows] = parsed.value
    expect(headings).toEqual(["ID", "Заголовок", "Текст", "ID меток", "Создана", "Изменена"])
    // The deleted note stays out, as it does in the JSON file.
    expect(rows.map((row) => row[1]).sort()).toEqual(["Groceries", "Plain", "Plan"])
    const plan = rows.find((row) => row[1] === "Plan")!
    expect(plan[3].split(" ").sort()).toEqual([...source.tagIds].sort())
    expect(new Date(plan[4]).toISOString()).toBe(plan[4])

    const exported = await sql`
      SELECT actor_user_id, details FROM audit_events
      WHERE group_id = ${source.groupId} AND event_kind = 'group.exported'
    `
    expect([...exported]).toEqual([{ actorUserId: source.owner, details: { format: "csv" } }])
  })
})

Deno.test("a refused file, a file over the plan and a failure halfway write nothing", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as Record<string, unknown>
    const before = await counts(sql)
    const porter = new PostgresGroupPorter(sql, PORTABLE_AGGREGATES)
    const attempt = async (
      run: () => Promise<unknown>,
      // deno-lint-ignore no-explicit-any
      kind: new (...args: any[]) => Error,
    ) => {
      await expect(run()).rejects.toThrow(kind)
      expect(await counts(sql)).toEqual(before)
    }

    await attempt(
      () =>
        porter.importGroup({ file: { ...file, version: 99 }, name: null }, source.owner, NO_CAP),
      GroupImportError,
    )
    await attempt(
      () =>
        porter.importGroup(
          { file: { ...file, aggregates: { notes: [{ title: "No id" }] } }, name: null },
          source.owner,
          NO_CAP,
        ),
      GroupImportError,
    )
    await attempt(
      () => porter.importGroup({ file, name: null }, source.owner, { maxNotes: 2 }),
      PlanError,
    )
    await expect(
      porter.importGroup({ file, name: null }, source.owner, {
        maxNotes: null,
        maxTransactions: 2,
      }),
    ).rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED", entitlement: "maxTransactions" })
    expect(await counts(sql)).toEqual(before)
    // Entries and transfers count together: three entries and two transfers each fit a cap of
    // four, but not both.
    await expect(
      porter.importGroup({ file, name: null }, source.owner, {
        maxNotes: null,
        maxTransactions: 4,
      }),
    ).rejects.toMatchObject({
      code: "PLAN_LIMIT_REACHED",
      entitlement: "maxTransactions",
      limit: 4,
    })
    expect(await counts(sql)).toEqual(before)
    // An aggregate that fails after the group and the tags are written takes them back with it.
    let reached = false
    const failing = portable({
      ...tagPortable,
      kind: "notes",
      check: undefined,
      parse: (value) => value as { id: string },
      write: () => {
        reached = true
        return Promise.reject(new Error("disk full"))
      },
    })
    await attempt(
      () =>
        new PostgresGroupPorter(sql, [tagPortable, ...PRODUCT_AGGREGATES, failing]).importGroup(
          { file, name: null },
          source.owner,
          NO_CAP,
        ),
      Error,
    )
    expect(reached).toBe(true)
  })
})

Deno.test("an import refuses entries that name an account or a category the file lacks, an expense in an income category, or two amounts in one currency that differ, and writes nothing", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    const [main] = source.accountIds
    const bonus = source.categoryIds[2]
    const food = source.categoryIds[0]
    const expense = {
      id: uuidV7(),
      accountId: main,
      categoryId: food,
      kind: 1,
      accountAmount: -100,
      amount: -100,
      currency: "USD",
      converted: false,
      memo: "",
      date: "2026-11-03",
      createdAt: "2026-11-03T10:00:00.000Z",
      updatedAt: "2026-11-03T10:00:00.000Z",
    }
    const entries = [
      expense,
      { ...expense, id: uuidV7(), accountId: uuidV7() },
      { ...expense, id: uuidV7(), categoryId: uuidV7() },
      { ...expense, id: uuidV7(), categoryId: bonus },
      { ...expense, id: uuidV7(), accountAmount: -200 },
      { ...expense, id: uuidV7(), converted: true },
    ]
    const broken = { ...file, aggregates: { ...file.aggregates, transactions: entries } }
    const before = await counts(sql)
    const porter = new PostgresGroupPorter(sql, PORTABLE_AGGREGATES)

    const refused = await porter.importGroup({ file: broken, name: null }, source.owner, NO_CAP)
      .then(() => null, (error) => error)

    expect(refused).toBeInstanceOf(GroupImportError)
    expect((refused as GroupImportError).total).toBe(5)
    expect(
      (refused as GroupImportError).problems.map((problem) =>
        problem.kind === "invalid" && [problem.where, problem.place, problem.issue]
      ),
    ).toEqual([
      [
        "Entry 2",
        { part: "transactions", index: 2 },
        { code: "notFound", field: "accountId" },
      ],
      [
        "Entry 3",
        { part: "transactions", index: 3 },
        { code: "notFound", field: "categoryId" },
      ],
      [
        "Entry 4",
        { part: "transactions", index: 4 },
        { code: "kindMismatch", field: "categoryId" },
      ],
      [
        "Entry 5",
        { part: "transactions", index: 5 },
        { code: "mismatch", field: "accountAmount" },
      ],
      [
        "Entry 6",
        { part: "transactions", index: 6 },
        { code: "mismatch", field: "accountAmount" },
      ],
    ])
    expect(await counts(sql)).toEqual(before)

    // The same file without the broken entries imports, the first one with it.
    const fixed = { ...file, aggregates: { ...file.aggregates, transactions: [expense] } }
    const result = await porter.importGroup({ file: fixed, name: null }, source.owner, NO_CAP)
    expect(result.parts.find((part) => part.kind === "transactions")?.count).toBe(1)
  })
})

Deno.test("an import refuses transfers that name an account the file lacks, the same account twice, or two amounts in one currency that differ, and writes nothing", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    const [main, cash] = source.accountIds
    const trip = {
      id: uuidV7(),
      fromAccountId: main,
      toAccountId: cash,
      sentAmount: 10000,
      receivedAmount: 15000,
      converted: true,
      memo: "",
      date: "2026-11-03",
      createdAt: "2026-11-03T10:00:00.000Z",
      updatedAt: "2026-11-03T10:00:00.000Z",
    }
    // A second USD account, so a transfer in one currency has somewhere to go.
    const savings = {
      ...file.aggregates.accounts[0],
      id: uuidV7(),
      name: "Savings",
      isDefault: false,
    }
    const oneCurrency = {
      ...trip,
      id: uuidV7(),
      toAccountId: savings.id,
      receivedAmount: 10000,
      converted: false,
    }
    const transfers = [
      trip,
      { ...trip, id: uuidV7(), toAccountId: uuidV7() },
      { ...trip, id: uuidV7(), toAccountId: main },
      { ...oneCurrency, id: uuidV7(), receivedAmount: 9000 },
      oneCurrency,
    ]
    const aggregates = {
      ...file.aggregates,
      accounts: [...file.aggregates.accounts, savings],
      transfers,
    }
    const before = await counts(sql)
    const porter = new PostgresGroupPorter(sql, PORTABLE_AGGREGATES)

    const refused = await porter.importGroup(
      { file: { ...file, aggregates }, name: null },
      source.owner,
      NO_CAP,
    ).then(() => null, (error) => error)

    expect(refused).toBeInstanceOf(GroupImportError)
    expect((refused as GroupImportError).total).toBe(3)
    expect(
      (refused as GroupImportError).problems.map((problem) =>
        problem.kind === "invalid" && [problem.where, problem.place, problem.issue]
      ),
    ).toEqual([
      ["Transfer 2", { part: "transfers", index: 2 }, { code: "notFound", field: "toAccountId" }],
      [
        "Transfer 3",
        { part: "transfers", index: 3 },
        { code: "sameAccount", field: "toAccountId" },
      ],
      [
        "Transfer 4",
        { part: "transfers", index: 4 },
        { code: "mismatch", field: "receivedAmount" },
      ],
    ])
    expect(await counts(sql)).toEqual(before)

    // The same file without the broken transfers imports, both good ones with it.
    const fixed = { ...file, aggregates: { ...aggregates, transfers: [trip, oneCurrency] } }
    const result = await porter.importGroup({ file: fixed, name: null }, source.owner, NO_CAP)
    expect(result.parts.find((part) => part.kind === "transfers")?.count).toBe(2)
  })
})

/**
 * Gives the seeded household a 400.00 EUR limit on Food from October, a removed limit on
 * Groceries from November, envelopes from November, and 25.00 EUR moved from Food to Groceries.
 */
async function seedBudgets(sql: postgres.Sql, source: Awaited<ReturnType<typeof seed>>) {
  const { groupId, owner } = source
  const [food, groceries] = source.categoryIds
  await sql`
    INSERT INTO budgets (id, group_id, category_id, month, amount, currency, change_sequence,
      created_by_user_id, updated_by_user_id)
    VALUES (${uuidV7()}, ${groupId}, ${food}, '2026-10-01', 40000, 'EUR', 1, ${owner}, ${owner}),
      (${uuidV7()}, ${groupId}, ${groceries}, '2026-11-01', NULL, NULL, 1, ${owner}, ${owner})
  `
  await sql`
    INSERT INTO budget_methods (id, group_id, month, method, change_sequence, created_by_user_id,
      updated_by_user_id)
    VALUES (${uuidV7()}, ${groupId}, '2026-11-01', 2, 1, ${owner}, ${owner})
  `
  await sql`
    INSERT INTO budget_moves (id, group_id, month, from_category_id, to_category_id, amount,
      currency, change_sequence, created_by_user_id)
    VALUES (${uuidV7()}, ${groupId}, '2026-11-01', ${food}, ${groceries}, 2500, 'EUR', 1, ${owner})
  `
}

/** A household's budget rows, methods and envelope moves, with categories by name. */
async function budgetContents(sql: postgres.Sql, groupId: string) {
  const budgets = await sql`
    SELECT c.name AS category, to_char(b.month, 'YYYY-MM') AS month, b.amount::text AS amount,
      b.currency
    FROM budgets b JOIN categories c ON c.id = b.category_id AND c.group_id = b.group_id
    WHERE b.group_id = ${groupId} ORDER BY b.month
  `
  const methods = await sql`
    SELECT to_char(month, 'YYYY-MM') AS month, method FROM budget_methods
    WHERE group_id = ${groupId} ORDER BY month
  `
  const moves = await sql`
    SELECT f.name AS from_category, t.name AS to_category, to_char(m.month, 'YYYY-MM') AS month,
      m.amount::text AS amount, m.currency
    FROM budget_moves m
    JOIN categories f ON f.id = m.from_category_id AND f.group_id = m.group_id
    JOIN categories t ON t.id = m.to_category_id AND t.group_id = m.group_id
    WHERE m.group_id = ${groupId} ORDER BY m.month, f.name, t.name
  `
  return { budgets: [...budgets], methods: [...methods], moves: [...moves] }
}

Deno.test("an export imported by another person gives the same budget limits, methods and envelope moves under new ids, naming the copy's categories", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    await seedBudgets(sql, source)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    expect(file.aggregates.budgets.map(({ month, amount, currency }) => ({
      month,
      amount,
      currency,
    }))).toEqual([
      { month: "2026-10", amount: 40000, currency: "EUR" },
      { month: "2026-11", amount: null, currency: null },
    ])

    const importer = await insertUser(sql)
    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: null },
      importer,
      NO_CAP,
    )
    const copy = result.group.id

    const parts = new Map(result.parts.map((part) => [part.kind, part.count]))
    expect([parts.get("budgets"), parts.get("budgetMethods"), parts.get("budgetMoves")]).toEqual(
      [2, 1, 1],
    )
    expect(await budgetContents(sql, copy)).toEqual({
      budgets: [
        { category: "Food", month: "2026-10", amount: "40000", currency: "EUR" },
        { category: "Groceries", month: "2026-11", amount: null, currency: null },
      ],
      methods: [{ month: "2026-11", method: 2 }],
      moves: [{
        fromCategory: "Food",
        toCategory: "Groceries",
        month: "2026-11",
        amount: "2500",
        currency: "EUR",
      }],
    })
    expect(await budgetContents(sql, copy)).toEqual(await budgetContents(sql, source.groupId))
    const ids = await sql<{ id: string; createdByUserId: number }[]>`
      SELECT id, created_by_user_id FROM budgets WHERE group_id = ${copy}
      UNION ALL SELECT id, created_by_user_id FROM budget_methods WHERE group_id = ${copy}
      UNION ALL SELECT id, created_by_user_id FROM budget_moves WHERE group_id = ${copy}
    `
    const fileIds = ["budgets", "budgetMethods", "budgetMoves"].flatMap((kind) =>
      file.aggregates[kind].map((entry) => entry.id)
    )
    expect(ids).toHaveLength(4)
    for (const row of ids) {
      expect(fileIds).not.toContain(row.id)
      expect(row.createdByUserId).toBe(importer)
    }
  })
})

Deno.test("an export imports when a category with a limit and an envelope move switched to income: the import skips the limit, which the reads ignore, and keeps the move, whose expense side still counts", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    await seedBudgets(sql, source)
    const { groupId, owner } = source
    const categories = new PostgresCategoryRepository(sql)
    const gifts = uuidV7()
    const fields = {
      groupId,
      id: gifts,
      name: "Gifts",
      icon: "tag" as CategoryIcon,
      color: "#c2410c",
      parentId: null,
    }
    await categories.create({ ...fields, kind: CategoryKind.EXPENSE, allowance: null }, owner)
    await sql`
      INSERT INTO budgets (id, group_id, category_id, month, amount, currency, change_sequence,
        created_by_user_id, updated_by_user_id)
      VALUES (${uuidV7()}, ${groupId}, ${gifts}, '2026-11-01', 9000, 'EUR', 1, ${owner}, ${owner})
    `
    await sql`
      INSERT INTO budget_moves (id, group_id, month, from_category_id, to_category_id, amount,
        currency, change_sequence, created_by_user_id)
      VALUES (${uuidV7()}, ${groupId}, '2026-11-01', ${source.categoryIds[0]}, ${gifts}, 700,
        'EUR', 1, ${owner})
    `
    // The app allows the switch: Gifts has no entries, only a limit and an envelope move.
    await categories.update({ ...fields, kind: CategoryKind.INCOME, expectedVersion: 1 }, owner)
    const file = await exportAs(sql, groupId, owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    expect([file.aggregates.budgets.length, file.aggregates.budgetMoves.length]).toEqual([3, 2])

    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: null },
      await insertUser(sql),
      NO_CAP,
    )
    const [kind] = await sql<{ kind: CategoryKind }[]>`
      SELECT kind FROM categories WHERE group_id = ${result.group.id} AND name = 'Gifts'
    `
    expect(kind).toEqual({ kind: CategoryKind.INCOME })
    expect(await budgetContents(sql, result.group.id)).toEqual({
      budgets: [
        { category: "Food", month: "2026-10", amount: "40000", currency: "EUR" },
        { category: "Groceries", month: "2026-11", amount: null, currency: null },
      ],
      methods: [{ month: "2026-11", method: 2 }],
      moves: [
        {
          fromCategory: "Food",
          toCategory: "Gifts",
          month: "2026-11",
          amount: "700",
          currency: "EUR",
        },
        {
          fromCategory: "Food",
          toCategory: "Groceries",
          month: "2026-11",
          amount: "2500",
          currency: "EUR",
        },
      ],
    })
  })
})

Deno.test("an import refuses repeated budget months, budgets and envelope moves naming a missing category, and writes nothing", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    await seedBudgets(sql, source)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    const [budget] = file.aggregates.budgets
    const [method] = file.aggregates.budgetMethods
    const [move] = file.aggregates.budgetMoves
    const bonus = source.categoryIds[2]
    const before = await counts(sql)
    const porter = new PostgresGroupPorter(sql, PORTABLE_AGGREGATES)
    const refusedWith = async (aggregates: Record<string, unknown>) => {
      const refused = await porter.importGroup(
        { file: { ...file, aggregates: { ...file.aggregates, ...aggregates } }, name: null },
        source.owner,
        NO_CAP,
      ).then(() => null, (error) => error)
      expect(refused).toBeInstanceOf(GroupImportError)
      expect(await counts(sql)).toEqual(before)
      return (refused as GroupImportError).problems.map((problem) =>
        problem.kind === "invalid" && [problem.where, problem.place, problem.issue]
      )
    }

    expect(
      await refusedWith({
        budgets: [...file.aggregates.budgets, { ...budget, id: uuidV7() }],
        budgetMethods: [method, { ...method, id: uuidV7(), method: 1 }],
      }),
    ).toEqual([
      ["Budget 3", { part: "budgets", index: 3 }, { code: "duplicate", field: "month" }],
      [
        "Budget method 2",
        { part: "budgetMethods", index: 2 },
        { code: "duplicate", field: "month" },
      ],
    ])
    expect(
      await refusedWith({
        budgets: [
          budget,
          { ...budget, id: uuidV7(), categoryId: uuidV7() },
          { ...budget, id: uuidV7(), categoryId: bonus },
        ],
      }),
    ).toEqual([
      ["Budget 2", { part: "budgets", index: 2 }, { code: "notFound", field: "categoryId" }],
    ])
    expect(
      await refusedWith({ budgetMoves: [move, { ...move, id: uuidV7(), toCategoryId: uuidV7() }] }),
    ).toEqual([
      [
        "Budget move 2",
        { part: "budgetMoves", index: 2 },
        { code: "notFound", field: "toCategoryId" },
      ],
    ])
  })
})

/**
 * Repeating rules in `source`'s household: rent made through November with a skipped date and a
 * stated account amount, a paused yearly bonus with a count on the archived account, an expense
 * whose category switched to income while it had no entries (which the app allows), and one in
 * the trash, which stays behind.
 */
async function seedRules(sql: postgres.Sql, source: Awaited<ReturnType<typeof seed>>) {
  const { groupId, owner } = source
  const [main, tripCash] = source.accountIds
  const [food, , bonus] = source.categoryIds
  const rule = (
    refs: { accountId: string; categoryId: string },
    fields: {
      kind: number
      amount: number
      accountAmount: number | null
      currency: string
      memo: string
      rrule: string
      startDate: string
      endDate: string | null
      count: number | null
      skippedDates: string
      madeThrough: string | null
      pausedReason: number | null
    },
    deleted = false,
  ) =>
    sql`
      INSERT INTO recurring_rules (id, group_id, account_id, category_id, kind, amount,
        account_amount, currency, memo, rrule, start_date, end_date, count, skipped_dates,
        made_through, paused_reason, version, change_sequence, created_by_user_id,
        updated_by_user_id, deleted_at)
      VALUES (${uuidV7()}, ${groupId}, ${refs.accountId}, ${refs.categoryId}, ${fields.kind},
        ${fields.amount}, ${fields.accountAmount}, ${fields.currency}, ${fields.memo},
        ${fields.rrule}, ${fields.startDate}, ${fields.endDate}, ${fields.count},
        ${fields.skippedDates}::date[], ${fields.madeThrough}, ${fields.pausedReason}, 4, 1,
        ${owner}, ${owner}, ${deleted ? new Date() : null})
    `
  const rent = {
    kind: 1,
    amount: 120000,
    accountAmount: 130000,
    currency: "EUR",
    memo: "Rent",
    rrule: "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1",
    startDate: "2026-10-01",
    endDate: "2027-09-30",
    count: null,
    skippedDates: "{2026-12-01}",
    madeThrough: "2026-11-01",
    pausedReason: null,
  }
  await rule({ accountId: main, categoryId: food }, rent)
  await rule({ accountId: tripCash, categoryId: bonus }, {
    kind: 2,
    amount: 500,
    accountAmount: null,
    currency: "JPY",
    memo: "Bonus",
    rrule: "FREQ=YEARLY;INTERVAL=1",
    startDate: "2026-06-15",
    endDate: null,
    count: 3,
    skippedDates: "{}",
    madeThrough: "2026-06-15",
    pausedReason: 2,
  })
  await rule({ accountId: main, categoryId: bonus }, {
    ...rent,
    currency: "USD",
    accountAmount: 999,
    memo: "Switched",
    rrule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO",
    endDate: null,
    skippedDates: "{}",
    madeThrough: null,
  })
  await rule({ accountId: main, categoryId: food }, { ...rent, memo: "Binned" }, true)
}

/** A household's live rules, with their account and category by name, as two can be compared. */
async function ruleContents(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql`
      SELECT a.name AS account, c.name AS category, r.kind, r.amount::text AS amount,
        r.account_amount::text AS account_amount, r.currency, r.memo, r.rrule,
        to_char(r.start_date, 'YYYY-MM-DD') AS start_date,
        to_char(r.end_date, 'YYYY-MM-DD') AS end_date, r.count,
        ARRAY(SELECT to_char(d, 'YYYY-MM-DD') FROM unnest(r.skipped_dates) AS d ORDER BY d)
          AS skipped_dates,
        to_char(r.made_through, 'YYYY-MM-DD') AS made_through, r.paused_reason, r.created_at,
        r.updated_at
      FROM recurring_rules r
      JOIN accounts a ON a.id = r.account_id AND a.group_id = r.group_id
      JOIN categories c ON c.id = r.category_id AND c.group_id = r.group_id
      WHERE r.group_id = ${groupId} AND r.deleted_at IS NULL ORDER BY r.memo
    `,
  ]
}

Deno.test("an export imported by another person gives the same repeating entries under new ids, naming the copy's accounts and categories, made through the same day and paused as they were; a deleted one and another household's stay behind", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    await seedRules(sql, source)
    const neighbour = await seed(sql)
    await seedRules(sql, neighbour)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    expect(file.aggregates.recurringRules.map((rule) => rule.memo)).toEqual([
      "Rent",
      "Bonus",
      "Switched",
    ])
    const neighbourRules = await sql<{ id: string }[]>`
      SELECT id FROM recurring_rules WHERE group_id = ${neighbour.groupId}
    `
    expect(neighbourRules).toHaveLength(4)
    const exported = file.aggregates.recurringRules.map((rule) => rule.id)
    for (const { id } of neighbourRules) expect(exported).not.toContain(id)

    const importer = await insertUser(sql)
    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: null },
      importer,
      NO_CAP,
    )
    const copy = result.group.id
    expect(result.parts.find((part) => part.kind === "recurringRules")).toMatchObject({
      count: 3,
      one: "repeating entry",
      other: "repeating entries",
    })
    const rules = await ruleContents(sql, copy)
    expect(rules.map(({ memo, account, category, madeThrough, pausedReason, skippedDates }) => ({
      memo,
      account,
      category,
      madeThrough,
      pausedReason,
      skippedDates,
    }))).toEqual([
      {
        memo: "Bonus",
        account: "Trip cash",
        category: "Bonus",
        madeThrough: "2026-06-15",
        pausedReason: 2,
        skippedDates: [],
      },
      {
        memo: "Rent",
        account: "Main",
        category: "Food",
        madeThrough: "2026-11-01",
        pausedReason: null,
        skippedDates: ["2026-12-01"],
      },
      {
        memo: "Switched",
        account: "Main",
        category: "Bonus",
        madeThrough: null,
        pausedReason: null,
        skippedDates: [],
      },
    ])
    expect(rules).toEqual(await ruleContents(sql, source.groupId))

    const written = await sql<
      { id: string; version: number; createdByUserId: number; updatedByUserId: number }[]
    >`
      SELECT id, version, created_by_user_id, updated_by_user_id FROM recurring_rules
      WHERE group_id = ${copy}
    `
    const fileIds = file.aggregates.recurringRules.map((rule) => rule.id)
    expect(written).toHaveLength(3)
    for (const row of written) {
      expect(fileIds).not.toContain(row.id)
      expect(row).toMatchObject({
        version: 1,
        createdByUserId: importer,
        updatedByUserId: importer,
      })
    }
  })
})

Deno.test("an import refuses repeating entries that name an account or a category the file lacks, or more than the plan allows, and writes nothing", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    await seedRules(sql, source)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    const importer = await insertUser(sql)
    const porter = new PostgresGroupPorter(sql, PORTABLE_AGGREGATES)
    const before = await counts(sql)
    const [rent] = file.aggregates.recurringRules
    const refusedWith = async (recurringRules: unknown[]) => {
      const refused = await porter.importGroup(
        { file: { ...file, aggregates: { ...file.aggregates, recurringRules } }, name: null },
        importer,
        NO_CAP,
      ).then(() => null, (error) => error)
      expect(refused).toBeInstanceOf(GroupImportError)
      expect(await counts(sql)).toEqual(before)
      return (refused as GroupImportError).problems.map((problem) =>
        problem.kind === "invalid" && [problem.where, problem.place, problem.issue]
      )
    }
    expect(
      await refusedWith([
        rent,
        { ...rent, id: uuidV7(), accountId: uuidV7() },
        { ...rent, id: uuidV7(), categoryId: uuidV7() },
      ]),
    ).toEqual([
      [
        "Repeating entry 2",
        { part: "recurringRules", index: 2 },
        { code: "notFound", field: "accountId" },
      ],
      [
        "Repeating entry 3",
        { part: "recurringRules", index: 3 },
        { code: "notFound", field: "categoryId" },
      ],
    ])
    // A rule the database would refuse is refused by the file's check first.
    const [count] = await refusedWith([{ ...rent, endDate: "2027-01-01", count: 3 }])
    expect(count && count.slice(0, 2)).toEqual([
      "Repeating entry 1",
      { part: "recurringRules", index: 1 },
    ])

    await expect(
      porter.importGroup({ file, name: null }, importer, {
        maxNotes: null,
        maxRecurringRules: 2,
      }),
    ).rejects.toMatchObject({
      code: "PLAN_LIMIT_REACHED",
      entitlement: "maxRecurringRules",
      limit: 2,
    })
    expect(await counts(sql)).toEqual(before)
  })
})

/** Two live goals, one with no target date, and a deleted one, in `groupId`, by its owner. */
async function seedGoals(sql: postgres.Sql, groupId: string, owner: number) {
  const goals = new PostgresGoalRepository(sql)
  const van = { groupId, id: uuidV7(), name: "Van fund", targetAmount: 2_000_000 }
  await goals.create(
    { ...van, savedAmount: 150_000, currency: "NZD", targetDate: "2027-06-30" },
    owner,
  )
  await goals.create({
    groupId,
    id: uuidV7(),
    name: "Rainy day",
    targetAmount: 100_000,
    savedAmount: 250_000,
    currency: "JPY",
    targetDate: null,
  }, owner)
  const gone = uuidV7()
  await goals.create({
    groupId,
    id: gone,
    name: "Binned goal",
    targetAmount: 1,
    savedAmount: 0,
    currency: "EUR",
    targetDate: null,
  }, owner)
  await goals.delete({ groupId, id: gone, expectedVersion: 1 }, owner)
}

/** Every field of the goals of `groupId` a file carries, without the id, by name. */
async function goalContents(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql`
      SELECT name, target_amount::text AS target_amount, saved_amount::text AS saved_amount,
        currency, to_char(target_date, 'YYYY-MM-DD') AS target_date, created_at, updated_at,
        deleted_at IS NOT NULL AS deleted
      FROM goals WHERE group_id = ${groupId} ORDER BY name
    `,
  ]
}

Deno.test("an export imported by another person gives the same goals, every field kept, under new ids; a deleted one and another household's stay behind", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    await seedGoals(sql, source.groupId, source.owner)
    const neighbour = await seed(sql)
    await seedGoals(sql, neighbour.groupId, neighbour.owner)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    expect(file.aggregates.goals.map((goal) => goal.name)).toEqual(["Van fund", "Rainy day"])
    expect(Object.keys(file.aggregates.goals[0]).sort()).toEqual([
      "createdAt",
      "currency",
      "id",
      "name",
      "savedAmount",
      "targetAmount",
      "targetDate",
      "updatedAt",
    ])

    const importer = await insertUser(sql)
    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: null },
      importer,
      NO_CAP,
    )
    const copy = result.group.id
    expect(result.parts.find((part) => part.kind === "goals")).toMatchObject({
      count: 2,
      one: "goal",
      other: "goals",
    })
    const kept = await goalContents(sql, copy)
    expect(kept).toEqual((await goalContents(sql, source.groupId)).filter((goal) => !goal.deleted))
    expect(kept.map(({ name, targetAmount, savedAmount, currency, targetDate }) => ({
      name,
      targetAmount,
      savedAmount,
      currency,
      targetDate,
    }))).toEqual([
      {
        name: "Rainy day",
        targetAmount: "100000",
        savedAmount: "250000",
        currency: "JPY",
        targetDate: null,
      },
      {
        name: "Van fund",
        targetAmount: "2000000",
        savedAmount: "150000",
        currency: "NZD",
        targetDate: "2027-06-30",
      },
    ])

    const written = await sql<
      {
        id: string
        version: number
        createdByUserId: number
        updatedByUserId: number
        changeSequence: string
      }[]
    >`
      SELECT id, version, created_by_user_id, updated_by_user_id,
        change_sequence::text AS change_sequence
      FROM goals WHERE group_id = ${copy}
    `
    const fileIds = file.aggregates.goals.map((goal) => goal.id)
    const neighbourIds = (await sql<{ id: string }[]>`
      SELECT id FROM goals WHERE group_id = ${neighbour.groupId}
    `).map((row) => row.id)
    for (const id of neighbourIds) expect(fileIds).not.toContain(id)
    // The import is one change of the new group, and every goal is stamped with it.
    const [{ current }] = await sql<{ current: string }[]>`
      SELECT (next_change_sequence - 1)::text AS current FROM groups WHERE id = ${copy}
    `
    expect(written).toHaveLength(2)
    for (const row of written) {
      expect(fileIds).not.toContain(row.id)
      expect(row).toMatchObject({
        version: 1,
        createdByUserId: importer,
        updatedByUserId: importer,
        changeSequence: current,
      })
    }
  })
})

Deno.test("an import refuses goals past the household cap, a goal a create would refuse, or a field a goal lacks, and writes nothing; a file with no goals imports none", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    await seedGoals(sql, source.groupId, source.owner)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, Record<string, unknown>[]>
    }
    const importer = await insertUser(sql)
    const porter = new PostgresGroupPorter(sql, PORTABLE_AGGREGATES)
    const before = await counts(sql)
    const [van] = file.aggregates.goals
    const refusedWith = async (goals: unknown) => {
      const refused = await porter.importGroup(
        { file: { ...file, aggregates: { ...file.aggregates, goals } }, name: null },
        importer,
        NO_CAP,
      ).then(() => null, (error) => error)
      expect(refused).toBeInstanceOf(GroupImportError)
      expect(await counts(sql)).toEqual(before)
      return (refused as GroupImportError).problems.map((problem) =>
        problem.kind === "invalid" && [problem.where, problem.problem, problem.place]
      )
    }

    const many = Array.from({ length: GOAL_MAX_PER_GROUP + 1 }, () => ({ ...van, id: uuidV7() }))
    expect(await refusedWith(many)).toEqual([[
      "Goals",
      `the file holds ${
        GOAL_MAX_PER_GROUP + 1
      } goals, and a household holds at most ${GOAL_MAX_PER_GROUP}`,
      { part: "goals" },
    ]])
    expect(await refusedWith([van, { ...van, id: uuidV7(), savedAmount: -1 }])).toEqual([[
      "Goal 2",
      "the saved amount is not valid",
      { part: "goals", index: 2 },
    ]])
    expect(await refusedWith([{ ...van, version: 4 }])).toEqual([[
      "Goal 1",
      `it holds "version", which a goal does not have`,
      { part: "goals", index: 1 },
    ]])
    expect(await refusedWith([{ ...van, name: "x".repeat(GOAL_NAME_MAX_LENGTH + 1) }]))
      .toHaveLength(1)
    expect(await refusedWith({ van })).toHaveLength(1)

    // A file written before goals were exported has no `goals` key.
    const { goals: _, ...older } = file.aggregates
    const result = await porter.importGroup(
      { file: { ...file, aggregates: older }, name: null },
      importer,
      NO_CAP,
    )
    expect(await goalContents(sql, result.group.id)).toEqual([])
  })
})

Deno.test("ten exports whose readers stopped leave the pool free, and a long group pages whole", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    // More notes than one page holds, so each export reads its notes in two queries.
    const extra = Array.from({ length: 600 }, (_, index) => ({
      id: uuidV7(),
      title: `Extra ${index}`,
      body: "",
      tagIds: [],
      createdAt: "2026-10-01T09:00:00.000Z",
      updatedAt: "2026-10-01T09:00:00.000Z",
    }))
    await sql.begin((tx) =>
      notePortable.write(tx, extra, {
        groupId: source.groupId,
        actorId: source.owner,
        changeSequence: "1",
        newIdOf: () => undefined,
      })
    )
    const porter = new PostgresGroupPorter(sql, PORTABLE_AGGREGATES)
    // The pool holds ten connections. Each export is read until its first page of notes, then
    // left hanging, as a download the person stopped.
    for (let reader = 0; reader < 10; reader++) {
      const file = await porter.exportGroup(source.groupId, source.owner)
      const iterator = file.chunks[Symbol.asyncIterator]()
      while (!(await iterator.next()).value?.includes(`"title"`));
    }
    const free = await Promise.race([
      sql`SELECT 1 AS one`.then(() => "free"),
      new Promise((resolve) => setTimeout(() => resolve("exhausted"), 3_000)),
    ])
    expect(free).toBe("free")

    const whole = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: { notes: { id: string }[] }
    }
    const ids = whole.aggregates.notes.map((note) => note.id)
    expect(ids).toHaveLength(603)
    expect(new Set(ids).size).toBe(603)
  })
})

Deno.test("a file carrying another group's real ids leaves that group untouched", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      group: { name: string }
      aggregates: { notes: { title: string }[]; tags: { name: string }[] }
    }
    const rows = async () => ({
      notes: [...await sql`SELECT * FROM notes WHERE group_id = ${source.groupId} ORDER BY id`],
      tags: [...await sql`SELECT * FROM tags WHERE group_id = ${source.groupId} ORDER BY id`],
      links: [
        ...await sql`
        SELECT nt.* FROM note_tags nt JOIN notes n ON n.id = nt.note_id
        WHERE n.group_id = ${source.groupId} ORDER BY nt.note_id, nt.tag_id
      `,
      ],
    })
    const before = await rows()
    // A stranger edits the file, keeping the source's ids, and imports it.
    for (const note of file.aggregates.notes) note.title = `Taken ${note.title}`
    for (const tag of file.aggregates.tags) tag.name = `Taken ${tag.name}`
    const stranger = await insertUser(sql)
    const result = await new PostgresGroupPorter(sql, PORTABLE_AGGREGATES).importGroup(
      { file, name: null },
      stranger,
      NO_CAP,
    )
    expect(await rows()).toEqual(before)
    const titles = await sql<{ title: string }[]>`
      SELECT title FROM notes WHERE group_id = ${result.group.id} ORDER BY title
    `
    expect(titles.map((row) => row.title)).toEqual(["Taken Groceries", "Taken Plain", "Taken Plan"])
  })
})

Deno.test("a former owner who handed the group over and was removed cannot export it", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const heir = await insertUser(sql)
    await sql`
      INSERT INTO group_members (group_id, user_id, role, added_by_user_id)
      VALUES (${source.groupId}, ${heir}, ${GroupRole.ADMIN}, ${source.owner})
    `
    // The hand-over, then the removal: the person was the owner a moment ago.
    await sql`
      UPDATE group_members SET role = ${GroupRole.ADMIN}
      WHERE group_id = ${source.groupId} AND user_id = ${source.owner}
    `
    await sql`
      UPDATE group_members SET role = ${GroupRole.OWNER}
      WHERE group_id = ${source.groupId} AND user_id = ${heir}
    `
    await sql`UPDATE groups SET owner_user_id = ${heir} WHERE id = ${source.groupId}`
    await sql`
      DELETE FROM group_members WHERE group_id = ${source.groupId} AND user_id = ${source.owner}
    `
    const codeOf = (userId: number) =>
      exportAs(sql, source.groupId, userId).then(
        () => "exported",
        (error) => error instanceof GroupError ? error.code : String(error),
      )
    expect(await codeOf(source.owner)).toBe("GROUP_NOT_FOUND")
    expect(await codeOf(heir)).toBe("exported")
  })
})

/** The group files of an API that runs with `NOTES=false`, as its database service builds them. */
const notesOffPorter = (sql: postgres.Sql) => new AppDbBase({ sql, notes: NOTES_OFF }).groupFiles

Deno.test("the admin page lists a group's newest exports, each format as recorded, and no other group's", async () => {
  await withSchema(async (sql) => {
    const { owner, groupId } = await seed(sql)
    const other = await seed(sql)
    const exported = (groupId: string, actorId: number, details: AuditDetails) =>
      writeAuditEvent(sql, { eventKind: GROUP_FILE_EVENTS.exported, actorId, groupId, details })

    expect(await readAdminGroup(sql, groupId)).toMatchObject({ exports: [], exportsMore: false })

    await exported(other.groupId, other.owner, { format: "json" })
    expect((await readAdminGroup(sql, groupId))?.exports).toEqual([])

    await exported(groupId, owner, { format: "json" })
    await exported(groupId, owner, { format: "csv" })
    await exported(groupId, owner, {})
    await exported(groupId, owner, { format: "<b>" })
    const formats = await readAdminGroup(sql, groupId)
    expect(formats?.exports.map((row) => row.format)).toEqual([null, null, "csv", "json"])
    expect(formats?.exports[0].actor.userId).toBe(owner)

    // Ten fit the list; the eleventh pushes the oldest off and says older ones exist.
    for (let row = 0; row < 6; row++) await exported(groupId, owner, { format: "csv" })
    const ten = await readAdminGroup(sql, groupId)
    expect(ten?.exports).toHaveLength(10)
    expect(ten?.exportsMore).toBe(false)

    await exported(groupId, owner, { format: "json" })
    const eleven = await readAdminGroup(sql, groupId)
    expect(eleven?.exports).toHaveLength(10)
    expect(eleven?.exportsMore).toBe(true)
    expect(eleven?.exports[0].format).toBe("json")
  })
})

Deno.test("with the notes off, a group's export file holds its tags and no note, and its spreadsheets no note", async () => {
  await withSchema(async (sql) => {
    const { owner, groupId, tagIds } = await seed(sql)
    const porter = notesOffPorter(sql)

    let text = ""
    for await (const piece of (await porter.exportGroup(groupId, owner)).chunks) text += piece
    const file = JSON.parse(text)
    expect(file.group.name).toBe("Family")
    // Pursekin's own aggregates stay, and so do the tags; only the notes leave.
    expect(Object.keys(file.aggregates)).toContain("accounts")
    expect(Object.keys(file.aggregates)).not.toContain("notes")
    expect(file.aggregates.tags.map((tag: { id: string }) => tag.id).sort()).toEqual(
      [...tagIds].sort(),
    )

    const sheets = await porter.exportGroup(groupId, owner, undefined, { format: "csv" })
    const pieces: BlobPart[] = []
    for await (const piece of sheets.chunks) pieces.push(piece as BlobPart)
    const zip = unzipSync(new Uint8Array(await new Blob(pieces).arrayBuffer()))
    expect(Object.keys(zip).sort()).toEqual([
      "README.txt",
      "accounts.csv",
      "budgets.csv",
      "categories.csv",
      "transactions.csv",
      "transfers.csv",
    ])
  })
})

Deno.test("with the notes off, an import skips a file's notes: it writes the group and its tags, no note, and lists the tags only", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner)
    const before = await counts(sql)
    const porter = notesOffPorter(sql)

    // Pursekin's own parts and the tags are still listed and written; only the notes are skipped.
    const kinds = (parts: { kind: string }[]) => parts.map(({ kind }) => kind)
    const checked = porter.check(file, NO_CAP)
    expect(checked.name).toBe("Family")
    expect(kinds(checked.parts)).toContain("accounts")
    expect(kinds(checked.parts)).not.toContain("notes")
    expect(checked.parts.find((part) => part.kind === "tags")?.count).toBe(2)
    const importer = await insertUser(sql)
    const result = await porter.importGroup(
      { file, name: null, requestId: "req-import" },
      importer,
      NO_CAP,
    )

    expect(kinds(result.parts)).toEqual(kinds(checked.parts))
    const after = await counts(sql)
    expect(after).toMatchObject({
      groups: before.groups + 1,
      notes: before.notes,
      tags: before.tags + 2,
    })
    expect(after.accounts).toBeGreaterThan(before.accounts)
    const copied = await contents(sql, result.group.id)
    expect(copied).toMatchObject({
      notes: [],
      tags: [{ name: "Home", color: "#1d4ed8" }, { name: "Work", color: "#b91c1c" }],
    })
    // The tags are written before the entries, so the entries keep theirs.
    expect(copied.entries.map(({ tags }) => tags)).toEqual([[], ["Home", "Work"], ["Work"]])
  })
})

Deno.test("with the notes off, an import still refuses a part this app has never known", async () => {
  await withSchema(async (sql) => {
    const source = await seed(sql)
    const file = await exportAs(sql, source.groupId, source.owner) as {
      aggregates: Record<string, unknown>
    }
    file.aggregates.invoices = []

    expect(() => notesOffPorter(sql).check(file, NO_CAP)).toThrow(GroupImportError)
  })
})
