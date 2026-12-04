/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import {
  GOAL_MAX_PER_GROUP,
  GOAL_RESTORE_DAYS,
  GoalCreateCommand,
  type GoalCreateInput,
  GoalError,
  GoalVersionConflictError,
} from "@domain/goals"
import type { GroupRole } from "@domain/groups"
import { UserMFAStatus } from "@domain/identity"
import { PostgresGoalRepository } from "@server/goals/postgres-goal-repository.ts"
import { purgeDeletedGoals } from "@server/goals/purge-deleted-goals.ts"
import { cleanupSteps } from "@server/jobs/cleanup.ts"
import { PostgresHouseholdSettingsRepository } from "@server/money/postgres-household-settings-repository.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { createGoalCreateHandler } from "../../apps/api/features/goals/handlers.ts"
import { holdMemberChange, stillWaiting, team, withSchema } from "./group-team.ts"

/**
 * Savings goals against a real Postgres built from schema.sql: the change each write records, the
 * idempotent create, the version check, the household boundary, the table's own refusals, the base
 * currency a create without one takes, and the role checked again under the group lock. The
 * transports and the gates are in `apps/api/features/goals/`. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 */

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(() => null, (error) => error)
}

async function nextSequence(sql: postgres.Sql, groupId: string): Promise<bigint> {
  return BigInt(
    (await sql<{ next: string }[]>`
      SELECT next_change_sequence::text AS next FROM groups WHERE id = ${groupId}
    `)[0].next,
  )
}

async function goalOutbox(sql: postgres.Sql, groupId: string): Promise<string[]> {
  return (await sql<{ eventKind: string }[]>`
    SELECT event_kind FROM outbox_events
    WHERE group_id = ${groupId} AND event_kind LIKE 'goal.%' ORDER BY aggregate_version
  `).map((row) => row.eventKind)
}

function fields(groupId: string, more: Partial<GoalCreateInput> = {}): GoalCreateInput {
  return {
    groupId,
    id: uuidV7(),
    name: "Van fund",
    targetAmount: 2_000_000,
    savedAmount: 0,
    currency: "NZD",
    targetDate: "2027-06-30",
    ...more,
  }
}

Deno.test("goals against Postgres", async (t) => {
  await withSchema(async (sql) => {
    const goals = new PostgresGoalRepository(sql)

    await t.step(
      "every write moves the household's sequence once and leaves its outbox row",
      async () => {
        const h = await team(sql)
        const before = await nextSequence(sql, h.groupId)
        const input = fields(h.groupId)

        const { goal: created } = await goals.create(input, h.editor)
        const updated = await goals.update({
          ...input,
          savedAmount: 2_500_000,
          targetDate: null,
          expectedVersion: 1,
        }, h.owner)
        const deleted = await goals.delete(
          { groupId: h.groupId, id: input.id, expectedVersion: 2 },
          h.editor,
        )

        expect(created).toMatchObject({
          ...input,
          version: 1,
          createdByUserId: h.editor,
          changeSequence: String(before),
          deletedAt: null,
        })
        expect(updated).toMatchObject({
          savedAmount: 2_500_000,
          targetDate: null,
          version: 2,
          updatedByUserId: h.owner,
          changeSequence: String(before + 1n),
        })
        expect(deleted).toMatchObject({ version: 3, changeSequence: String(before + 2n) })
        expect(deleted.deletedAt).toBeInstanceOf(Date)
        expect(await nextSequence(sql, h.groupId)).toBe(before + 3n)
        expect(await goalOutbox(sql, h.groupId)).toEqual([
          "goal.created",
          "goal.updated",
          "goal.deleted",
        ])
        expect(await goals.list(h.groupId)).toEqual([])
      },
    )

    await t.step("lists a household's live goals, oldest first, and no other's", async () => {
      const h = await team(sql)
      const other = await team(sql)
      const first = fields(h.groupId, { name: "First" })
      const second = fields(h.groupId, { name: "Second" })
      await goals.create(first, h.editor)
      await goals.create(second, h.editor)
      await goals.create(fields(other.groupId), other.editor)

      expect((await goals.list(h.groupId)).map((goal) => goal.name)).toEqual(["First", "Second"])
    })

    await t.step("answers a retried create with the first goal and stores one row", async () => {
      const h = await team(sql)
      const input = fields(h.groupId)

      const first = await goals.create(input, h.editor)
      const again = await goals.create(input, h.editor)
      const changed = await refusal(goals.create({ ...input, name: "Other" }, h.editor))

      expect(first.created).toBe(true)
      expect(again).toEqual({ goal: first.goal, created: false })
      expect((changed as GoalError).code).toBe("ID_ALREADY_EXISTS")
      const [{ rows }] = await sql<{ rows: number }[]>`
        SELECT count(*)::int AS rows FROM goals WHERE id = ${input.id}
      `
      expect(rows).toBe(1)
      expect(await goalOutbox(sql, h.groupId)).toEqual(["goal.created"])
    })

    await t.step("refuses a stale update or delete with the current version", async () => {
      const h = await team(sql)
      const input = fields(h.groupId)
      await goals.create(input, h.editor)
      await goals.update({ ...input, name: "Moved on", expectedVersion: 1 }, h.editor)

      const update = await refusal(
        goals.update({ ...input, name: "Late", expectedVersion: 1 }, h.editor),
      )
      const remove = await refusal(
        goals.delete({ groupId: h.groupId, id: input.id, expectedVersion: 1 }, h.editor),
      )

      for (const error of [update, remove]) {
        expect(error).toBeInstanceOf(GoalVersionConflictError)
        expect((error as GoalVersionConflictError).currentVersion).toBe(2)
      }
      expect((await goals.list(h.groupId)).map((goal) => [goal.name, goal.version])).toEqual([
        ["Moved on", 2],
      ])
    })

    await t.step(
      "answers another household's goal id, or a deleted one, as not found",
      async () => {
        const h = await team(sql)
        const other = await team(sql)
        const theirs = fields(other.groupId)
        await goals.create(theirs, other.editor)
        const gone = fields(h.groupId)
        await goals.create(gone, h.editor)
        await goals.delete({ groupId: h.groupId, id: gone.id, expectedVersion: 1 }, h.editor)

        const answers = [
          await refusal(
            goals.update({ ...theirs, groupId: h.groupId, expectedVersion: 1 }, h.editor),
          ),
          await refusal(
            goals.delete({ groupId: h.groupId, id: theirs.id, expectedVersion: 1 }, h.editor),
          ),
          await refusal(goals.update({ ...gone, expectedVersion: 2 }, h.editor)),
          await refusal(
            goals.delete({ groupId: h.groupId, id: gone.id, expectedVersion: 2 }, h.editor),
          ),
        ]

        expect(answers.map((error) => (error as GoalError).code)).toEqual(
          Array(4).fill("GOAL_NOT_FOUND"),
        )
        expect((await goals.list(other.groupId))[0]).toMatchObject({ name: "Van fund", version: 1 })
      },
    )

    await t.step("refuses a viewer's and a stranger's write inside the transaction", async () => {
      const h = await team(sql)

      const viewer = await refusal(goals.create(fields(h.groupId), h.viewer))
      const stranger = await refusal(goals.create(fields(h.groupId), h.stranger))

      expect((viewer as GoalError).code).toBe("ROLE_INSUFFICIENT")
      expect((stranger as GoalError).code).toBe("GROUP_NOT_FOUND")
      expect(await goals.list(h.groupId)).toEqual([])
    })

    await t.step("lets a household reach the goal cap and refuses the one past it", async () => {
      const h = await team(sql)
      for (let index = 0; index < GOAL_MAX_PER_GROUP; index++) {
        await goals.create(fields(h.groupId, { name: `Goal ${index}` }), h.editor)
      }

      const past = await refusal(goals.create(fields(h.groupId), h.editor))

      expect((past as GoalError).code).toBe("GOAL_LIMIT_REACHED")
      expect((await goals.list(h.groupId)).length).toBe(GOAL_MAX_PER_GROUP)
    })

    await t.step("the table refuses a row the schema would refuse", async () => {
      const h = await team(sql)
      const insert = (columns: Record<string, unknown>) =>
        refusal(sql`
          INSERT INTO goals ${
          sql({
            id: uuidV7(),
            group_id: h.groupId,
            name: "Van fund",
            target_amount: 100,
            saved_amount: 0,
            currency: "NZD",
            change_sequence: 1,
            ...columns,
          })
        }
        `)

      for (
        const bad of [
          { target_amount: 0 },
          { target_amount: "9007199254740992" },
          { saved_amount: -1 },
          { saved_amount: "9007199254740992" },
          { currency: "nzd" },
          { currency: "NZ" },
          { name: "   " },
          { name: "a".repeat(81) },
        ]
      ) {
        expect(await insert(bad)).toBeInstanceOf(Error)
      }
      expect(await insert({ name: "a".repeat(80), target_amount: "9007199254740991" })).toBeNull()
    })

    await t.step("a household's goals leave with the household's row", async () => {
      const h = await team(sql)
      await goals.create(fields(h.groupId), h.editor)

      await sql`DELETE FROM groups WHERE id = ${h.groupId}`

      const [{ rows }] = await sql<{ rows: number }[]>`
        SELECT count(*)::int AS rows FROM goals WHERE group_id = ${h.groupId}
      `
      expect(rows).toBe(0)
    })

    await t.step("a create with no currency stores the household's base currency", async () => {
      const h = await team(sql)
      await sql`
        INSERT INTO household_settings (group_id, base_currency) VALUES (${h.groupId}, 'NZD')
      `
      const create = createGoalCreateHandler({
        goals,
        groups: {
          roleOf: async (groupId, userId) =>
            (await sql<{ role: GroupRole }[]>`
              SELECT role FROM group_members WHERE group_id = ${groupId} AND user_id = ${userId}
            `)[0]?.role ?? null,
        },
        settings: new PostgresHouseholdSettingsRepository(sql),
      })
      const { goal } = await create(
        new GoalCreateCommand({
          actor: { userId: h.editor, userMfa: UserMFAStatus.NOT_CONFIGURED } as never,
          groupId: h.groupId,
          id: uuidV7(),
          name: "Move fund",
          targetAmount: 500_000,
          savedAmount: 0,
        }),
      )

      expect(goal).toMatchObject({ currency: "NZD", targetDate: null })
    })

    await t.step(
      "a delete records a tombstone at the delete's sequence, holding no name or amount",
      async () => {
        const h = await team(sql)
        const input = fields(h.groupId, { name: "Secret van fund" })
        await goals.create(input, h.editor)

        const deleted = await goals.delete(
          { groupId: h.groupId, id: input.id, expectedVersion: 1 },
          h.editor,
        )

        const tombstones = await sql`
          SELECT * FROM group_change_tombstones WHERE group_id = ${h.groupId}
        `
        expect(tombstones.map(({ kind, entityId, changeSequence }) => ({
          kind,
          entityId,
          changeSequence: String(changeSequence),
        }))).toEqual([{
          kind: "goals",
          entityId: input.id,
          changeSequence: deleted.changeSequence,
        }])
        expect(JSON.stringify(tombstones)).not.toContain("Secret van fund")
      },
    )

    await t.step(
      `purges a goal ${GOAL_RESTORE_DAYS} days after its delete, not a moment sooner, and never a live one`,
      async () => {
        const h = await team(sql)
        const gone = fields(h.groupId)
        const live = fields(h.groupId)
        await goals.create(gone, h.editor)
        await goals.create(live, h.editor)
        await goals.delete({ groupId: h.groupId, id: gone.id, expectedVersion: 1 }, h.editor)
        const [{ deletedAt }] = await sql<{ deletedAt: Date }[]>`
          SELECT deleted_at FROM goals WHERE id = ${gone.id}
        `
        const boundary = new Date(deletedAt.getTime() + GOAL_RESTORE_DAYS * 86_400_000)
        const left = async () =>
          (await sql<{ id: string }[]>`
            SELECT id FROM goals WHERE group_id = ${h.groupId} ORDER BY id
          `).map((row) => row.id)

        // Other steps' deleted goals share the schema, so the rows are checked, not the counts.
        await purgeDeletedGoals(sql, boundary)
        expect(await left()).toEqual([gone.id, live.id].sort())

        await purgeDeletedGoals(sql, new Date(boundary.getTime() + 1))
        expect(await left()).toEqual([live.id])
      },
    )

    await t.step("the nightly cleanup purges a goal deleted long ago", async () => {
      const h = await team(sql)
      const gone = fields(h.groupId)
      await goals.create(gone, h.editor)
      await goals.delete({ groupId: h.groupId, id: gone.id, expectedVersion: 1 }, h.editor)
      await sql`
        UPDATE goals SET deleted_at = now() - make_interval(days => 400) WHERE id = ${gone.id}
      `

      for (const [name, run] of cleanupSteps(sql, null, () => {})) {
        if (name.startsWith("purge deleted")) await run()
      }

      expect(await sql`SELECT id FROM goals WHERE id = ${gone.id}`).toEqual([])
    })
  })
})

for (const change of ["removal", "demotion"] as const) {
  for (const write of ["create", "update", "delete"] as const) {
    Deno.test(`goal ${write}: refused when a ${change} commits while the write waits`, async () => {
      await withSchema(async (sql) => {
        const { groupId, owner, editor } = await team(sql)
        const goals = new PostgresGoalRepository(sql)
        const input = fields(groupId)
        if (write !== "create") await goals.create(input, editor)

        const held = await holdMemberChange(sql, groupId, owner, editor, change)
        const at = { groupId, id: input.id, expectedVersion: 1 }
        const writing = write === "create"
          ? goals.create(input, editor)
          : write === "update"
          ? goals.update({ ...input, ...at, name: "Late" }, editor)
          : goals.delete(at, editor)
        const outcome = writing.then(() => null, (error) => error)

        expect(await stillWaiting(outcome)).toBe(true)
        held.release()
        await held.committed

        const error = await outcome
        expect(error).toBeInstanceOf(GoalError)
        expect((error as GoalError).code).toBe(
          change === "removal" ? "GROUP_NOT_FOUND" : "ROLE_INSUFFICIENT",
        )
        const rows = await sql`SELECT name, version FROM goals WHERE id = ${input.id}`
        expect(rows).toEqual(write === "create" ? [] : [{ name: "Van fund", version: 1 }])
      })
    })
  }
}
