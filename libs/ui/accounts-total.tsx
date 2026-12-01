import type { JSX } from "preact"
import { isolate } from "@spy4x/preact-ui/bdi"
import { Card } from "@spy4x/preact-ui/card"
import { useFormat } from "@spy4x/preact-ui/format"
import { Rich } from "@spy4x/preact-ui/i18n"
import { formatMoney } from "@spy4x/platform/universal/money"
import type { HouseholdTotal } from "@domain/accounts"
import { useAppText } from "./i18n.ts"

export interface AccountsTotalProps {
  /** The server's total; `null` while it is read. */
  total: HouseholdTotal | null
}

const HEADING = `accounts-total-heading`

/** CoinGecko, the coin price source, whose terms ask for its credit line where a price shows. */
const COINGECKO_URL = `https://www.coingecko.com`

/**
 * The household's total at the top of `/accounts`: every account converted to the base currency.
 * It reads "about" with the oldest rate date when any account needed a rate, and with the coin
 * price date and CoinGecko's credit line when a coin was valued; it is exact without either. A
 * currency with no rate is left out and named. A negative total keeps the surrounding colour: a
 * household with a mortgage is not in error. The amount is one text node, so a screen reader says
 * it whole. While it loads, a bar holds the card's height so the list does not jump.
 */
export function AccountsTotal({ total }: AccountsTotalProps): JSX.Element {
  const t = useAppText()
  return (
    <section aria-labelledby={HEADING} class="flex flex-col gap-2" data-e2e="accounts-total">
      <h2 id={HEADING} class="px-1 text-xs font-semibold uppercase tracking-wide text-muted">
        {t.t(`AccountsTotal.title`)}
      </h2>
      <Card class="flex min-h-24 flex-col justify-center gap-1 px-4 py-4 sm:px-6">
        {total === null
          ? (
            <div
              class="h-9 w-48 animate-pulse rounded bg-track motion-reduce:animate-none"
              aria-hidden="true"
            />
          )
          : <TotalText total={total} />}
      </Card>
    </section>
  )
}

/**
 * What the household owns and what it owes, as two labelled figures under the net worth. Drawn only
 * with a debt: with none, "Debts 0" is noise and the assets equal the figure above. The rate line
 * under it qualifies all three numbers, so neither figure says "about". Each amount is one text
 * node, so a screen reader says "Assets, €27,082.76".
 */
function Split(
  { assets, debts, currency }: { assets: number; debts: number; currency: string },
): JSX.Element {
  const t = useAppText()
  const { locale } = useFormat()
  const parts = [
    { label: t.t(`AccountsTotal.assets`), amount: assets, key: `assets` },
    { label: t.t(`AccountsTotal.debts`), amount: debts, key: `debts` },
  ]
  return (
    <dl class="my-1 flex flex-wrap gap-x-10 gap-y-2" data-e2e="accounts-total-split">
      {parts.map((part) => (
        <div key={part.key} class="flex flex-col">
          <dt class="text-sm text-muted">{part.label}</dt>
          <dd class="text-lg font-medium tabular-nums" data-e2e={`accounts-total-${part.key}`}>
            {isolate(formatMoney(part.amount, currency, locale))}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * The amount, what the household owns and owes when it owes anything, the rate and coin price
 * dates, and what was left out, in the region format. The overview's balances card draws it too, so
 * the two never word the total differently.
 */
export function TotalText({ total }: { total: HouseholdTotal }): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  const amount = total.amount === null
    ? null
    : isolate(formatMoney(total.amount, total.currency, format.locale))
  const leftOut = total.leftOut.reduce((sum, item) => sum + item.accounts, 0)
  const approximate = total.rateDate !== null || total.coinPriceDate !== null
  return (
    <>
      {amount !== null && (
        <p
          class="text-2xl font-semibold tabular-nums sm:text-3xl"
          data-e2e="accounts-total-amount"
        >
          {approximate ? t.t(`AccountsTotal.about`, { amount }) : amount}
        </p>
      )}
      {amount !== null && total.assets !== null && total.debts !== null && total.debts > 0 && (
        <Split assets={total.assets} debts={total.debts} currency={total.currency} />
      )}
      {amount !== null && total.rateDate !== null && (
        <p class="text-sm text-muted" data-e2e="accounts-total-rates">
          {t.t(`AccountsTotal.rates`, { date: format.utc().date(total.rateDate) })}
        </p>
      )}
      {amount !== null && total.coinPriceDate !== null && (
        <p class="text-sm text-muted" data-e2e="accounts-total-coins">
          <Rich
            parts={t.parts(`AccountsTotal.coins`, {
              date: format.utc().date(total.coinPriceDate),
            })}
            tags={{
              link: (part) => (
                <a href={COINGECKO_URL} target="_blank" rel="noopener" class="pc-link">
                  {part}
                </a>
              ),
            }}
          />
        </p>
      )}
      {total.tooLarge && (
        <p class="text-sm text-muted" data-e2e="accounts-total-too-large">
          {t.t(`AccountsTotal.tooLarge`)}
        </p>
      )}
      {leftOut > 0 && (
        <p class="text-sm text-muted" data-e2e="accounts-total-left-out">
          {t.t(`AccountsTotal.leftOut`, {
            count: leftOut,
            currencies: new Intl.ListFormat(t.language, { type: `conjunction` })
              .format(total.leftOut.map((item) => item.currency)),
          })}
        </p>
      )}
    </>
  )
}
