/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { GroupRole } from "@domain/groups"
import { PostgresGroupRepository } from "@server/groups/postgres-group-repository.ts"
import { PostgresGroupDataMover } from "@server/groups/postgres-group-data-mover.ts"
import type { MovableAggregate } from "@server/groups/movable.ts"
import { noteMovable } from "@server/notes/note-movable.ts"
import { PostgresNoteRepository } from "@server/notes/postgres-note-repository.ts"
import { TAG_MAX_PER_GROUP } from "@domain/tags"
import { ACCOUNT_MAX_PER_GROUP } from "@domain/accounts"
import { GOAL_MAX_PER_GROUP } from "@domain/goals"
import { AppDbBase, MOVABLE_AGGREGATES } from "../../apps/api/services/db-base.ts"
import { NOTES_OFF } from "@server/notes/setup.ts"
import { insertUser, runBlockedOnLock, withSchema } from "./group-team.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"

/**
 * Moving all of a group's data against a real Postgres: one transaction, rights in both groups on
 * locked rows, one change and one audit event per group, the target's cap, and nothing moved when
 * anything fails halfway. Needs `DB_*` (recipe in docs/handoff.md); it fails when they are missing.
 */

const NO_CAP = { maxNotes: null }

async function seed(sql: postgres.Sql, titles: string[]) {
  const groups = new PostgresGroupRepository(sql)
  const notes = new PostgresNoteRepository(sql)
  const owner = await insertUser(sql)
  const editor = await insertUser(sql)
  const from = uuidV7()
  const to = uuidV7()
  await groups.create({ id: from, name: "Source" }, owner)
  await groups.create({ id: to, name: "Target" }, owner)
  for (const groupId of [from, to]) {
    await sql`
      INSERT INTO group_members (group_id, user_id, role, added_by_user_id)
      VALUES (${groupId}, ${editor}, ${GroupRole.EDITOR}, ${owner})
    `
  }
  const ids: string[] = []
  for (const title of titles) {
    const id = uuidV7()
    await notes.create({ groupId: from, id, title, body: "" }, editor, null)
    ids.push(id)
  }
  return { owner, editor, from, to, ids, notes }
}

async function sequenceOf(sql: postgres.Sql, groupId: string): Promise<bigint> {
  const [row] = await sql<{ next: string }[]>`
    SELECT next_change_sequence::text AS next FROM groups WHERE id = ${groupId}
  `
  return BigInt(row.next)
}

async function eventKinds(sql: postgres.Sql, table: "audit_events" | "outbox_events", id: string) {
  return (await sql<{ eventKind: string }[]>`
    SELECT event_kind FROM ${sql(table)} WHERE group_id = ${id} AND event_kind LIKE 'group.data%'
  `).map((row) => row.eventKind)
}

/** Inserts a USD bank account named `name` into `groupId`, created by `userId`; answers its id. */
async function insertAccount(
  sql: postgres.Sql,
  groupId: string,
  name: string,
  userId: number,
  state: { isDefault?: boolean; archived?: boolean; deleted?: boolean } = {},
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO accounts (id, group_id, name, kind, currency, starting_balance, is_default,
      archived_at, deleted_at, change_sequence, created_by_user_id, updated_by_user_id)
    VALUES (${id}, ${groupId}, ${name}, 2, 'USD', 100, ${state.isDefault ?? false},
      ${state.archived ? new Date() : null}, ${state.deleted ? new Date() : null}, 1,
      ${userId}, ${userId})
  `
  return id
}

/** A group's accounts, deleted ones included, by name. */
async function accountsOf(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql<
      { id: string; name: string; archived: boolean; isDefault: boolean; version: number }[]
    >`
      SELECT id, name, archived_at IS NOT NULL AS archived, is_default, version
      FROM accounts WHERE group_id = ${groupId} ORDER BY name
    `,
  ]
}

/**
 * Inserts an expense category named `name` into `groupId`, under `parentId` when given, created by
 * `userId`; answers its id.
 */
async function insertCategory(
  sql: postgres.Sql,
  groupId: string,
  name: string,
  userId: number,
  state: { parentId?: string; archived?: boolean } = {},
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO categories (id, group_id, parent_id, name, kind, icon, color, archived_at,
      change_sequence, created_by_user_id, updated_by_user_id)
    VALUES (${id}, ${groupId}, ${state.parentId ?? null}, ${name}, 1, 'tag', '#c2410c',
      ${state.archived ? new Date() : null}, 1, ${userId}, ${userId})
  `
  return id
}

/** A group's categories by name, with their parent's name. */
async function categoriesOf(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql<{ id: string; name: string; parent: string | null; archived: boolean }[]>`
      SELECT c.id, c.name, p.name AS parent, c.archived_at IS NOT NULL AS archived, c.version
      FROM categories c LEFT JOIN categories p ON p.id = c.parent_id
      WHERE c.group_id = ${groupId} ORDER BY c.name
    `,
  ]
}

/**
 * Inserts an expense of 13.30 EUR, converted to 14.50 in the account's USD, into `groupId` on
 * `accountId` and `categoryId`, created by `userId`, in the trash when `deleted`; answers its id.
 */
async function insertEntry(
  sql: postgres.Sql,
  groupId: string,
  refs: { accountId: string; categoryId: string },
  userId: number,
  deleted = false,
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO transactions (id, group_id, account_id, category_id, kind, account_amount, amount,
      currency, converted, memo, date, change_sequence, created_by_user_id, updated_by_user_id,
      deleted_at)
    VALUES (${id}, ${groupId}, ${refs.accountId}, ${refs.categoryId}, 1, -1450, -1330, 'EUR', true,
      'Lunch', '2026-11-02', 1, ${userId}, ${userId}, ${deleted ? new Date() : null})
  `
  return id
}

/** A group's entries by id, deleted ones included. */
async function entriesOf(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql`
      SELECT id, account_id, category_id, account_amount::text AS account_amount,
        amount::text AS amount, currency, converted, deleted_at IS NOT NULL AS deleted, version
      FROM transactions WHERE group_id = ${groupId} ORDER BY id
    `,
  ]
}

/**
 * Inserts a transfer of 50.00 sent from `fromAccountId` and 45.00 received on `toAccountId`, marked
 * converted, into `groupId`, created by `userId`, in the trash when `deleted`; answers its id.
 */
async function insertTransfer(
  sql: postgres.Sql,
  groupId: string,
  refs: { fromAccountId: string; toAccountId: string },
  userId: number,
  deleted = false,
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO transfers (id, group_id, from_account_id, to_account_id, sent_amount,
      received_amount, converted, memo, date, change_sequence, created_by_user_id,
      updated_by_user_id, deleted_at)
    VALUES (${id}, ${groupId}, ${refs.fromAccountId}, ${refs.toAccountId}, 5000, 4500, true,
      'Savings', '2026-11-02', 1, ${userId}, ${userId}, ${deleted ? new Date() : null})
  `
  return id
}

/** A group's transfers by id, deleted ones included. */
async function transfersOf(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql`
      SELECT id, from_account_id, to_account_id, sent_amount::text AS sent_amount,
        received_amount::text AS received_amount, converted, deleted_at IS NOT NULL AS deleted,
        version
      FROM transfers WHERE group_id = ${groupId} ORDER BY id
    `,
  ]
}

/**
 * Inserts a monthly repeating expense of 13.30 EUR into `groupId` on `accountId` and `categoryId`,
 * created by `userId`, in the trash when `deleted`; answers its id.
 */
async function insertRule(
  sql: postgres.Sql,
  groupId: string,
  refs: { accountId: string; categoryId: string },
  userId: number,
  deleted = false,
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO recurring_rules (id, group_id, account_id, category_id, kind, amount, currency, memo,
      rrule, start_date, skipped_dates, change_sequence, created_by_user_id, updated_by_user_id,
      deleted_at)
    VALUES (${id}, ${groupId}, ${refs.accountId}, ${refs.categoryId}, 1, 1330, 'EUR', 'Rent',
      'FREQ=MONTHLY;BYMONTHDAY=1', '2026-11-01', '{2026-12-01}', 1, ${userId}, ${userId},
      ${deleted ? new Date() : null})
  `
  return id
}

/** A group's repeating rules by id, deleted ones included. */
async function rulesOf(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql`
      SELECT id, account_id, category_id, amount::text AS amount, currency, rrule,
        skipped_dates::text[] AS skipped_dates, created_by_user_id, updated_by_user_id,
        deleted_at IS NOT NULL AS deleted, version
      FROM recurring_rules WHERE group_id = ${groupId} ORDER BY id
    `,
  ]
}

/**
 * Inserts a budget row of `categoryId` from `month` (`YYYY-MM-01`) into `groupId`: 400.00 EUR, or
 * a removed limit when `amount` is `null`; created by `userId`; answers its id.
 */
async function insertBudget(
  sql: postgres.Sql,
  groupId: string,
  categoryId: string,
  month: string,
  userId: number,
  amount: number | null = 40000,
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO budgets (id, group_id, category_id, month, amount, currency, change_sequence,
      created_by_user_id, updated_by_user_id)
    VALUES (${id}, ${groupId}, ${categoryId}, ${month}, ${amount}, ${
    amount === null ? null : "EUR"
  },
      1, ${userId}, ${userId})
  `
  return id
}

/** A group's budget rows by id. */
async function budgetsOf(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql`
      SELECT id, category_id, to_char(month, 'YYYY-MM') AS month, amount::text AS amount, currency,
        created_by_user_id, updated_by_user_id, version, change_sequence::text AS change_sequence
      FROM budgets WHERE group_id = ${groupId} ORDER BY id
    `,
  ]
}

/** Inserts 25.00 EUR moved from `fromCategoryId` to `toCategoryId` in November 2026; its id. */
async function insertBudgetMove(
  sql: postgres.Sql,
  groupId: string,
  refs: { fromCategoryId: string; toCategoryId: string },
  userId: number,
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO budget_moves (id, group_id, month, from_category_id, to_category_id, amount,
      currency, change_sequence, created_by_user_id)
    VALUES (${id}, ${groupId}, '2026-11-01', ${refs.fromCategoryId}, ${refs.toCategoryId}, 2500,
      'EUR', 1, ${userId})
  `
  return id
}

/** A group's envelope moves by id. */
async function budgetMovesOf(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql`
      SELECT id, from_category_id, to_category_id, amount::text AS amount, created_by_user_id,
        change_sequence::text AS change_sequence
      FROM budget_moves WHERE group_id = ${groupId} ORDER BY id
    `,
  ]
}

/** Inserts the budgeting method `method` (1 limits, 2 envelopes) from `month`; answers its id. */
async function insertBudgetMethod(
  sql: postgres.Sql,
  groupId: string,
  month: string,
  method: number,
  userId: number,
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO budget_methods (id, group_id, month, method, change_sequence, created_by_user_id,
      updated_by_user_id)
    VALUES (${id}, ${groupId}, ${month}, ${method}, 1, ${userId}, ${userId})
  `
  return id
}

/** The ids of a group's budgeting method rows. */
async function budgetMethodIdsOf(sql: postgres.Sql, groupId: string): Promise<string[]> {
  return (await sql<{ id: string }[]>`
    SELECT id FROM budget_methods WHERE group_id = ${groupId} ORDER BY id
  `).map((row) => row.id)
}

/** Inserts a tag named `name` into `groupId`, created by `userId`; answers its id. */
async function insertTag(
  sql: postgres.Sql,
  groupId: string,
  name: string,
  userId: number,
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO tags (id, group_id, name, change_sequence, created_by_user_id, updated_by_user_id)
    VALUES (${id}, ${groupId}, ${name}, 1, ${userId}, ${userId})
  `
  return id
}

/** Links note `noteId` to tag `tagId`. */
async function link(sql: postgres.Sql, noteId: string, tagId: string): Promise<void> {
  await sql`INSERT INTO note_tags (note_id, tag_id) VALUES (${noteId}, ${tagId})`
}

/** The tags of `groupId`, by name, with their ids and versions. */
async function tagsOf(sql: postgres.Sql, groupId: string) {
  return await sql<{ id: string; name: string; version: number }[]>`
    SELECT id, name, version FROM tags WHERE group_id = ${groupId} ORDER BY lower(name)
  `
}

/** The ids of the tags note `noteId` links to, sorted. */
async function tagIdsOf(sql: postgres.Sql, noteId: string): Promise<string[]> {
  return (await sql<{ tagId: string }[]>`
    SELECT tag_id FROM note_tags WHERE note_id = ${noteId} ORDER BY tag_id
  `).map((row) => row.tagId)
}

/** A goal of `groupId` written straight to the table, so filling a group to the cap is quick. */
async function insertGoal(
  sql: postgres.Sql,
  groupId: string,
  name: string,
  userId: number,
  { deleted = false } = {},
): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO goals (id, group_id, name, target_amount, saved_amount, currency, target_date,
      change_sequence, created_by_user_id, updated_by_user_id, deleted_at)
    VALUES (${id}, ${groupId}, ${name}, 2000000, 150000, 'NZD', '2027-06-30', 1, ${userId},
      ${userId}, ${deleted ? sql`now()` : null})
  `
  return id
}

/** The goals of `groupId`, by name, with whether each is deleted, its version and its stamp. */
async function goalsOf(sql: postgres.Sql, groupId: string) {
  return [
    ...await sql<
      { id: string; name: string; deleted: boolean; version: number; changeSequence: string }[]
    >`
      SELECT id, name, deleted_at IS NOT NULL AS deleted, version,
        change_sequence::text AS change_sequence
      FROM goals WHERE group_id = ${groupId} ORDER BY name
    `,
  ]
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("expected the move to be refused")
}

Deno.test("moving all of a group's data", async (t) => {
  await withSchema(async (sql) => {
    const mover = new PostgresGroupDataMover(sql, [noteMovable])

    await t.step(
      "moves every live note, keeps ids and history, and writes one change and one audit event per group",
      async () => {
        const { editor, from, to, ids, notes } = await seed(sql, ["a", "b", "c"])
        await notes.delete({ groupId: from, id: ids[2], expectedVersion: 1 }, editor)
        // The target has changes of its own, so its sequence differs from the source's and a note
        // stamped with the wrong group's number shows.
        for (const title of ["x", "y"]) {
          await notes.create(
            { groupId: to, id: uuidV7(), title, body: "" },
            editor,
            null,
          )
        }
        expect(await sequenceOf(sql, to)).not.toBe(await sequenceOf(sql, from))
        const [fromBefore, toBefore] = [await sequenceOf(sql, from), await sequenceOf(sql, to)]

        const result = await mover.moveAll(
          { fromGroupId: from, toGroupId: to, requestId: "req-1" },
          editor,
          NO_CAP,
        )

        expect(result).toEqual({ moved: 2, counts: { notes: 2 } })
        const moved = await notes.list(to, { limit: 10 })
        expect(
          moved.notes.filter((note) => ids.includes(note.id)).map((note) => [note.id, note.version])
            .sort(),
        ).toEqual([[ids[0], 2], [ids[1], 2]].sort())
        expect(moved.notes).toHaveLength(4)
        expect(await notes.count(from)).toBe(0)
        // The deleted note was not moved: it stays behind with the group.
        const [{ count }] = await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM notes WHERE group_id = ${from}
        `
        expect(count).toBe(1)
        expect(await sequenceOf(sql, from)).toBe(fromBefore + 1n)
        expect(await sequenceOf(sql, to)).toBe(toBefore + 1n)
        expect(await eventKinds(sql, "outbox_events", from)).toEqual(["group.data_moved_out"])
        expect(await eventKinds(sql, "outbox_events", to)).toEqual(["group.data_moved_in"])
        expect(await eventKinds(sql, "audit_events", from)).toEqual(["group.data_moved_out"])
        expect(await eventKinds(sql, "audit_events", to)).toEqual(["group.data_moved_in"])
        const [audit] = await sql<{ details: Record<string, unknown>; requestId: string }[]>`
          SELECT details, request_id FROM audit_events
          WHERE group_id = ${from} AND event_kind = 'group.data_moved_out'
        `
        expect(audit.details).toEqual({ notes: 2, count: 2, groupName: "Target" })
        expect(audit.requestId).toBe("req-1")
        const [stamp] = await sql<{ changeSequence: string }[]>`
          SELECT change_sequence::text AS change_sequence FROM notes WHERE id = ${ids[0]}
        `
        expect(BigInt(stamp.changeSequence)).toBe(toBefore)
      },
    )

    await t.step(
      "is all or nothing: a failure after the notes moved leaves them, the sequences and the logs as they were",
      async () => {
        const { editor, from, to, ids, notes } = await seed(sql, ["a", "b"])
        const failing: MovableAggregate = {
          kind: "failing",
          moveAll: () => Promise.reject(new Error("the second aggregate failed halfway")),
        }
        const halfway = new PostgresGroupDataMover(sql, [noteMovable, failing])
        const [fromBefore, toBefore] = [await sequenceOf(sql, from), await sequenceOf(sql, to)]

        const error = await refusal(
          halfway.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP),
        )

        expect((error as Error).message).toBe("the second aggregate failed halfway")
        expect(await notes.count(from)).toBe(2)
        expect(await notes.count(to)).toBe(0)
        const versions = await sql<{ version: number }[]>`
          SELECT version FROM notes WHERE id IN ${sql(ids)}
        `
        expect(versions.map((row) => row.version)).toEqual([1, 1])
        expect(await sequenceOf(sql, from)).toBe(fromBefore)
        expect(await sequenceOf(sql, to)).toBe(toBefore)
        for (const groupId of [from, to]) {
          expect(await eventKinds(sql, "audit_events", groupId)).toEqual([])
          expect(await eventKinds(sql, "outbox_events", groupId)).toEqual([])
        }
      },
    )

    await t.step("needs an editor's rights in both groups, on locked rows", async () => {
      const { owner, editor, from, to } = await seed(sql, ["a"])
      const viewer = await insertUser(sql)
      const readsTarget = await insertUser(sql)
      const stranger = await insertUser(sql)
      await sql`
        INSERT INTO group_members (group_id, user_id, role, added_by_user_id)
        VALUES (${from}, ${viewer}, ${GroupRole.VIEWER}, ${owner}),
               (${to}, ${viewer}, ${GroupRole.EDITOR}, ${owner}),
               (${from}, ${readsTarget}, ${GroupRole.EDITOR}, ${owner}),
               (${to}, ${readsTarget}, ${GroupRole.VIEWER}, ${owner})
      `
      const attempt = (userId: number, source = from, target = to) =>
        refusal(mover.moveAll({ fromGroupId: source, toGroupId: target }, userId, NO_CAP))

      expect(await attempt(viewer)).toMatchObject({ code: "ROLE_INSUFFICIENT" })
      expect(await attempt(readsTarget)).toMatchObject({ code: "ROLE_INSUFFICIENT" })
      expect(await attempt(stranger)).toMatchObject({ code: "GROUP_NOT_FOUND" })
      expect(await attempt(editor, from, uuidV7())).toMatchObject({
        code: "GROUP_NOT_FOUND",
      })
      const notes = new PostgresNoteRepository(sql)
      expect(await notes.count(from)).toBe(1)
      expect(await eventKinds(sql, "audit_events", from)).toEqual([])
    })

    await t.step("refuses a group with nothing to move and records nothing", async () => {
      const { editor, from, to } = await seed(sql, [])
      const before = await sequenceOf(sql, to)

      const error = await refusal(
        mover.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP),
      )

      expect(error).toMatchObject({ code: "NOTHING_TO_MOVE" })
      expect(await sequenceOf(sql, to)).toBe(before)
      expect(await eventKinds(sql, "audit_events", to)).toEqual([])
    })

    await t.step(
      "refuses a move that would take the target over its cap, and moves none",
      async () => {
        const { owner, editor, from, to, notes } = await seed(sql, ["a", "b"])
        await notes.create(
          { groupId: to, id: uuidV7(), title: "x", body: "" },
          owner,
          null,
        )
        const input = { fromGroupId: from, toGroupId: to }

        const over = await refusal(mover.moveAll(input, editor, { maxNotes: 2 }))
        expect(over).toMatchObject({ code: "PLAN_LIMIT_REACHED", limit: 2 })
        expect(await notes.count(from)).toBe(2)
        expect(await notes.count(to)).toBe(1)
        expect(await eventKinds(sql, "audit_events", from)).toEqual([])

        const fits = await mover.moveAll(input, editor, { maxNotes: 3 })

        expect(fits.moved).toBe(2)
        expect(await notes.count(to)).toBe(3)
      },
    )

    await t.step(
      "the registered aggregates move every tag too, unused ones included, and leave the source none",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to, ids, notes } = await seed(sql, ["live", "binned"])
        const work = await insertTag(sql, from, "Work", editor)
        const idle = await insertTag(sql, from, "Idle", editor)
        const old = await insertTag(sql, from, "Old", editor)
        const sharedHere = await insertTag(sql, from, "Shared", editor)
        const sharedThere = await insertTag(sql, to, "shared", editor)
        await link(sql, ids[0], work)
        await link(sql, ids[0], sharedHere)
        await link(sql, ids[1], old)
        await notes.delete({ groupId: from, id: ids[1], expectedVersion: 1 }, editor)
        const stampedWith = await sequenceOf(sql, to)

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        // Work, Idle and Old changed group; Shared joined the target's "shared".
        expect(result).toEqual({
          moved: 5,
          counts: {
            accounts: 0,
            categories: 0,
            transactions: 0,
            transfers: 0,
            recurringRules: 0,
            budgets: 0,
            budgetMoves: 0,
            goals: 0,
            payeeMemory: 0,
            transactionTags: 0,
            tags: 4,
            notes: 1,
          },
        })
        expect(await tagsOf(sql, from)).toEqual([])
        expect(await tagsOf(sql, to)).toEqual([
          { id: idle, name: "Idle", version: 2 },
          { id: old, name: "Old", version: 2 },
          { id: sharedThere, name: "shared", version: 1 },
          { id: work, name: "Work", version: 2 },
        ])
        expect(await tagIdsOf(sql, ids[0])).toEqual([work, sharedThere].sort())
        // The note in the trash stays behind, and a link never crosses groups.
        expect(await tagIdsOf(sql, ids[1])).toEqual([])
        const [stamp] = await sql<{ changeSequence: string }[]>`
          SELECT change_sequence::text AS change_sequence FROM tags WHERE id = ${idle}
        `
        expect(BigInt(stamp.changeSequence)).toBe(stampedWith)
      },
    )

    await t.step(
      "refuses whole when the source's unused tags would take the target over its tag cap",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        for (let index = 0; index < TAG_MAX_PER_GROUP; index++) {
          await insertTag(sql, to, `Full ${index}`, editor)
        }
        const idle = await insertTag(sql, from, "Idle", editor)

        const refused = await refusal(
          app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP),
        )

        expect(refused).toMatchObject({ code: "TAG_LIMIT_REACHED" })
        expect((await tagsOf(sql, from)).map((tag) => tag.id)).toEqual([idle])
        expect(await notes.count(from)).toBe(1)
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)
      },
    )

    await t.step(
      "the registered aggregates move every live goal with its fields, and leave the deleted ones behind",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const van = await insertGoal(sql, from, "Van", editor)
        const trip = await insertGoal(sql, from, "Trip", editor)
        const binned = await insertGoal(sql, from, "Binned", editor, { deleted: true })
        const theirs = await insertGoal(sql, to, "Theirs", editor)
        const stampedWith = await sequenceOf(sql, to)

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result).toMatchObject({ moved: 2, counts: { goals: 2 } })
        expect(await goalsOf(sql, from)).toEqual([
          { id: binned, name: "Binned", deleted: true, version: 1, changeSequence: "1" },
        ])
        expect(await goalsOf(sql, to)).toEqual([
          { id: theirs, name: "Theirs", deleted: false, version: 1, changeSequence: "1" },
          { id: trip, name: "Trip", deleted: false, version: 2, changeSequence: `${stampedWith}` },
          { id: van, name: "Van", deleted: false, version: 2, changeSequence: `${stampedWith}` },
        ])
        const [moved] = await sql`
          SELECT target_amount::text AS target_amount, saved_amount::text AS saved_amount,
            currency, to_char(target_date, 'YYYY-MM-DD') AS target_date, updated_by_user_id
          FROM goals WHERE id = ${van}
        `
        expect({ ...moved }).toEqual({
          targetAmount: "2000000",
          savedAmount: "150000",
          currency: "NZD",
          targetDate: "2027-06-30",
          updatedByUserId: editor,
        })
      },
    )

    await t.step(
      `moves goals into a target that reaches exactly ${GOAL_MAX_PER_GROUP}, counting no deleted one`,
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        for (let index = 0; index < GOAL_MAX_PER_GROUP - 1; index++) {
          await insertGoal(sql, to, `Full ${index}`, editor)
        }
        await insertGoal(sql, to, "Binned there", editor, { deleted: true })
        await insertGoal(sql, from, "Last one", editor)
        await insertGoal(sql, from, "Binned here", editor, { deleted: true })

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result).toMatchObject({ counts: { goals: 1 } })
        expect((await goalsOf(sql, to)).filter((goal) => !goal.deleted)).toHaveLength(
          GOAL_MAX_PER_GROUP,
        )
      },
    )

    await t.step(
      `refuses whole with GOAL_LIMIT_REACHED when the goals would take the target past ${GOAL_MAX_PER_GROUP}`,
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        for (let index = 0; index < GOAL_MAX_PER_GROUP - 1; index++) {
          await insertGoal(sql, to, `Full ${index}`, editor)
        }
        const first = await insertGoal(sql, from, "First", editor)
        const second = await insertGoal(sql, from, "Second", editor)
        const [fromBefore, toBefore] = [await sequenceOf(sql, from), await sequenceOf(sql, to)]

        const refused = await refusal(
          app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP),
        )

        expect(refused).toMatchObject({ code: "GOAL_LIMIT_REACHED" })
        expect((await goalsOf(sql, from)).map((goal) => [goal.id, goal.version])).toEqual(
          [[first, 1], [second, 1]],
        )
        expect(await goalsOf(sql, to)).toHaveLength(GOAL_MAX_PER_GROUP - 1)
        // The note moved before the goals is taken back with them.
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)
        expect(await sequenceOf(sql, from)).toBe(fromBefore)
        expect(await sequenceOf(sql, to)).toBe(toBefore)
      },
    )

    await t.step(
      "the registered aggregates move every live account with its aliases, and the target keeps its own default",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const main = await insertAccount(sql, from, "Main", editor, { isDefault: true })
        const saved = await insertAccount(sql, from, "Savings", editor, { archived: true })
        const binned = await insertAccount(sql, from, "Binned", editor, { deleted: true })
        const theirs = await insertAccount(sql, to, "Theirs", editor, { isDefault: true })
        await sql`UPDATE accounts SET aliases = ${sql.array([`Card`, `Наличка`])}::text[]
          WHERE id = ${main}`

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result).toMatchObject({ moved: 2, counts: { accounts: 2 } })
        const [moved] = await sql<{ aliases: string[] }[]>`
          SELECT aliases FROM accounts WHERE id = ${main} AND group_id = ${to}
        `
        expect(moved.aliases).toEqual([`Card`, `Наличка`])
        expect(await accountsOf(sql, from)).toEqual([
          { id: binned, name: "Binned", archived: false, isDefault: false, version: 1 },
        ])
        expect(await accountsOf(sql, to)).toEqual([
          { id: main, name: "Main", archived: false, isDefault: false, version: 2 },
          { id: saved, name: "Savings", archived: true, isDefault: false, version: 2 },
          { id: theirs, name: "Theirs", archived: false, isDefault: true, version: 1 },
        ])
      },
    )

    await t.step(
      "refuses whole when the source's accounts would take the target over its account cap",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        const full = Array.from({ length: ACCOUNT_MAX_PER_GROUP }, (_, index) => ({
          id: uuidV7(),
          group_id: to,
          name: `Full ${index}`,
          kind: 1,
          currency: "USD",
          starting_balance: 0,
          change_sequence: 1,
          created_by_user_id: editor,
          updated_by_user_id: editor,
        }))
        await sql`INSERT INTO accounts ${sql(full)}`
        const main = await insertAccount(sql, from, "Main", editor)

        const refused = await refusal(
          app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP),
        )

        expect(refused).toMatchObject({ code: "ACCOUNT_LIMIT_REACHED" })
        expect((await accountsOf(sql, from)).map((account) => account.id)).toEqual([main])
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)
      },
    )

    await t.step(
      "refuses whole when the source's accounts would take the target over its plan's maxAccounts",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        await insertAccount(sql, to, "Theirs", editor)
        const moving = [
          await insertAccount(sql, from, "Main", editor),
          await insertAccount(sql, from, "Savings", editor, { archived: true }),
        ]
        const input = { fromGroupId: from, toGroupId: to }

        const over = await refusal(app.moveAll(input, editor, { maxNotes: null, maxAccounts: 2 }))

        expect(over).toMatchObject({
          code: "PLAN_LIMIT_REACHED",
          entitlement: "maxAccounts",
          limit: 2,
        })
        expect((await accountsOf(sql, from)).map((account) => account.id)).toEqual(moving)
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)

        const fits = await app.moveAll(input, editor, { maxNotes: null, maxAccounts: 3 })

        expect(fits.counts).toMatchObject({ accounts: 2 })
        expect(await accountsOf(sql, from)).toEqual([])
      },
    )

    await t.step(
      "the registered aggregates move every category, archived ones included, with its tree",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const food = await insertCategory(sql, from, "Food", editor)
        const groceries = await insertCategory(sql, from, "Groceries", editor, { parentId: food })
        const old = await insertCategory(sql, from, "Old", editor, { archived: true })
        const theirs = await insertCategory(sql, to, "Theirs", editor)

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result).toMatchObject({ moved: 3, counts: { categories: 3 } })
        expect(await categoriesOf(sql, from)).toEqual([])
        expect(await categoriesOf(sql, to)).toEqual([
          { id: food, name: "Food", parent: null, archived: false, version: 2 },
          { id: groceries, name: "Groceries", parent: "Food", archived: false, version: 2 },
          { id: old, name: "Old", parent: null, archived: true, version: 2 },
          { id: theirs, name: "Theirs", parent: null, archived: false, version: 1 },
        ])
      },
    )

    await t.step(
      "refuses whole when a moved category would share a name with one of its new siblings (D3)",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        await insertCategory(sql, to, "FÓOD", editor)
        const food = await insertCategory(sql, from, "Food", editor)

        const refused = await refusal(
          app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP),
        )

        expect(refused).toMatchObject({ code: "CATEGORY_NAME_TAKEN" })
        expect((await categoriesOf(sql, from)).map((category) => category.id)).toEqual([food])
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)
      },
    )

    await t.step(
      "refuses whole when the source's live categories would take the target over its plan's maxCategories",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        await insertCategory(sql, to, "Theirs", editor)
        const moving = [
          await insertCategory(sql, from, "Food", editor),
          await insertCategory(sql, from, "Old", editor, { archived: true }),
          await insertCategory(sql, from, "Travel", editor),
        ]
        const input = { fromGroupId: from, toGroupId: to }

        const over = await refusal(
          app.moveAll(input, editor, { maxNotes: null, maxCategories: 2 }),
        )

        expect(over).toMatchObject({
          code: "PLAN_LIMIT_REACHED",
          entitlement: "maxCategories",
          limit: 2,
        })
        expect((await categoriesOf(sql, from)).map((category) => category.id)).toEqual(moving)
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)

        // The archived one does not count (D1): three live categories fit a cap of three.
        const fits = await app.moveAll(input, editor, { maxNotes: null, maxCategories: 3 })

        expect(fits.counts).toMatchObject({ categories: 3 })
        expect(await categoriesOf(sql, from)).toEqual([])
      },
    )

    await t.step(
      "the registered aggregates move every entry, deleted ones included, with its account and category and its amounts unchanged",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const refs = {
          accountId: await insertAccount(sql, from, "Main", editor),
          categoryId: await insertCategory(sql, from, "Food", editor),
        }
        const live = await insertEntry(sql, from, refs, editor)
        const binned = await insertEntry(sql, from, refs, editor, true)

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result).toMatchObject({
          moved: 4,
          counts: { transactions: 2, accounts: 1, categories: 1 },
        })
        expect(await entriesOf(sql, from)).toEqual([])
        const moved = {
          ...refs,
          accountAmount: "-1450",
          amount: "-1330",
          currency: "EUR",
          converted: true,
          version: 2,
        }
        expect(await entriesOf(sql, to)).toEqual([
          { id: live, ...moved, deleted: false },
          { id: binned, ...moved, deleted: true },
        ])
      },
    )

    await t.step(
      "the registered aggregates keep every entry's tags: a tag that moves keeps its links, and one the target has by name takes them over",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const refs = {
          accountId: await insertAccount(sql, from, "Main", editor),
          categoryId: await insertCategory(sql, from, "Food", editor),
        }
        const live = await insertEntry(sql, from, refs, editor)
        const binned = await insertEntry(sql, from, refs, editor, true)
        const onlyHere = await insertTag(sql, from, "Trip", editor)
        const sharedHere = await insertTag(sql, from, "Wedding", editor)
        const sharedThere = await insertTag(sql, to, "wedding", editor)
        const entryLinks = (id: string) =>
          sql<{ tagId: string }[]>`
            SELECT tag_id FROM transaction_tags WHERE transaction_id = ${id} ORDER BY tag_id
          `.then((rows) => rows.map((row) => row.tagId))
        await sql`
          INSERT INTO transaction_tags (transaction_id, tag_id) VALUES
            (${live}, ${onlyHere}), (${live}, ${sharedHere}), (${binned}, ${sharedHere})
        `

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        // Two entries, one account, one category and two tags; the links count nothing.
        expect(result).toMatchObject({ moved: 6, counts: { transactionTags: 0, tags: 2 } })
        expect(await tagsOf(sql, from)).toEqual([])
        expect((await tagsOf(sql, to)).map((tag) => tag.id)).toEqual([onlyHere, sharedThere])
        expect(await entryLinks(live)).toEqual([onlyHere, sharedThere].sort())
        // The entry in the trash moved too, and its link followed it.
        expect(await entryLinks(binned)).toEqual([sharedThere])
      },
    )

    await t.step(
      "refuses whole when the source's live entries would take the target over its plan's maxTransactions",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        const theirs = {
          accountId: await insertAccount(sql, to, "Theirs", editor),
          categoryId: await insertCategory(sql, to, "Theirs", editor),
        }
        await insertEntry(sql, to, theirs, editor)
        const refs = {
          accountId: await insertAccount(sql, from, "Main", editor),
          categoryId: await insertCategory(sql, from, "Food", editor),
        }
        const moving = [
          await insertEntry(sql, from, refs, editor),
          await insertEntry(sql, from, refs, editor),
          await insertEntry(sql, from, refs, editor, true),
        ]
        const input = { fromGroupId: from, toGroupId: to }

        const over = await refusal(
          app.moveAll(input, editor, { maxNotes: null, maxTransactions: 2 }),
        )

        expect(over).toMatchObject({
          code: "PLAN_LIMIT_REACHED",
          entitlement: "maxTransactions",
          limit: 2,
        })
        expect((await entriesOf(sql, from)).map((entry) => entry.id)).toEqual(moving.sort())
        expect((await accountsOf(sql, from)).map((account) => account.id)).toEqual([
          refs.accountId,
        ])
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)

        // The deleted one does not count: three live entries fit a cap of three.
        const fits = await app.moveAll(input, editor, { maxNotes: null, maxTransactions: 3 })

        expect(fits.counts).toMatchObject({ transactions: 3 })
        expect(await entriesOf(sql, from)).toEqual([])
      },
    )

    await t.step(
      "the registered aggregates move every transfer, deleted ones included, with both accounts and its amounts unchanged",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const refs = {
          fromAccountId: await insertAccount(sql, from, "Main", editor),
          toAccountId: await insertAccount(sql, from, "Savings", editor),
        }
        const live = await insertTransfer(sql, from, refs, editor)
        const binned = await insertTransfer(sql, from, refs, editor, true)

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result).toMatchObject({ moved: 4, counts: { transfers: 2, accounts: 2 } })
        expect(await transfersOf(sql, from)).toEqual([])
        const moved = {
          ...refs,
          sentAmount: "5000",
          receivedAmount: "4500",
          converted: true,
          version: 2,
        }
        expect(await transfersOf(sql, to)).toEqual([
          { id: live, ...moved, deleted: false },
          { id: binned, ...moved, deleted: true },
        ])
      },
    )

    await t.step(
      "refuses whole when the source's live transfers alone would take the target over its plan's maxTransactions",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const theirs = {
          fromAccountId: await insertAccount(sql, to, "Theirs", editor),
          toAccountId: await insertAccount(sql, to, "Their savings", editor),
        }
        await insertTransfer(sql, to, theirs, editor)
        const refs = {
          fromAccountId: await insertAccount(sql, from, "Main", editor),
          toAccountId: await insertAccount(sql, from, "Savings", editor),
        }
        const moving = [
          await insertTransfer(sql, from, refs, editor),
          await insertTransfer(sql, from, refs, editor),
          await insertTransfer(sql, from, refs, editor, true),
        ]
        const input = { fromGroupId: from, toGroupId: to }

        const over = await refusal(
          app.moveAll(input, editor, { maxNotes: null, maxTransactions: 2 }),
        )

        expect(over).toMatchObject({
          code: "PLAN_LIMIT_REACHED",
          entitlement: "maxTransactions",
          limit: 2,
        })
        expect((await transfersOf(sql, from)).map((row) => row.id)).toEqual(moving.sort())
        expect((await accountsOf(sql, from)).map((account) => account.id).sort()).toEqual(
          [refs.fromAccountId, refs.toAccountId].sort(),
        )

        // The deleted one does not count: three live transfers fit a cap of three.
        const fits = await app.moveAll(input, editor, { maxNotes: null, maxTransactions: 3 })

        expect(fits.counts).toMatchObject({ transfers: 3 })
        expect(await transfersOf(sql, from)).toEqual([])
      },
    )

    await t.step(
      "moves only deleted transfers into a target already past its plan's maxTransactions",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const theirs = {
          fromAccountId: await insertAccount(sql, to, "Theirs", editor),
          toAccountId: await insertAccount(sql, to, "Their savings", editor),
        }
        await insertTransfer(sql, to, theirs, editor)
        await insertTransfer(sql, to, theirs, editor)
        const refs = {
          fromAccountId: await insertAccount(sql, from, "Main", editor),
          toAccountId: await insertAccount(sql, from, "Savings", editor),
        }
        const binned = await insertTransfer(sql, from, refs, editor, true)

        // A downgraded target holds two live transfers on a cap of one; a deleted one adds nothing.
        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, {
          maxNotes: null,
          maxTransactions: 1,
        })

        expect(result.counts).toMatchObject({ transfers: 1 })
        expect((await transfersOf(sql, to)).map((row) => row.id)).toContain(binned)
      },
    )

    await t.step(
      "refuses whole when entries and transfers together would take the target over its plan's maxTransactions, though each fits alone",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const main = await insertAccount(sql, from, "Main", editor)
        const refs = {
          entry: { accountId: main, categoryId: await insertCategory(sql, from, "Food", editor) },
          transfer: {
            fromAccountId: main,
            toAccountId: await insertAccount(sql, from, "Savings", editor),
          },
        }
        const entries = [
          await insertEntry(sql, from, refs.entry, editor),
          await insertEntry(sql, from, refs.entry, editor),
        ]
        const transfers = [
          await insertTransfer(sql, from, refs.transfer, editor),
          await insertTransfer(sql, from, refs.transfer, editor),
        ]
        const input = { fromGroupId: from, toGroupId: to }

        const over = await refusal(
          app.moveAll(input, editor, { maxNotes: null, maxTransactions: 3 }),
        )

        expect(over).toMatchObject({
          code: "PLAN_LIMIT_REACHED",
          entitlement: "maxTransactions",
          limit: 3,
        })
        expect((await entriesOf(sql, from)).map((row) => row.id)).toEqual(entries.sort())
        expect((await transfersOf(sql, from)).map((row) => row.id)).toEqual(transfers.sort())

        const fits = await app.moveAll(input, editor, { maxNotes: null, maxTransactions: 4 })

        expect(fits.counts).toMatchObject({ transactions: 2, transfers: 2 })
        expect(await transfersOf(sql, from)).toEqual([])
      },
    )

    await t.step(
      "refuses whole when the source's live entries and the target's own live transfers together pass its plan's maxTransactions",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const theirs = {
          fromAccountId: await insertAccount(sql, to, "Theirs", editor),
          toAccountId: await insertAccount(sql, to, "Their savings", editor),
        }
        await insertTransfer(sql, to, theirs, editor)
        await insertTransfer(sql, to, theirs, editor)
        const refs = {
          accountId: await insertAccount(sql, from, "Main", editor),
          categoryId: await insertCategory(sql, from, "Food", editor),
        }
        const moving = [
          await insertEntry(sql, from, refs, editor),
          await insertEntry(sql, from, refs, editor),
        ]

        const over = await refusal(
          app.moveAll({ fromGroupId: from, toGroupId: to }, editor, {
            maxNotes: null,
            maxTransactions: 3,
          }),
        )

        expect(over).toMatchObject({ code: "PLAN_LIMIT_REACHED", entitlement: "maxTransactions" })
        expect((await entriesOf(sql, from)).map((row) => row.id)).toEqual(moving.sort())
      },
    )

    await t.step(
      "moves every repeating rule, deleted ones included, with the account and category it names",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { owner, editor, from, to } = await seed(sql, [])
        const refs = {
          accountId: await insertAccount(sql, from, "Main", editor),
          categoryId: await insertCategory(sql, from, "Housing", editor),
        }
        const live = await insertRule(sql, from, refs, owner)
        const binned = await insertRule(sql, from, refs, owner, true)

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result).toMatchObject({
          moved: 4,
          counts: { recurringRules: 2, accounts: 1, categories: 1 },
        })
        expect(await rulesOf(sql, from)).toEqual([])
        const moved = {
          ...refs,
          amount: "1330",
          currency: "EUR",
          rrule: "FREQ=MONTHLY;BYMONTHDAY=1",
          skippedDates: ["2026-12-01"],
          createdByUserId: owner,
          updatedByUserId: editor,
          version: 2,
        }
        expect(await rulesOf(sql, to)).toEqual([
          { id: live, ...moved, deleted: false },
          { id: binned, ...moved, deleted: true },
        ])
      },
    )

    await t.step(
      "refuses whole when the source's live repeating rules would take the target over its plan's maxRecurringRules",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        const theirs = {
          accountId: await insertAccount(sql, to, "Theirs", editor),
          categoryId: await insertCategory(sql, to, "Theirs", editor),
        }
        await insertRule(sql, to, theirs, editor)
        const refs = {
          accountId: await insertAccount(sql, from, "Main", editor),
          categoryId: await insertCategory(sql, from, "Housing", editor),
        }
        const moving = [
          await insertRule(sql, from, refs, editor),
          await insertRule(sql, from, refs, editor),
          await insertRule(sql, from, refs, editor, true),
        ]
        const input = { fromGroupId: from, toGroupId: to }

        const over = await refusal(
          app.moveAll(input, editor, { maxNotes: null, maxRecurringRules: 2 }),
        )

        expect(over).toMatchObject({
          code: "PLAN_LIMIT_REACHED",
          entitlement: "maxRecurringRules",
          limit: 2,
        })
        expect((await rulesOf(sql, from)).map((rule) => rule.id)).toEqual(moving.sort())
        expect((await accountsOf(sql, from)).map((account) => account.id)).toEqual([
          refs.accountId,
        ])
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)

        // The deleted one does not count: three live rules fit a cap of three.
        const fits = await app.moveAll(input, editor, { maxNotes: null, maxRecurringRules: 3 })

        expect(fits.counts).toMatchObject({ recurringRules: 3 })
        expect(await rulesOf(sql, from)).toEqual([])
      },
    )

    await t.step(
      "moves payee memory with the categories it names; a payee the target remembers keeps the target's choice; a refused category move leaves it all in the source",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const food = await insertCategory(sql, from, "Food", editor)
        const theirs = await insertCategory(sql, to, "Theirs", editor)
        const remember = async (groupId: string, key: string, categoryId: string) => {
          const id = uuidV7()
          await sql`
            INSERT INTO payee_memory (id, group_id, payee_key, category_id, updated_by_user_id)
            VALUES (${id}, ${groupId}, ${key}, ${categoryId}, ${editor})
          `
          return id
        }
        const coffee = await remember(from, "coffee bar", food)
        await remember(from, "example grocer", food)
        const kept = await remember(to, "example grocer", theirs)
        const memoryOf = async (groupId: string) => [
          ...await sql`
            SELECT id, payee_key, category_id FROM payee_memory
            WHERE group_id = ${groupId} ORDER BY payee_key
          `,
        ]

        // A category of the same name in the target refuses the categories' move, and with it all.
        const clash = await insertCategory(sql, to, "Food", editor)
        const before = await memoryOf(from)
        expect(await refusal(app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)))
          .toMatchObject({ code: "CATEGORY_NAME_TAKEN" })
        expect(await memoryOf(from)).toEqual(before)
        await sql`UPDATE categories SET name = 'Food elsewhere' WHERE id = ${clash}`

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result.counts).toMatchObject({ payeeMemory: 1, categories: 1 })
        expect(await memoryOf(from)).toEqual([])
        expect(await memoryOf(to)).toEqual([
          { id: coffee, payeeKey: "coffee bar", categoryId: food },
          { id: kept, payeeKey: "example grocer", categoryId: theirs },
        ])
      },
    )

    await t.step(
      "moves every budget limit and envelope move with the categories they name, ids and authors kept",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { owner, editor, from, to } = await seed(sql, [])
        const food = await insertCategory(sql, from, "Food", editor)
        const fun = await insertCategory(sql, from, "Fun", editor)
        const limit = await insertBudget(sql, from, food, "2026-10-01", owner)
        const removed = await insertBudget(sql, from, food, "2026-11-01", owner, null)
        const move = await insertBudgetMove(
          sql,
          from,
          { fromCategoryId: food, toCategoryId: fun },
          owner,
        )
        const stampedWith = String(await sequenceOf(sql, to))

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result).toMatchObject({
          moved: 5,
          counts: { budgets: 2, budgetMoves: 1, categories: 2 },
        })
        expect(await budgetsOf(sql, from)).toEqual([])
        expect(await budgetMovesOf(sql, from)).toEqual([])
        const moved = {
          categoryId: food,
          createdByUserId: owner,
          updatedByUserId: editor,
          version: 2,
          changeSequence: stampedWith,
        }
        expect(await budgetsOf(sql, to)).toEqual([
          { id: limit, ...moved, month: "2026-10", amount: "40000", currency: "EUR" },
          { id: removed, ...moved, month: "2026-11", amount: null, currency: null },
        ])
        expect(await budgetMovesOf(sql, to)).toEqual([
          {
            id: move,
            fromCategoryId: food,
            toCategoryId: fun,
            amount: "2500",
            createdByUserId: owner,
            changeSequence: stampedWith,
          },
        ])
      },
    )

    await t.step(
      "leaves each household's budgeting method rows where they are, even when both have one for the same month",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const food = await insertCategory(sql, from, "Food", editor)
        await insertBudget(sql, from, food, "2026-11-01", editor)
        const sourceMethod = await insertBudgetMethod(sql, from, "2026-11-01", 2, editor)
        const targetMethod = await insertBudgetMethod(sql, to, "2026-11-01", 1, editor)

        const result = await app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result.counts).toMatchObject({ budgets: 1, categories: 1 })
        expect(await budgetMethodIdsOf(sql, to)).toEqual([targetMethod])
        expect(await budgetMethodIdsOf(sql, from)).toEqual([sourceMethod])
      },
    )

    await t.step(
      "a refused category move leaves every budget row and envelope move in the source",
      async () => {
        const app = new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES)
        const { editor, from, to } = await seed(sql, [])
        const food = await insertCategory(sql, from, "Food", editor)
        const fun = await insertCategory(sql, from, "Fun", editor)
        await insertCategory(sql, to, "Food", editor)
        const limit = await insertBudget(sql, from, food, "2026-11-01", editor)
        const move = await insertBudgetMove(
          sql,
          from,
          { fromCategoryId: food, toCategoryId: fun },
          editor,
        )

        const refused = await refusal(
          app.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP),
        )

        expect(refused).toMatchObject({ code: "CATEGORY_NAME_TAKEN" })
        expect((await budgetsOf(sql, from)).map((row) => row.id)).toEqual([limit])
        expect((await budgetMovesOf(sql, from)).map((row) => row.id)).toEqual([move])
        expect(await budgetsOf(sql, to)).toEqual([])
      },
    )

    await t.step(
      "with the notes off, moving a group's data moves its tags and leaves its notes where they were",
      async () => {
        const off = new AppDbBase({ sql, notes: NOTES_OFF }).groupData
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        const tag = await insertTag(sql, from, "Work", editor)

        const result = await off.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result.moved).toBe(1)
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)
        expect(await notes.count(to)).toBe(0)
        expect(await tagsOf(sql, from)).toEqual([])
        expect((await tagsOf(sql, to)).map((row) => row.id)).toEqual([tag])
      },
    )

    await t.step(
      "with the notes off, moving a group's data still moves its accounts",
      async () => {
        const off = new AppDbBase({ sql, notes: NOTES_OFF }).groupData
        const { editor, from, to, ids, notes } = await seed(sql, ["a"])
        const main = await insertAccount(sql, from, "Main", editor)

        const result = await off.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP)

        expect(result).toEqual({
          moved: 1,
          counts: {
            transactionTags: 0,
            tags: 0,
            accounts: 1,
            categories: 0,
            transactions: 0,
            transfers: 0,
            recurringRules: 0,
            budgets: 0,
            budgetMoves: 0,
            goals: 0,
            payeeMemory: 0,
          },
        })
        expect(await accountsOf(sql, from)).toEqual([])
        expect(await accountsOf(sql, to)).toEqual([
          { id: main, name: "Main", archived: false, isDefault: false, version: 2 },
        ])
        // The note itself stays with the source group: only the accounts moved.
        expect((await notes.list(from, { limit: 10 })).notes.map((note) => note.id)).toEqual(ids)
        expect(await notes.count(to)).toBe(0)
      },
    )

    await t.step("two moves in opposite directions both finish, none deadlocks", async () => {
      const { editor, from, to, notes } = await seed(sql, ["a"])
      await notes.create(
        { groupId: to, id: uuidV7(), title: "b", body: "" },
        editor,
        null,
      )

      const results = await runBlockedOnLock(sql, from, [
        () => mover.moveAll({ fromGroupId: from, toGroupId: to }, editor, NO_CAP),
        () => mover.moveAll({ fromGroupId: to, toGroupId: from }, editor, NO_CAP),
      ])

      expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"])
      const moved = results.map((result) =>
        (result as PromiseFulfilledResult<{ moved: number }>).value.moved
      )
      expect(moved.sort()).toEqual([1, 2])
      expect((await notes.count(from)) + (await notes.count(to))).toBe(2)
    })
  })
})
