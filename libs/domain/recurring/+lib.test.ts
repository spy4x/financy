import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { CategoryKind } from "@domain/categories"
import { GroupRole } from "@domain/groups"
import { TransactionKind } from "@domain/transactions"
import {
  assertCanReadRecurringRules,
  assertCanWriteRecurringRules,
  assertRuleReferences,
  countUsedUp,
  dueOccurrences,
  isOccurrence,
  parseRecurrence,
  parseRecurringRuleExportEntry,
  parseRecurringRuleRequest,
  pauseReasonOf,
  RECURRING_COUNT_MAX,
  RECURRING_INTERVAL_MAX,
  RECURRING_RRULE_MAX_LENGTH,
  RECURRING_SKIPPED_MAX,
  RecurringPauseReason,
  recurringRuleCreatePayloadSchema,
  recurringRuleReferenceProblems,
  recurringRuleUpdatePayloadSchema,
  skipDate,
  upcomingDates,
} from "./+lib.ts"

const groupId = `019a5b0e-1af5-7f04-8ae4-b1ee5d111002`
const id = `019a5b0e-1af5-7f04-8ae4-b1ee5d113001`
const accountId = `019a5b0e-1af5-7f04-8ae4-b1ee5d112001`
const categoryId = `019a5b0e-1af5-7f04-8ae4-b1ee5d114001`
/** Rent: 1200.00 USD on the 1st of every month from November. */
const rent = {
  groupId,
  id,
  accountId,
  categoryId,
  kind: TransactionKind.EXPENSE,
  amount: 120000,
  currency: `USD`,
  rrule: `FREQ=MONTHLY;BYMONTHDAY=1`,
  startDate: `2026-11-01`,
}

/** The code and the failed fields of the error `run` throws, or `undefined` when it does not. */
function refusalOf(run: () => unknown): { code?: string; fields?: unknown } | undefined {
  try {
    run()
  } catch (error) {
    const { code, fields } = error as { code?: string; fields?: unknown }
    return { code, fields }
  }
  return undefined
}

/** The field code a repeat is refused with, or `undefined` when it is accepted. */
function repeatRefusal(text: string, startDate = `2026-11-01`): string | undefined {
  const refusal = refusalOf(() => parseRecurrence(text, startDate))
  return (refusal?.fields as Record<string, { code: string }> | undefined)?.[
    startDate.endsWith(`-02-29`) ? `startDate` : `rrule`
  ]?.code
}

describe(`the repeat of a rule`, () => {
  it(`refuses a monthly day 29, 30 or 31 and accepts 1 to 28 and the last day`, () => {
    for (const day of [29, 30, 31, 0, -2]) {
      expect(repeatRefusal(`FREQ=MONTHLY;BYMONTHDAY=${day}`)).toBe(`invalid`)
    }
    expect(parseRecurrence(`FREQ=MONTHLY;BYMONTHDAY=-1`, `2026-11-01`))
      .toBe(`FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1`)
    expect(parseRecurrence(`freq=monthly;bymonthday=1,15,28`, `2026-11-01`))
      .toBe(`FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1,15,28`)
  })

  it(`refuses a monthly repeat without days or with weekdays, and keeps a day named twice once`, () => {
    expect(repeatRefusal(`FREQ=MONTHLY`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=MONTHLY;BYDAY=1MO`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=1`)).toBe(`invalid`)
    expect(parseRecurrence(`FREQ=MONTHLY;BYMONTHDAY=1,1`, `2026-11-01`))
      .toBe(`FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1`)
  })

  it(`refuses a weekly weekday with a number, a weekday twice and a weekly repeat without weekdays`, () => {
    expect(repeatRefusal(`FREQ=WEEKLY;BYDAY=1MO`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=WEEKLY;BYDAY=MO,MO`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=WEEKLY`)).toBe(`invalid`)
    expect(parseRecurrence(`FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH`, `2026-11-01`))
      .toBe(`FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH`)
  })

  it(`takes a daily and a yearly repeat with no days, and refuses days on them`, () => {
    expect(parseRecurrence(`FREQ=DAILY`, `2026-11-01`)).toBe(`FREQ=DAILY;INTERVAL=1`)
    expect(parseRecurrence(`FREQ=YEARLY`, `2026-11-01`)).toBe(`FREQ=YEARLY;INTERVAL=1`)
    expect(repeatRefusal(`FREQ=DAILY;BYMONTHDAY=3`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=YEARLY;BYMONTHDAY=3`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=YEARLY;BYDAY=MO`)).toBe(`invalid`)
  })

  it(`refuses a yearly repeat that starts on 29 February, which most years lack`, () => {
    expect(repeatRefusal(`FREQ=YEARLY`, `2028-02-29`)).toBe(`invalid`)
    expect(parseRecurrence(`FREQ=MONTHLY;BYMONTHDAY=-1`, `2028-02-29`)).toContain(`MONTHLY`)
  })

  it(`refuses COUNT and UNTIL in the text, as the end is the rule's own field`, () => {
    expect(repeatRefusal(`FREQ=DAILY;COUNT=3`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=DAILY;UNTIL=20261231`)).toBe(`invalid`)
  })

  it(`refuses an interval past ${RECURRING_INTERVAL_MAX}, BYMONTH, BYSETPOS, a week start and broken text`, () => {
    expect(parseRecurrence(`FREQ=DAILY;INTERVAL=${RECURRING_INTERVAL_MAX}`, `2026-11-01`))
      .toBe(`FREQ=DAILY;INTERVAL=${RECURRING_INTERVAL_MAX}`)
    expect(repeatRefusal(`FREQ=DAILY;INTERVAL=${RECURRING_INTERVAL_MAX + 1}`)).toBe(`max`)
    expect(repeatRefusal(`FREQ=YEARLY;BYMONTH=3`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=WEEKLY;BYDAY=MO;WKST=SU`)).toBe(`invalid`)
    expect(repeatRefusal(`FREQ=HOURLY`)).toBe(`invalid`)
    expect(repeatRefusal(``)).toBe(`invalid`)
    expect(repeatRefusal(`not a rule`)).toBe(`invalid`)
  })
})

describe(`a rule request`, () => {
  it(`stores the repeat as formatRrule writes it and trims the memo`, () => {
    expect(
      parseRecurringRuleRequest(recurringRuleCreatePayloadSchema, {
        ...rent,
        rrule: `RRULE:freq=monthly;bymonthday=1`,
        memo: `  Rent  `,
      }),
    ).toMatchObject({ rrule: `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1`, memo: `Rent` })
  })

  it(`refuses an end date and a count together`, () => {
    expect(
      refusalOf(() =>
        parseRecurringRuleRequest(recurringRuleCreatePayloadSchema, {
          ...rent,
          endDate: `2027-11-01`,
          count: 12,
        })
      ),
    ).toEqual({ code: `INVALID_REQUEST`, fields: { count: { code: `invalid` } } })
  })

  it(`refuses an end date before the start, and takes one on the start`, () => {
    expect(
      refusalOf(() =>
        parseRecurringRuleRequest(recurringRuleCreatePayloadSchema, {
          ...rent,
          endDate: `2026-10-31`,
        })
      ),
    ).toEqual({
      code: `INVALID_REQUEST`,
      fields: { endDate: { code: `after`, values: { rule: `2026-11-01` } } },
    })
    expect(
      parseRecurringRuleRequest(recurringRuleCreatePayloadSchema, {
        ...rent,
        endDate: `2026-11-01`,
      }),
    ).toMatchObject({ endDate: `2026-11-01` })
  })

  it(`refuses a count of 0 or past ${RECURRING_COUNT_MAX}, a repeat past ${RECURRING_RRULE_MAX_LENGTH} characters and every field the job sets`, () => {
    for (
      const payload of [
        { ...rent, count: 0 },
        { ...rent, count: RECURRING_COUNT_MAX + 1 },
        // The parser takes this text; only the length cap refuses it.
        {
          ...rent,
          rrule: `FREQ=MONTHLY;BYMONTHDAY=${`1,`.repeat(RECURRING_RRULE_MAX_LENGTH / 2)}1`,
        },
        { ...rent, startDate: `2026-02-30` },
        { ...rent, madeThrough: `2026-11-01` },
        { ...rent, pausedReason: 1 },
        { ...rent, skippedDates: [] },
        { ...rent, amount: -5 },
      ]
    ) {
      expect(
        refusalOf(() => parseRecurringRuleRequest(recurringRuleCreatePayloadSchema, payload))
          ?.code,
      ).toBe(`INVALID_REQUEST`)
    }
    expect(
      parseRecurringRuleRequest(recurringRuleCreatePayloadSchema, {
        ...rent,
        count: RECURRING_COUNT_MAX,
      }),
    ).toMatchObject({ count: RECURRING_COUNT_MAX })
  })

  it(`needs the memo and the version on an update`, () => {
    expect(
      refusalOf(() =>
        parseRecurringRuleRequest(recurringRuleUpdatePayloadSchema, { ...rent, version: 1 })
      )?.code,
    ).toBe(`INVALID_REQUEST`)
    expect(
      parseRecurringRuleRequest(recurringRuleUpdatePayloadSchema, {
        ...rent,
        memo: ``,
        version: 1,
      }),
    ).toMatchObject({ version: 1 })
  })
})

describe(`who may touch a household's rules`, () => {
  it(`lets every member read, an editor or above write, and tells a stranger nothing (R16)`, () => {
    expect(refusalOf(() => assertCanReadRecurringRules(GroupRole.VIEWER))).toBeUndefined()
    expect(refusalOf(() => assertCanWriteRecurringRules(GroupRole.VIEWER))?.code)
      .toBe(`ROLE_INSUFFICIENT`)
    expect(refusalOf(() => assertCanWriteRecurringRules(GroupRole.EDITOR))).toBeUndefined()
    expect(refusalOf(() => assertCanWriteRecurringRules(null))?.code).toBe(`GROUP_NOT_FOUND`)
  })
})

describe(`what a rule's entries point at`, () => {
  const fields = { kind: TransactionKind.EXPENSE, amount: 1000, currency: `USD` }
  const found = {
    account: { currency: `USD` },
    category: { kind: CategoryKind.EXPENSE },
  }

  it(`answers another household's account or category as not found (R17)`, () => {
    expect(
      refusalOf(() =>
        assertRuleReferences({ ...fields, accountAmount: null }, { ...found, account: null })
      )?.code,
    ).toBe(`ACCOUNT_NOT_FOUND`)
    expect(
      refusalOf(() =>
        assertRuleReferences({ ...fields, accountAmount: null }, { ...found, category: null })
      )?.code,
    ).toBe(`CATEGORY_NOT_FOUND`)
  })

  it(`refuses a stated account amount that differs in the account's own currency`, () => {
    expect(refusalOf(() => assertRuleReferences({ ...fields, accountAmount: 999 }, found)))
      .toEqual({ code: `INVALID_REQUEST`, fields: { accountAmount: { code: `mismatch` } } })
    expect(refusalOf(() => assertRuleReferences({ ...fields, accountAmount: 1000 }, found)))
      .toBeUndefined()
    expect(
      refusalOf(() =>
        assertRuleReferences({ ...fields, currency: `EUR`, accountAmount: 999 }, found)
      ),
    ).toBeUndefined()
  })
})

describe(`skipping a date`, () => {
  /** Every Monday from Tuesday 10 November 2026. */
  const mondays = {
    rrule: `FREQ=WEEKLY;INTERVAL=1;BYDAY=MO`,
    startDate: `2026-11-10`,
    endDate: null,
    count: null,
    skippedDates: [] as string[],
  }

  it(`adds an occurrence in order, and answers null for one skipped already`, () => {
    const once = skipDate({ ...mondays, skippedDates: [`2026-11-30`] }, `2026-11-16`)
    expect(once).toEqual([`2026-11-16`, `2026-11-30`])
    expect(skipDate({ ...mondays, skippedDates: once! }, `2026-11-16`)).toBeNull()
  })

  it(`refuses a date before the start, after the end, past the count or off the repeat`, () => {
    for (
      const [rule, date] of [
        [mondays, `2026-11-09`],
        [{ ...mondays, endDate: `2026-11-20` }, `2026-11-23`],
        [{ ...mondays, count: 2 }, `2026-11-30`],
        [mondays, `2026-11-17`],
      ] as const
    ) {
      expect(refusalOf(() => skipDate(rule, date)))
        .toEqual({ code: `INVALID_REQUEST`, fields: { date: { code: `invalid` } } })
    }
    expect(skipDate({ ...mondays, endDate: `2026-11-23` }, `2026-11-23`)).toEqual([`2026-11-23`])
    expect(skipDate({ ...mondays, count: 2 }, `2026-11-23`)).toEqual([`2026-11-23`])
  })

  it(`refuses a skip past ${RECURRING_SKIPPED_MAX} dates`, () => {
    const daily = { ...mondays, rrule: `FREQ=DAILY;INTERVAL=1`, startDate: `2020-01-01` }
    const full = Array.from(
      { length: RECURRING_SKIPPED_MAX },
      (_, day) => new Date(Date.UTC(2020, 0, 1 + day)).toISOString().slice(0, 10),
    )
    expect(refusalOf(() => skipDate({ ...daily, skippedDates: full }, `2026-01-01`))?.fields)
      .toEqual({ date: { code: `maxItems`, values: { rule: RECURRING_SKIPPED_MAX } } })
    expect(skipDate({ ...daily, skippedDates: full.slice(1) }, `2026-01-01`)).toHaveLength(
      RECURRING_SKIPPED_MAX,
    )
  })

  it(`counts the last day of a short month as a monthly occurrence on day -1`, () => {
    const lastDay = { ...mondays, rrule: `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1` }
    expect(isOccurrence(lastDay, `2027-02-28`)).toBe(true)
    expect(isOccurrence(lastDay, `2027-03-31`)).toBe(true)
    expect(isOccurrence(lastDay, `2027-02-27`)).toBe(false)
  })
})

describe(`the occurrences the job makes`, () => {
  /** Rent on the last day of each month from January 2027, made through nothing yet. */
  const lastDay = {
    rrule: `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1`,
    startDate: `2027-01-01`,
    endDate: null,
    count: null,
    skippedDates: [] as string[],
    madeThrough: null,
  }
  const daily = { ...lastDay, rrule: `FREQ=DAILY;INTERVAL=1` }

  it(`makes the last day of February in a common and a leap year, and 30 April`, () => {
    expect(dueOccurrences(lastDay, `2027-04-30`)?.dates)
      .toEqual([`2027-01-31`, `2027-02-28`, `2027-03-31`, `2027-04-30`])
    expect(dueOccurrences({ ...lastDay, startDate: `2028-02-01` }, `2028-02-29`)?.dates)
      .toEqual([`2028-02-29`])
  })

  it(`starts after the day it made through, and makes nothing until the next day is due`, () => {
    const made = { ...lastDay, madeThrough: `2027-02-28` }
    expect(dueOccurrences(made, `2027-03-31`)).toEqual({
      dates: [`2027-03-31`],
      through: `2027-03-31`,
    })
    expect(dueOccurrences(made, `2027-02-28`)).toBeNull()
    expect(dueOccurrences(lastDay, `2026-12-31`)).toBeNull()
  })

  it(`covers today with no date when no occurrence falls before it`, () => {
    expect(dueOccurrences(lastDay, `2027-01-30`)).toEqual({ dates: [], through: `2027-01-30` })
  })

  it(`starts at the start date when the rule moved its start past the day it made through`, () => {
    const moved = { ...daily, startDate: `2027-03-10`, madeThrough: `2027-01-05` }
    expect(dueOccurrences(moved, `2027-03-11`)?.dates).toEqual([`2027-03-10`, `2027-03-11`])
  })

  it(`leaves out skipped dates, and stops at the end date`, () => {
    const rule = { ...daily, skippedDates: [`2027-01-02`], endDate: `2027-01-04` }
    expect(dueOccurrences(rule, `2027-01-10`)).toEqual({
      dates: [`2027-01-01`, `2027-01-03`, `2027-01-04`],
      through: `2027-01-10`,
    })
  })

  it(`counts the count from the start date, not from the day it made through`, () => {
    const rule = { ...daily, count: 3, madeThrough: `2027-01-02` }
    expect(dueOccurrences(rule, `2027-01-10`)?.dates).toEqual([`2027-01-03`])
  })

  it(`makes at most the cap in one run, then goes on from where it stopped`, () => {
    const first = dueOccurrences(daily, `2027-12-31`, 100)!
    expect(first.dates).toHaveLength(100)
    expect(first.dates[0]).toBe(`2027-01-01`)
    expect(first.through).toBe(`2027-04-10`)
    const next = dueOccurrences({ ...daily, madeThrough: first.through }, `2027-12-31`, 100)!
    expect(next.dates[0]).toBe(`2027-04-11`)
  })

  it(`steps a 1000-count daily rule that started decades ago in bounded runs`, () => {
    const old = { ...daily, startDate: `1990-01-01`, count: 1000 }
    const started = performance.now()
    const first = dueOccurrences(old, `2026-11-15`)!
    expect(first.dates).toHaveLength(100)
    expect(first.through).toBe(`1990-04-10`)
    const last = dueOccurrences({ ...old, madeThrough: `1992-09-25` }, `2026-11-15`)!
    expect(last).toEqual({ dates: [`1992-09-26`], through: `2026-11-15` })
    expect(performance.now() - started).toBeLessThan(5_000)
  })

  it(`finds a count used up only once its last occurrence, skipped or not, is covered`, () => {
    const three = { ...daily, count: 3 }
    expect(countUsedUp(three, `2027-01-02`)).toBe(false)
    expect(countUsedUp(three, `2027-01-03`)).toBe(true)
    const lastSkipped = { ...three, skippedDates: [`2027-01-03`] }
    expect(countUsedUp(lastSkipped, `2027-01-02`)).toBe(false)
    expect(countUsedUp(daily, `2099-01-01`)).toBe(false)
    expect(countUsedUp({ ...three, rrule: `FREQ=NOPE` }, `2027-01-03`)).toBe(false)
  })

  it(`throws on a repeat it cannot parse`, () => {
    expect(refusalOf(() => dueOccurrences({ ...daily, rrule: `FREQ=NOPE` }, `2027-01-02`))?.code)
      .toBe(`INVALID_REQUEST`)
  })
})

describe(`why the job pauses a rule`, () => {
  const live = { archived: false }
  const archived = { archived: true }

  it(`writes for an editor or above with a live account and category`, () => {
    for (const role of [GroupRole.EDITOR, GroupRole.ADMIN, GroupRole.OWNER]) {
      expect(pauseReasonOf(role, live, live)).toBeNull()
    }
  })

  it(`pauses for an author who is gone or a viewer, before any other cause`, () => {
    expect(pauseReasonOf(null, archived, archived)).toBe(RecurringPauseReason.AUTHOR_CANNOT_WRITE)
    expect(pauseReasonOf(GroupRole.VIEWER, live, live))
      .toBe(RecurringPauseReason.AUTHOR_CANNOT_WRITE)
  })

  it(`pauses for an archived or deleted account, then for an archived category`, () => {
    expect(pauseReasonOf(GroupRole.EDITOR, archived, archived))
      .toBe(RecurringPauseReason.ACCOUNT_ARCHIVED)
    expect(pauseReasonOf(GroupRole.EDITOR, null, live)).toBe(RecurringPauseReason.ACCOUNT_ARCHIVED)
    expect(pauseReasonOf(GroupRole.EDITOR, live, archived))
      .toBe(RecurringPauseReason.CATEGORY_ARCHIVED)
  })
})

describe(`the dates a rule will still make`, () => {
  /** On the 16th of every month from 16 October 2026, not yet made. */
  const monthly = {
    rrule: `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=16`,
    startDate: `2026-10-16`,
    endDate: null,
    count: null,
    skippedDates: [] as string[],
    madeThrough: null,
  }

  it(`starts on the day asked, includes it, and stops at the most asked for`, () => {
    expect(upcomingDates(monthly, `2026-11-16`, 3))
      .toEqual([`2026-11-16`, `2026-12-16`, `2027-01-16`])
  })

  it(`starts after the day the rule is made through`, () => {
    expect(upcomingDates({ ...monthly, madeThrough: `2026-11-16` }, `2026-11-16`, 1))
      .toEqual([`2026-12-16`])
    expect(upcomingDates({ ...monthly, madeThrough: `2026-11-15` }, `2026-11-16`, 1))
      .toEqual([`2026-11-16`])
  })

  it(`leaves out a skipped date and goes on to the next`, () => {
    expect(upcomingDates({ ...monthly, skippedDates: [`2026-11-16`] }, `2026-11-01`, 2))
      .toEqual([`2026-12-16`, `2027-01-16`])
  })

  it(`ends at the rule's end date and after its count, counted from the start`, () => {
    expect(upcomingDates({ ...monthly, endDate: `2026-12-16` }, `2026-11-01`, 5))
      .toEqual([`2026-11-16`, `2026-12-16`])
    expect(upcomingDates({ ...monthly, count: 3 }, `2026-11-01`, 5))
      .toEqual([`2026-11-16`, `2026-12-16`])
  })

  it(`ends at the last day asked for, included`, () => {
    expect(upcomingDates(monthly, `2026-11-01`, 10, `2026-12-16`))
      .toEqual([`2026-11-16`, `2026-12-16`])
    expect(upcomingDates(monthly, `2026-11-01`, 10, `2026-12-15`)).toEqual([`2026-11-16`])
  })

  it(`does not start before the start date, and has none for a repeat it cannot read`, () => {
    expect(upcomingDates(monthly, `2026-01-01`, 1)).toEqual([`2026-10-16`])
    expect(upcomingDates({ ...monthly, rrule: `FREQ=NOPE` }, `2026-11-01`, 3)).toEqual([])
  })
})

describe(`a rule in a household's export file`, () => {
  /** Rent as an export file holds it: made through November, paused, with one skipped date. */
  const fileRent = {
    id,
    accountId,
    categoryId,
    kind: TransactionKind.EXPENSE,
    amount: 120000,
    currency: `USD`,
    accountAmount: null,
    memo: `Rent`,
    rrule: `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1`,
    startDate: `2026-11-01`,
    endDate: null,
    count: null,
    skippedDates: [`2027-01-01`],
    madeThrough: `2026-11-30`,
    pausedReason: RecurringPauseReason.ACCOUNT_ARCHIVED,
    createdAt: `2026-10-30T09:00:00.000Z`,
    updatedAt: `2026-11-02T09:00:00.000Z`,
  }
  const fieldOf = (entry: unknown) =>
    Object.keys(
      (refusalOf(() => parseRecurringRuleExportEntry(entry))?.fields ?? {}) as object,
    )[0]

  it(`keeps what the job set, and reads the dates of creation and change`, () => {
    const rule = parseRecurringRuleExportEntry(fileRent)
    expect(rule).toMatchObject({ madeThrough: `2026-11-30`, pausedReason: 2 })
    expect(rule.createdAt).toEqual(new Date(fileRent.createdAt))
    expect(parseRecurringRuleExportEntry({ ...fileRent, madeThrough: null, pausedReason: null }))
      .toMatchObject({ madeThrough: null, pausedReason: null })
  })

  it(`stores the repeat as a create does, and the skipped dates in order, each once`, () => {
    const rule = parseRecurringRuleExportEntry({
      ...fileRent,
      rrule: `FREQ=MONTHLY;BYMONTHDAY=1`,
      memo: `  Rent  `,
      skippedDates: [`2027-02-01`, `2027-01-01`, `2027-02-01`],
    })
    expect(rule).toMatchObject({
      rrule: `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1`,
      memo: `Rent`,
      skippedDates: [`2027-01-01`, `2027-02-01`],
    })
  })

  it(`refuses what a create refuses: a repeat, an end with a count, an end before the start`, () => {
    expect(fieldOf({ ...fileRent, rrule: `FREQ=MONTHLY;BYMONTHDAY=31` })).toBe(`rrule`)
    expect(fieldOf({ ...fileRent, rrule: `` })).toBe(`rrule`)
    expect(fieldOf({ ...fileRent, endDate: `2027-01-01`, count: 3 })).toBe(`count`)
    expect(fieldOf({ ...fileRent, endDate: `2026-10-31` })).toBe(`endDate`)
    expect(fieldOf({ ...fileRent, memo: `a`.repeat(501) })).toBe(`memo`)
    expect(fieldOf({ ...fileRent, memo: `bell\u0007` })).toBe(`memo`)
  })

  it(`refuses each field the database would: amounts, currency, count, dates and reasons`, () => {
    expect(fieldOf({ ...fileRent, amount: 0 })).toBe(`amount`)
    expect(fieldOf({ ...fileRent, amount: 1.5 })).toBe(`amount`)
    expect(fieldOf({ ...fileRent, accountAmount: 0 })).toBe(`accountAmount`)
    expect(fieldOf({ ...fileRent, kind: 3 })).toBe(`kind`)
    expect(fieldOf({ ...fileRent, currency: `usd` })).toBe(`currency`)
    expect(fieldOf({ ...fileRent, count: 0 })).toBe(`count`)
    expect(fieldOf({ ...fileRent, count: RECURRING_COUNT_MAX + 1 })).toBe(`count`)
    expect(fieldOf({ ...fileRent, rrule: `F`.repeat(RECURRING_RRULE_MAX_LENGTH + 1) }))
      .toBe(`rrule`)
    expect(fieldOf({ ...fileRent, startDate: `2026-02-30` })).toBe(`startDate`)
    expect(fieldOf({ ...fileRent, madeThrough: `soon` })).toBe(`madeThrough`)
    expect(fieldOf({ ...fileRent, skippedDates: [`2027-13-01`] })).toBe(`skippedDates[0]`)
    expect(fieldOf({ ...fileRent, pausedReason: 0 })).toBe(`pausedReason`)
    expect(fieldOf({ ...fileRent, version: 1 })).toBe(`version`)
  })

  it(`refuses more skipped dates than a rule holds`, () => {
    const many = Array.from(
      { length: RECURRING_SKIPPED_MAX + 1 },
      (_, day) => new Date(Date.UTC(2027, 0, 1 + day)).toISOString().slice(0, 10),
    )
    expect(fieldOf({ ...fileRent, skippedDates: many })).toBe(`skippedDates`)
    expect(parseRecurringRuleExportEntry({ ...fileRent, skippedDates: many.slice(1) }).skippedDates)
      .toHaveLength(RECURRING_SKIPPED_MAX)
  })

  it(`names the rules whose account or category the file lacks`, () => {
    const other = `019a5b0e-1af5-7f04-8ae4-b1ee5d119999`
    const inFile = {
      account: (fileId: string) => fileId === accountId,
      category: (fileId: string) => fileId === categoryId,
    }
    const problems = recurringRuleReferenceProblems([
      fileRent,
      { ...fileRent, accountId: other },
      { ...fileRent, categoryId: other },
      { ...fileRent, accountId: other, categoryId: other },
    ], inFile)
    expect(problems.map(({ index, issue }) => [index, issue])).toEqual([
      [1, { code: `notFound`, field: `accountId` }],
      [2, { code: `notFound`, field: `categoryId` }],
      [3, { code: `notFound`, field: `accountId` }],
    ])
  })
})
