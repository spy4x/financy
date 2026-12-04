/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import { Hono } from "hono"
import { QueryBus } from "@spy4x/platform/cqrs"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { type ChangesAnswer, changesAnswerSchema } from "@spy4x/realtime/changes"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type Actor, UserMFAStatus } from "@domain/identity"
import { GroupChangesQuery, GroupError, type GroupRepository } from "@domain/groups"
import type { Note } from "@domain/notes"
import { AccountKind } from "@domain/accounts"
import { type CategoryIcon, CategoryKind } from "@domain/categories"
import { type Transaction, TransactionKind } from "@domain/transactions"
import type { Transfer } from "@domain/transfers"
import type { RecurringRule } from "@domain/recurring"
import type { Goal } from "@domain/goals"
import { PostgresGoalRepository } from "@server/goals/postgres-goal-repository.ts"
import { PostgresRecurringRuleRepository } from "@server/recurring/postgres-recurring-rule-repository.ts"
import { PostgresAccountRepository } from "@server/accounts/postgres-account-repository.ts"
import { PostgresCategoryRepository } from "@server/categories/postgres-category-repository.ts"
import { purgeChangeTombstones, readGroupChanges } from "@server/groups/group-changes.ts"
import { PostgresGroupDataMover } from "@server/groups/postgres-group-data-mover.ts"
import { noteMovable } from "@server/notes/note-movable.ts"
import { PostgresNoteRepository } from "@server/notes/postgres-note-repository.ts"
import { PostgresTagRepository } from "@server/tags/postgres-tag-repository.ts"
import { PostgresTransactionRepository } from "@server/transactions/postgres-transaction-repository.ts"
import { PostgresTransferRepository } from "@server/transfers/postgres-transfer-repository.ts"
import { tagMovable } from "@server/tags/tag-movable.ts"
import {
  AppDbBase,
  CHANGES_AGGREGATES,
  MOVABLE_AGGREGATES,
} from "../../apps/api/services/db-base.ts"
import { NOTES_OFF } from "@server/notes/setup.ts"
import { createSessionGate } from "../../apps/api/cqrs/session-gate.ts"
import { createGroupChangesHandler } from "../../apps/api/features/groups/handlers.ts"
import {
  createGroupOperations,
  type GroupOperationDependencies,
} from "../../apps/api/features/groups/operations.ts"
import { createGroupsRoute, type GroupsRouteDependencies } from "../../apps/api/routes/groups.ts"
import type { APIContext } from "../../apps/api/_types.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import { team, withSchema } from "./group-team.ts"

/**
 * The changes pull of a group (`GET /api/groups/:groupId/changes`, socket `group.changes`) against
 * a real Postgres: what a page holds, where it ends, when a cursor is too old, and that only a
 * member is answered. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

function actor(userId: number): Actor {
  return {
    userId,
    userMfa: UserMFAStatus.NOT_CONFIGURED,
    sessionSecondFactor: SecondFactorStatus.NotRequired,
  }
}

function changesOf(sql: postgres.Sql, groups: GroupRepository) {
  const queries = new QueryBus()
  queries.use(createSessionGate([]))
  queries.register(
    GroupChangesQuery,
    createGroupChangesHandler(groups, {
      read: (groupId, after) => readGroupChanges(sql, CHANGES_AGGREGATES, groupId, after),
    }),
  )
  const changes = (query: GroupChangesQuery) => queries.execute(query)
  const operations = createGroupOperations({ changes } as unknown as GroupOperationDependencies)
  const call = async (userId: number, payload: unknown): Promise<unknown> =>
    await operations["group.changes"].handle(
      { actor: actor(userId), payload, requestId: "req" } as never,
    )
  const rest = (userId: number, path: string) => {
    const app = new Hono<APIContext>()
    app.use("*", async (c, next) => {
      c.set("requestId", "req-changes")
      c.set("auth", buildAuthData({ user: { id: userId }, session: { userId } }))
      await next()
    })
    app.route(
      "/groups",
      createGroupsRoute(
        { changes, passwordLimit: (_c, next) => next() } as GroupsRouteDependencies,
      ),
    )
    return app.request(`/groups${path}`)
  }
  return { call, rest }
}

/** The answer as a page, checked against the wire shape the device checks it with. */
function page(answer: unknown) {
  const checked = changesAnswerSchema.assert(answer)
  if (checked.status !== "changes") throw new Error(`Expected a page, got ${checked.status}`)
  return checked
}

function ids(rows: unknown[] | undefined): string[] {
  return (rows ?? []).map((row) => (row as { id: string }).id).sort()
}

async function current(sql: postgres.Sql, groupId: string): Promise<number> {
  return Number(
    (await sql<{ current: string }[]>`
      SELECT (next_change_sequence - 1)::text AS current FROM groups WHERE id = ${groupId}
    `)[0].current,
  )
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(() => null, (error) => error)
}

Deno.test("group changes against Postgres", async (t) => {
  await withSchema(async (sql) => {
    const { repository: groups, groupId, owner, viewer, stranger } = await team(sql)
    const notes = new PostgresNoteRepository(sql)
    const tags = new PostgresTagRepository(sql)
    const { call, rest } = changesOf(sql, groups)
    const other = (await groups.create({ id: uuidV7(), name: "Other" }, owner)).group.id
    const create = async (group: string, title: string, tagIds: string[] = []): Promise<Note> =>
      (await notes.create(
        { groupId: group, id: uuidV7(), title, body: `${title} body`, tagIds },
        owner,
        null,
      )).note
    const red = (await tags.create({ groupId, id: uuidV7(), name: "Red", color: "#dc2626" }, owner))
      .tag
    const kept = await create(groupId, "Kept", [red.id])
    const edited = await create(groupId, "Edited")
    const deleted = await create(groupId, "Secret plans")
    const moved = await create(groupId, "Moved")
    const elsewhere = await create(other, "In another group")
    const cursor = await current(sql, groupId)

    await t.step("from 0 a member gets every live row of the group and no tombstones", async () => {
      const answer = page(await call(viewer, { groupId, after: 0 }))
      expect(ids(answer.upserts.notes)).toEqual(ids([kept, edited, deleted, moved]))
      expect(ids(answer.upserts.tags)).toEqual([red.id])
      expect(answer.tombstones).toEqual([])
      expect(answer).toMatchObject({ after: 0, through: cursor, current: cursor, more: false })
      expect(JSON.stringify(answer)).not.toContain(elsewhere.id)
    })

    const blue =
      (await tags.create({ groupId, id: uuidV7(), name: "Blue", color: "#2563eb" }, owner))
        .tag
    await notes.update(
      { groupId, id: edited.id, title: "Edited again", body: "", expectedVersion: edited.version },
      owner,
    )
    await notes.delete({ groupId, id: deleted.id, expectedVersion: deleted.version }, owner)
    await notes.move({ fromGroupId: groupId, toGroupId: other, noteIds: [moved.id] }, owner, null)
    await tags.delete({ groupId, id: red.id, expectedVersion: red.version }, owner)

    await t.step(
      "after a cursor the page holds the rows written since and a tombstone for each row gone",
      async () => {
        const answer = page(await call(viewer, { groupId, after: cursor }))
        expect(ids(answer.upserts.notes)).toEqual([edited.id])
        expect(ids(answer.upserts.tags)).toEqual([blue.id])
        expect(answer.tombstones).toEqual([
          { kind: "notes", id: deleted.id },
          { kind: "notes", id: moved.id },
          { kind: "tags", id: red.id },
        ])
        expect(answer).toMatchObject({ after: cursor, more: false })
        expect(answer.through).toBe(await current(sql, groupId))
      },
    )

    await t.step("a deleted note's title and body never reach the page", async () => {
      const answer = await call(viewer, { groupId, after: cursor })
      expect(JSON.stringify(answer)).not.toContain("Secret plans")
    })

    await t.step(
      "with the notes off a page holds the tags and their tombstones, and no note or tombstone of one",
      async () => {
        const off = new AppDbBase({ sql, notes: NOTES_OFF }).groupChanges
        // Entries, transfers, repeating rules and goals are not notes: they stay in the pull, and
        // this group has none.
        const none = { transactions: [], transfers: [], recurring_rules: [], goals: [] }
        const fromZero = page(await off.read(groupId, 0))
        expect(Object.keys(fromZero.upserts).sort()).toEqual([...Object.keys(none), "tags"].sort())
        expect(fromZero.upserts).toMatchObject(none)
        expect(ids(fromZero.upserts.tags)).toEqual([blue.id])
        expect(fromZero.tombstones).toEqual([])
        expect(fromZero.through).toBe(await current(sql, groupId))

        const afterCursor = page(await off.read(groupId, cursor))
        expect(afterCursor.upserts).toMatchObject(none)
        expect(ids(afterCursor.upserts.tags)).toEqual([blue.id])
        expect(afterCursor.tombstones).toEqual([{ kind: "tags", id: red.id }])
        expect(afterCursor.through).toBe(await current(sql, groupId))
      },
    )

    await t.step("the group a note moved into gets it as a row, not a tombstone", async () => {
      const answer = page(await call(owner, { groupId: other, after: 0 }))
      expect(ids(answer.upserts.notes)).toEqual(ids([elsewhere, moved]))
    })

    await t.step(
      "a note restored after its delete comes as a row, without its tombstone",
      async () => {
        await notes.restore({ groupId, id: deleted.id }, owner, null)
        const answer = page(await call(viewer, { groupId, after: cursor }))
        expect(ids(answer.upserts.notes)).toEqual(ids([edited, deleted]))
        expect(answer.tombstones).not.toContainEqual({ kind: "notes", id: deleted.id })
      },
    )

    await t.step("a page ends at the limit and never splits one sequence", async () => {
      const first = page(await readGroupChanges(sql, CHANGES_AGGREGATES, groupId, cursor, 2))
      expect(first.more).toBe(true)
      // The two changes after the cursor are the new tag and the edit, one sequence each.
      expect(first.through).toBe(cursor + 2)
      expect(first.through).toBeLessThan(first.current)
      const rows = first.tombstones.length + ids(first.upserts.notes).length +
        ids(first.upserts.tags).length
      expect(rows).toBeLessThanOrEqual(2)
      let after = first.through
      const seen = [...first.tombstones.map((gone) => gone.id), ...ids(first.upserts.notes)]
      for (let pages = 0; pages < 10 && after < first.current; pages++) {
        const next = page(await readGroupChanges(sql, CHANGES_AGGREGATES, groupId, after, 2))
        expect(next.through).toBeGreaterThan(after)
        seen.push(...next.tombstones.map((gone) => gone.id), ...ids(next.upserts.notes))
        after = next.through
      }
      expect(after).toBe(first.current)
      expect(seen).toContain(edited.id)
      expect(seen).toContain(moved.id)
    })

    await t.step("a cursor ahead of the group's sequence is too old", async () => {
      const now = await current(sql, groupId)
      expect(await call(viewer, { groupId, after: now + 1 })).toEqual({
        status: "too-old",
        current: now,
      })
    })

    await t.step("moving all data out makes every older cursor of the source too old", async () => {
      const target = (await groups.create({ id: uuidV7(), name: "Target" }, owner)).group.id
      await new PostgresGroupDataMover(sql, [tagMovable, noteMovable]).moveAll(
        { fromGroupId: groupId, toGroupId: target },
        owner,
        {},
      )
      const now = await current(sql, groupId)
      expect(await call(viewer, { groupId, after: cursor })).toEqual({
        status: "too-old",
        current: now,
      })
      expect(page(await call(viewer, { groupId, after: now })).upserts.notes).toEqual([])
      expect(page(await call(viewer, { groupId, after: 0 })).upserts.notes).toEqual([])
    })

    await t.step("forgetting old tombstones makes the cursors before them too old", async () => {
      const before = await current(sql, other)
      const gone = await create(other, "Gone")
      await notes.delete({ groupId: other, id: gone.id, expectedVersion: gone.version }, owner)
      expect(page(await call(owner, { groupId: other, after: before })).tombstones).toEqual([
        { kind: "notes", id: gone.id },
      ])
      expect(await purgeChangeTombstones(sql, new Date())).toBe(0)
      const later = new Date(Date.now() + 91 * 24 * 60 * 60 * 1000)
      expect(await purgeChangeTombstones(sql, later)).toBeGreaterThanOrEqual(1)
      expect(await call(owner, { groupId: other, after: before })).toMatchObject({
        status: "too-old",
      })
      const now = await current(sql, other)
      expect(page(await call(owner, { groupId: other, after: now })).tombstones).toEqual([])
    })

    await t.step("a person who is not a member is told the group does not exist", async () => {
      const error = await refusal(call(stranger, { groupId, after: 0 }))
      expect(error).toBeInstanceOf(GroupError)
      expect((error as GroupError).code).toBe("GROUP_NOT_FOUND")
      const response = await rest(stranger, `/${groupId}/changes?after=0`)
      expect(response.status).toBe(404)
      expect(await response.text()).not.toContain("Kept")
    })

    await t.step("over REST a member gets the same page", async () => {
      const response = await rest(owner, `/${other}/changes?after=0`)
      expect(response.status).toBe(200)
      const answer: ChangesAnswer = page(await response.json())
      expect(ids(answer.status === "changes" ? answer.upserts.notes : [])).toContain(elsewhere.id)
    })

    await t.step("an after that is not a non-negative integer is a bad request", async () => {
      for (const after of ["-1", "1.5", "01", "1e3", "abc", ""]) {
        const response = await rest(owner, `/${other}/changes?after=${after}`)
        expect(response.status).toBe(400)
      }
      expect((await rest(owner, `/${other}/changes`)).status).toBe(400)
      for (const after of [-1, 1.5, "3", null, Number.MAX_SAFE_INTEGER + 1]) {
        const error = await refusal(call(owner, { groupId: other, after }))
        expect((error as GroupError).code).toBe("INVALID_REQUEST")
      }
      const extra = await refusal(call(owner, { groupId: other, after: 0, more: true }))
      expect((extra as GroupError).code).toBe("INVALID_REQUEST")
    })
  })
})

Deno.test("entries in the changes pull against Postgres", async (t) => {
  await withSchema(async (sql) => {
    const { repository: groups, groupId, owner, viewer } = await team(sql)
    const accounts = new PostgresAccountRepository(sql)
    const categories = new PostgresCategoryRepository(sql)
    const transactions = new PostgresTransactionRepository(sql)
    const { call } = changesOf(sql, groups)
    const other = (await groups.create({ id: uuidV7(), name: "Other" }, owner)).group.id

    /** An account and an expense category in `group`, made by the owner; names differ per household. */
    async function setup(group: string, name: string) {
      const account = (await accounts.create({
        groupId: group,
        id: uuidV7(),
        name: "Main",
        kind: AccountKind.BANK,
        currency: "USD",
        startingBalance: 0,
        allowance: null,
      }, owner)).account.id
      const category = (await categories.create({
        groupId: group,
        id: uuidV7(),
        name,
        kind: CategoryKind.EXPENSE,
        icon: "utensils" as CategoryIcon,
        color: "#c2410c",
        parentId: null,
        allowance: null,
      }, owner)).category.id
      return { accountId: account, categoryId: category }
    }
    const here = await setup(groupId, "Food")
    const there = await setup(other, "Groceries")
    const fields = (references: { accountId: string; categoryId: string }, memo: string) => ({
      ...references,
      kind: TransactionKind.EXPENSE,
      amount: 1234,
      currency: "USD",
      memo,
      date: "2026-11-05",
    })
    const entry = async (group: string, memo: string): Promise<Transaction> =>
      (await transactions.create(
        {
          groupId: group,
          id: uuidV7(),
          ...fields(group === groupId ? here : there, memo),
          allowance: null,
        },
        owner,
      )).transaction
    const kept = await entry(groupId, "Kept")
    const edited = await entry(groupId, "Edited")
    const deleted = await entry(groupId, "Secret entry memo")
    const elsewhere = await entry(other, "In another household")
    const cursor = await current(sql, groupId)

    await t.step(
      "from 0 a member gets every live entry of the household and no tombstones",
      async () => {
        const answer = page(await call(viewer, { groupId, after: 0 }))
        expect(ids(answer.upserts.transactions)).toEqual(ids([kept, edited, deleted]))
        expect(answer.tombstones).toEqual([])
        expect(JSON.stringify(answer)).not.toContain(elsewhere.id)
      },
    )

    await transactions.update(
      {
        groupId,
        id: edited.id,
        ...fields(here, "Edited again"),
        expectedVersion: edited.version,
      },
      owner,
    )
    await transactions.delete({ groupId, id: deleted.id, expectedVersion: deleted.version }, owner)
    const added = await entry(groupId, "Added")
    await entry(other, "Also in another household")

    await t.step(
      "after a cursor the page holds the entries written since and a tombstone for the deleted one",
      async () => {
        const answer = page(await call(viewer, { groupId, after: cursor }))
        expect(ids(answer.upserts.transactions)).toEqual(ids([edited, added]))
        const memo = (answer.upserts.transactions as Transaction[])
          .find((row) => row.id === edited.id)?.memo
        expect(memo).toBe("Edited again")
        expect(answer.tombstones).toEqual([{ kind: "transactions", id: deleted.id }])
        expect(answer.through).toBe(await current(sql, groupId))
      },
    )

    await t.step("a deleted entry's memo never reaches the page", async () => {
      for (const after of [0, cursor]) {
        expect(JSON.stringify(await call(viewer, { groupId, after }))).not.toContain(
          "Secret entry memo",
        )
      }
    })

    await t.step("another household's entries never reach the page", async () => {
      for (const after of [0, cursor]) {
        const text = JSON.stringify(await call(viewer, { groupId, after }))
        expect(text).not.toContain("another household")
        expect(text).not.toContain(elsewhere.id)
      }
    })

    await t.step("with the notes off entries are still pulled", async () => {
      const off = new AppDbBase({ sql, notes: NOTES_OFF }).groupChanges
      const answer = page(await off.read(groupId, cursor))
      expect(ids(answer.upserts.transactions)).toEqual(ids([edited, added]))
      expect(answer.tombstones).toEqual([{ kind: "transactions", id: deleted.id }])
    })

    await t.step("a page counts a deleted entry once, by its tombstone", async () => {
      // After the cursor: the edit, the delete and the new entry, one sequence each. A page of two
      // ends after the delete; counting the deleted row as well would end it after the edit.
      const first = page(
        await readGroupChanges(sql, CHANGES_AGGREGATES, groupId, cursor, 2),
      )
      expect(first.through).toBe(cursor + 2)
      expect(ids(first.upserts.transactions)).toEqual([edited.id])
      expect(first.tombstones).toEqual([{ kind: "transactions", id: deleted.id }])
      expect(first.more).toBe(true)
    })

    await t.step(
      "an entry restored after its delete comes as a row, without its tombstone",
      async () => {
        await transactions.restore({ groupId, id: deleted.id, allowance: null }, owner)
        const answer = page(await call(viewer, { groupId, after: cursor }))
        expect(ids(answer.upserts.transactions)).toEqual(ids([edited, deleted, added]))
        expect(answer.tombstones).toEqual([])
      },
    )

    await t.step(
      "moving all data makes the source's cursors too old and gives the target the live entries as rows",
      async () => {
        const gone = await entry(groupId, "Binned before the move")
        await transactions.delete({ groupId, id: gone.id, expectedVersion: gone.version }, owner)
        const sourceCursor = await current(sql, groupId)
        const targetCursor = await current(sql, other)
        await new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES).moveAll(
          { fromGroupId: groupId, toGroupId: other },
          owner,
          {},
        )
        expect(await call(viewer, { groupId, after: sourceCursor })).toMatchObject({
          status: "too-old",
        })
        expect(page(await call(viewer, { groupId, after: 0 })).upserts.transactions).toEqual([])
        const target = page(await call(owner, { groupId: other, after: targetCursor }))
        expect(ids(target.upserts.transactions)).toEqual(ids([kept, edited, deleted, added]))
        expect(target.tombstones).toEqual([])
        expect(JSON.stringify(target)).not.toContain(gone.id)
      },
    )
  })
})

Deno.test("transfers in the changes pull against Postgres", async (t) => {
  await withSchema(async (sql) => {
    const { repository: groups, groupId, owner, viewer } = await team(sql)
    const accounts = new PostgresAccountRepository(sql)
    const transfers = new PostgresTransferRepository(sql)
    const { call } = changesOf(sql, groups)
    const other = (await groups.create({ id: uuidV7(), name: "Other" }, owner)).group.id

    /** Two USD accounts in `group`, made by the owner, so a transfer between them needs no rate. */
    async function setup(group: string) {
      const account = async (name: string) =>
        (await accounts.create({
          groupId: group,
          id: uuidV7(),
          name,
          kind: AccountKind.BANK,
          currency: "USD",
          startingBalance: 0,
          allowance: null,
        }, owner)).account.id
      return { fromAccountId: await account("Checking"), toAccountId: await account("Savings") }
    }
    const here = await setup(groupId)
    const there = await setup(other)
    const fields = (references: { fromAccountId: string; toAccountId: string }, memo: string) => ({
      ...references,
      sentAmount: 5000,
      memo,
      date: "2026-11-05",
    })
    const transfer = async (group: string, memo: string): Promise<Transfer> =>
      (await transfers.create(
        {
          groupId: group,
          id: uuidV7(),
          ...fields(group === groupId ? here : there, memo),
          allowance: null,
        },
        owner,
      )).transfer
    const kept = await transfer(groupId, "Kept")
    const edited = await transfer(groupId, "Edited")
    const deleted = await transfer(groupId, "Secret transfer memo")
    const elsewhere = await transfer(other, "In another household")
    const cursor = await current(sql, groupId)

    await t.step(
      "from 0 a member gets every live transfer of the household and no tombstones",
      async () => {
        const answer = page(await call(viewer, { groupId, after: 0 }))
        expect(ids(answer.upserts.transfers)).toEqual(ids([kept, edited, deleted]))
        expect(answer.tombstones).toEqual([])
        expect(JSON.stringify(answer)).not.toContain(elsewhere.id)
      },
    )

    await transfers.update(
      { groupId, id: edited.id, ...fields(here, "Edited again"), expectedVersion: edited.version },
      owner,
    )
    await transfers.delete({ groupId, id: deleted.id, expectedVersion: deleted.version }, owner)
    const added = await transfer(groupId, "Added")
    await transfer(other, "Also in another household")

    await t.step(
      "after a cursor the page holds the transfers written since and a tombstone for the deleted one",
      async () => {
        const answer = page(await call(viewer, { groupId, after: cursor }))
        expect(ids(answer.upserts.transfers)).toEqual(ids([edited, added]))
        const memo = (answer.upserts.transfers as Transfer[])
          .find((row) => row.id === edited.id)?.memo
        expect(memo).toBe("Edited again")
        expect(answer.tombstones).toEqual([{ kind: "transfers", id: deleted.id }])
        expect(answer.through).toBe(await current(sql, groupId))
      },
    )

    await t.step("a deleted transfer's memo never reaches the page", async () => {
      for (const after of [0, cursor]) {
        expect(JSON.stringify(await call(viewer, { groupId, after }))).not.toContain(
          "Secret transfer memo",
        )
      }
    })

    await t.step("another household's transfers never reach the page", async () => {
      for (const after of [0, cursor]) {
        const text = JSON.stringify(await call(viewer, { groupId, after }))
        expect(text).not.toContain("another household")
        expect(text).not.toContain(elsewhere.id)
      }
    })

    await t.step("with the notes off transfers are still pulled", async () => {
      const off = new AppDbBase({ sql, notes: NOTES_OFF }).groupChanges
      const answer = page(await off.read(groupId, cursor))
      expect(ids(answer.upserts.transfers)).toEqual(ids([edited, added]))
      expect(answer.tombstones).toEqual([{ kind: "transfers", id: deleted.id }])
    })

    await t.step("a page holds only the transfers changed up to its end", async () => {
      // After the cursor: the edit, the delete and the new transfer, one sequence each. A page of
      // two ends after the delete, so the new transfer waits for the next page.
      const first = page(await readGroupChanges(sql, CHANGES_AGGREGATES, groupId, cursor, 2))
      expect(first.through).toBe(cursor + 2)
      expect(ids(first.upserts.transfers)).toEqual([edited.id])
      expect(first.tombstones).toEqual([{ kind: "transfers", id: deleted.id }])
      expect(first.more).toBe(true)
      const next = page(await readGroupChanges(sql, CHANGES_AGGREGATES, groupId, first.through, 2))
      expect(ids(next.upserts.transfers)).toEqual([added.id])
      expect(next.tombstones).toEqual([])
    })

    await t.step(
      "a transfer restored after its delete comes as a row, without its tombstone",
      async () => {
        await transfers.restore({ groupId, id: deleted.id, allowance: null }, owner)
        const answer = page(await call(viewer, { groupId, after: cursor }))
        expect(ids(answer.upserts.transfers)).toEqual(ids([edited, deleted, added]))
        expect(answer.tombstones).toEqual([])
      },
    )
  })
})

Deno.test("repeating rules in the changes pull against Postgres", async (t) => {
  await withSchema(async (sql) => {
    const { repository: groups, groupId, owner, viewer } = await team(sql)
    const accounts = new PostgresAccountRepository(sql)
    const categories = new PostgresCategoryRepository(sql)
    const rules = new PostgresRecurringRuleRepository(sql)
    const { call } = changesOf(sql, groups)
    const other = (await groups.create({ id: uuidV7(), name: "Other" }, owner)).group.id

    /** An account and an expense category in `group`, made by the owner; names differ per household. */
    async function setup(group: string, name: string) {
      const account = (await accounts.create({
        groupId: group,
        id: uuidV7(),
        name: "Main",
        kind: AccountKind.BANK,
        currency: "USD",
        startingBalance: 0,
        allowance: null,
      }, owner)).account.id
      const category = (await categories.create({
        groupId: group,
        id: uuidV7(),
        name,
        kind: CategoryKind.EXPENSE,
        icon: "house" as CategoryIcon,
        color: "#c2410c",
        parentId: null,
        allowance: null,
      }, owner)).category.id
      return { accountId: account, categoryId: category }
    }
    const here = await setup(groupId, "Rent")
    const there = await setup(other, "Housing")
    const fields = (references: { accountId: string; categoryId: string }, memo: string) => ({
      ...references,
      kind: TransactionKind.EXPENSE,
      amount: 120000,
      currency: "USD",
      accountAmount: null,
      memo,
      rrule: "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1",
      startDate: "2027-01-01",
      endDate: null,
      count: null,
    })
    const rule = async (group: string, memo: string): Promise<RecurringRule> =>
      (await rules.create(
        {
          groupId: group,
          id: uuidV7(),
          ...fields(group === groupId ? here : there, memo),
          allowance: null,
        },
        owner,
      )).rule
    const kept = await rule(groupId, "Kept")
    const edited = await rule(groupId, "Edited")
    const deleted = await rule(groupId, "Secret rule memo")
    const elsewhere = await rule(other, "In another household")
    const cursor = await current(sql, groupId)

    await t.step(
      "from 0 a member gets every live rule of the household and no tombstones",
      async () => {
        const answer = page(await call(viewer, { groupId, after: 0 }))
        expect(ids(answer.upserts.recurring_rules)).toEqual(ids([kept, edited, deleted]))
        expect(answer.tombstones).toEqual([])
        expect(JSON.stringify(answer)).not.toContain(elsewhere.id)
      },
    )

    await rules.update(
      { groupId, id: edited.id, ...fields(here, "Edited again"), expectedVersion: edited.version },
      owner,
    )
    await rules.delete({ groupId, id: deleted.id, expectedVersion: deleted.version }, owner)
    const added = await rule(groupId, "Added")
    await rule(other, "Also in another household")

    await t.step(
      "after a cursor the page holds the rules written since and a tombstone for the deleted one",
      async () => {
        const answer = page(await call(viewer, { groupId, after: cursor }))
        expect(ids(answer.upserts.recurring_rules)).toEqual(ids([edited, added]))
        const memo = (answer.upserts.recurring_rules as RecurringRule[])
          .find((row) => row.id === edited.id)?.memo
        expect(memo).toBe("Edited again")
        expect(answer.tombstones).toEqual([{ kind: "recurring_rules", id: deleted.id }])
        expect(answer.through).toBe(await current(sql, groupId))
      },
    )

    await t.step("a deleted rule's memo never reaches the page", async () => {
      for (const after of [0, cursor]) {
        expect(JSON.stringify(await call(viewer, { groupId, after }))).not.toContain(
          "Secret rule memo",
        )
      }
    })

    await t.step("another household's rules never reach the page", async () => {
      for (const after of [0, cursor]) {
        const text = JSON.stringify(await call(viewer, { groupId, after }))
        expect(text).not.toContain("another household")
        expect(text).not.toContain(elsewhere.id)
      }
    })

    await t.step("with the notes off rules are still pulled", async () => {
      const off = new AppDbBase({ sql, notes: NOTES_OFF }).groupChanges
      const answer = page(await off.read(groupId, cursor))
      expect(ids(answer.upserts.recurring_rules)).toEqual(ids([edited, added]))
      expect(answer.tombstones).toEqual([{ kind: "recurring_rules", id: deleted.id }])
    })

    await t.step("a page counts a deleted rule once, by its tombstone", async () => {
      // After the cursor: the edit, the delete and the new rule, one sequence each. A page of two
      // ends after the delete; counting the deleted row as well would end it after the edit.
      const first = page(await readGroupChanges(sql, CHANGES_AGGREGATES, groupId, cursor, 2))
      expect(first.through).toBe(cursor + 2)
      expect(ids(first.upserts.recurring_rules)).toEqual([edited.id])
      expect(first.tombstones).toEqual([{ kind: "recurring_rules", id: deleted.id }])
      expect(first.more).toBe(true)
    })

    await t.step(
      "a rule restored after its delete comes as a row, without its tombstone",
      async () => {
        await rules.restore({ groupId, id: deleted.id, allowance: null }, owner)
        const answer = page(await call(viewer, { groupId, after: cursor }))
        expect(ids(answer.upserts.recurring_rules)).toEqual(ids([edited, deleted, added]))
        expect(answer.tombstones).toEqual([])
      },
    )

    await t.step(
      "moving all data makes the source's cursors too old and gives the target the live rules as rows",
      async () => {
        const gone = await rule(groupId, "Binned before the move")
        await rules.delete({ groupId, id: gone.id, expectedVersion: gone.version }, owner)
        const sourceCursor = await current(sql, groupId)
        const targetCursor = await current(sql, other)
        await new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES).moveAll(
          { fromGroupId: groupId, toGroupId: other },
          owner,
          {},
        )
        expect(await call(viewer, { groupId, after: sourceCursor })).toMatchObject({
          status: "too-old",
        })
        expect(page(await call(viewer, { groupId, after: 0 })).upserts.recurring_rules).toEqual([])
        const target = page(await call(owner, { groupId: other, after: targetCursor }))
        expect(ids(target.upserts.recurring_rules)).toEqual(ids([kept, edited, deleted, added]))
        expect(target.tombstones).toEqual([])
        expect(JSON.stringify(target)).not.toContain(gone.id)
      },
    )
  })
})

Deno.test("goals in the changes pull against Postgres", async (t) => {
  await withSchema(async (sql) => {
    const { repository: groups, groupId, owner, viewer } = await team(sql)
    const goals = new PostgresGoalRepository(sql)
    const { call } = changesOf(sql, groups)
    const other = (await groups.create({ id: uuidV7(), name: "Other" }, owner)).group.id
    const fields = (name: string) => ({
      name,
      targetAmount: 2_000_000,
      savedAmount: 150_000,
      currency: "NZD",
      targetDate: "2027-06-30",
    })
    const goal = async (group: string, name: string): Promise<Goal> =>
      (await goals.create({ groupId: group, id: uuidV7(), ...fields(name) }, owner)).goal
    const kept = await goal(groupId, "Kept")
    const edited = await goal(groupId, "Edited")
    const deleted = await goal(groupId, "Secret goal name")
    const elsewhere = await goal(other, "In another household")
    const cursor = await current(sql, groupId)

    await t.step(
      "from 0 a member gets every live goal of the household and no tombstones",
      async () => {
        const answer = page(await call(viewer, { groupId, after: 0 }))
        expect(ids(answer.upserts.goals)).toEqual(ids([kept, edited, deleted]))
        expect(answer.tombstones).toEqual([])
        expect(JSON.stringify(answer)).not.toContain(elsewhere.id)
      },
    )

    await goals.update(
      { groupId, id: edited.id, ...fields("Edited again"), expectedVersion: edited.version },
      owner,
    )
    await goals.delete({ groupId, id: deleted.id, expectedVersion: deleted.version }, owner)
    const added = await goal(groupId, "Added")
    await goal(other, "Also in another household")

    await t.step(
      "after a cursor the page holds the goals written since and a tombstone for the deleted one",
      async () => {
        const answer = page(await call(viewer, { groupId, after: cursor }))
        expect(ids(answer.upserts.goals)).toEqual(ids([edited, added]))
        const row = (answer.upserts.goals as Goal[]).find((goal) => goal.id === edited.id)
        expect(row).toMatchObject({ ...fields("Edited again"), version: 2 })
        expect(answer.tombstones).toEqual([{ kind: "goals", id: deleted.id }])
        expect(answer.through).toBe(await current(sql, groupId))
      },
    )

    await t.step("a deleted goal's name never reaches the page", async () => {
      for (const after of [0, cursor]) {
        expect(JSON.stringify(await call(viewer, { groupId, after }))).not.toContain(
          "Secret goal name",
        )
      }
    })

    await t.step("another household's goals never reach the page", async () => {
      for (const after of [0, cursor]) {
        const text = JSON.stringify(await call(viewer, { groupId, after }))
        expect(text).not.toContain("another household")
        expect(text).not.toContain(elsewhere.id)
      }
    })

    await t.step("with the notes off goals are still pulled", async () => {
      const off = new AppDbBase({ sql, notes: NOTES_OFF }).groupChanges
      const answer = page(await off.read(groupId, cursor))
      expect(ids(answer.upserts.goals)).toEqual(ids([edited, added]))
      expect(answer.tombstones).toEqual([{ kind: "goals", id: deleted.id }])
    })

    await t.step(
      "moving all data makes the source's cursors too old and gives the target the live goals as rows",
      async () => {
        const sourceCursor = await current(sql, groupId)
        const targetCursor = await current(sql, other)
        await new PostgresGroupDataMover(sql, MOVABLE_AGGREGATES).moveAll(
          { fromGroupId: groupId, toGroupId: other },
          owner,
          {},
        )
        expect(await call(viewer, { groupId, after: sourceCursor })).toMatchObject({
          status: "too-old",
        })
        expect(page(await call(viewer, { groupId, after: 0 })).upserts.goals).toEqual([])
        const target = page(await call(owner, { groupId: other, after: targetCursor }))
        expect(ids(target.upserts.goals)).toEqual(ids([kept, edited, added]))
        expect(target.tombstones).toEqual([])
        expect(JSON.stringify(target)).not.toContain("Secret goal name")
      },
    )
  })
})
