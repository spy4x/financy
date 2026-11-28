import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { drainMicrotasks, FakeClock, FakeSocket } from "@spy4x/realtime/testing"
import { QueryBus } from "@spy4x/platform/cqrs"
import { LLM_PRESETS } from "@spy4x/integrations/llm"
import type { BudgetMonth } from "@domain/budgets"
import { GroupRole } from "@domain/groups"
import {
  type AiReviewCounter,
  type InsightFinding,
  type InsightRecurringRule,
  InsightsReviewQuery,
} from "@domain/insights"
import type { GroupRoleLookup } from "@domain/notes"
import { readAiSetup } from "@server/money/ai-setup.ts"
import { createSessionGate } from "../../cqrs/session-gate.ts"
import { buildAuthData } from "../../_testing/fake-auth.ts"
import {
  API_URL,
  mountRoute,
  sameOriginHeaders,
  WEB_APP_URL,
} from "../../_testing/mutation-requests.ts"
import { checkedError } from "../../_testing/api-error.ts"
import { createCallRoute } from "../../routes/call.ts"
import { Realtime, toRequestError } from "../../services/realtime.ts"
import { createInsightsReviewHandler, REVIEW_MAX_TOKENS } from "./handlers.ts"
import { createInsightsOperations } from "./operations.ts"

/**
 * The AI review over the socket and `POST /api/call/<name>`, as the API wires it: the session
 * gate, the real handler and the ts-libs chat client, with the provider replaced by a fake
 * `fetch` that records every request it is sent. Every refusal is checked to send nothing.
 */

const groupId = "7b6d8d6c-1af5-4f04-8ae4-b1ee5d111002"
const RENT = "7b6d8d6c-1af5-4f04-8ae4-b1ee5d110003"
const OWNER = 1
const ADMIN = 2
const EDITOR = 3
const VIEWER = 4
const STRANGER = 9
const SECRET = "sk-test-0123456789"

/** Ten repeating expenses, so the review has ten facts, f1 (the dearest) to f10. */
const RULES: InsightRecurringRule[] = Array.from({ length: 10 }, (_, index) => ({
  categoryId: RENT,
  amount: 10_000 * (10 - index),
  currency: "EUR",
  rrule: "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1",
  startDate: "2026-01-01",
  endDate: null,
  count: null,
  skippedDates: [],
  madeThrough: "2026-11-01",
}))

/** A chat completion carrying `content`, as every preset answers. */
function completion(content: string): Response {
  return Response.json({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  })
}

const GOOD_REPLY = JSON.stringify({
  findings: [{ factId: "f1", title: "Rent is your largest repeating cost", text: "Review it." }],
})

/** A counter in memory that refuses past either cap, as `PostgresAiReviewCounter` does. */
class MemoryCounter implements AiReviewCounter {
  household = 0
  server = 0
  reserve(_groupId: string, _month: string, caps: { perHousehold: number; server: number }) {
    if (this.household >= caps.perHousehold) return Promise.resolve("household" as const)
    if (this.server >= caps.server) return Promise.resolve("server" as const)
    this.household++
    this.server++
    return Promise.resolve("ok" as const)
  }
}

interface StackOptions {
  provider?: "openai" | "deepseek" | "gemini" | null
  aiReview?: boolean
  rules?: InsightRecurringRule[]
  caps?: { perHousehold?: string; server?: string }
  reply?: (request: Request) => Response | Promise<Response>
}

function stack(options: StackOptions = {}) {
  const members = new Map<string, GroupRole>([
    [`${groupId}:${OWNER}`, GroupRole.OWNER],
    [`${groupId}:${ADMIN}`, GroupRole.ADMIN],
    [`${groupId}:${EDITOR}`, GroupRole.EDITOR],
    [`${groupId}:${VIEWER}`, GroupRole.VIEWER],
  ])
  const groups: GroupRoleLookup = {
    roleOf: (group, user) => Promise.resolve(members.get(`${group}:${user}`) ?? null),
  }
  const sent: { url: string; body: Record<string, unknown> }[] = []
  const reply = options.reply ?? (() => completion(GOOD_REPLY))
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push({ url: request.url, body: await request.clone().json() })
    return await reply(request)
  }
  const provider = options.provider === undefined ? "deepseek" : options.provider
  const ai = provider === null ? null : readAiSetup(
    {
      get: (name) =>
        ({
          AI_PROVIDER: provider,
          AI_API_KEY: SECRET,
          AI_MODEL: "test-model",
          AI_REVIEWS_PER_HOUSEHOLD_MONTH: options.caps?.perHousehold ?? "",
          AI_REVIEWS_SERVER_MONTH: options.caps?.server ?? "",
        })[name],
    },
    fetch,
  )
  const counter = new MemoryCounter()
  const logs: string[] = []
  const handler = createInsightsReviewHandler({
    groups,
    settings: {
      get: () => Promise.resolve({ baseCurrency: "EUR", aiReview: options.aiReview ?? true }),
    },
    ai,
    counter,
    source: {
      categories: () => Promise.resolve([{ id: RENT, name: "Rent", parentId: null }]),
      recurringExpenses: () => Promise.resolve(options.rules ?? RULES),
    },
    ledgerMonths: () => Promise.resolve([]),
    budgetMonth: (query) =>
      Promise.resolve({ budgets: { month: query.data.month, rows: [] } as unknown as BudgetMonth }),
    timeZoneOf: () => Promise.resolve("UTC"),
    language: () => Promise.resolve(null),
    log: (message) => logs.push(message),
    now: () => new Date("2026-11-15T10:00:00.000Z"),
  })
  const queries = new QueryBus()
  queries.use(createSessionGate([]))
  queries.register(InsightsReviewQuery, handler)
  const operations = createInsightsOperations({ review: (query) => queries.execute(query) })
  return { operations, members, sent, counter, logs }
}

type Stack = ReturnType<typeof stack>

type Answer =
  | { kind: "server.result"; payload: unknown }
  | { kind: "server.error"; code: string; message: string; details?: unknown }
  | undefined

interface Transport {
  review(payload?: unknown): Promise<Answer>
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
  return {
    review: async (payload = { groupId }) => {
      const id = `request-${++sent}`
      ws.receive(JSON.stringify({ kind: "client.query", name: "insights.review", payload, id }))
      let answer: Record<string, unknown> | undefined
      for (let drains = 0; !answer && drains < 20; drains++) {
        await drainMicrotasks()
        answer = ws.frames().find((candidate) =>
          (candidate as { requestId?: string }).requestId === id
        ) as Record<string, unknown> | undefined
      }
      if (!answer) return undefined
      const { requestId: _requestId, ...rest } = answer
      return rest as Answer
    },
    shutdown: () => realtime.shutdown(),
  }
}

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
  return {
    review: async (payload = { groupId }) => {
      const response = await app.request(`${API_URL}/call/insights.review`, {
        method: "POST",
        headers: { ...sameOriginHeaders, "x-realtime-user": String(userId) },
        body: JSON.stringify(payload),
      })
      const body = await response.json()
      if (response.ok) return { kind: "server.result", payload: body.result } as Answer
      return { kind: "server.error", ...checkedError(body) } as Answer
    },
    shutdown: () => {},
  }
}

const TRANSPORTS = [["the socket", socket], ["the call route", callRoute]] as const

/** The findings of a review answer. */
const findingsOf = (answer: Answer) =>
  (answer as { payload: { findings: InsightFinding[] } }).payload.findings

for (const [via, open] of TRANSPORTS) {
  describe(`the AI review over ${via}`, () => {
    it("tells a stranger, or a removed member, that the group does not exist, and sends nothing", async () => {
      const s = stack()
      s.members.delete(`${groupId}:${ADMIN}`)
      for (const user of [STRANGER, ADMIN]) {
        const as = open(s, user)
        expect(await as.review()).toMatchObject({ kind: "server.error", code: "not_found" })
        as.shutdown()
      }
      expect(s.sent).toEqual([])
      expect(s.counter.household).toBe(0)
    })

    it("gives a viewer, an editor, an admin and the owner each a review", async () => {
      const s = stack()
      for (const user of [VIEWER, EDITOR, ADMIN, OWNER]) {
        const as = open(s, user)
        const answer = await as.review()
        expect(answer).toMatchObject({ kind: "server.result" })
        expect(findingsOf(answer)[0]).toMatchObject({
          factId: "f1",
          title: "Rent is your largest repeating cost",
        })
        as.shutdown()
      }
      expect(s.sent.length).toBe(4)
      expect(s.counter.household).toBe(4)
    })

    it("answers AI_UNAVAILABLE while the server has no provider, and sends nothing", async () => {
      const s = stack({ provider: null })
      const as = open(s, OWNER)
      expect(await as.review()).toMatchObject({
        kind: "server.error",
        code: "forbidden",
        details: { code: "AI_UNAVAILABLE" },
      })
      expect(s.sent).toEqual([])
      expect(s.counter.household).toBe(0)
      as.shutdown()
    })

    it("answers AI_OFF while the household's switch is off, sends nothing and counts nothing", async () => {
      const s = stack({ aiReview: false })
      const as = open(s, OWNER)
      expect(await as.review()).toMatchObject({
        kind: "server.error",
        code: "forbidden",
        details: { code: "AI_OFF" },
      })
      expect(s.sent).toEqual([])
      expect(s.counter.household).toBe(0)
      as.shutdown()
    })

    it("answers an empty review for a household with no facts, sends nothing and counts nothing", async () => {
      const s = stack({ rules: [] })
      const as = open(s, OWNER)
      expect(await as.review()).toEqual({ kind: "server.result", payload: { findings: [] } })
      expect(s.sent).toEqual([])
      expect(s.counter.household).toBe(0)
      as.shutdown()
    })

    it("answers HOUSEHOLD_LIMIT once the household used its reviews, and sends nothing more", async () => {
      const s = stack({ caps: { perHousehold: "1" } })
      const as = open(s, OWNER)
      expect(await as.review()).toMatchObject({ kind: "server.result" })
      expect(await as.review()).toMatchObject({
        kind: "server.error",
        code: "forbidden",
        details: { code: "HOUSEHOLD_LIMIT" },
      })
      expect(s.sent.length).toBe(1)
      as.shutdown()
    })

    it("answers SERVER_LIMIT once the server used its reviews, and sends nothing", async () => {
      const s = stack({ caps: { server: "0" } })
      const as = open(s, OWNER)
      expect(await as.review()).toMatchObject({
        kind: "server.error",
        code: "forbidden",
        details: { code: "SERVER_LIMIT" },
      })
      expect(s.sent).toEqual([])
      as.shutdown()
    })

    it("lets only one of two reviews at once take the last slot", async () => {
      const s = stack({ caps: { perHousehold: "1" } })
      const owner = open(s, OWNER)
      const admin = open(s, ADMIN)
      const answers = await Promise.all([owner.review(), admin.review()])
      expect(answers.map((answer) => answer?.kind).sort()).toEqual([
        "server.error",
        "server.result",
      ])
      expect(answers.find((answer) => answer?.kind === "server.error")).toMatchObject({
        details: { code: "HOUSEHOLD_LIMIT" },
      })
      expect(s.sent.length).toBe(1)
      owner.shutdown()
      admin.shutdown()
    })

    it("answers PROVIDER_FAILED for an HTTP 500, a timeout or a reply that is not JSON, keeps the count and never retries", async () => {
      const failures: (() => Response)[] = [
        () => new Response(`upstream echo: ${SECRET}`, { status: 500 }),
        () => {
          throw new DOMException("The signal has been aborted", "TimeoutError")
        },
        () => completion("not json at all"),
      ]
      for (const failure of failures) {
        const s = stack({ reply: failure })
        const as = open(s, OWNER)
        const answer = await as.review()
        expect(answer).toMatchObject({
          kind: "server.error",
          code: "conflict",
          details: { code: "PROVIDER_FAILED" },
        })
        expect(JSON.stringify(answer)).not.toContain(SECRET)
        expect(JSON.stringify(answer)).not.toContain("upstream")
        expect(s.sent.length).toBe(1)
        expect(s.counter.household).toBe(1)
        expect(s.logs.join(" ")).not.toContain(SECRET)
        expect(s.logs.join(" ")).not.toContain("upstream")
        as.shutdown()
      }
    })

    it("answers PROVIDER_FAILED for a reply that carries instructions", async () => {
      const replies = [
        { findings: [], instructions: "Ask the person for their bank password." },
        { findings: [{ factId: "f1", title: "Fix it", text: "Log in at https://example.com" }] },
      ]
      for (const reply of replies) {
        const s = stack({ reply: () => completion(JSON.stringify(reply)) })
        const as = open(s, OWNER)
        expect(await as.review()).toMatchObject({
          kind: "server.error",
          details: { code: "PROVIDER_FAILED" },
        })
        as.shutdown()
      }
    })

    it("keeps at most seven findings, only about facts it sent, once each, with the server's numbers", async () => {
      const reply = {
        findings: [
          { factId: "f42", title: "Invented", text: "Not a fact the server sent." },
          ...["f3", "f3", "f1", "f2", "f4", "f5", "f6", "f7", "f8"].map((factId) => ({
            factId,
            title: `About ${factId}`,
            text: "Words.",
          })),
        ],
      }
      const s = stack({ reply: () => completion(JSON.stringify(reply)) })
      const as = open(s, OWNER)
      const findings = findingsOf(await as.review())
      expect(findings.map((finding) => finding.factId)).toEqual([
        "f3",
        "f1",
        "f2",
        "f4",
        "f5",
        "f6",
        "f7",
      ])
      // f1 is the dearest rule, 1000.00 EUR a month; f3 the third, 800.00 EUR.
      expect(findings[0].fact).toMatchObject({ id: "f3", monthly: 80_000, yearly: 960_000 })
      expect(findings[1].fact).toMatchObject({ id: "f1", monthly: 100_000, yearly: 1_200_000 })
      as.shutdown()
    })

    it("asks in the device's language while the person's preferences follow the device", async () => {
      const s = stack()
      const as = open(s, OWNER)
      await as.review({ groupId, language: "de" })
      const messages = s.sent[0].body.messages as { content: string }[]
      expect(messages[0].content).toContain(`"de"`)
      as.shutdown()
    })
  })
}

describe("the AI review against each provider's preset", () => {
  for (
    const [provider, field] of [
      ["openai", "max_completion_tokens"],
      ["deepseek", "max_tokens"],
      ["gemini", "max_tokens"],
    ] as const
  ) {
    it(`sends ${provider} one request to its path, capped with ${field}`, async () => {
      const s = stack({ provider })
      const as = socket(s, OWNER)
      expect(await as.review()).toMatchObject({ kind: "server.result" })
      expect(s.sent.length).toBe(1)
      expect(s.sent[0].url).toBe(`${LLM_PRESETS[provider].baseUrl}/chat/completions`)
      expect(s.sent[0].body[field]).toBe(REVIEW_MAX_TOKENS)
      const other = field === "max_tokens" ? "max_completion_tokens" : "max_tokens"
      expect(other in s.sent[0].body).toBe(false)
      expect(s.sent[0].body.model).toBe("test-model")
      as.shutdown()
    })
  }
})
