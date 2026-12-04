import { type Type, type } from "arktype"
import type { Command, Query } from "@spy4x/platform/cqrs"
import type { Actor } from "@domain/identity"
import {
  canMutateNotes,
  canRead,
  type GroupImportIssue,
  type GroupRole,
  plainEntryProblem,
} from "@domain/groups"
import { calendarDate } from "@domain/transactions"
import { currencyCode } from "@spy4x/platform/universal/money"
import { hasUnsafeTextCharacters } from "@spy4x/platform/universal/text"
import { UUID_PATTERN } from "@spy4x/platform/universal/uuid"
import { type FieldErrors, fieldErrors } from "@spy4x/validation"

/**
 * Savings goals: what a household saves towards ("Van fund: 20,000 NZD by June") and how much it
 * has saved so far. A goal belongs to one household (a group), copied from the accounts and tags
 * shape (`docs/aggregates.md`). Every member reads a household's goals and an editor or above
 * writes them. The saved amount is typed by hand: no account's balance feeds it.
 */

/** The longest goal name, in characters, after trimming. */
export const GOAL_NAME_MAX_LENGTH = 80

/**
 * The most live goals one household holds. Its goals are read as one list with no cursor, so
 * without a cap one editor could make that read as large as they like for every member. It is the
 * same on every plan: it bounds a read, it is not something a plan sells.
 */
export const GOAL_MAX_PER_GROUP = 100

/**
 * The largest target or saved amount, in the currency's smallest unit. The columns are `BIGINT`
 * with a `CHECK` on the same bound, so an amount always crosses JSON as an exact number.
 */
export const GOAL_AMOUNT_MAX = Number.MAX_SAFE_INTEGER

/**
 * How long a deleted goal waits to be restored: the worker removes it for good once it has been
 * deleted for more days than this, as it does notes and repeating rules.
 */
export const GOAL_RESTORE_DAYS = 30

/** The outbox event kinds a goal change is recorded under, on the group's change log. */
export const GOAL_EVENTS = {
  created: "goal.created",
  updated: "goal.updated",
  deleted: "goal.deleted",
} as const

export type GoalErrorCode =
  | "GOAL_LIMIT_REACHED"
  | "GOAL_NOT_FOUND"
  | "GROUP_NOT_FOUND"
  | "ID_ALREADY_EXISTS"
  | "INVALID_REQUEST"
  | "ROLE_INSUFFICIENT"
  | "VERSION_CONFLICT"

export class GoalError extends Error {
  constructor(
    public readonly code: GoalErrorCode,
    message: string,
    /** Each failed field's code and rule, when a schema refused the request. */
    public readonly fields?: FieldErrors,
  ) {
    super(message)
    this.name = "GoalError"
  }
}

/**
 * An update or delete named a version the goal has moved past. It carries the version the goal is
 * at now, so the client can reread it instead of overwriting a change it never saw.
 */
export class GoalVersionConflictError extends GoalError {
  constructor(public readonly currentVersion: number) {
    super("VERSION_CONFLICT", "The goal was changed by someone else")
    this.name = "GoalVersionConflictError"
  }
}

/**
 * Throws `GOAL_LIMIT_REACHED` when a household that just gained a goal holds more than
 * {@link GOAL_MAX_PER_GROUP} live ones. `count` is counted after the write, in the write's own
 * transaction, which then takes the write back.
 */
export function assertGoalRoom(count: number): void {
  if (count > GOAL_MAX_PER_GROUP) {
    throw new GoalError(
      "GOAL_LIMIT_REACHED",
      `A household can hold at most ${GOAL_MAX_PER_GROUP} goals`,
    )
  }
}

/** One goal as the API returns it. */
export interface Goal {
  id: string
  groupId: string
  name: string
  /** What the household saves towards, in the currency's smallest unit; above zero. */
  targetAmount: number
  /** What it has saved so far, typed by hand; zero or more, and may pass the target. */
  savedAmount: number
  /** An ISO 4217 code: the household's base currency when the create named none. */
  currency: string
  /** The day the household wants to reach the target by, `YYYY-MM-DD`, or `null` for none. */
  targetDate: string | null
  /** Starts at 1 and grows by one with every change; an update or delete must name it. */
  version: number
  /** The group's change sequence this goal was last written at, as a decimal string (BIGINT). */
  changeSequence: string
  createdByUserId: number | null
  updatedByUserId: number | null
  createdAt: Date
  updatedAt: Date
  /** `null` while live; set once the goal is deleted. */
  deletedAt: Date | null
}

// #region Request schemas
const targetAmountField = `1 <= number.integer <= ${GOAL_AMOUNT_MAX}` as const
const savedAmountField = `0 <= number.integer <= ${GOAL_AMOUNT_MAX}` as const
const versionField = { version: "number.integer >= 1" } as const
const groupIdField = { groupId: UUID_PATTERN } as const
const goalIdField = { id: UUID_PATTERN } as const
const goalFields = {
  name: "string",
  targetAmount: targetAmountField,
  savedAmount: savedAmountField,
} as const

/**
 * The `goal.create` payload: a client-made id, so a retry cannot create a second goal. No currency
 * is the household's base currency; no target date, or `null`, is none.
 */
export const goalCreatePayloadSchema = type({
  ...groupIdField,
  ...goalIdField,
  ...goalFields,
  "currency?": currencyCode,
  "targetDate?": calendarDate.or("null"),
  "+": "reject",
})
/**
 * The `goal.update` payload: every field as it should read, and the version edited. A
 * `targetDate` of `null` clears it.
 */
export const goalUpdatePayloadSchema = type({
  ...groupIdField,
  ...goalIdField,
  ...goalFields,
  currency: currencyCode,
  targetDate: calendarDate.or("null"),
  ...versionField,
  "+": "reject",
})
/** The `goal.delete` payload: the version the person saw when deleting. */
export const goalDeletePayloadSchema = type({
  ...groupIdField,
  ...goalIdField,
  ...versionField,
  "+": "reject",
})
/** The `goal.list` payload: a household's goals are one list, so there is no cursor. */
export const goalListPayloadSchema = type({ ...groupIdField, "+": "reject" })

/**
 * Validates `value` against `schema`, then trims the name and checks its length in characters, so
 * an emoji counts as one. A name with a control or an invisible character is refused, as a tag's
 * is. Throws `GoalError("INVALID_REQUEST")`.
 */
export function parseGoalRequest<S extends Type<object>>(schema: S, value: unknown): S["infer"] {
  const result = schema(value)
  if (result instanceof type.errors) {
    throw new GoalError("INVALID_REQUEST", result.summary, fieldErrors(result))
  }
  const parsed = result as S["infer"] & { name?: string }
  if (parsed.name === undefined) return parsed
  const name = parsed.name.trim()
  const length = Array.from(name).length
  if (length < 1 || length > GOAL_NAME_MAX_LENGTH) {
    throw new GoalError(
      "INVALID_REQUEST",
      `Goal name must contain 1 to ${GOAL_NAME_MAX_LENGTH} characters`,
      {
        name: length < 1
          ? { code: "required" }
          : { code: "maxLength", values: { rule: GOAL_NAME_MAX_LENGTH } },
      },
    )
  }
  if (hasUnsafeTextCharacters(name)) {
    throw new GoalError(
      "INVALID_REQUEST",
      "Goal name must not contain control or invisible characters",
      { name: { code: "unsafeCharacters" } },
    )
  }
  return { ...parsed, name }
}
// #endregion Request schemas

// #region Authorization
/**
 * Throws unless `role` may read the household's goals. `null` means the actor is not a member,
 * which answers "group not found" so a stranger cannot tell a household exists.
 */
export function assertCanReadGoals(role: GroupRole | null): void {
  if (role === null || !canRead(role)) throw new GoalError("GROUP_NOT_FOUND", "Group not found")
}

/** Throws unless `role` may create, change or delete the household's goals: editor or above. */
export function assertCanWriteGoals(role: GroupRole | null): void {
  assertCanReadGoals(role)
  if (!canMutateNotes(role!)) {
    throw new GoalError("ROLE_INSUFFICIENT", "Only an editor can change goals")
  }
}
// #endregion Authorization

// #region Commands and queries
/** What every command carries besides its own fields. */
interface GoalCommandBase {
  actor: Actor
  groupId: string
  id: string
  /** The request this came from. */
  requestId?: string
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

/** The fields a person types into the editor. */
export interface GoalFields {
  name: string
  targetAmount: number
  savedAmount: number
  currency: string
  targetDate: string | null
}

/** A create: no currency is the household's base currency, no target date is none. */
export interface GoalCreatePayload
  extends GoalCommandBase, Omit<GoalFields, "currency" | "targetDate"> {
  currency?: string
  targetDate?: string | null
}

export interface GoalWriteResult {
  goal: Goal
  /** `false` when the same goal was already created by an earlier try of the same request. */
  created: boolean
}

export class GoalCreateCommand implements Command<GoalCreatePayload, GoalWriteResult> {
  __resultType?: GoalWriteResult
  constructor(public data: GoalCreatePayload) {}
}

export interface GoalUpdatePayload extends GoalCommandBase, GoalFields {
  /** The version the person edited; a goal at any other version is not changed. */
  version: number
}

export class GoalUpdateCommand implements Command<GoalUpdatePayload, { goal: Goal }> {
  __resultType?: { goal: Goal }
  constructor(public data: GoalUpdatePayload) {}
}

export interface GoalDeletePayload extends GoalCommandBase {
  version: number
}

/** Marks a goal deleted: it leaves the list, its version and the group's sequence move. */
export class GoalDeleteCommand implements Command<GoalDeletePayload, { goal: Goal }> {
  __resultType?: { goal: Goal }
  constructor(public data: GoalDeletePayload) {}
}

export interface GoalListPayload {
  actor: Actor
  groupId: string
}

export class GoalListQuery implements Query<GoalListPayload, { goals: Goal[] }> {
  __resultType?: { goals: Goal[] }
  constructor(public data: GoalListPayload) {}
}
// #endregion Commands and queries

// #region Ports
export interface GoalCreateInput extends GoalFields {
  groupId: string
  id: string
}

export interface GoalUpdateInput extends GoalFields {
  groupId: string
  id: string
  expectedVersion: number
}

export interface GoalDeleteInput {
  groupId: string
  id: string
  expectedVersion: number
}

/**
 * Where goals are kept. Every write records a change on the group in its own transaction (the
 * group's sequence and an outbox row). The handlers check who may write before they call it; a
 * write checks again inside its transaction, as a role can change in between. Every statement
 * names the group, so another household's goal id answers `GOAL_NOT_FOUND`.
 */
export interface GoalRepository {
  /** The household's live goals, oldest first. */
  list(groupId: string): Promise<Goal[]>
  /**
   * Throws `ID_ALREADY_EXISTS` when the id holds a different goal, and `GOAL_LIMIT_REACHED` past
   * {@link GOAL_MAX_PER_GROUP}. A retry of a create that landed is answered with its goal.
   */
  create(input: GoalCreateInput, actorId: number): Promise<GoalWriteResult>
  /** Throws `GOAL_NOT_FOUND`, or {@link GoalVersionConflictError} for a stale version. */
  update(input: GoalUpdateInput, actorId: number): Promise<Goal>
  /** Throws `GOAL_NOT_FOUND`, or {@link GoalVersionConflictError} for a stale version. */
  delete(input: GoalDeleteInput, actorId: number): Promise<Goal>
}
// #endregion Ports

// #region Export file
/**
 * One goal in a household's export file: what the household wrote and when. Every field is
 * required, a missing target date as `null`. Never a person, a version or a deleted goal.
 */
export const goalExportEntrySchema = type({
  ...goalIdField,
  ...goalFields,
  currency: currencyCode,
  targetDate: calendarDate.or("null"),
  createdAt: "string.date.iso.parse",
  updatedAt: "string.date.iso.parse",
  "+": "reject",
})
export type GoalExportEntry = typeof goalExportEntrySchema.infer

/** What a refusal calls each field of a goal in a file. */
const GOAL_EXPORT_LABELS = {
  id: "id",
  name: "name",
  targetAmount: "target amount",
  savedAmount: "saved amount",
  currency: "currency",
  targetDate: "target date",
  createdAt: "creation date",
  updatedAt: "last change date",
}

/**
 * Checks one goal of a file with the rules of a create: the name trimmed, 1 to
 * {@link GOAL_NAME_MAX_LENGTH} characters with no control or invisible one, and both amounts in
 * range. Throws `GoalError("INVALID_REQUEST")` in plain words.
 */
export function parseGoalExportEntry(entry: unknown): GoalExportEntry {
  const shape = goalExportEntrySchema(entry)
  if (shape instanceof type.errors) {
    throw new GoalError(
      "INVALID_REQUEST",
      plainEntryProblem(shape, "goal", GOAL_EXPORT_LABELS),
      fieldErrors(shape),
    )
  }
  return parseGoalRequest(goalExportEntrySchema, entry) as GoalExportEntry
}

/**
 * What is wrong across a file's goals: more than {@link GOAL_MAX_PER_GROUP}, which a household
 * cannot hold (index `null`: the goals as a whole).
 */
export function goalExportProblems(
  goals: readonly unknown[],
): { index: number | null; problem: string; issue: GroupImportIssue }[] {
  if (goals.length <= GOAL_MAX_PER_GROUP) return []
  return [{
    index: null,
    problem:
      `the file holds ${goals.length} goals, and a household holds at most ${GOAL_MAX_PER_GROUP}`,
    issue: { code: "tooManyGoals", values: { count: goals.length, max: GOAL_MAX_PER_GROUP } },
  }]
}
// #endregion Export file
