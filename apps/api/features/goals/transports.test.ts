import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { drainMicrotasks, FakeClock, FakeSocket } from "@spy4x/realtime/testing"
import { CommandBus, QueryBus } from "@spy4x/platform/cqrs"
import { FREE_PLAN_ID } from "@domain/billing"
import { GroupRole } from "@domain/groups"
import {
  GoalCreateCommand,
  GoalDeleteCommand,
  GoalListQuery,
  GoalUpdateCommand,
} from "@domain/goals"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { createSessionGate } from "../../cqrs/session-gate.ts"
import { createEntitlementGate } from "../../cqrs/entitlement-gate.ts"
import { ENTITLEMENT_NEEDS } from "../../cqrs/entitlement-needs.ts"
import { buildAuthData } from "../../_testing/fake-auth.ts"
import { roles } from "../../_testing/memory-notes.ts"
import { MemoryGoalRepository } from "../../_testing/memory-goals.ts"
import {
  API_URL,
  mountRoute,
  sameOriginHeaders,
  WEB_APP_URL,
} from "../../_testing/mutation-requests.ts"
import { checkedError } from "../../_testing/api-error.ts"
import { createCallRoute } from "../../routes/call.ts"
import { Realtime, toRequestError } from "../../services/realtime.ts"
import { TEST_PLANS, testUsage } from "../../../../libs/domain/billing/test-plans.ts"
import {
  createGoalCreateHandler,
  createGoalDeleteHandler,
  createGoalListHandler,
  createGoalUpdateHandler,
} from "./handlers.ts"
import { createGoalOperations } from "./operations.ts"

/**
 * Savings goals over every transport, as the API wires them: one pair of buses, the gates and the
 * real handlers over in-memory goals. The socket and the call route are two adapters of one
 * operations table, so every scenario runs through both and expects the same answer. The race
 * with a member's removal and the SQL need Postgres and are in `tests/integration/`.
 */

const groupId = uuidV7()
const otherGroupId = uuidV7()
const goalId = uuidV7()
const EDITOR = 1
const VIEWER = 2
const STRANGER = 9

/** The household's base currency, which a create without a currency stores. */
const BASE_CURRENCY = "NZD"

function stack() {
  const groups = roles({
    [`${groupId}:${EDITOR}`]: GroupRole.EDITOR,
    [`${groupId}:${VIEWER}`]: GroupRole.VIEWER,
    [`${otherGroupId}:${EDITOR}`]: GroupRole.OWNER,
  })
  const goals = new MemoryGoalRepository()
  const dependencies = {
    goals,
    groups,
    settings: { get: () => Promise.resolve({ baseCurrency: BASE_CURRENCY }) },
  }
  const commands = new CommandBus()
  commands.use(createSessionGate([]))
  // The free plan, with billing on: goals are on every plan, so nothing here may be refused.
  commands.use(createEntitlementGate({
    billingEnabled: true,
    plans: TEST_PLANS,
    planOf: () => Promise.resolve(FREE_PLAN_ID),
    roleOf: (group, user) => groups.roleOf(group, user),
    usage: testUsage(),
  }, ENTITLEMENT_NEEDS))
  commands.register(GoalCreateCommand, createGoalCreateHandler(dependencies))
  commands.register(GoalUpdateCommand, createGoalUpdateHandler(dependencies))
  commands.register(GoalDeleteCommand, createGoalDeleteHandler(dependencies))
  const queries = new QueryBus()
  queries.use(createSessionGate([]))
  queries.register(GoalListQuery, createGoalListHandler(dependencies))
  const operations = createGoalOperations({
    create: (command) => commands.execute(command),
    update: (command) => commands.execute(command),
    delete: (command) => commands.execute(command),
    list: (query) => queries.execute(query),
  })
  return { goals, operations }
}

type Stack = ReturnType<typeof stack>

/** An answer in the socket's frame shape, whichever adapter carried the call. */
type Answer =
  | { kind: "server.result"; payload: unknown }
  | { kind: "server.error"; code: string; message: string; details?: unknown }
  | undefined

/** One adapter of the operations table, signed in as one user. */
interface Transport {
  command(name: string, payload: unknown): Promise<Answer>
  query(name: string, payload: unknown): Promise<Answer>
  shutdown(): void
}

function socket(stack: Stack, userId: number): Transport {
  const auth = buildAuthData({ user: { id: userId }, session: { id: userId * 10, userId } })
  const realtime = new Realtime({
    clock: new FakeClock(),
    entitledSession: () => Promise.resolve(auth),
    memberUserIds: () => Promise.resolve([]),
    operations: stack.operations,
    log: () => {},
  })
  const ws = new FakeSocket("wss://app.example.com/api/ws")
  ws.openFromPeer()
  realtime.attach(ws, auth)
  let sent = 0
  const send = async (frame: Record<string, unknown>) => {
    const id = `request-${++sent}`
    ws.receive(JSON.stringify({ ...frame, id }))
    let answer: Record<string, unknown> | undefined
    for (let drains = 0; !answer && drains < 10; drains++) {
      await drainMicrotasks()
      answer = ws.frames().find((candidate) =>
        (candidate as { requestId?: string }).requestId === id
      ) as Record<string, unknown> | undefined
    }
    if (!answer) return undefined
    const { requestId: _requestId, ...rest } = answer
    return rest as Answer
  }
  return {
    command: (name, payload) =>
      send({ kind: "client.command", name, payload, idempotencyKey: `key-${name}` }),
    query: (name, payload) => send({ kind: "client.query", name, payload }),
    shutdown: () => realtime.shutdown(),
  }
}

/** `POST /api/call/<name>`, as the page's HTTP calls module sends it. */
function callRoute(stack: Stack, userId: number): Transport {
  const app = mountRoute(
    "/call",
    createCallRoute({
      operations: stack.operations,
      mapError: toRequestError,
      log: () => {},
      expectedOrigin: WEB_APP_URL,
    }),
    buildAuthData({ user: { id: userId }, session: { id: userId * 10, userId } }),
  )
  const send = async (name: string, payload: unknown, headers: Record<string, string>) => {
    const response = await app.request(`${API_URL}/call/${name}`, {
      method: "POST",
      headers: { ...sameOriginHeaders, "x-realtime-user": String(userId), ...headers },
      body: JSON.stringify(payload),
    })
    const body = await response.json()
    if (response.ok) return { kind: "server.result", payload: body.result } as Answer
    return { kind: "server.error", ...checkedError(body) } as Answer
  }
  return {
    command: (name, payload) => send(name, payload, { "idempotency-key": `key-${name}` }),
    query: (name, payload) => send(name, payload, {}),
    shutdown: () => {},
  }
}

const TRANSPORTS = [["the socket", socket], ["the call route", callRoute]] as const

const create = {
  groupId,
  id: goalId,
  name: "Van fund",
  targetAmount: 2_000_000,
  savedAmount: 150_000,
  currency: "AUD",
  targetDate: "2027-06-30",
}
const update = { ...create, name: "Van conversion", savedAmount: 300_000, version: 1 }

/** Seeds the goal of {@link create} as the editor, straight into the repository. */
async function seeded(s: Stack) {
  const { groupId: g, id, ...fields } = create
  await s.goals.create({ groupId: g, id, ...fields }, EDITOR)
  s.goals.writes = 0
}

for (const [via, open] of TRANSPORTS) {
  describe(`goals over ${via}`, () => {
    it("lets an editor create, update and delete a goal, on the free plan", async () => {
      const s = stack()
      const as = open(s, EDITOR)

      const created = await as.command("goal.create", create)
      const updated = await as.command("goal.update", { ...update, targetDate: null })
      const deleted = await as.command("goal.delete", { groupId, id: goalId, version: 2 })
      const listed = await as.query("goal.list", { groupId })

      expect(created).toMatchObject({
        kind: "server.result",
        payload: { created: true, goal: { ...create, version: 1 } },
      })
      expect(updated).toMatchObject({
        kind: "server.result",
        payload: { goal: { name: "Van conversion", savedAmount: 300_000, targetDate: null } },
      })
      const goal = (deleted as { payload: { goal: { version: number; changeSequence: string } } })
        .payload.goal
      expect(goal.version).toBe(3)
      expect(Number(goal.changeSequence)).toBeGreaterThan(
        Number(
          (updated as { payload: { goal: { changeSequence: string } } }).payload.goal
            .changeSequence,
        ),
      )
      expect(listed).toEqual({ kind: "server.result", payload: { goals: [] } })
      as.shutdown()
    })

    it("stores the household's base currency when the create names none", async () => {
      const s = stack()
      const as = open(s, EDITOR)
      const { currency: _currency, targetDate: _targetDate, ...noCurrency } = create

      const created = await as.command("goal.create", noCurrency)

      expect(created).toMatchObject({
        kind: "server.result",
        payload: { goal: { currency: BASE_CURRENCY, targetDate: null } },
      })
      as.shutdown()
    })

    it("answers a retried create with the first goal and makes one", async () => {
      const s = stack()
      const as = open(s, EDITOR)

      const first = await as.command("goal.create", create)
      const again = await as.command("goal.create", create)

      expect(first).toMatchObject({ payload: { created: true, goal: { id: goalId } } })
      expect(again).toMatchObject({ payload: { goal: { id: goalId, version: 1 } } })
      expect(s.goals.goals.size).toBe(1)
      as.shutdown()
    })

    it("refuses every write of a viewer and changes nothing", async () => {
      const s = stack()
      await seeded(s)
      const as = open(s, VIEWER)

      const answers = [
        await as.command("goal.create", { ...create, id: uuidV7() }),
        await as.command("goal.update", update),
        await as.command("goal.delete", { groupId, id: goalId, version: 1 }),
      ]

      for (const answer of answers) {
        expect(answer).toMatchObject({
          kind: "server.error",
          code: "forbidden",
          details: { code: "ROLE_INSUFFICIENT" },
        })
      }
      expect(s.goals.writes).toBe(0)
      as.shutdown()
    })

    it("lets a viewer list the household's goals", async () => {
      const s = stack()
      await seeded(s)
      const as = open(s, VIEWER)

      const answer = await as.query("goal.list", { groupId })

      expect(answer).toMatchObject({
        kind: "server.result",
        payload: { goals: [{ id: goalId, name: "Van fund" }] },
      })
      as.shutdown()
    })

    it("tells a stranger the household does not exist, on every operation", async () => {
      const s = stack()
      await seeded(s)
      const as = open(s, STRANGER)

      const answers = [
        await as.query("goal.list", { groupId }),
        await as.command("goal.create", { ...create, id: uuidV7() }),
        await as.command("goal.update", update),
        await as.command("goal.delete", { groupId, id: goalId, version: 1 }),
      ]

      for (const answer of answers) {
        expect(answer).toMatchObject({
          kind: "server.error",
          code: "not_found",
          details: { code: "GROUP_NOT_FOUND" },
        })
      }
      expect(s.goals.writes).toBe(0)
      as.shutdown()
    })

    it("refuses an update or a delete at a stale version with the current version", async () => {
      const s = stack()
      await seeded(s)
      const as = open(s, EDITOR)
      await as.command("goal.update", update)

      const answers = [
        await as.command("goal.update", { ...update, name: "Late" }),
        await as.command("goal.delete", { groupId, id: goalId, version: 1 }),
      ]

      for (const answer of answers) {
        expect(answer).toMatchObject({
          kind: "server.error",
          code: "conflict",
          details: { code: "VERSION_CONFLICT", currentVersion: 2 },
        })
      }
      as.shutdown()
    })

    it("answers another household's goal id as not found", async () => {
      const s = stack()
      await seeded(s)
      // The editor owns the other household too, so the role check passes and the id must not.
      const as = open(s, EDITOR)
      const there = { groupId: otherGroupId, id: goalId }

      const answers = [
        await as.command("goal.update", { ...update, ...there }),
        await as.command("goal.delete", { ...there, version: 1 }),
      ]

      for (const answer of answers) {
        expect(answer).toMatchObject({
          kind: "server.error",
          code: "not_found",
          details: { code: "GOAL_NOT_FOUND" },
        })
      }
      expect(s.goals.writes).toBe(0)
      as.shutdown()
    })

    it("refuses a payload the schema refuses, naming the field", async () => {
      const s = stack()
      const as = open(s, EDITOR)

      const answer = await as.command("goal.create", { ...create, targetAmount: 0 })

      expect(answer).toMatchObject({
        kind: "server.error",
        code: "bad_request",
        details: { code: "INVALID_REQUEST" },
      })
      expect(s.goals.writes).toBe(0)
      as.shutdown()
    })
  })
}
