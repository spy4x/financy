/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { PostgresGroupRepository } from "@server/groups/postgres-group-repository.ts"
import { createOutboxProcessor } from "@server/jobs/wiring.ts"
import { type JobDeps, JOBS } from "@server/jobs/registry.ts"
import {
  scheduleStarterData,
  STARTER_DATA_JOB,
  starterDataJob,
  WELCOME_NOTE_TITLE,
} from "@server/jobs/starter-data.ts"
import { freePlanAllowsNothing } from "@domain/billing"
import { JOB_AGGREGATE } from "@server/jobs/jobs.ts"
import type { OutboxEvent } from "@spy4x/server/outbox"
import { createPostgresAuthStore } from "@spy4x/server/auth/postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { expectVersion7Ids } from "./ids.ts"
import { TEST_FREE_PLAN, TEST_PLANS, testLimits } from "../../libs/domain/billing/test-plans.ts"
import { AppDbBase } from "../../apps/api/services/db-base.ts"
import { NOTES_OFF, NOTES_ON, type NotesSetup } from "@server/notes/setup.ts"
import { PostgresCategoryRepository } from "@server/categories/postgres-category-repository.ts"
import { type CategoryIcon, CategoryKind } from "@domain/categories"
import { Hono } from "hono"
import type { EmailSender } from "@spy4x/email/sender"
import type { EmailMessage } from "@spy4x/email/message"
import { createSignIn } from "../../apps/api/services/sign-in.ts"
import { SignUpOutcome } from "../../apps/api/services/sign-up.ts"
import type { APIContext } from "../../apps/api/_types.ts"

/** Runs `body` on a fresh schema built from schema.sql. */
async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const connection = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...connection, max: 1 })
  const schema = `starter_test_${uuidV7().replaceAll("-", "")}`
  const sql = postgres({
    ...connection,
    max: 5,
    transform: postgres.camel,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await sql.unsafe(await Deno.readTextFile("libs/server/db/schema.sql"))
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A person with a first group, as sign-up leaves them. */
async function signedUpPerson(sql: postgres.Sql, groupName = "Personal") {
  const [row] = await sql<{ userId: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id),
    u AS (INSERT INTO users (id) SELECT id FROM auth_user RETURNING id)
    SELECT id AS user_id FROM u
  `
  const groupId = uuidV7()
  await sql.begin((tx) =>
    new PostgresGroupRepository(tx).createFirst({ id: groupId, name: groupName }, row.userId)
  )
  return { userId: row.userId, groupId }
}

const notesOf = (sql: postgres.Sql, groupId: string) =>
  sql<{ title: string; body: string; createdByUserId: number }[]>`
    SELECT title, body, created_by_user_id FROM notes WHERE group_id = ${groupId}
  `

const mailOff = (sql: postgres.Sql) => ({
  store: createPostgresAuthStore(sql),
  sender: null,
  brand: { webAppUrl: "http://app.localhost" },
  log: () => {},
})

Deno.test("a new account gets one welcome note from the worker, however often the job runs", async (t) => {
  await withSchema(async (sql) => {
    const { userId, groupId } = await signedUpPerson(sql)
    await sql.begin((tx) => scheduleStarterData(tx, userId))
    const [request] = await sql<{ id: string }[]>`SELECT id FROM starter_data_requests`

    await t.step(
      "the sign-up's transaction writes no note, only the request and the job",
      async () => {
        expect(await notesOf(sql, groupId)).toEqual([])
        expectVersion7Ids([request])
        const [job] = await sql<{ eventKind: string }[]>`SELECT event_kind FROM outbox_events
        WHERE aggregate_type = ${JOB_AGGREGATE} AND aggregate_id = ${request.id}`
        expect(job.eventKind).toBe("onboarding.starter-data")
      },
    )

    await t.step("the worker creates the note in the first group, by the person", async () => {
      const result = await createOutboxProcessor(sql, mailOff(sql)).drainOnce()
      expect(result.failed).toBe(0)
      const notes = await notesOf(sql, groupId)
      expect(notes.map((note) => note.title)).toEqual([WELCOME_NOTE_TITLE])
      expect(notes[0].createdByUserId).toBe(userId)
    })

    await t.step("a forced retry of the job adds no second note", async () => {
      const event = {
        aggregateType: JOB_AGGREGATE,
        aggregateId: request.id,
        eventKind: "onboarding.starter-data",
      } as OutboxEvent
      await starterDataJob(sql)(event)
      await starterDataJob(sql)(event)
      // The outbox row put back as unprocessed, as a crash after the commit would leave it.
      await sql`UPDATE outbox_events SET processed_at = NULL, available_at = now()
        WHERE aggregate_type = ${JOB_AGGREGATE} AND aggregate_id = ${request.id}`
      await createOutboxProcessor(sql, mailOff(sql)).drainOnce()
      expect(await notesOf(sql, groupId)).toHaveLength(1)
    })

    await t.step("a note the person deleted does not come back on a retry", async () => {
      await sql`UPDATE notes SET deleted_at = now() WHERE group_id = ${groupId}`
      await starterDataJob(sql)({
        aggregateType: JOB_AGGREGATE,
        aggregateId: request.id,
        eventKind: "onboarding.starter-data",
      } as OutboxEvent)
      expect(await sql`SELECT 1 FROM notes WHERE group_id = ${groupId} AND deleted_at IS NULL`)
        .toHaveLength(0)
    })
  })
})

Deno.test("the welcome note goes in the person's first group, and a request with no group is closed", async (t) => {
  await withSchema(async (sql) => {
    await t.step("with two groups, the older one gets it", async () => {
      const first = await signedUpPerson(sql, "Personal")
      const second = uuidV7()
      await new PostgresGroupRepository(sql).create({ id: second, name: "Team" }, first.userId)
      await sql.begin((tx) => scheduleStarterData(tx, first.userId))
      await createOutboxProcessor(sql, mailOff(sql)).drainOnce()
      expect(await notesOf(sql, first.groupId)).toHaveLength(1)
      expect(await notesOf(sql, second)).toHaveLength(0)
    })

    await t.step(
      "a person whose group is gone gets no note and the job still succeeds",
      async () => {
        const person = await signedUpPerson(sql)
        await sql`UPDATE groups SET deleted_at = now() WHERE id = ${person.groupId}`
        await sql.begin((tx) => scheduleStarterData(tx, person.userId))
        const result = await createOutboxProcessor(sql, mailOff(sql)).drainOnce()
        expect(result.failed).toBe(0)
        expect(await notesOf(sql, person.groupId)).toHaveLength(0)
        const [row] = await sql<{ doneAt: Date | null }[]>`
        SELECT done_at FROM starter_data_requests WHERE user_id = ${person.userId}`
        expect(row.doneAt).not.toBeNull()
      },
    )
  })
})

/** The job's event for one request, as the outbox hands it over. */
/** The test catalog's free note cap, read from the plan, not copied. */
const FREE_NOTES = TEST_FREE_PLAN.entitlements.limits.maxNotes!

const eventOf = (requestId: string) =>
  ({
    aggregateType: JOB_AGGREGATE,
    aggregateId: requestId,
    eventKind: "onboarding.starter-data",
  }) as OutboxEvent

/** Queues a request for `userId` and returns its id. */
async function requestFor(sql: postgres.Sql, userId: number): Promise<string> {
  await sql.begin((tx) => scheduleStarterData(tx, userId))
  const [row] = await sql<{ id: string }[]>`
    SELECT id FROM starter_data_requests WHERE user_id = ${userId}`
  return row.id
}

Deno.test("the welcome note is made once after a crash between the note and its marker", async () => {
  await withSchema(async (sql) => {
    const { userId, groupId } = await signedUpPerson(sql)
    const requestId = await requestFor(sql, userId)
    await starterDataJob(sql)(eventOf(requestId))
    // The marker lost, as a crash after the note's commit and before `done_at` leaves it.
    await sql`UPDATE starter_data_requests SET done_at = NULL WHERE id = ${requestId}`

    await starterDataJob(sql)(eventOf(requestId))

    expect((await notesOf(sql, groupId)).map((note) => note.title)).toEqual([WELCOME_NOTE_TITLE])
    const [row] = await sql<{ doneAt: Date | null }[]>`
      SELECT done_at FROM starter_data_requests WHERE id = ${requestId}`
    expect(row.doneAt).not.toBeNull()
  })
})

Deno.test("four workers running the same job at once make one welcome note", async () => {
  await withSchema(async (sql) => {
    const { userId, groupId } = await signedUpPerson(sql)
    const requestId = await requestFor(sql, userId)

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => starterDataJob(sql)(eventOf(requestId))),
    )

    expect(results.map((result) => result.status)).toEqual(Array(4).fill("fulfilled"))
    expect(await notesOf(sql, groupId)).toHaveLength(1)
  })
})

Deno.test("the welcome note respects the group's plan cap", async (t) => {
  await withSchema(async (sql) => {
    const free = { billingEnabled: true, plans: TEST_PLANS }
    const fill = async (groupId: string, userId: number, count: number) => {
      for (let index = 0; index < count; index++) {
        await sql`
          INSERT INTO notes (id, group_id, title, body, change_sequence, created_by_user_id,
            updated_by_user_id)
          VALUES (${uuidV7()}, ${groupId}, ${`Note ${index}`}, '', 1, ${userId}, ${userId})`
      }
    }

    await t.step("takes the last free slot", async () => {
      const { userId, groupId } = await signedUpPerson(sql)
      await fill(groupId, userId, FREE_NOTES - 1)
      await starterDataJob(sql, free)(eventOf(await requestFor(sql, userId)))
      expect(await notesOf(sql, groupId)).toHaveLength(FREE_NOTES)
    })

    await t.step("a full group gets no note and the request is closed, not retried", async () => {
      const { userId, groupId } = await signedUpPerson(sql)
      await fill(groupId, userId, FREE_NOTES)
      const requestId = await requestFor(sql, userId)

      await starterDataJob(sql, free)(eventOf(requestId))

      expect(await notesOf(sql, groupId)).toHaveLength(FREE_NOTES)
      const [row] = await sql<{ doneAt: Date | null }[]>`
        SELECT done_at FROM starter_data_requests WHERE id = ${requestId}`
      expect(row.doneAt).not.toBeNull()
    })

    await t.step("a new group under a free plan that allows nothing starts empty", async () => {
      const [freePlan, ...paid] = TEST_PLANS
      const plans = [
        {
          ...freePlan,
          entitlements: {
            ...freePlan.entitlements,
            limits: testLimits(0, { maxMembers: 1 }),
          },
        },
        ...paid,
      ]
      expect(freePlanAllowsNothing(plans)).toBe(true)
      const { userId, groupId } = await signedUpPerson(sql)
      const requestId = await requestFor(sql, userId)

      await starterDataJob(sql, { ...free, plans })(eventOf(requestId))

      expect(await notesOf(sql, groupId)).toEqual([])
      const [row] = await sql<{ doneAt: Date | null }[]>`
        SELECT done_at FROM starter_data_requests WHERE id = ${requestId}`
      expect(row.doneAt).not.toBeNull()
    })

    await t.step("with billing off nothing caps it", async () => {
      const { userId, groupId } = await signedUpPerson(sql)
      await fill(groupId, userId, FREE_NOTES)
      await starterDataJob(sql)(eventOf(await requestFor(sql, userId)))
      expect(await notesOf(sql, groupId)).toHaveLength(FREE_NOTES + 1)
    })
  })
})

Deno.test("the welcome note is written after the sample data, so the page hears of it once the demo selected the sample group", async () => {
  // The public demo's sample data selects the busy sample group (docs/demo.md). The page reads the
  // selection again on the next group change it hears of, which is the welcome note.
  await withSchema(async (sql) => {
    const { userId, groupId } = await signedUpPerson(sql)
    const requestId = await requestFor(sql, userId)
    const notesWhenSampled: number[] = []
    await starterDataJob(sql, {
      sampleData: async () => {
        notesWhenSampled.push((await notesOf(sql, groupId)).length)
      },
    })(eventOf(requestId))
    expect(notesWhenSampled).toEqual([0])
    expect((await notesOf(sql, groupId)).map((note) => note.title)).toEqual([WELCOME_NOTE_TITLE])
  })
})

Deno.test("with the notes off, sign-up still queues the starter data, and the job writes the sample data and no note", async () => {
  // A product without the notes example (NOTES=false) writes its own starter data in this job.
  await withSchema(async (sql) => {
    const { userId, groupId } = await signedUpPerson(sql)
    const sampled: number[] = []
    const sampleData = async (id: number) => {
      sampled.push(id)
    }

    await new AppDbBase({ sql, notes: NOTES_OFF }).begin((tx) => tx.starterData.queue(userId))
    expect(await sql`SELECT 1 FROM starter_data_requests WHERE user_id = ${userId}`)
      .toHaveLength(1)
    expect(await sql`SELECT 1 FROM outbox_events WHERE aggregate_type = ${JOB_AGGREGATE}`)
      .toHaveLength(1)

    const [request] = await sql<{ id: string }[]>`SELECT id FROM starter_data_requests`
    // The registry's handler, as the worker builds it, reads the notes switch from its deps.
    const job = JOBS.find((definition) => definition.kind === STARTER_DATA_JOB)!
    const deps = { sql, provider: null, graceDays: 0, notes: NOTES_OFF, sampleData }
    await job.handler(deps as unknown as JobDeps)(eventOf(request.id))

    expect(sampled).toEqual([userId])
    expect(await notesOf(sql, groupId)).toEqual([])
    expect(await sql`SELECT 1 FROM tags`).toHaveLength(0)
    expect(await sql`SELECT 1 FROM note_attachments`).toHaveLength(0)
    expect(await sql`SELECT 1 FROM starter_data_requests WHERE done_at IS NULL`).toHaveLength(0)
  })
})

// Pursekin: its starter categories do not depend on the notes switch, unlike Seed's welcome note.
Deno.test("with the notes off and no sample data, the job writes the starter categories and no note, and closes the request", async () => {
  await withSchema(async (sql) => {
    const { userId, groupId } = await signedUpPerson(sql)
    const requestId = await requestFor(sql, userId)

    await starterDataJob(sql, { notes: NOTES_OFF })(eventOf(requestId))

    expect(await notesOf(sql, groupId)).toEqual([])
    expect(await categoriesOf(sql, groupId)).toHaveLength(14)
    expect(await sql`SELECT 1 FROM starter_data_requests WHERE done_at IS NULL`).toHaveLength(0)
  })
})

Deno.test("with the notes off and no group left, the job closes the request and writes nothing", async () => {
  await withSchema(async (sql) => {
    const { userId, groupId } = await signedUpPerson(sql)
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${groupId}`
    const requestId = await requestFor(sql, userId)

    await starterDataJob(sql, { notes: NOTES_OFF })(eventOf(requestId))

    expect(await sql`SELECT 1 FROM notes`).toHaveLength(0)
    expect(await sql`SELECT 1 FROM categories`).toHaveLength(0)
    expect(await sql`SELECT 1 FROM starter_data_requests WHERE done_at IS NULL`).toHaveLength(0)
  })
})

Deno.test("with the notes on by default, sign-up's queue writes the request and its job", async () => {
  await withSchema(async (sql) => {
    const { userId } = await signedUpPerson(sql)

    await new AppDbBase({ sql }).begin((tx) => tx.starterData.queue(userId))

    expect(await sql`SELECT 1 FROM starter_data_requests WHERE user_id = ${userId}`)
      .toHaveLength(1)
    expect(await sql`SELECT 1 FROM outbox_events WHERE aggregate_type = ${JOB_AGGREGATE}`)
      .toHaveLength(1)
  })
})

const categoriesOf = (sql: postgres.Sql, groupId: string) =>
  sql<{ id: string; name: string; kind: number; parentId: string | null }[]>`
    SELECT id, name, kind, parent_id FROM categories WHERE group_id = ${groupId} ORDER BY id
  `

Deno.test("a new household gets one starter set of categories, however often the job runs", async (t) => {
  await withSchema(async (sql) => {
    const { userId, groupId } = await signedUpPerson(sql)
    await sql.begin((tx) => scheduleStarterData(tx, userId))
    const [request] = await sql<{ id: string }[]>`SELECT id FROM starter_data_requests`
    await createOutboxProcessor(sql, mailOff(sql)).drainOnce()
    const first = await categoriesOf(sql, groupId)

    await t.step("eleven expense and three income categories, Food holding two", () => {
      expect(first.filter((category) => category.kind === 1)).toHaveLength(11)
      expect(first.filter((category) => category.kind === 2)).toHaveLength(3)
      const food = first.find((category) => category.name === "Food")!
      expect(
        first.filter((category) => category.parentId === food.id).map(({ name }) => name).sort(),
      ).toEqual(["Eating out", "Groceries"])
      expect(first.filter((category) => category.parentId === null)).toHaveLength(12)
      expectVersion7Ids(first)
    })

    await t.step("a forced retry, a lost marker and the outbox row put back add none", async () => {
      const event = eventOf(request.id)
      await starterDataJob(sql)(event)
      await sql`UPDATE starter_data_requests SET done_at = NULL WHERE id = ${request.id}`
      await starterDataJob(sql)(event)
      await sql`UPDATE starter_data_requests SET done_at = NULL WHERE id = ${request.id}`
      await sql`UPDATE outbox_events SET processed_at = NULL, available_at = now()
        WHERE aggregate_type = ${JOB_AGGREGATE} AND aggregate_id = ${request.id}`
      await createOutboxProcessor(sql, mailOff(sql)).drainOnce()

      expect(await categoriesOf(sql, groupId)).toEqual(first)
    })

    await t.step("a rerun after the person renamed one adds no second copy of it", async () => {
      await sql`UPDATE categories SET name = 'Rent' WHERE group_id = ${groupId} AND name = 'Housing'`
      await sql`UPDATE starter_data_requests SET done_at = NULL WHERE id = ${request.id}`
      await starterDataJob(sql)(eventOf(request.id))

      const after = await categoriesOf(sql, groupId)
      expect(after.map(({ id }) => id)).toEqual(first.map(({ id }) => id))
    })
  })
})

Deno.test("a starter category refused on the first run keeps the ids after it, so a later run fills in its tree", async () => {
  await withSchema(async (sql) => {
    const { userId, groupId } = await signedUpPerson(sql)
    // The household already has a Food, so the starter Food and its two children are refused.
    const own = uuidV7()
    await new PostgresCategoryRepository(sql).create({
      groupId,
      id: own,
      name: "Food",
      kind: CategoryKind.EXPENSE,
      icon: "utensils" as CategoryIcon,
      color: "#c2410c",
      parentId: null,
      allowance: null,
    }, userId)
    const requestId = await requestFor(sql, userId)
    await starterDataJob(sql)(eventOf(requestId))
    const first = await categoriesOf(sql, groupId)
    expect(first).toHaveLength(12)

    await sql`UPDATE categories SET name = 'Meals' WHERE id = ${own}`
    await sql`UPDATE starter_data_requests SET done_at = NULL WHERE id = ${requestId}`
    await starterDataJob(sql)(eventOf(requestId))

    const after = await categoriesOf(sql, groupId)
    expect(after).toHaveLength(15)
    const food = after.find((category) => category.name === "Food")!
    expect(
      after.filter((category) => category.parentId === food.id).map(({ name }) => name).sort(),
    ).toEqual(["Eating out", "Groceries"])
  })
})

/**
 * Signs a person up on a German page through the API's sign-up, with the worker draining after each
 * call, both with `notes` as the API and the worker read it. Answers the person's first group.
 */
async function signUpInGerman(sql: postgres.Sql, notes: NotesSetup): Promise<string> {
  const sent: EmailMessage[] = []
  const sender = {
    send(message: EmailMessage) {
      sent.push(message)
      return Promise.resolve({ ok: true as const, id: String(sent.length) })
    },
  } as unknown as EmailSender
  const worker = createOutboxProcessor(
    sql,
    { ...mailOff(sql), sender },
    null,
    null,
    0,
    true,
    null,
    undefined,
    // The ten optional dependencies between the job list and the notes switch, all defaults.
    ...[undefined, undefined, undefined, undefined, undefined] as const,
    ...[undefined, undefined, undefined, undefined, undefined] as const,
    notes,
  )
  const signIn = createSignIn({
    db: new AppDbBase({ sql, notes }),
    pepper: "integration-test-only-pepper-0123456789",
    cookieSecret: "integration-test-only-cookie-secret-0123456789",
    secureCookie: false,
    sessionMinutes: 60,
    totpIssuer: "example.test",
  })
  // The page's two calls, over one cookie jar: the request on a German page, then its code.
  const app = new Hono<APIContext>()
  app.use(signIn.auth.parseAuth)
  app.post(
    "/request",
    async (c) =>
      c.json({ ok: await signIn.requestSignUp(c, "anna@example.com", "Passw0rd!", null, "de") }),
  )
  app.post("/verify", async (c) => {
    const result = await signIn.completeSignUp(c, (await c.req.json()).code)
    return c.json(
      result.outcome === SignUpOutcome.Created ? { userId: result.signedIn.user.id } : result,
    )
  })
  let cookie = ""
  const call = async (path: string, body: unknown = {}) => {
    const response = await app.request(`http://local${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    })
    cookie = response.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ")
    return await response.json()
  }

  expect(await call("/request")).toEqual({ ok: true })
  await worker.drainOnce()
  const code = sent.findLast((mail) => mail.to === "anna@example.com")!.text!.split("\n\n")[1]
  const { userId } = await call("/verify", { code: code.trim() })
  expect(typeof userId).toBe("number")
  // Nothing saved a language for the person: only the sign-up page named one.
  expect(await sql`SELECT 1 FROM user_preferences WHERE user_id = ${userId} AND version > 0`)
    .toHaveLength(0)
  await worker.drainOnce()

  const [{ groupId }] = await sql<{ groupId: string }[]>`
    SELECT group_id FROM group_members WHERE user_id = ${userId}
  `
  const creators = await sql`
    SELECT DISTINCT created_by_user_id FROM categories WHERE group_id = ${groupId}
  `
  expect(creators.map((row) => row.createdByUserId)).toEqual([userId])
  return groupId
}

Deno.test("the starter categories are named in the sign-up page's language, by the person", async () => {
  await withSchema(async (sql) => {
    const groupId = await signUpInGerman(sql, NOTES_ON)

    const names = (await categoriesOf(sql, groupId)).map(({ name }) => name)
    expect(names).toContain("Lebensmittel")
    expect(names).not.toContain("Groceries")
    expect((await notesOf(sql, groupId)).map((note) => note.title)).toEqual([WELCOME_NOTE_TITLE])
  })
})

Deno.test("with the notes off, sign-up still gives the starter categories in the sign-up page's language, and no note", async () => {
  await withSchema(async (sql) => {
    const groupId = await signUpInGerman(sql, NOTES_OFF)

    const names = (await categoriesOf(sql, groupId)).map(({ name }) => name)
    expect(names).toHaveLength(14)
    expect(names).toContain("Lebensmittel")
    expect(names).not.toContain("Groceries")
    expect(await notesOf(sql, groupId)).toEqual([])
  })
})
