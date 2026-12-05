/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import { ADMIN_ENTRIES_HOUSEHOLD_LIMIT } from "@domain/transactions"
import { readAdminEntries } from "@server/transactions/admin-entries.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { createAdminEntriesRoutes } from "../../apps/api/routes/admin/entries.ts"
import { insertUser, withSchema } from "./group-team.ts"

/**
 * The operator's entries read against a real Postgres built from schema.sql: counts by month and
 * household, deleted entries left out, the household order and limit, and no amount or memo in
 * the answer. The route's 404 for anyone below operator is in `apps/api/routes/admin/`. Needs
 * `DB_*` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

// Not the day the test runs, and its six months cross a new year.
const TODAY = `2027-01-13`
const MONTHS = [`2026-08`, `2026-09`, `2026-10`, `2026-11`, `2026-12`, `2027-01`]
const MEMO = `SECRET-MEMO-197`
const AMOUNT = 987654321
const TAG = `SECRET-TAG-417`

/** A household with one account and one category, written straight to the tables. */
async function household(sql: postgres.Sql, name: string) {
  const owner = await insertUser(sql)
  const groupId = uuidV7()
  const accountId = uuidV7()
  const categoryId = uuidV7()
  await sql`INSERT INTO groups (id, name, owner_user_id) VALUES (${groupId}, ${name}, ${owner})`
  await sql`
    INSERT INTO accounts (id, group_id, name, kind, currency, change_sequence)
    VALUES (${accountId}, ${groupId}, 'Main', 1, 'USD', 1)
  `
  await sql`
    INSERT INTO categories (id, group_id, name, kind, icon, color, change_sequence)
    VALUES (${categoryId}, ${groupId}, 'Therapy', 1, 'utensils', '#c2410c', 1)
  `
  /** Writes `count` expenses dated `date`, deleted ones when told so, and returns their ids. */
  const entries = async (date: string, count = 1, deleted = false) => {
    const rows = await sql<{ id: string }[]>`
      INSERT INTO transactions (
        id, group_id, account_id, category_id, kind, account_amount, amount, currency, memo, date,
        change_sequence, created_by_user_id, deleted_at
      )
      SELECT
        uuidv7(), ${groupId}, ${accountId}, ${categoryId}, 1, ${-AMOUNT},
        ${-AMOUNT}, 'USD', ${MEMO}, ${date}::date, n, ${owner},
        CASE WHEN ${deleted}::boolean THEN now() END
      FROM generate_series(1, ${count}::int) AS n
      RETURNING id
    `
    return rows.map((row) => row.id)
  }
  let tags = 0
  /** Writes `count` new tags named after `TAG` and links each to every entry of `ids`. */
  const tag = async (ids: string[], count = 1) => {
    for (let i = 0; i < count; i++) {
      const n = ++tags
      const tagId = uuidV7()
      await sql`
        INSERT INTO tags (id, group_id, name, change_sequence)
        VALUES (${tagId}, ${groupId}, ${`${TAG} ${n}`}, ${n})
      `
      for (const id of ids) {
        await sql`INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (${id}, ${tagId})`
      }
    }
  }
  return { groupId, accountId, categoryId, owner, entries, tag }
}

Deno.test("the operator's entries read of an empty ledger has six zero months, no household and no last entry", async () => {
  await withSchema(async (sql) => {
    await household(sql, "Quiet")

    expect(await readAdminEntries(sql, TODAY)).toEqual({
      entries: 0,
      households: 0,
      taggedEntries: 0,
      lastEntryDate: null,
      months: MONTHS.map((month) => ({ month, entries: 0, households: 0 })),
      topHouseholds: [],
    })
  })
})

Deno.test("the operator's entries read counts live entries by month and household, and carries no amount, memo or reference", async () => {
  await withSchema(async (sql) => {
    const home = await household(sql, "Home")
    await home.entries(`2027-01-05`)
    await home.entries(`2027-01-10`)
    await home.entries(`2026-10-01`, 3)
    // Deleted entries count nowhere, not even as the latest day.
    await home.entries(`2027-01-12`, 2, true)
    await home.entries(`2026-09-15`, 1, true)
    // A household whose entries all lie before the six months still shows, with zero months.
    const old = await household(sql, "Old")
    await old.entries(`2026-03-15`, 3)
    await old.entries(`2026-07-31`)
    await old.entries(`2027-01-02`, 1, true)

    const overview = await readAdminEntries(sql, TODAY)

    expect(overview).toEqual({
      entries: 9,
      households: 2,
      // No entry here has a tag.
      taggedEntries: 0,
      lastEntryDate: `2027-01-10`,
      months: MONTHS.map((month) => ({
        month,
        entries: { "2026-10": 3, "2027-01": 2 }[month] ?? 0,
        households: month === `2026-10` || month === `2027-01` ? 1 : 0,
      })),
      topHouseholds: [
        {
          groupId: home.groupId,
          groupName: "Home",
          entries: 5,
          taggedEntries: 0,
          months: [0, 0, 3, 0, 0, 2],
          lastEntryDate: `2027-01-10`,
        },
        {
          groupId: old.groupId,
          groupName: "Old",
          entries: 4,
          taggedEntries: 0,
          months: [0, 0, 0, 0, 0, 0],
          lastEntryDate: `2026-07-31`,
        },
      ],
    })
    const route = createAdminEntriesRoutes({
      limit: async (_c, next) => await next(),
      read: () => readAdminEntries(sql, TODAY),
    })
    const response = await route.request(`/entries`)
    expect(response.status).toBe(200)
    const json = await response.text()
    expect(JSON.parse(json)).toEqual(overview)
    for (const text of [JSON.stringify(overview), json]) {
      expect(text).not.toContain(MEMO)
      expect(text).not.toContain(String(AMOUNT))
      expect(text).not.toContain(`USD`)
      expect(text).not.toContain(`Therapy`)
      for (const { accountId, categoryId } of [home, old]) {
        expect(text).not.toContain(accountId)
        expect(text).not.toContain(categoryId)
      }
    }
  })
})

/** The tagged counts of the whole read and of each listed household, by group id. */
async function taggedCounts(sql: postgres.Sql) {
  const overview = await readAdminEntries(sql, TODAY)
  return {
    total: overview.taggedEntries,
    byHousehold: Object.fromEntries(
      overview.topHouseholds.map((row) => [row.groupId, row.taggedEntries]),
    ),
  }
}

Deno.test("the operator's entries read counts an entry with three tags once, and carries no tag name", async () => {
  await withSchema(async (sql) => {
    const home = await household(sql, "Home")
    await home.tag(await home.entries(`2027-01-05`), 3)
    await home.entries(`2027-01-06`, 2)

    const overview = await readAdminEntries(sql, TODAY)

    expect(overview.entries).toBe(3)
    expect(await taggedCounts(sql)).toEqual({ total: 1, byHousehold: { [home.groupId]: 1 } })
    expect(JSON.stringify(overview)).not.toContain(TAG)
  })
})

Deno.test("the operator's entries read never counts a tagged entry in the trash, though it keeps its links", async () => {
  await withSchema(async (sql) => {
    const home = await household(sql, "Home")
    await home.entries(`2027-01-05`)
    await home.tag(await home.entries(`2027-01-06`, 2, true), 2)

    expect(await taggedCounts(sql)).toEqual({ total: 0, byHousehold: { [home.groupId]: 0 } })
  })
})

Deno.test("the operator's entries read counts each household's tagged entries, older than the six months too", async () => {
  await withSchema(async (sql) => {
    const tagged = await household(sql, "Tagged")
    await tagged.tag(await tagged.entries(`2027-01-05`, 2))
    // Before the six months: still in the total and in the household's count.
    await tagged.tag(await tagged.entries(`2026-03-01`))
    await tagged.entries(`2027-01-07`)
    const plain = await household(sql, "Plain")
    await plain.entries(`2027-01-05`, 4)

    expect(await taggedCounts(sql)).toEqual({
      total: 3,
      byHousehold: { [tagged.groupId]: 3, [plain.groupId]: 0 },
    })
  })
})

Deno.test("the operator's entries read ranks households by entries in the six months, then in total, then by id, and stops at the limit", async () => {
  await withSchema(async (sql) => {
    const three = await household(sql, "Three")
    await three.entries(`2026-12-01`, 3)
    // The first day of the six months is in; the day before is not.
    const threeAndOld = await household(sql, "Three and old")
    await threeAndOld.entries(`2026-08-01`, 3)
    await threeAndOld.entries(`2026-07-31`, 2)
    const twins = [await household(sql, "Twin"), await household(sql, "Twin")]
    for (const twin of twins) await twin.entries(`2027-01-13`, 2)
    const ones = []
    for (let i = 0; i < ADMIN_ENTRIES_HOUSEHOLD_LIMIT - 4; i++) {
      const one = await household(sql, `One ${i}`)
      await one.entries(`2026-10-08`)
      ones.push(one.groupId)
    }
    ones.sort()
    // The one household too many: more entries in total than most, none in the six months.
    const old = await household(sql, "Old")
    await old.entries(`2026-01-01`, 4)
    const [lowTwin, highTwin] = twins.map((twin) => twin.groupId).sort()

    const { households, topHouseholds } = await readAdminEntries(sql, TODAY)

    expect(households).toBe(ADMIN_ENTRIES_HOUSEHOLD_LIMIT + 1)
    expect(topHouseholds.map((row) => row.groupId)).toEqual([
      threeAndOld.groupId,
      three.groupId,
      lowTwin,
      highTwin,
      ...ones,
    ])
    expect(topHouseholds.map((row) => row.groupId)).not.toContain(old.groupId)
    expect(topHouseholds[0]).toMatchObject({ entries: 5, months: [3, 0, 0, 0, 0, 0] })
  })
})
