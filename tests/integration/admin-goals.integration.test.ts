/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import { ADMIN_GOALS_HOUSEHOLD_LIMIT } from "@domain/goals"
import { readAdminGoals } from "@server/goals/admin-goals.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { createAdminGoalsRoutes } from "../../apps/api/routes/admin/goals.ts"
import { insertUser, withSchema } from "./group-team.ts"

/**
 * The operator's savings goals read against a real Postgres built from schema.sql: live and
 * deleted goals, goals below, at and past their target, goals with and without a target date, the
 * latest change day in UTC, the household order and limit, and no goal name, amount, currency or
 * target date in the answer. The route's 404 for anyone below operator is in
 * `apps/api/routes/admin/`. Needs `DB_*` (recipe in docs/handoff.md); it fails when they are
 * missing rather than skipping.
 */

const NAME = `SECRET-GOAL-425`
const TARGET = 987654321
const SAVED = 876543219
const CURRENCY = `JPY`
const TARGET_DATE = `2031-07-19`

/** A household and a way to write its goals to the table. */
async function household(sql: postgres.Sql, name: string) {
  const owner = await insertUser(sql)
  const groupId = uuidV7()
  await sql`INSERT INTO groups (id, name, owner_user_id) VALUES (${groupId}, ${name}, ${owner})`
  let sequence = 1
  /** Adds a goal: live, half saved and with no date unless told otherwise. */
  const goal = async (
    options: {
      saved?: number
      dated?: boolean
      deletedAt?: string
      updatedAt?: string
    } = {},
  ) => {
    const id = uuidV7()
    await sql`
      INSERT INTO goals (
        id, group_id, name, target_amount, saved_amount, currency, target_date, change_sequence,
        updated_at, deleted_at
      ) VALUES (
        ${id}, ${groupId}, ${NAME}, ${TARGET}, ${options.saved ?? SAVED}, ${CURRENCY},
        ${options.dated ? TARGET_DATE : null}::date, ${sequence++},
        ${options.updatedAt ?? `2026-12-01T00:00:00Z`}::timestamptz,
        ${options.deletedAt ?? null}::timestamptz
      )
    `
    return id
  }
  return { groupId, goal }
}

Deno.test("the operator's savings goals read with no goals counts nothing and lists no household", async () => {
  await withSchema(async (sql) => {
    await household(sql, "Quiet")

    expect(await readAdminGoals(sql)).toEqual({
      households: 0,
      goals: 0,
      reached: 0,
      dated: 0,
      topHouseholds: [],
    })
  })
})

Deno.test("the operator's savings goals read counts live goals, reached ones and dated ones, per household", async () => {
  await withSchema(async (sql) => {
    const home = await household(sql, "Home")
    // Below the target and undated: live only.
    await home.goal()
    // Exactly at the target, and past it: both reached.
    await home.goal({ saved: TARGET })
    await home.goal({ saved: TARGET + 1, dated: true })
    // One short of the target is not reached.
    await home.goal({ saved: TARGET - 1 })
    // A deleted goal counts nowhere, even reached and dated.
    await home.goal({ saved: TARGET, dated: true, deletedAt: `2026-12-02T00:00:00Z` })
    // Another household's goal counts for it alone.
    const other = await household(sql, "Other")
    await other.goal({ dated: true })
    // A household whose only goal is deleted is listed with no live goal, and not counted.
    const gone = await household(sql, "Gone")
    await gone.goal({ saved: TARGET, dated: true, deletedAt: `2026-12-04T00:00:00Z` })
    // A household with no goal row is not listed at all.
    const none = await household(sql, "None")

    const overview = await readAdminGoals(sql)

    expect({ ...overview, topHouseholds: undefined }).toEqual({
      households: 2,
      goals: 5,
      reached: 2,
      dated: 2,
      topHouseholds: undefined,
    })
    const row = (groupId: string) => overview.topHouseholds.find((row) => row.groupId === groupId)
    expect(row(home.groupId)).toMatchObject({ groupName: "Home", goals: 4, reached: 2, dated: 1 })
    expect(row(other.groupId)).toMatchObject({ groupName: "Other", goals: 1, reached: 0, dated: 1 })
    expect(row(gone.groupId)).toMatchObject({ groupName: "Gone", goals: 0, reached: 0, dated: 0 })
    expect(row(none.groupId)).toBeUndefined()
    expect(overview.topHouseholds).toHaveLength(3)
  })
})

Deno.test("the operator's savings goals read takes the latest change day in UTC, a delete included", async () => {
  await withSchema(async (sql) => {
    const home = await household(sql, "Home")
    await home.goal({ updatedAt: `2026-12-01T12:00:00Z` })
    await home.goal({ updatedAt: `2026-12-05T23:30:00Z` })
    const deletedLater = await household(sql, "Deleted later")
    await deletedLater.goal({ updatedAt: `2026-12-01T00:00:00Z` })
    await deletedLater.goal({
      updatedAt: `2026-11-01T00:00:00Z`,
      deletedAt: `2026-12-09T22:00:00Z`,
    })

    // A session far east of UTC: the days must still be UTC days.
    const east = await sql.reserve()
    await east`SET TIME ZONE 'Pacific/Kiritimati'`
    const { topHouseholds } = await readAdminGoals(east).finally(() => east.release())

    const day = (groupId: string) =>
      topHouseholds.find((row) => row.groupId === groupId)?.lastChangeDate
    expect(day(home.groupId)).toBe(`2026-12-05`)
    expect(day(deletedLater.groupId)).toBe(`2026-12-09`)
  })
})

Deno.test("the operator's savings goals API answers counts and days only: no name, amount, currency or target date", async () => {
  await withSchema(async (sql) => {
    const home = await household(sql, "Home")
    const goal = await home.goal({ dated: true })
    await home.goal({ saved: TARGET })

    const route = createAdminGoalsRoutes({
      limit: async (_c, next) => await next(),
      read: () => readAdminGoals(sql),
    })
    const response = await route.request(`/goals`)
    expect(response.status).toBe(200)
    const json = await response.text()

    expect(JSON.parse(json)).toEqual({
      households: 1,
      goals: 2,
      reached: 1,
      dated: 1,
      topHouseholds: [{
        groupId: home.groupId,
        groupName: "Home",
        goals: 2,
        reached: 1,
        dated: 1,
        lastChangeDate: `2026-12-01`,
      }],
    })
    for (const secret of [NAME, String(TARGET), String(SAVED), CURRENCY, TARGET_DATE, goal]) {
      expect(json).not.toContain(secret)
    }
  })
})

Deno.test("the operator's savings goals read ranks households by live goals, then by id, and stops at the limit", async () => {
  await withSchema(async (sql) => {
    // Ids grow in the order the households are made, so an order by id alone would put the one
    // household too many first and the one with the most goals last.
    // The one household too many: its only goal is deleted, so it has the fewest live goals.
    const none = await household(sql, "None")
    await none.goal({ deletedAt: `2026-12-02T00:00:00Z` })
    const ones = []
    for (let i = 0; i < ADMIN_GOALS_HOUSEHOLD_LIMIT - 1; i++) {
      const one = await household(sql, `One ${i}`)
      await one.goal()
      ones.push(one.groupId)
    }
    ones.sort()
    const two = await household(sql, "Two")
    await two.goal()
    await two.goal()

    const { households, topHouseholds } = await readAdminGoals(sql)

    expect(households).toBe(ADMIN_GOALS_HOUSEHOLD_LIMIT)
    expect(topHouseholds.map((row) => row.groupId)).toEqual([two.groupId, ...ones])
    expect(topHouseholds.map((row) => row.groupId)).not.toContain(none.groupId)
    expect(topHouseholds[0].goals).toBe(2)
  })
})
