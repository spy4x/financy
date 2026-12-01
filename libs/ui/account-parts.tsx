import type { JSX } from "preact"
import { ICONS } from "@spy4x/preact-icons/registry"
import { ACCOUNT_KINDS, AccountKind } from "@domain/accounts"
import type { Translator } from "@spy4x/platform/universal/i18n"

/** An account as the screens draw it: what the person typed, its state and its derived balance. */
export interface AccountRow {
  id: string
  name: string
  kind: AccountKind
  /** The ISO 4217 code, or a coin's: every amount of the account is in its smallest unit. */
  currency: string
  /** What the account held when tracking started, in the currency's smallest unit. */
  startingBalance: number
  /** Computed by the server, never typed: the starting balance plus the account's entries. */
  balance: number
  isDefault: boolean
  archived: boolean
  /**
   * The household's day (`YYYY-MM-DD`) an asset's or a liability's value was last set; `null` for
   * other kinds, for accounts made before values had dates, and when left out.
   */
  valueSetOn?: string | null
}

/** The glyph of each kind, from the icon registry, so the categories' picker draws the same set. */
const KIND_ICONS = {
  [AccountKind.CASH]: ICONS["banknote"].Icon,
  [AccountKind.BANK]: ICONS["landmark"].Icon,
  [AccountKind.CARD]: ICONS["credit-card"].Icon,
  [AccountKind.SAVINGS]: ICONS["piggy-bank"].Icon,
  [AccountKind.ASSET]: ICONS["briefcase"].Icon,
  [AccountKind.LIABILITY]: ICONS["hand-coins"].Icon,
  [AccountKind.CRYPTO]: ICONS["wallet"].Icon,
} as const

/** The `app` catalog key of each kind's name. */
const KIND_KEYS = {
  [AccountKind.CASH]: `AccountKinds.cash`,
  [AccountKind.BANK]: `AccountKinds.bank`,
  [AccountKind.CARD]: `AccountKinds.card`,
  [AccountKind.SAVINGS]: `AccountKinds.savings`,
  [AccountKind.ASSET]: `AccountKinds.asset`,
  [AccountKind.LIABILITY]: `AccountKinds.liability`,
  [AccountKind.CRYPTO]: `AccountKinds.crypto`,
} as const

/** The kind's name in `t`'s language: "Cash", "Bank". */
export function kindName(t: Translator<string>, kind: AccountKind): string {
  return t.t(KIND_KEYS[kind])
}

/** Every kind as a picker option, in the list's order. */
export function kindOptions(t: Translator<string>): { value: string; label: string }[] {
  return ACCOUNT_KINDS.map((kind) => ({ value: String(kind), label: kindName(t, kind) }))
}

/**
 * "Value as of 1 Dec 2026" for an asset, "Balance as of 20 Nov 2026" for a liability, in the region
 * format; `null` for other kinds and when no value date is known.
 */
export function valueDateLine(
  t: Translator<string>,
  format: { utc(): { date(value: string): string } },
  account: Pick<AccountRow, "kind" | "valueSetOn">,
): string | null {
  if (!account.valueSetOn) return null
  const date = format.utc().date(account.valueSetOn)
  if (account.kind === AccountKind.ASSET) return t.t(`Accounts.valueAsOf`, { date })
  if (account.kind === AccountKind.LIABILITY) return t.t(`Accounts.balanceAsOf`, { date })
  return null
}

/** The kind's icon in a small tile; decorative, since the row names the kind in its group heading. */
export function KindIcon({ kind }: { kind: AccountKind }): JSX.Element {
  const Icon = KIND_ICONS[kind]
  return (
    <span
      class="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-subtle text-muted"
      aria-hidden="true"
    >
      <Icon class="size-5" />
    </span>
  )
}
