import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { GroupRole } from "@domain/groups"
import {
  assertCanReadGoals,
  assertCanWriteGoals,
  assertGoalRoom,
  GOAL_AMOUNT_MAX,
  GOAL_MAX_PER_GROUP,
  GOAL_NAME_MAX_LENGTH,
  goalCreatePayloadSchema,
  GoalError,
  goalExportProblems,
  goalUpdatePayloadSchema,
  parseGoalExportEntry,
  parseGoalRequest,
} from "./+lib.ts"

const groupId = "0193a6a0-0000-7000-8000-000000000001"
const id = "0193a6a0-0000-7000-8000-000000000002"
const create = { groupId, id, name: "Van fund", targetAmount: 2_000_000, savedAmount: 0 }
const update = { ...create, currency: "NZD", targetDate: "2027-06-30", version: 1 }

/** The refusal `parseGoalRequest` throws for `payload`, or `null` when it parses. */
function refusal(schema: typeof goalCreatePayloadSchema | typeof goalUpdatePayloadSchema) {
  return (payload: Record<string, unknown>): GoalError | null => {
    try {
      parseGoalRequest(schema, payload)
      return null
    } catch (error) {
      if (error instanceof GoalError) return error
      throw error
    }
  }
}
const refuseCreate = refusal(goalCreatePayloadSchema)
const refuseUpdate = refusal(goalUpdatePayloadSchema)

describe("parsing a goal request", () => {
  it("trims the name and leaves currency and target date out when the create names none", () => {
    const parsed = parseGoalRequest(goalCreatePayloadSchema, { ...create, name: "  Van fund  " })

    expect(parsed).toEqual(create)
  })

  it("refuses a target of zero, below zero, a fraction or past the exact JSON maximum", () => {
    for (const targetAmount of [0, -1, 1.5, GOAL_AMOUNT_MAX + 1, "100"]) {
      expect(refuseCreate({ ...create, targetAmount })?.code).toBe("INVALID_REQUEST")
      expect(refuseUpdate({ ...update, targetAmount })?.code).toBe("INVALID_REQUEST")
    }
    expect(refuseCreate({ ...create, targetAmount: 1 })).toBeNull()
    expect(refuseCreate({ ...create, targetAmount: GOAL_AMOUNT_MAX })).toBeNull()
  })

  it("refuses a saved amount below zero or a fraction, and takes zero and one past the target", () => {
    for (const savedAmount of [-1, 0.5, GOAL_AMOUNT_MAX + 1]) {
      expect(refuseCreate({ ...create, savedAmount })?.code).toBe("INVALID_REQUEST")
      expect(refuseUpdate({ ...update, savedAmount })?.code).toBe("INVALID_REQUEST")
    }
    expect(refuseCreate({ ...create, savedAmount: 0 })).toBeNull()
    expect(refuseCreate({ ...create, targetAmount: 100, savedAmount: 101 })).toBeNull()
  })

  it("refuses an empty, a blank or an 81-character name and takes 80 characters", () => {
    for (const name of ["", "   ", "a".repeat(GOAL_NAME_MAX_LENGTH + 1), "a\u0000b", "a​b"]) {
      expect(refuseCreate({ ...create, name })?.fields?.name).toBeDefined()
      expect(refuseUpdate({ ...update, name })?.fields?.name).toBeDefined()
    }
    const longest = "🙂".repeat(GOAL_NAME_MAX_LENGTH)
    expect(parseGoalRequest(goalCreatePayloadSchema, { ...create, name: longest }).name)
      .toBe(longest)
  })

  it("refuses a target date in another format or one the calendar lacks, and takes null", () => {
    for (const targetDate of ["2027-6-30", "30.06.2027", "2027-02-30", "2027-06-30T00:00:00Z"]) {
      expect(refuseCreate({ ...create, targetDate })?.fields?.targetDate).toBeDefined()
      expect(refuseUpdate({ ...update, targetDate })?.fields?.targetDate).toBeDefined()
    }
    expect(parseGoalRequest(goalCreatePayloadSchema, { ...create, targetDate: null }).targetDate)
      .toBeNull()
    expect(parseGoalRequest(goalUpdatePayloadSchema, { ...update, targetDate: null }).targetDate)
      .toBeNull()
  })

  it("makes an update name its currency and target date, so a missing field never clears one", () => {
    const { currency: _currency, ...noCurrency } = update
    const { targetDate: _targetDate, ...noDate } = update

    expect(refuseUpdate(noCurrency)?.fields?.currency).toBeDefined()
    expect(refuseUpdate(noDate)?.fields?.targetDate).toBeDefined()
  })

  it("refuses a currency code ISO 4217 does not list, in lower case or a coin", () => {
    for (const currency of ["nzd", "XYZ", "BTC", "EURO", ""]) {
      expect(refuseCreate({ ...create, currency })?.fields?.currency).toBeDefined()
      expect(refuseUpdate({ ...update, currency })?.fields?.currency).toBeDefined()
    }
    expect(refuseCreate({ ...create, currency: "JPY" })).toBeNull()
  })

  it("refuses a field the schema does not know", () => {
    expect(refuseCreate({ ...create, accountId: id })?.code).toBe("INVALID_REQUEST")
  })
})

/** The code of the `GoalError` that `run` throws, or `null` when it throws none. */
function codeOf(run: () => void): string | null {
  try {
    run()
    return null
  } catch (error) {
    if (error instanceof GoalError) return error.code
    throw error
  }
}

describe("who may read and write goals", () => {
  it("lets every member read and tells a stranger the household does not exist", () => {
    for (const role of [GroupRole.VIEWER, GroupRole.EDITOR, GroupRole.ADMIN, GroupRole.OWNER]) {
      expect(codeOf(() => assertCanReadGoals(role))).toBeNull()
    }
    expect(codeOf(() => assertCanReadGoals(null))).toBe("GROUP_NOT_FOUND")
    expect(codeOf(() => assertCanWriteGoals(null))).toBe("GROUP_NOT_FOUND")
  })

  it("lets an editor or above write and refuses a viewer", () => {
    for (const role of [GroupRole.EDITOR, GroupRole.ADMIN, GroupRole.OWNER]) {
      expect(codeOf(() => assertCanWriteGoals(role))).toBeNull()
    }
    expect(codeOf(() => assertCanWriteGoals(GroupRole.VIEWER))).toBe("ROLE_INSUFFICIENT")
  })

  it("lets a household reach the cap and refuses the goal past it", () => {
    expect(codeOf(() => assertGoalRoom(GOAL_MAX_PER_GROUP))).toBeNull()
    expect(codeOf(() => assertGoalRoom(GOAL_MAX_PER_GROUP + 1))).toBe("GOAL_LIMIT_REACHED")
  })
})

describe("a goal in a household's export file", () => {
  const entry = {
    id,
    name: "Van fund",
    targetAmount: 2_000_000,
    savedAmount: 150_000,
    currency: "NZD",
    targetDate: "2027-06-30",
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-02T10:00:00.000Z",
  }
  /** The plain sentence `parseGoalExportEntry` refuses `value` with, or `null` when it parses. */
  const problem = (value: unknown): string | null => {
    try {
      parseGoalExportEntry(value)
      return null
    } catch (error) {
      if (error instanceof GoalError && error.code === "INVALID_REQUEST") return error.message
      throw error
    }
  }

  it("reads every field, the dates as dates, and trims the name", () => {
    expect(parseGoalExportEntry({ ...entry, name: "  Van fund  " })).toEqual({
      ...entry,
      createdAt: new Date(entry.createdAt),
      updatedAt: new Date(entry.updatedAt),
    })
    expect(parseGoalExportEntry({ ...entry, targetDate: null }).targetDate).toBeNull()
  })

  it("refuses what a create refuses, in plain words", () => {
    expect(problem({ ...entry, targetAmount: 0 })).toBe("the target amount is not valid")
    expect(problem({ ...entry, savedAmount: -1 })).toBe("the saved amount is not valid")
    expect(problem({ ...entry, targetAmount: 1.5 })).not.toBeNull()
    expect(problem({ ...entry, savedAmount: GOAL_AMOUNT_MAX + 1 })).not.toBeNull()
    expect(problem({ ...entry, currency: "nzd" })).not.toBeNull()
    expect(problem({ ...entry, targetDate: "2027-02-30" })).not.toBeNull()
    expect(problem({ ...entry, name: "   " })).not.toBeNull()
    expect(problem({ ...entry, name: "x".repeat(GOAL_NAME_MAX_LENGTH + 1) })).not.toBeNull()
    expect(problem({ ...entry, name: "Van\u0000fund" })).not.toBeNull()
    expect(problem({ ...entry, id: "not-a-uuid" })).not.toBeNull()
    const { targetDate: _, ...noDate } = entry
    expect(problem(noDate)).toBe("the target date is missing")
  })

  it("refuses a field a goal does not have, such as a version or an author", () => {
    expect(problem({ ...entry, version: 3 })).toBe(`it holds "version", which a goal does not have`)
    expect(problem({ ...entry, createdByUserId: 1 })).not.toBeNull()
  })

  it(`lets a file hold ${GOAL_MAX_PER_GROUP} goals and refuses one more as a whole`, () => {
    expect(goalExportProblems(Array(GOAL_MAX_PER_GROUP).fill(entry))).toEqual([])
    expect(goalExportProblems(Array(GOAL_MAX_PER_GROUP + 1).fill(entry))).toEqual([{
      index: null,
      problem: `the file holds ${
        GOAL_MAX_PER_GROUP + 1
      } goals, and a household holds at most ${GOAL_MAX_PER_GROUP}`,
      issue: {
        code: "tooManyGoals",
        values: { count: GOAL_MAX_PER_GROUP + 1, max: GOAL_MAX_PER_GROUP },
      },
    }])
  })
})
