import { type Type, type } from "arktype"
import type { Command, Query } from "@spy4x/platform/cqrs"
import type { Actor } from "@domain/identity"
import {
  canMutateNotes,
  canRead,
  type GroupImportIssue,
  type GroupRole,
  plainEntryProblem,
  type WidgetDefinition,
} from "@domain/groups"
import {
  accountCurrencyCode,
  COIN_PRICE_SOURCE,
  type CoinPrice,
  convertAmount,
  ECB_BASE,
  isCoin,
} from "@domain/money"
import { crossRate, type ExchangeRate, type Money, sumMoney } from "@spy4x/platform/universal/money"
import { type AliasRules, assertAliasCount, parseAliases } from "@domain/aliases"
import { hasUnsafeTextCharacters } from "@spy4x/platform/universal/text"
import { UUID_PATTERN } from "@spy4x/platform/universal/uuid"
import { type FieldErrors, fieldErrors } from "@spy4x/validation"

/**
 * Accounts: Pursekin's first finance aggregate, copied from Seed's notes and tags shape. An account
 * belongs to one household (a group), holds money in one currency, and has a starting balance; its
 * balance is derived by the server, never stored. Every member reads a household's accounts and an
 * editor or above writes them. `docs/aggregates.md` walks through the files.
 */

/** The longest account name, in characters, after trimming. */
export const ACCOUNT_NAME_MAX_LENGTH = 60

/**
 * The most aliases one account carries. Each is at most {@link ACCOUNT_NAME_MAX_LENGTH}
 * characters, like the name; the database checks the count too.
 */
export const ACCOUNT_ALIAS_MAX = 20

/**
 * The most accounts one household holds, archived ones included (deleted ones are not counted). The
 * list is read as one page with no cursor, so the cap bounds that read for every member. It is the
 * same on every plan: it bounds a read, it is not something a plan sells.
 */
export const ACCOUNT_MAX_PER_GROUP = 100

/** How long a deleted account waits to be restored before the worker removes it for good. */
export const ACCOUNT_RESTORE_DAYS = 30

/**
 * The largest starting balance either way, in the currency's smallest unit. The column is `BIGINT`
 * with a `CHECK` on the same bound, so an amount always crosses JSON as an exact number.
 */
export const ACCOUNT_AMOUNT_MAX = Number.MAX_SAFE_INTEGER

/**
 * What kind of place an account is. Only a label for the icon and the list's grouping: it changes
 * no maths, except that a crypto account holds a listed coin (`COINS` in `@domain/money`) and only
 * a crypto account may. A liability's balance is simply negative when money is owed. The numbers
 * are stored, so they never change.
 */
export enum AccountKind {
  CASH = 1,
  BANK = 2,
  CARD = 3,
  SAVINGS = 4,
  ASSET = 5,
  LIABILITY = 6,
  CRYPTO = 7,
}

/** Every kind, in the order the list groups them. */
export const ACCOUNT_KINDS: readonly AccountKind[] = [
  AccountKind.CASH,
  AccountKind.BANK,
  AccountKind.CARD,
  AccountKind.SAVINGS,
  AccountKind.ASSET,
  AccountKind.LIABILITY,
  AccountKind.CRYPTO,
]

/** The outbox event kinds an account change is recorded under, on the group's change log. */
export const ACCOUNT_EVENTS = {
  created: "account.created",
  updated: "account.updated",
  archived: "account.archived",
  unarchived: "account.unarchived",
  defaultSet: "account.default_set",
  defaultCleared: "account.default_cleared",
  deleted: "account.deleted",
  restored: "account.restored",
  valueSet: "account.value_set",
} as const

/**
 * Whether a kind of account has a value a person sets by hand ("Update value"): an asset and a
 * liability. A bank's or a card's balance comes from its entries and a coin's from its price, so
 * revaluing them would hide missing entries.
 */
export function isValuedKind(kind: AccountKind): boolean {
  return kind === AccountKind.ASSET || kind === AccountKind.LIABILITY
}

/**
 * The starting balance that makes today's `balance` equal `value`: the starting balance moved by
 * their difference. Counted in `BigInt`, so the sum is exact; `null` when the result is past
 * {@link ACCOUNT_AMOUNT_MAX} either way.
 */
export function startingBalanceFor(
  { startingBalance, balance }: { startingBalance: number; balance: number },
  value: number,
): number | null {
  const next = BigInt(startingBalance) + BigInt(value) - BigInt(balance)
  const max = BigInt(ACCOUNT_AMOUNT_MAX)
  return next > max || next < -max ? null : Number(next)
}

/**
 * The starting balance `account.setValue` writes, after its refusals: `ACCOUNT_ARCHIVED` for an
 * archived account, `ACCOUNT_NOT_VALUED` for a kind {@link isValuedKind} refuses, and
 * `INVALID_REQUEST` on `value` when the result is past {@link ACCOUNT_AMOUNT_MAX}. Both
 * repositories call it on the account they locked.
 */
export function revaluedStartingBalance(
  account: { kind: AccountKind; archivedAt: unknown; startingBalance: number; balance: number },
  value: number,
): number {
  if (account.archivedAt !== null) {
    throw new AccountError("ACCOUNT_ARCHIVED", "An archived account's value cannot change")
  }
  if (!isValuedKind(account.kind)) {
    throw new AccountError("ACCOUNT_NOT_VALUED", "Only an asset or a liability has a value to set")
  }
  const next = startingBalanceFor(account, value)
  if (next === null) {
    throw new AccountError("INVALID_REQUEST", "The value is too large for this account", {
      value: { code: "tooLarge", values: { rule: ACCOUNT_AMOUNT_MAX } },
    })
  }
  return next
}

export type AccountErrorCode =
  | "ACCOUNT_ARCHIVED"
  | "ACCOUNT_HAS_TRANSACTIONS"
  | "ACCOUNT_HAS_RECURRING_RULES"
  | "ACCOUNT_LIMIT_REACHED"
  | "ACCOUNT_NOT_FOUND"
  | "ACCOUNT_NOT_VALUED"
  | "CURRENCY_KIND_MISMATCH"
  | "CURRENCY_LOCKED"
  | "GROUP_NOT_FOUND"
  | "ID_ALREADY_EXISTS"
  | "INVALID_REQUEST"
  | "ROLE_INSUFFICIENT"
  | "VERSION_CONFLICT"

export class AccountError extends Error {
  constructor(
    public readonly code: AccountErrorCode,
    message: string,
    /** Each failed field's code and rule, when a schema refused the request. */
    public readonly fields?: FieldErrors,
  ) {
    super(message)
    this.name = "AccountError"
  }
}

/**
 * A write named a version the account has moved past. It carries the version the account is at
 * now, so the client can reread it instead of overwriting a change it never saw.
 */
export class AccountVersionConflictError extends AccountError {
  constructor(public readonly currentVersion: number) {
    super("VERSION_CONFLICT", "The account was changed by someone else")
    this.name = "AccountVersionConflictError"
  }
}

/**
 * Throws `ACCOUNT_LIMIT_REACHED` when a household that just gained an account holds more than
 * {@link ACCOUNT_MAX_PER_GROUP}. `count` is counted after the write, in the write's transaction.
 */
export function assertAccountRoom(count: number): void {
  if (count > ACCOUNT_MAX_PER_GROUP) {
    throw new AccountError(
      "ACCOUNT_LIMIT_REACHED",
      `A household can hold at most ${ACCOUNT_MAX_PER_GROUP} accounts`,
    )
  }
}

/**
 * Throws `CURRENCY_KIND_MISMATCH` unless a crypto account holds a listed coin and every other kind
 * holds an ISO 4217 currency. The create and update handlers and the import check it; Postgres
 * checks it again (`accounts_currency_check`).
 */
export function assertKindFitsCurrency(kind: AccountKind, currency: string): void {
  if ((kind === AccountKind.CRYPTO) === isCoin(currency)) return
  throw new AccountError(
    "CURRENCY_KIND_MISMATCH",
    kind === AccountKind.CRYPTO
      ? `A crypto account must hold a listed coin, not ${currency}`
      : `Only a crypto account can hold ${currency}`,
  )
}

/** One account as the API returns it. */
export interface Account {
  id: string
  groupId: string
  name: string
  kind: AccountKind
  /** An ISO 4217 code, or a listed coin's code for a crypto account; never an id. */
  currency: string
  /** In the currency's smallest unit: 1234 is 12.34 USD, 500 is 500 JPY, 1234 is 1.234 BHD. */
  startingBalance: number
  /**
   * The person's other words for it ("card", "наличка"), which search matches as well as the
   * name: trimmed, each once compared folded, at most {@link ACCOUNT_ALIAS_MAX}. Empty for none.
   */
  aliases: string[]
  /** `null` while the account is in use; set once it is archived. */
  archivedAt: Date | null
  /** The household's account for quick entry; at most one live account has it. */
  isDefault: boolean
  /**
   * The day, `YYYY-MM-DD` in the household's time zone, an asset's or a liability's value was last
   * set: on create, and by `account.setValue`. `null` on other kinds, and on an account whose value
   * was never set since the column was added.
   */
  valueSetOn: string | null
  /** Starts at 1 and grows by one with every change; a change or delete must name it. */
  version: number
  /** The group's change sequence this account was last written at, as a decimal string (BIGINT). */
  changeSequence: string
  createdByUserId: number | null
  updatedByUserId: number | null
  createdAt: Date
  updatedAt: Date
  /** `null` while live; set while the account waits in the trash. */
  deletedAt: Date | null
}

/**
 * An account in its household's list, with its balance, computed by the server in SQL: the starting
 * balance plus the account's live entries, in the account's currency.
 */
export interface ListedAccount extends Account {
  balance: number
}

// #region Request schemas
const amountField = `${-ACCOUNT_AMOUNT_MAX} <= number.integer <= ${ACCOUNT_AMOUNT_MAX}` as const
const kindField = `1 <= number.integer <= ${ACCOUNT_KINDS.length}` as const
const versionField = { version: "number.integer >= 1" } as const
const accountFields = {
  name: "string",
  kind: kindField,
  currency: accountCurrencyCode,
  startingBalance: amountField,
  // Optional, so a device's command queued before aliases existed still goes through: a create
  // without them makes none, an update without them keeps the stored ones.
  "aliases?": "string[]",
} as const
const groupIdField = { groupId: UUID_PATTERN } as const
const accountIdField = { id: UUID_PATTERN } as const

/** The `account.create` payload: a client-made id, so a retry cannot create a second account. */
export const accountCreatePayloadSchema = type({
  ...groupIdField,
  ...accountIdField,
  ...accountFields,
  "+": "reject",
})
/** The `account.update` payload: the new fields, and the version edited. */
export const accountUpdatePayloadSchema = type({
  ...groupIdField,
  ...accountIdField,
  ...accountFields,
  ...versionField,
  "+": "reject",
})
/** The `account.archive` payload: `archived: false` brings an archived account back into use. */
export const accountArchivePayloadSchema = type({
  ...groupIdField,
  ...accountIdField,
  ...versionField,
  archived: "boolean",
  "+": "reject",
})
/** The `account.setDefault` payload: `isDefault: false` leaves the household with no default. */
export const accountSetDefaultPayloadSchema = type({
  ...groupIdField,
  ...accountIdField,
  ...versionField,
  isDefault: "boolean",
  "+": "reject",
})
/**
 * The `account.setValue` payload: what an asset or a liability is worth now, in its currency's
 * smallest unit, and the version the person saw.
 */
export const accountSetValuePayloadSchema = type({
  ...groupIdField,
  ...accountIdField,
  ...versionField,
  value: amountField,
  "+": "reject",
})
/** The `account.delete` payload: the version the person saw when deleting. */
export const accountDeletePayloadSchema = type({
  ...groupIdField,
  ...accountIdField,
  ...versionField,
  "+": "reject",
})
/**
 * The `account.restore` payload. A deleted account's version is not needed: nothing but a restore
 * changes it, and a second restore finds no deleted account.
 */
export const accountRestorePayloadSchema = type({
  ...groupIdField,
  ...accountIdField,
  "+": "reject",
})
/** The `account.get` payload. */
export const accountGetPayloadSchema = type({ ...groupIdField, ...accountIdField, "+": "reject" })
/** The `account.list` payload: one page, no cursor; `deleted` lists the trash instead. */
export const accountListPayloadSchema = type({
  ...groupIdField,
  "deleted?": "boolean",
  "+": "reject",
})

/**
 * Validates `value` against `schema`, then trims the name and checks its length in characters, so
 * an emoji counts as one. A name with a control or an invisible character is refused, as a tag's.
 * Aliases are counted before anything else looks at them, then cleaned
 * ({@link parseAccountAliases}). Throws `AccountError("INVALID_REQUEST")`.
 */
export function parseAccountRequest<S extends Type<object>>(schema: S, value: unknown): S["infer"] {
  assertAliasCount(value, ACCOUNT_ALIAS_RULES)
  const result = schema(value)
  if (result instanceof type.errors) {
    throw new AccountError("INVALID_REQUEST", result.summary, fieldErrors(result))
  }
  const parsed = result as S["infer"] & { name?: string; aliases?: string[] }
  const cleaned = parsed.aliases === undefined
    ? parsed
    : { ...parsed, aliases: parseAccountAliases(parsed.aliases) }
  if (cleaned.name === undefined) return cleaned
  const name = cleaned.name.trim()
  const length = Array.from(name).length
  if (length < 1 || length > ACCOUNT_NAME_MAX_LENGTH) {
    throw new AccountError(
      "INVALID_REQUEST",
      `Account name must contain 1 to ${ACCOUNT_NAME_MAX_LENGTH} characters`,
      {
        name: length < 1
          ? { code: "required" }
          : { code: "maxLength", values: { rule: ACCOUNT_NAME_MAX_LENGTH } },
      },
    )
  }
  if (hasUnsafeTextCharacters(name)) {
    throw new AccountError(
      "INVALID_REQUEST",
      "Account name must not contain control or invisible characters",
      { name: { code: "unsafeCharacters" } },
    )
  }
  return { ...cleaned, name }
}

/** The alias rules of an account: its count, its name's length, and its own refusal. */
const ACCOUNT_ALIAS_RULES: AliasRules = {
  noun: "account",
  max: ACCOUNT_ALIAS_MAX,
  maxLength: ACCOUNT_NAME_MAX_LENGTH,
  refuse: (message, fields) => new AccountError("INVALID_REQUEST", message, fields),
}

/**
 * Cleans an account's aliases the way its name is cleaned ({@link parseAliases}): each trimmed,
 * blanks dropped, each kept once compared folded. Throws `AccountError("INVALID_REQUEST")` naming
 * the `aliases` field for an alias longer than {@link ACCOUNT_NAME_MAX_LENGTH} characters or one
 * with a control or an invisible character. The caller counts them first.
 */
export function parseAccountAliases(aliases: readonly string[]): string[] {
  return parseAliases(aliases, ACCOUNT_ALIAS_RULES)
}
// #endregion Request schemas

// #region Authorization
/**
 * Throws unless `role` may read the household's accounts. `null` means the actor is not a member,
 * which answers "group not found" so a stranger cannot tell a household exists.
 */
export function assertCanReadAccounts(role: GroupRole | null): void {
  if (role === null || !canRead(role)) throw new AccountError("GROUP_NOT_FOUND", "Group not found")
}

/** Throws unless `role` may create, change, archive, set the default of or delete accounts. */
export function assertCanWriteAccounts(role: GroupRole | null): void {
  assertCanReadAccounts(role)
  if (!canMutateNotes(role!)) {
    throw new AccountError("ROLE_INSUFFICIENT", "Only an editor can change accounts")
  }
}
// #endregion Authorization

// #region Commands and queries
/** What every command carries besides its own fields. */
interface AccountCommandBase {
  actor: Actor
  groupId: string
  id: string
  /** The request this came from, kept on the audit event. */
  requestId?: string
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

/** The fields a person types into the editor. */
export interface AccountFields {
  name: string
  kind: AccountKind
  currency: string
  startingBalance: number
  aliases: string[]
}

/**
 * The fields a command carries. Aliases are optional: a create without them makes none, and an
 * update without them keeps the stored ones, so a command an older device queued offline never
 * wipes them.
 */
export interface AccountCommandFields extends Omit<AccountFields, "aliases"> {
  aliases?: string[]
}

export interface AccountCreatePayload extends AccountCommandBase, AccountCommandFields {}

export interface AccountWriteResult {
  account: Account
  /** `false` when the same account was already created by an earlier try of the same request. */
  created: boolean
}

export class AccountCreateCommand implements Command<AccountCreatePayload, AccountWriteResult> {
  __resultType?: AccountWriteResult
  /** The household's plan cap on accounts (`maxAccounts`), set by the entitlement gate. */
  allowance?: number | null
  constructor(public data: AccountCreatePayload) {}
}

export interface AccountUpdatePayload extends AccountCommandBase, AccountCommandFields {
  /** The version the person edited; an account at any other version is not changed. */
  version: number
}

export class AccountUpdateCommand implements Command<AccountUpdatePayload, { account: Account }> {
  __resultType?: { account: Account }
  constructor(public data: AccountUpdatePayload) {}
}

export interface AccountArchivePayload extends AccountCommandBase {
  version: number
  archived: boolean
}

/** Archives an account, or brings it back. Archiving the default account clears the flag. */
export class AccountArchiveCommand implements Command<AccountArchivePayload, { account: Account }> {
  __resultType?: { account: Account }
  constructor(public data: AccountArchivePayload) {}
}

export interface AccountSetDefaultPayload extends AccountCommandBase {
  version: number
  isDefault: boolean
}

/**
 * Makes an account the household's default, taking the flag off the one that had it, or clears it.
 * An archived account cannot be the default.
 */
export class AccountSetDefaultCommand
  implements Command<AccountSetDefaultPayload, { account: Account }> {
  __resultType?: { account: Account }
  constructor(public data: AccountSetDefaultPayload) {}
}

export interface AccountSetValuePayload extends AccountCommandBase {
  version: number
  value: number
}

/**
 * Sets what an asset or a liability is worth today: its starting balance moves so that today's
 * balance is `value`, and its value date becomes today. No entry is written, so no income, expense,
 * budget or category sees it. Answers the account with its new balance.
 */
export class AccountSetValueCommand
  implements Command<AccountSetValuePayload, { account: ListedAccount }> {
  __resultType?: { account: ListedAccount }
  constructor(public data: AccountSetValuePayload) {}
}

export interface AccountDeletePayload extends AccountCommandBase {
  version: number
}

/** Moves an account to the trash for {@link ACCOUNT_RESTORE_DAYS} days; a default loses its flag. */
export class AccountDeleteCommand implements Command<AccountDeletePayload, { account: Account }> {
  __resultType?: { account: Account }
  constructor(public data: AccountDeletePayload) {}
}

export type AccountRestorePayload = AccountCommandBase

/** Brings a deleted account back; it counts against the household's cap again. */
export class AccountRestoreCommand implements Command<AccountRestorePayload, { account: Account }> {
  __resultType?: { account: Account }
  /** The household's plan cap on accounts (`maxAccounts`), set by the entitlement gate. */
  allowance?: number | null
  constructor(public data: AccountRestorePayload) {}
}

export interface AccountListPayload {
  actor: Actor
  groupId: string
  /** `true` lists the household's deleted accounts instead of its live ones. */
  deleted?: boolean
}

export class AccountListQuery implements Query<AccountListPayload, { accounts: ListedAccount[] }> {
  __resultType?: { accounts: ListedAccount[] }
  constructor(public data: AccountListPayload) {}
}

export interface AccountGetPayload {
  actor: Actor
  groupId: string
  id: string
}

export class AccountGetQuery implements Query<AccountGetPayload, { account: ListedAccount }> {
  __resultType?: { account: ListedAccount }
  constructor(public data: AccountGetPayload) {}
}
// #endregion Commands and queries

// #region Household total
/** The `account.total` payload: the household whose total is asked for. */
export const accountTotalPayloadSchema = type({ ...groupIdField, "+": "reject" })

/** A currency the total left out for lack of a rate, with how many accounts hold it. */
export interface LeftOutCurrency {
  currency: string
  accounts: number
}

/**
 * The household's total: every live account, archived ones included, converted to the base
 * currency and summed. `amount` is in the base currency's smallest unit. It is `null` when no
 * account could be converted, and when the sum is past `Number.MAX_SAFE_INTEGER` (`tooLarge`):
 * a number that large could no longer be exact, so none is shown rather than a rounded one.
 */
export interface HouseholdTotal {
  amount: number | null
  currency: string
  /** The oldest rate date the total used, `YYYY-MM-DD`; `null` when no account needed a rate. */
  rateDate: string | null
  /**
   * The oldest coin price date the total used, `YYYY-MM-DD`; `null` when no coin was valued. A
   * coin is valued at today's stored price, never a past one, so the total says which day.
   */
  coinPriceDate: string | null
  /** The currencies and coins with no rate or price, by code, each with its account count. */
  leftOut: LeftOutCurrency[]
  tooLarge: boolean
  /**
   * What the household owns: the converted balances above zero, summed. `debts` is what it owes,
   * the converted balances below zero as a positive sum, so `assets - debts === amount`. Split by
   * each balance's sign, never by kind: an overdrawn bank account is a debt, an overpaid loan an
   * asset. Both are `null` when `amount` is, and when either sum is past the safe range.
   */
  assets: number | null
  debts: number | null
}

export interface AccountTotalPayload {
  actor: Actor
  groupId: string
}

export class AccountTotalQuery implements Query<AccountTotalPayload, { total: HouseholdTotal }> {
  __resultType?: { total: HouseholdTotal }
  constructor(public data: AccountTotalPayload) {}
}

/** The rate that values one account in the base currency, and the dates the total names. */
interface AccountRate {
  rate: ExchangeRate
  /** The fiat rate's date, the euro leg's for a coin; `null` for a coin in a euro household. */
  rateDate: string | null
  coinPriceDate: string | null
}

/**
 * The rate of `code` to `currency`, or `null` when there is none. A coin's is its stored euro
 * price, crossed with the euro's rate to `currency` (`rates` under `EUR`) when the base is not the
 * euro; either one missing is no rate.
 */
function accountRate(
  code: string,
  currency: string,
  rates: ReadonlyMap<string, ExchangeRate | null>,
  coinPrices: ReadonlyMap<string, CoinPrice | null>,
): AccountRate | null {
  if (!isCoin(code)) {
    const rate = rates.get(code) ?? null
    return rate && { rate, rateDate: rate.date, coinPriceDate: null }
  }
  const price = coinPrices.get(code)
  if (!price) return null
  const inEuro: ExchangeRate = {
    base: code,
    quote: ECB_BASE,
    rate: price.price,
    date: price.date,
    source: COIN_PRICE_SOURCE,
  }
  if (currency === ECB_BASE) return { rate: inEuro, rateDate: null, coinPriceDate: price.date }
  const euroLeg = rates.get(ECB_BASE)
  const crossed = euroLeg ? crossRate(inEuro, euroLeg) : null
  return crossed?.ok
    ? { rate: crossed.value, rateDate: euroLeg!.date, coinPriceDate: price.date }
    : null
}

/** The older of two `YYYY-MM-DD` dates, either of which may be missing. */
function older(a: string | null, b: string | null): string | null {
  return a === null || (b !== null && b < a) ? b : a
}

/**
 * Sums `accounts` in `currency`. Each balance is converted with its currency's rate in `rates`, or
 * a coin's stored price in `coinPrices` (crossed with `rates`' `EUR` rate for a base other than the
 * euro), and rounded once to the base currency's smallest unit by each side's own decimals, half
 * away from zero (`convertAmount`); then the integers are added. An account with no rate or price
 * (missing, or `null`) is left out and named, never counted as 0 or at a rate of 1. A conversion
 * past the safe bound makes the whole total `tooLarge`, as a sum past it does.
 */
export function householdTotal(
  accounts: readonly { currency: string; balance: number }[],
  currency: string,
  rates: ReadonlyMap<string, ExchangeRate | null>,
  coinPrices: ReadonlyMap<string, CoinPrice | null> = new Map(),
): HouseholdTotal {
  const converted: Money[] = []
  const leftOut = new Map<string, number>()
  let rateDate: string | null = null
  let coinPriceDate: string | null = null
  let tooLarge = false
  for (const account of accounts) {
    const found = account.currency === currency
      ? null
      : accountRate(account.currency, currency, rates, coinPrices)
    const result = convertAmount(account.balance, account.currency, currency, found?.rate ?? null)
    if (result.ok) {
      converted.push({ amount: result.value, currency })
      rateDate = older(rateDate, found?.rateDate ?? null)
      coinPriceDate = older(coinPriceDate, found?.coinPriceDate ?? null)
    } else if (result.error === `unsafe`) {
      tooLarge = true
    } else {
      leftOut.set(account.currency, (leftOut.get(account.currency) ?? 0) + 1)
    }
  }
  const sum = sumMoney(converted, currency)
  if (!sum.ok) tooLarge = true
  const amount = tooLarge || !sum.ok || converted.length === 0 ? null : sum.value
  const owned = sumMoney(converted.filter((money) => money.amount > 0), currency)
  const owed = sumMoney(converted.filter((money) => money.amount < 0), currency)
  const split = amount !== null && owned.ok && owed.ok
  return {
    amount,
    currency,
    rateDate,
    coinPriceDate,
    leftOut: [...leftOut].sort(([a], [b]) => a.localeCompare(b)).map(([code, count]) => ({
      currency: code,
      accounts: count,
    })),
    tooLarge,
    assets: split ? owned.value : null,
    // `0 - 0` is `-0` in JavaScript: a household with no debt owes 0, never "−0".
    debts: split ? (owed.value === 0 ? 0 : -owed.value) : null,
  }
}
// #endregion Household total

// #region Overview widget
/** The balances widget's id: what a person's saved layout keeps, so it never changes. */
export const ACCOUNT_WIDGET_IDS = { balances: "accounts.balances" } as const

/** The query operation of "How much do we have?": the household's accounts and its total. */
export const ACCOUNT_WIDGET_OPERATION = "account.widget.balances"

/**
 * "How much do we have?", full width: the household total, then each account's balance. It is the
 * overview's last question, after where the money went.
 */
export const ACCOUNT_WIDGETS: readonly WidgetDefinition[] = [{
  id: ACCOUNT_WIDGET_IDS.balances,
  titleKey: "AccountWidgets.title",
  size: "full",
  canView: canRead,
  operation: ACCOUNT_WIDGET_OPERATION,
  operatorView: "never",
}]

/**
 * The balances widget payload: the overview's widget payload, as every widget gets it. A balance is
 * today's whatever the range, so only the household is read; the rest is checked for shape.
 */
export const accountWidgetPayloadSchema = type({
  ...groupIdField,
  from: "string <= 10",
  to: "string <= 10",
  timeZone: "string <= 64",
  "+": "reject",
})

/** One account as the balances widget draws it. */
export interface AccountBalance {
  id: string
  name: string
  kind: AccountKind
  currency: string
  /** The Accounts screen's balance, in the currency's smallest unit. */
  balance: number
  archived: boolean
}

/**
 * The balances widget's answer: the household's accounts, archived ones included, and the very
 * total `account.total` answers, both from one read.
 */
export interface AccountWidgetResult {
  accounts: AccountBalance[]
  total: HouseholdTotal
}

/** "How much do we have?": the household's accounts and its total. */
export class AccountWidgetQuery implements Query<AccountTotalPayload, AccountWidgetResult> {
  __resultType?: AccountWidgetResult
  constructor(public data: AccountTotalPayload) {}
}
// #endregion Overview widget

// #region Ports
interface AccountInputBase {
  groupId: string
  id: string
  requestId?: string
}

/**
 * The household's plan cap on accounts, as the entitlement gate read it; `null` is no cap. The
 * write counts again under the household's lock, so two requests cannot both take the last slot.
 */
interface AccountAllowance {
  allowance: number | null
}

/** A create; `aliases` left out makes none. */
export interface AccountCreateInput
  extends AccountInputBase, AccountCommandFields, AccountAllowance {}

/** An update; `aliases` left out keeps the stored ones. */
export interface AccountUpdateInput extends AccountInputBase, AccountCommandFields {
  expectedVersion: number
}

export interface AccountArchiveInput extends AccountInputBase {
  expectedVersion: number
  archived: boolean
}

export interface AccountSetDefaultInput extends AccountInputBase {
  expectedVersion: number
  isDefault: boolean
}

export interface AccountSetValueInput extends AccountInputBase {
  expectedVersion: number
  value: number
}

export interface AccountDeleteInput extends AccountInputBase {
  expectedVersion: number
}

export interface AccountRestoreInput extends AccountInputBase, AccountAllowance {}

/**
 * Where accounts are kept. Every write checks the actor's role again on the locked membership row
 * (`lockActorRole`) and records a change on the group in its own transaction (the group's
 * sequence, an outbox row and an audit event). Every id is looked up inside its group, so an
 * account of another household is `ACCOUNT_NOT_FOUND`, the same as one that does not exist.
 */
export interface AccountRepository {
  /**
   * The household's live accounts, archived ones included, by name; with `deleted` the trash. Each
   * balance counts the entries dated on or before `on`, by default today in the household's zone.
   */
  list(groupId: string, deleted?: boolean, on?: string): Promise<ListedAccount[]>
  /** A live account of the group, with its balance on `on`; `null` for a deleted or another's. */
  get(groupId: string, id: string, on?: string): Promise<ListedAccount | null>
  /**
   * Throws `ID_ALREADY_EXISTS` when the id holds a different account, `ACCOUNT_LIMIT_REACHED`
   * when the household is full, and a `PlanError` when its plan's `allowance` is used up. A retry
   * of a create that landed is answered with its account.
   */
  create(input: AccountCreateInput, actorId: number): Promise<AccountWriteResult>
  /** Throws `ACCOUNT_NOT_FOUND` or {@link AccountVersionConflictError}. */
  update(input: AccountUpdateInput, actorId: number): Promise<Account>
  /** Throws `ACCOUNT_NOT_FOUND` or {@link AccountVersionConflictError}. */
  archive(input: AccountArchiveInput, actorId: number): Promise<Account>
  /**
   * Throws `ACCOUNT_NOT_FOUND`, `ACCOUNT_ARCHIVED` for an archived account made the default, or
   * {@link AccountVersionConflictError}.
   */
  setDefault(input: AccountSetDefaultInput, actorId: number): Promise<Account>
  /**
   * Moves the starting balance so that today's balance, in the household's time zone, is `value`,
   * and stamps today as the value date, in one transaction that locks the account. A value equal
   * to the balance still writes: it confirms the estimate and moves the date. Throws
   * `ACCOUNT_NOT_FOUND`, {@link AccountVersionConflictError}, `ACCOUNT_ARCHIVED`,
   * `ACCOUNT_NOT_VALUED` for a kind other than an asset or a liability, or `INVALID_REQUEST` on
   * `value` when the starting balance it needs is past {@link ACCOUNT_AMOUNT_MAX}.
   */
  setValue(input: AccountSetValueInput, actorId: number): Promise<ListedAccount>
  /** Throws `ACCOUNT_NOT_FOUND` or {@link AccountVersionConflictError}. */
  delete(input: AccountDeleteInput, actorId: number): Promise<Account>
  /**
   * Throws `ACCOUNT_NOT_FOUND` for an account that is not deleted, `ACCOUNT_LIMIT_REACHED`, or a
   * `PlanError` when the plan's `allowance` is used up.
   */
  restore(input: AccountRestoreInput, actorId: number): Promise<Account>
}
// #endregion Ports

// #region Export file
/**
 * One account in a household's export file: what a person typed, and whether it was archived or
 * the default. Never a balance, which is derived, a person, a version or a deleted account.
 */
export const accountExportEntrySchema = type({
  id: UUID_PATTERN,
  ...accountFields,
  archived: "boolean",
  isDefault: "boolean",
  // Optional: a file written before value dates existed has none, and imports with none.
  "valueSetOn?": type(/^\d{4}-\d{2}-\d{2}$/).or("null"),
  createdAt: "string.date.iso.parse",
  updatedAt: "string.date.iso.parse",
  "+": "reject",
})
export type AccountExportEntry = typeof accountExportEntrySchema.infer

/** What a refusal calls each field of an account in a file. */
const ACCOUNT_EXPORT_LABELS = {
  id: "id",
  name: "name",
  kind: "kind",
  currency: "currency",
  startingBalance: "starting balance",
  aliases: "aliases",
  "aliases[]": "alias",
  archived: "archived flag",
  isDefault: "default flag",
  valueSetOn: "value date",
  createdAt: "creation date",
  updatedAt: "last change date",
}

/** Checks one account of a file with the rules of a create. Throws `AccountError`. */
export function parseAccountExportEntry(entry: unknown): AccountExportEntry {
  assertAliasCount(entry, ACCOUNT_ALIAS_RULES)
  const shape = accountExportEntrySchema(entry)
  if (shape instanceof type.errors) {
    throw new AccountError(
      "INVALID_REQUEST",
      plainEntryProblem(shape, "account", ACCOUNT_EXPORT_LABELS),
      fieldErrors(shape),
    )
  }
  const parsed = parseAccountRequest(accountExportEntrySchema, entry) as AccountExportEntry
  assertKindFitsCurrency(parsed.kind, parsed.currency)
  return parsed
}

/**
 * What is wrong across a file's accounts: more than {@link ACCOUNT_MAX_PER_GROUP} (index `null`),
 * and a second default account, or a default that is archived, by index.
 */
export function accountExportProblems(
  accounts: readonly Pick<AccountExportEntry, "isDefault" | "archived">[],
): { index: number | null; problem: string; issue: GroupImportIssue }[] {
  const problems: { index: number | null; problem: string; issue: GroupImportIssue }[] = []
  if (accounts.length > ACCOUNT_MAX_PER_GROUP) {
    problems.push({
      index: null,
      problem:
        `the file holds ${accounts.length} accounts, and a household holds at most ${ACCOUNT_MAX_PER_GROUP}`,
      issue: {
        code: "tooManyAccounts",
        values: { count: accounts.length, max: ACCOUNT_MAX_PER_GROUP },
      },
    })
  }
  let defaults = 0
  accounts.forEach((account, index) => {
    if (!account.isDefault) return
    if (account.archived) {
      problems.push({
        index,
        problem: `an archived account cannot be the default`,
        issue: { code: "archivedDefaultAccount" },
      })
    }
    defaults += 1
    if (defaults > 1) {
      problems.push({
        index,
        problem: `another account in the file is already the default`,
        issue: { code: "secondDefaultAccount" },
      })
    }
  })
  return problems
}
// #endregion Export file

// #region Admin
/** How many households the operator's accounts page lists, the ones with the most accounts. */
export const ADMIN_ACCOUNTS_HOUSEHOLD_LIMIT = 20

/**
 * What the operator's accounts page shows: counts, kinds and currency codes of live accounts.
 * Never an account's name or an amount (product.md §5): a household's money is not the operator's.
 */
export interface AdminAccountsOverview {
  /** Live accounts, archived ones included; deleted ones are left out. */
  accounts: number
  /** Live accounts with at least one alias. How many, never which aliases. */
  withAliases: number
  /** Households with at least one live account. */
  households: number
  /** Times anyone used "Update value" in the last 30 days, from the audit log: a count only. */
  valueUpdates: number
  /** One row per kind in use, in {@link ACCOUNT_KINDS} order. */
  byKind: { kind: AccountKind; accounts: number }[]
  /** One row per currency code in use, most accounts first. */
  byCurrency: { currency: string; accounts: number }[]
  /** The households with the most accounts, at most {@link ADMIN_ACCOUNTS_HOUSEHOLD_LIMIT}. */
  topHouseholds: { groupId: string; groupName: string; accounts: number; currencies: string[] }[]
}
// #endregion Admin
