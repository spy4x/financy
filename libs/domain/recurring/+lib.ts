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
import {
  assertEntryReferences,
  calendarDate,
  entryFields,
  type EntryReferences,
  messageOfReference,
  parseTransactionRequest,
  TransactionError,
  type TransactionKind,
} from "@domain/transactions"
import { UUID_PATTERN } from "@spy4x/platform/universal/uuid"
import { IcalDateKind } from "@spy4x/time/ical"
import {
  formatRrule,
  nextOccurrence,
  occurrencesBetween,
  parseRrule,
  type Rrule,
  RruleErrorCode,
  RruleFreq,
  RruleWeekday,
} from "@spy4x/time/rrule"
import { addDays } from "@spy4x/time/tz"
import { type FieldErrors, fieldErrors } from "@spy4x/validation"

/**
 * Repeating rules: an entry a household writes again on a schedule, such as rent on the 1st or a
 * subscription every month, copied from the entries aggregate. A rule belongs to one household (a
 * group), names one of its accounts and one of its categories, and holds the entry it makes (the
 * same fields as an entry) and when: an RFC 5545 repeat (`rrule`), a start date, and an optional
 * end date or count. Every member reads a household's rules and an editor or above writes them.
 *
 * Changing a rule changes only the entries it has not made yet; deleting it keeps the entries it
 * made. The hourly job `recurring.make-entries` (`libs/server/jobs/recurring-entries.ts`) makes
 * each occurrence's entry once its day has begun in the household's time zone, as the rule's
 * author, and pauses a rule it cannot write for ({@link RecurringPauseReason}).
 * `docs/aggregates.md` walks through the files.
 */

/** How long a deleted rule waits to be restored before the worker removes it for good. */
export const RECURRING_RULE_RESTORE_DAYS = 30

/** The longest repeat text a request may send, in characters, before it is parsed. */
export const RECURRING_RRULE_MAX_LENGTH = 200

/** The largest `INTERVAL`: every 99 days, weeks, months or years. */
export const RECURRING_INTERVAL_MAX = 99

/** The most entries a rule with a count makes. */
export const RECURRING_COUNT_MAX = 1000

/** The most dates one rule skips. */
export const RECURRING_SKIPPED_MAX = 500

/**
 * The most entries the job makes for one rule in one run. A rule that started long ago catches up
 * over several runs, so it never holds the job up.
 */
export const RECURRING_MAKE_MAX = 100

/**
 * Why the job stopped making a rule's entries, stored as `paused_reason`. The job sets it and clears
 * it once the cause is gone, then makes the dates it missed.
 */
export enum RecurringPauseReason {
  /** The rule's author was removed, left, deleted their account, or became a viewer. */
  AUTHOR_CANNOT_WRITE = 1,
  /** The rule's account is archived, or deleted. */
  ACCOUNT_ARCHIVED = 2,
  /** The rule's category is archived. */
  CATEGORY_ARCHIVED = 3,
}

/** The outbox event kinds a rule change is recorded under, on the group's change log. */
export const RECURRING_RULE_EVENTS = {
  created: `recurring_rule.created`,
  updated: `recurring_rule.updated`,
  deleted: `recurring_rule.deleted`,
  restored: `recurring_rule.restored`,
  skipped: `recurring_rule.skipped`,
  /** The job set or changed `pausedReason`; recorded under the household owner's id. */
  paused: `recurring_rule.paused`,
  /** The job cleared `pausedReason` without making an entry in the same change. */
  resumed: `recurring_rule.resumed`,
  /** The job moved `madeThrough` past an occurrence whose entry existed already. */
  advanced: `recurring_rule.advanced`,
} as const

export type RecurringRuleErrorCode =
  | `GROUP_NOT_FOUND`
  | `ID_ALREADY_EXISTS`
  | `INVALID_REQUEST`
  | `RECURRING_RULE_NOT_FOUND`
  | `ROLE_INSUFFICIENT`
  | `VERSION_CONFLICT`

export class RecurringRuleError extends Error {
  constructor(
    public readonly code: RecurringRuleErrorCode,
    message: string,
    /** Each failed field's code and rule, when a rule of the repeat refused the request. */
    public readonly fields?: FieldErrors,
  ) {
    super(message)
    this.name = `RecurringRuleError`
  }
}

/**
 * A write named a version the rule has moved past. It carries the version the rule is at now, so
 * the client can reread it instead of overwriting a change it never saw.
 */
export class RecurringRuleVersionConflictError extends RecurringRuleError {
  constructor(public readonly currentVersion: number) {
    super(
      `VERSION_CONFLICT`,
      `The repeating entry was changed by someone else`,
    )
    this.name = `RecurringRuleVersionConflictError`
  }
}

/** One rule as the API returns it. */
export interface RecurringRule {
  id: string
  groupId: string
  accountId: string
  categoryId: string
  kind: TransactionKind
  /** What each entry pays, above zero, in `currency`'s smallest unit; the entry sets the sign. */
  amount: number
  currency: string
  /** A manual rate: what moves in the account, above zero; `null` converts on each entry's date. */
  accountAmount: number | null
  memo: string
  /**
   * The repeat, as `RRULE` text without `COUNT` or `UNTIL` (those are {@link endDate} and
   * {@link count}), written by `formatRrule`, such as `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1`.
   */
  rrule: string
  /** The first day an entry may fall on, `YYYY-MM-DD`, in the household's time zone. */
  startDate: string
  /** The last day an entry may fall on, included; `null` for none. Never set with `count`. */
  endDate: string | null
  /** How many entries the rule makes in all; `null` for no count. Never set with `endDate`. */
  count: number | null
  /** Occurrences that make no entry, in date order. */
  skippedDates: string[]
  /** The last day the job made entries through; `null` until it first runs. */
  madeThrough: string | null
  /** Why the job stopped making entries ({@link RecurringPauseReason}); `null` while it runs. */
  pausedReason: number | null
  /** Starts at 1 and grows by one with every change; a change or delete must name it. */
  version: number
  /** The group's change sequence this rule was last written at, as a decimal string (BIGINT). */
  changeSequence: string
  createdByUserId: number | null
  updatedByUserId: number | null
  createdAt: Date
  updatedAt: Date
  /** `null` while live; set while the rule waits in the trash. */
  deletedAt: Date | null
}

// #region Request schemas
const versionField = { version: `number.integer >= 1` } as const
const groupIdField = { groupId: UUID_PATTERN } as const
const idField = { id: UUID_PATTERN } as const
/** What a person sets on a rule: the entry it makes and when, never what the job sets. */
const ruleFields = {
  ...entryFields,
  rrule: `string <= ${RECURRING_RRULE_MAX_LENGTH}`,
  startDate: calendarDate,
  "endDate?": calendarDate,
  "count?": `1 <= number.integer <= ${RECURRING_COUNT_MAX}`,
} as const

/** The `recurring.create` payload: a client-made id, so a retry cannot add a second rule. */
export const recurringRuleCreatePayloadSchema = type({
  ...groupIdField,
  ...idField,
  ...ruleFields,
  "memo?": `string`,
  "+": `reject`,
})
/**
 * The `recurring.update` payload: every field again, and the version edited. An end date or a
 * count left out is no end, so an edit that names neither makes the rule open-ended.
 */
export const recurringRuleUpdatePayloadSchema = type({
  ...groupIdField,
  ...idField,
  ...ruleFields,
  memo: `string`,
  ...versionField,
  "+": `reject`,
})
/** The `recurring.delete` payload: the version the person saw when deleting. */
export const recurringRuleDeletePayloadSchema = type({
  ...groupIdField,
  ...idField,
  ...versionField,
  "+": `reject`,
})
/** The `recurring.restore` payload: nothing but a restore changes a deleted rule. */
export const recurringRuleRestorePayloadSchema = type({
  ...groupIdField,
  ...idField,
  "+": `reject`,
})
/**
 * The `recurring.skip` payload: the occurrence that makes no entry. No version: skipping a date
 * twice skips it once, so two people skipping at once cannot undo each other.
 */
export const recurringRuleSkipPayloadSchema = type({
  ...groupIdField,
  ...idField,
  date: calendarDate,
  "+": `reject`,
})
/** The `recurring.get` payload. */
export const recurringRuleGetPayloadSchema = type({
  ...groupIdField,
  ...idField,
  "+": `reject`,
})
/** The `recurring.list` payload. */
export const recurringRuleListPayloadSchema = type({
  ...groupIdField,
  "+": `reject`,
})

/** Throws `INVALID_REQUEST` for `field` with the field code `code`. */
function refuse(
  field: string,
  code: string,
  message: string,
  rule?: string | number,
): never {
  throw new RecurringRuleError(`INVALID_REQUEST`, message, {
    [field]: rule === undefined ? { code } : { code, values: { rule } },
  })
}

/**
 * Checks a repeat against the subset Pursekin makes entries for (the request schemas cap its
 * length at {@link RECURRING_RRULE_MAX_LENGTH} before it is parsed), and returns it as
 * `formatRrule` writes it, the one text stored for it. The subset never skips a period in silence:
 *
 * - `FREQ` is daily, weekly, monthly or yearly, and `INTERVAL` at most
 *   {@link RECURRING_INTERVAL_MAX}.
 * - Weekly names its weekdays (`BYDAY=MO,TH`), without a number and each once.
 * - Monthly names its days (`BYMONTHDAY`; one named twice is kept once), from 1 to 28 or -1 for
 *   the last day of the month: day 29, 30 or 31 would leave out the months that lack it.
 * - Daily and yearly take no `BY` part; yearly repeats on the start date's day, which therefore
 *   cannot be 29 February.
 * - `COUNT` and `UNTIL` are refused: the end is the rule's `endDate` or `count`, never its text.
 *   `BYMONTH`, `BYSETPOS`, a week start other than Monday and every other part are refused too.
 *
 * Throws `RecurringRuleError("INVALID_REQUEST")` naming the field at fault.
 */
export function parseRecurrence(text: string, startDate: string): string {
  const parsed = parseRrule(text)
  if (!parsed.success) {
    refuse(`rrule`, `invalid`, `The repeat is not one Pursekin can make`)
  }
  const rule = parsed.output
  if (rule.count !== undefined || rule.until !== undefined) {
    refuse(
      `rrule`,
      `invalid`,
      `The end of a repeat is its end date or count, not COUNT or UNTIL`,
    )
  }
  if (rule.interval > RECURRING_INTERVAL_MAX) {
    refuse(
      `rrule`,
      `max`,
      `A repeat runs at most every ${RECURRING_INTERVAL_MAX} periods`,
      RECURRING_INTERVAL_MAX,
    )
  }
  if (rule.byMonth.length > 0 || rule.weekStart !== RruleWeekday.Monday) {
    refuse(
      `rrule`,
      `invalid`,
      `A repeat takes no BYMONTH and starts its week on Monday`,
    )
  }
  // The parser keeps a weekday named twice (`BYDAY=MO,MO`) and drops a repeated day of the month.
  if (new Set(rule.byDay.map((day) => day.weekday)).size !== rule.byDay.length) {
    refuse(`rrule`, `invalid`, `A repeat names each weekday once`)
  }
  if (rule.freq === RruleFreq.Weekly && rule.byDay.length === 0) {
    refuse(`rrule`, `invalid`, `A weekly repeat names its weekdays`)
  }
  if (rule.freq === RruleFreq.Monthly) {
    if (rule.byDay.length > 0 || rule.byMonthDay.length === 0) {
      refuse(
        `rrule`,
        `invalid`,
        `A monthly repeat names its days of the month`,
      )
    }
    if (rule.byMonthDay.some((day) => day !== -1 && (day < 1 || day > 28))) {
      refuse(
        `rrule`,
        `invalid`,
        `A monthly repeat takes days 1 to 28, or the last day (-1)`,
      )
    }
  }
  if (
    (rule.freq === RruleFreq.Daily || rule.freq === RruleFreq.Yearly) &&
    (rule.byDay.length > 0 || rule.byMonthDay.length > 0)
  ) {
    refuse(`rrule`, `invalid`, `A daily or yearly repeat takes no days`)
  }
  if (rule.freq === RruleFreq.Yearly && startDate.endsWith(`-02-29`)) {
    refuse(
      `startDate`,
      `invalid`,
      `A yearly repeat cannot start on 29 February`,
    )
  }
  return formatRrule(rule).output!
}

/** What a request sets on a rule, as it arrives after parsing. */
export interface RecurringRuleRequestFields {
  accountId: string
  categoryId: string
  kind: TransactionKind
  amount: number
  currency: string
  accountAmount?: number
  memo?: string
  rrule: string
  startDate: string
  endDate?: string
  count?: number
}

/**
 * Validates `value` against `schema` and the memo as an entry's memo (`parseTransactionRequest`),
 * then, for a create or an update, the end and the repeat: an end date and a count together, or an
 * end date before the start, are refused, and the repeat is returned as {@link parseRecurrence}
 * stores it. Throws `TransactionError` or `RecurringRuleError`, both `INVALID_REQUEST`.
 */
export function parseRecurringRuleRequest<S extends Type<object>>(
  schema: S,
  value: unknown,
): S["infer"] {
  const parsed = parseTransactionRequest(schema, value) as S["infer"] & {
    rrule?: string
    startDate?: string
    endDate?: string
    count?: number
  }
  if (parsed.rrule === undefined || parsed.startDate === undefined) {
    return parsed
  }
  if (parsed.endDate !== undefined && parsed.count !== undefined) {
    refuse(
      `count`,
      `invalid`,
      `A repeat ends on a date or after a count, not both`,
    )
  }
  if (parsed.endDate !== undefined && parsed.endDate < parsed.startDate) {
    refuse(
      `endDate`,
      `after`,
      `The end date is on or after the start date`,
      parsed.startDate,
    )
  }
  return { ...parsed, rrule: parseRecurrence(parsed.rrule, parsed.startDate) }
}
// #endregion Request schemas

// #region Authorization
/**
 * Throws unless `role` may read the household's rules. `null` means the actor is not a member,
 * which answers "group not found" so a stranger cannot tell a household exists.
 */
export function assertCanReadRecurringRules(role: GroupRole | null): void {
  if (role === null || !canRead(role)) {
    throw new RecurringRuleError(`GROUP_NOT_FOUND`, `Group not found`)
  }
}

/** Throws unless `role` may add, change, skip, delete or restore rules (R16). */
export function assertCanWriteRecurringRules(role: GroupRole | null): void {
  assertCanReadRecurringRules(role)
  if (!canMutateNotes(role!)) {
    throw new RecurringRuleError(
      `ROLE_INSUFFICIENT`,
      `Only an editor can change repeating entries`,
    )
  }
}
// #endregion Authorization

// #region Rules
/** What a rule stores of what a person sets, after parsing: no end is `null`. */
export interface RecurringRuleFields {
  accountId: string
  categoryId: string
  kind: TransactionKind
  amount: number
  currency: string
  accountAmount: number | null
  memo: string
  rrule: string
  startDate: string
  endDate: string | null
  count: number | null
}

/**
 * Checks what a rule's entries will point at, as an entry's are checked (R12, R17): another
 * household's account or category answers `ACCOUNT_NOT_FOUND` or `CATEGORY_NOT_FOUND`, and an
 * expense takes an expense category. In the account's own currency a stated account amount must be
 * the amount, as on an entry. Throws `TransactionError`.
 */
export function assertRuleReferences(
  fields: Pick<
    RecurringRuleFields,
    `kind` | `amount` | `currency` | `accountAmount`
  >,
  references: EntryReferences,
): void {
  assertEntryReferences(fields.kind, references)
  if (
    fields.currency === references.account.currency &&
    fields.accountAmount !== null &&
    fields.accountAmount !== fields.amount
  ) {
    throw new TransactionError(
      `INVALID_REQUEST`,
      `In the account's own currency, the account amount is the amount`,
      { accountAmount: { code: `mismatch` } },
    )
  }
}

/**
 * Whether `date` is an occurrence of `rule`: on or after its start, on or before its end date, not
 * past its count, and a day its repeat selects. A skipped date is still an occurrence.
 */
export function isOccurrence(
  rule: Pick<RecurringRule, `rrule` | `startDate` | `endDate` | `count`>,
  date: string,
): boolean {
  const found = occurrencesOf(rule, date, date, 1)
  return found !== null && found.success && found.output.length === 1
}

/**
 * The occurrences of `rule` from `from` to `to`, both included, as `occurrencesBetween` answers
 * them; `null` for a repeat that does not parse. Its end date and count bound the series, and the
 * count counts from the start date.
 */
function occurrencesOf(
  rule: Pick<RecurringRule, `rrule` | `startDate` | `endDate` | `count`>,
  from: string,
  to: string,
  limit: number,
): ReturnType<typeof occurrencesBetween> | null {
  const parsed = parseRrule(rule.rrule)
  if (!parsed.success) return null
  const series: Rrule = { ...parsed.output }
  if (rule.count !== null) series.count = rule.count
  if (rule.endDate !== null) {
    series.until = { kind: IcalDateKind.Date, date: rule.endDate }
  }
  return occurrencesBetween(series, {
    start: { kind: IcalDateKind.Date, date: rule.startDate },
    from: new Date(`${from}T00:00:00Z`),
    to: new Date(`${to}T00:00:00Z`),
    limit,
  })
}

/** What the job makes of one rule in one run: see {@link dueOccurrences}. */
export interface DueOccurrences {
  /** The dates to make an entry for, in order: occurrences that are not skipped. */
  dates: string[]
  /** The last day this run covers: once every date is made, the rule is made through it. */
  through: string
}

/**
 * The occurrences of `rule` the job makes on `today` (the household's date): those after its
 * `madeThrough` (or from its start) through today, without its skipped dates, and at most `max` of
 * them. `null` when nothing is due: the next day to cover is after today.
 *
 * A repeat makes at most one entry a day, so when more than `max` occurrences are due, the run
 * covers the `max` days from the first one due and the next run goes on from there. A repeat that
 * does not parse, or that the series cannot step, throws `RecurringRuleError("INVALID_REQUEST")`.
 */
export function dueOccurrences(
  rule: Pick<
    RecurringRule,
    `rrule` | `startDate` | `endDate` | `count` | `skippedDates` | `madeThrough`
  >,
  today: string,
  max: number = RECURRING_MAKE_MAX,
): DueOccurrences | null {
  // A day before the start date selects nothing, so a start moved past it needs no care here.
  const from = rule.madeThrough === null ? rule.startDate : addDays(rule.madeThrough, 1)
  if (from > today) return null
  let through = today
  let found = occurrencesOf(rule, from, through, max)
  if (found !== null && !found.success && found.error.code === RruleErrorCode.SearchLimit) {
    const window = addDays(from, max - 1)
    if (window < through) through = window
    found = occurrencesOf(rule, from, through, max)
  }
  if (found === null || !found.success) {
    throw new RecurringRuleError(`INVALID_REQUEST`, `The repeat cannot be stepped`)
  }
  const dates = found.output
    .map((value) => value.date)
    .filter((date) => !rule.skippedDates.includes(date))
  return { dates, through }
}

/**
 * Whether `rule` has a count and no occurrence after `through`, skipped ones included: once made
 * through `through`, nothing of it is ever due again until it is edited. `false` for a rule
 * without a count, and whenever the series cannot be stepped, so a doubt never ends a rule.
 */
export function countUsedUp(
  rule: Pick<RecurringRule, `rrule` | `startDate` | `count`>,
  through: string,
): boolean {
  if (rule.count === null) return false
  const parsed = parseRrule(rule.rrule)
  if (!parsed.success) return false
  const next = nextOccurrence({ ...parsed.output, count: rule.count }, {
    start: { kind: IcalDateKind.Date, date: rule.startDate },
    after: new Date(`${through}T00:00:00Z`),
  })
  return next.success && next.output === null
}

/**
 * The dates `rule` will still make an entry for, in order, from `from` on: its occurrences after
 * the day it is made through, without its skipped dates, at most `max` of them and none after `to`
 * when given. The screens list a rule's next dates and the household's upcoming ones with it, on
 * the device, so they read offline. A repeat that does not parse has none.
 */
export function upcomingDates(
  rule: Pick<
    RecurringRule,
    `rrule` | `startDate` | `endDate` | `count` | `skippedDates` | `madeThrough`
  >,
  from: string,
  max: number,
  to?: string,
): string[] {
  const parsed = parseRrule(rule.rrule)
  if (!parsed.success) return []
  const series: Rrule = { ...parsed.output }
  if (rule.count !== null) series.count = rule.count
  if (rule.endDate !== null) {
    series.until = { kind: IcalDateKind.Date, date: rule.endDate }
  }
  const start = { kind: IcalDateKind.Date, date: rule.startDate } as const
  const first = rule.madeThrough !== null && rule.madeThrough >= from
    ? addDays(rule.madeThrough, 1)
    : from
  const dates: string[] = []
  let after = addDays(first, -1)
  // Each skipped date costs one step, so the loop ends even when every step lands on one.
  for (let step = 0; step < max + rule.skippedDates.length && dates.length < max; step++) {
    const next = nextOccurrence(series, { start, after: new Date(`${after}T00:00:00Z`) })
    if (!next.success || next.output === null) break
    after = next.output.date
    if (to !== undefined && after > to) break
    if (!rule.skippedDates.includes(after)) dates.push(after)
  }
  return dates
}

/**
 * Why the job may not write a rule's entry now, or `null` when it may: the author's role in the
 * household (`null` once they are removed, left or deleted their account) must be one that writes
 * entries, its account live and not archived (`null` once it is deleted) and its category not
 * archived. The author is checked first, as that pause needs a person, not a setting, to lift it.
 */
export function pauseReasonOf(
  authorRole: GroupRole | null,
  account: { archived: boolean } | null,
  category: { archived: boolean },
): RecurringPauseReason | null {
  if (authorRole === null || !canMutateNotes(authorRole)) {
    return RecurringPauseReason.AUTHOR_CANNOT_WRITE
  }
  if (account === null || account.archived) return RecurringPauseReason.ACCOUNT_ARCHIVED
  if (category.archived) return RecurringPauseReason.CATEGORY_ARCHIVED
  return null
}

/**
 * The skipped dates of `rule` with `date` added, in order, or `null` when it is skipped already.
 * Refuses a date that is not an occurrence ({@link isOccurrence}) and a rule that already skips
 * {@link RECURRING_SKIPPED_MAX} dates. Throws `RecurringRuleError("INVALID_REQUEST")`.
 */
export function skipDate(
  rule: Pick<
    RecurringRule,
    `rrule` | `startDate` | `endDate` | `count` | `skippedDates`
  >,
  date: string,
): string[] | null {
  if (rule.skippedDates.includes(date)) return null
  if (!isOccurrence(rule, date)) {
    refuse(`date`, `invalid`, `The date is not one the repeat falls on`)
  }
  if (rule.skippedDates.length >= RECURRING_SKIPPED_MAX) {
    refuse(
      `date`,
      `maxItems`,
      `A repeat skips at most ${RECURRING_SKIPPED_MAX} dates`,
      RECURRING_SKIPPED_MAX,
    )
  }
  return [...rule.skippedDates, date].sort()
}
// #endregion Rules

// #region Commands and queries
/** What every command carries besides its own fields. */
interface RecurringRuleCommandBase {
  actor: Actor
  groupId: string
  id: string
  /** The request this came from. */
  requestId?: string
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

export interface RecurringRuleCreatePayload
  extends RecurringRuleCommandBase, RecurringRuleRequestFields {}

export interface RecurringRuleWriteResult {
  rule: RecurringRule
  /** `false` when the same rule was already created by an earlier try of the same request. */
  created: boolean
}

export class RecurringRuleCreateCommand
  implements Command<RecurringRuleCreatePayload, RecurringRuleWriteResult> {
  __resultType?: RecurringRuleWriteResult
  /** The household's plan cap on rules (`maxRecurringRules`), set by the entitlement gate. */
  allowance?: number | null
  constructor(public data: RecurringRuleCreatePayload) {}
}

export interface RecurringRuleUpdatePayload
  extends RecurringRuleCommandBase, RecurringRuleRequestFields {
  memo: string
  /** The version the person edited; a rule at any other version is not changed. */
  version: number
}

/** Changes the entries a rule has not made yet; the ones it made stay as they are. */
export class RecurringRuleUpdateCommand
  implements Command<RecurringRuleUpdatePayload, { rule: RecurringRule }> {
  __resultType?: { rule: RecurringRule }
  constructor(public data: RecurringRuleUpdatePayload) {}
}

export interface RecurringRuleDeletePayload extends RecurringRuleCommandBase {
  version: number
}

/** Moves a rule to the trash for {@link RECURRING_RULE_RESTORE_DAYS} days; its entries stay. */
export class RecurringRuleDeleteCommand
  implements Command<RecurringRuleDeletePayload, { rule: RecurringRule }> {
  __resultType?: { rule: RecurringRule }
  constructor(public data: RecurringRuleDeletePayload) {}
}

export type RecurringRuleRestorePayload = RecurringRuleCommandBase

/** Brings a deleted rule back; it counts against the household's plan again. */
export class RecurringRuleRestoreCommand
  implements Command<RecurringRuleRestorePayload, { rule: RecurringRule }> {
  __resultType?: { rule: RecurringRule }
  /** The household's plan cap on rules (`maxRecurringRules`), set by the entitlement gate. */
  allowance?: number | null
  constructor(public data: RecurringRuleRestorePayload) {}
}

export interface RecurringRuleSkipPayload extends RecurringRuleCommandBase {
  date: string
}

/** Makes one occurrence of a rule make no entry; skipping it again changes nothing. */
export class RecurringRuleSkipCommand
  implements Command<RecurringRuleSkipPayload, { rule: RecurringRule }> {
  __resultType?: { rule: RecurringRule }
  constructor(public data: RecurringRuleSkipPayload) {}
}

export interface RecurringRuleGetPayload {
  actor: Actor
  groupId: string
  id: string
}

export class RecurringRuleGetQuery
  implements Query<RecurringRuleGetPayload, { rule: RecurringRule }> {
  __resultType?: { rule: RecurringRule }
  constructor(public data: RecurringRuleGetPayload) {}
}

export interface RecurringRuleListPayload {
  actor: Actor
  groupId: string
}

/** The household's live rules, oldest first. */
export class RecurringRuleListQuery
  implements Query<RecurringRuleListPayload, { rules: RecurringRule[] }> {
  __resultType?: { rules: RecurringRule[] }
  constructor(public data: RecurringRuleListPayload) {}
}
// #endregion Commands and queries

// #region Ports
interface RecurringRuleInputBase {
  groupId: string
  id: string
  requestId?: string
}

/**
 * The household's plan cap on rules, as the entitlement gate read it; `null` is no cap. The write
 * counts again under the household's lock, so two requests cannot both take the last slot.
 */
interface RecurringRuleAllowance {
  allowance: number | null
}

export interface RecurringRuleCreateInput
  extends RecurringRuleInputBase, RecurringRuleFields, RecurringRuleAllowance {}

export interface RecurringRuleUpdateInput extends RecurringRuleInputBase, RecurringRuleFields {
  expectedVersion: number
}

export interface RecurringRuleDeleteInput extends RecurringRuleInputBase {
  expectedVersion: number
}

export interface RecurringRuleRestoreInput extends RecurringRuleInputBase, RecurringRuleAllowance {}

export interface RecurringRuleSkipInput extends RecurringRuleInputBase {
  date: string
}

/**
 * Where rules are kept. Every write checks the actor's role again on the locked membership row
 * (`lockActorRole`), reads the account and category inside the household under that lock
 * ({@link assertRuleReferences}) and records one change on the group in its own transaction. Every
 * id is looked up inside its group, so another household's rule is `RECURRING_RULE_NOT_FOUND`, the
 * same as one that does not exist.
 */
export interface RecurringRuleRepository {
  /** A live rule of the group; `null` for a deleted one or another group's. */
  get(groupId: string, id: string): Promise<RecurringRule | null>
  /** The group's live rules, oldest first. */
  list(groupId: string): Promise<RecurringRule[]>
  /** How many live rules the household holds: what the plan's `maxRecurringRules` counts. */
  count(groupId: string): Promise<number>
  /**
   * Throws `ID_ALREADY_EXISTS` when the id holds a different rule, the refusals of
   * {@link assertRuleReferences}, and a `PlanError` when the plan's `allowance` is used up. A retry
   * of a create that landed is answered with its rule.
   */
  create(
    input: RecurringRuleCreateInput,
    actorId: number,
  ): Promise<RecurringRuleWriteResult>
  /**
   * Throws `RECURRING_RULE_NOT_FOUND`, {@link RecurringRuleVersionConflictError} or a create's
   * refusals. Never touches an entry.
   */
  update(
    input: RecurringRuleUpdateInput,
    actorId: number,
  ): Promise<RecurringRule>
  /** Throws `RECURRING_RULE_NOT_FOUND` or {@link RecurringRuleVersionConflictError}. */
  delete(
    input: RecurringRuleDeleteInput,
    actorId: number,
  ): Promise<RecurringRule>
  /**
   * Throws `RECURRING_RULE_NOT_FOUND` for a rule that is not deleted, the refusals of
   * {@link assertRuleReferences} (its account may be gone), or a `PlanError`.
   */
  restore(
    input: RecurringRuleRestoreInput,
    actorId: number,
  ): Promise<RecurringRule>
  /**
   * Throws `RECURRING_RULE_NOT_FOUND` or the refusals of {@link skipDate}. A date skipped already
   * answers the rule as it is, and records no change.
   */
  skip(input: RecurringRuleSkipInput, actorId: number): Promise<RecurringRule>
}
// #endregion Ports

// #region Export file
const { "accountAmount?": accountAmountField, ...entryTemplateFields } = entryFields

/**
 * One live rule in a household's export file: the entry it makes and when, its account and
 * category by their ids in the same file, and what the job keeps (`madeThrough`, so the import
 * never makes again the entries the file's transactions already hold, and `pausedReason`). Never
 * a person, a version or a deleted rule.
 */
export const recurringRuleExportEntrySchema = type({
  ...idField,
  ...entryTemplateFields,
  accountAmount: type(accountAmountField).or(`null`),
  memo: `string`,
  rrule: ruleFields.rrule,
  startDate: calendarDate,
  endDate: calendarDate.or(`null`),
  count: type(ruleFields[`count?`]).or(`null`),
  skippedDates: calendarDate.array().atMostLength(RECURRING_SKIPPED_MAX),
  madeThrough: calendarDate.or(`null`),
  pausedReason: type
    .enumerated(
      RecurringPauseReason.AUTHOR_CANNOT_WRITE,
      RecurringPauseReason.ACCOUNT_ARCHIVED,
      RecurringPauseReason.CATEGORY_ARCHIVED,
    )
    .or(`null`),
  createdAt: `string.date.iso.parse`,
  updatedAt: `string.date.iso.parse`,
  "+": `reject`,
})
export type RecurringRuleExportEntry = typeof recurringRuleExportEntrySchema.infer

/** What a rule a person sets is checked with, for a file's rule: the create's fields, memo set. */
const recurringRuleFileFieldsSchema = type({ ...ruleFields, memo: `string`, "+": `reject` })

/** What a refusal calls each field of a rule in a file. */
const RECURRING_RULE_EXPORT_LABELS = {
  id: `id`,
  accountId: `account`,
  categoryId: `category`,
  kind: `kind`,
  amount: `amount`,
  currency: `currency`,
  accountAmount: `account amount`,
  memo: `memo`,
  rrule: `repeat`,
  startDate: `start date`,
  endDate: `end date`,
  count: `count`,
  skippedDates: `skipped dates`,
  "skippedDates[]": `skipped date`,
  madeThrough: `made-through date`,
  pausedReason: `pause reason`,
  createdAt: `creation date`,
  updatedAt: `last change date`,
}

/**
 * Checks one rule of a file with the rules of a create ({@link parseRecurringRuleRequest}): the
 * memo's, an end date or a count but not both, an end on or after the start, and a repeat
 * Pursekin makes, stored as `formatRrule` writes it. Its skipped dates come back in order, each
 * once. Throws `RecurringRuleError` or `TransactionError`, both `INVALID_REQUEST`.
 */
export function parseRecurringRuleExportEntry(entry: unknown): RecurringRuleExportEntry {
  const rule = recurringRuleExportEntrySchema(entry)
  if (rule instanceof type.errors) {
    throw new RecurringRuleError(
      `INVALID_REQUEST`,
      plainEntryProblem(rule, `repeating entry`, RECURRING_RULE_EXPORT_LABELS),
      fieldErrors(rule),
    )
  }
  const { accountAmount, endDate, count } = rule
  const checked = parseRecurringRuleRequest(recurringRuleFileFieldsSchema, {
    accountId: rule.accountId,
    categoryId: rule.categoryId,
    kind: rule.kind,
    amount: rule.amount,
    currency: rule.currency,
    memo: rule.memo,
    rrule: rule.rrule,
    startDate: rule.startDate,
    ...(accountAmount !== null && { accountAmount }),
    ...(endDate !== null && { endDate }),
    ...(count !== null && { count }),
  })
  return {
    ...rule,
    memo: checked.memo,
    rrule: checked.rrule,
    skippedDates: [...new Set(rule.skippedDates)].sort(),
  }
}

/**
 * The rules of a file whose account or category the file lacks, by index. Nothing else about what
 * a rule names is checked: the app itself holds rules a create would refuse, such as an expense
 * whose category switched to income while it had no entries, or a stated account amount in an
 * account whose currency changed, so an import keeps them as the household had them.
 */
export function recurringRuleReferenceProblems(
  rules: readonly Pick<RecurringRuleExportEntry, `accountId` | `categoryId`>[],
  inFile: { account(fileId: string): boolean; category(fileId: string): boolean },
): { index: number; problem: string; issue: GroupImportIssue }[] {
  const problems: { index: number; problem: string; issue: GroupImportIssue }[] = []
  rules.forEach((rule, index) => {
    if (!inFile.account(rule.accountId)) {
      problems.push({
        index,
        problem: messageOfReference(`ACCOUNT_NOT_FOUND`),
        issue: { code: `notFound`, field: `accountId` },
      })
    } else if (!inFile.category(rule.categoryId)) {
      problems.push({
        index,
        problem: messageOfReference(`CATEGORY_NOT_FOUND`),
        issue: { code: `notFound`, field: `categoryId` },
      })
    }
  })
  return problems
}
// #endregion Export file

// #region Admin
/** How many households the operator's repeating entries page lists, most live rules first. */
export const ADMIN_RECURRING_HOUSEHOLD_LIMIT = 20

/** One household of {@link AdminRecurringOverview}: how much it repeats, never what. */
export interface AdminRecurringHousehold {
  groupId: string
  groupName: string
  /** Its live rules: not deleted. */
  rules: number
  /** Its live rules the job stopped making entries for. */
  paused: number
  /** Its live entries a rule made, whether that rule is live, deleted or purged. */
  made: number
  /** `YYYY-MM-DD` in UTC, the latest change to any of its rules, a delete included. */
  lastChangeDate: string
}

/**
 * What the operator's repeating entries page shows: counts and days only. Never an amount, a
 * currency, a memo, a schedule, an account or a category: they say what a household pays, how
 * often and for what.
 */
export interface AdminRecurringOverview {
  /** Households with at least one live rule. */
  households: number
  /** Live rules across every household. */
  rules: number
  /** Live rules that are paused, across every household. */
  paused: number
  /** Live entries a rule made, across every household. */
  made: number
  /**
   * At most {@link ADMIN_RECURRING_HOUSEHOLD_LIMIT} households that have a rule, live or deleted
   * and not yet purged: the most live rules first, then by id.
   */
  topHouseholds: AdminRecurringHousehold[]
}
// #endregion Admin
