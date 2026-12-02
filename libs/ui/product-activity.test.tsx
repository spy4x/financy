/** @jsxImportSource preact */
/// <reference lib="deno.ns" />
/// <reference lib="dom" />

import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { renderToString } from "preact-render-to-string"
import { activityAuditEvent } from "@domain/identity"
import { HOUSEHOLD_EVENTS } from "@domain/money"
import { type ActivityRow, GroupActivityPanel } from "./group-activity-panel.tsx"
import { auditEventLabel, eventOptions } from "./admin-audit-screen.tsx"
import { ADMIN_ENGLISH } from "./i18n-testing.ts"

/** Pursekin's own activity kinds, with the real catalogs and the real `PRODUCT_ACTIVITY_KINDS`. */

function sentence(kind: string, details: ActivityRow["details"] = {}): string {
  const event: ActivityRow = {
    id: `1`,
    kind,
    at: new Date().toISOString(),
    actor: { userId: 1, name: `Ada` },
    target: null,
    entity: null,
    details,
  }
  const page = renderToString(
    <GroupActivityPanel events={[event]} loading={false} error={null} />,
  )
  // Names and what members typed sit in `<bdi>`: the sentence is the text around them.
  const text = page.replaceAll(/<\/?bdi[^>]*>/g, ``)
  const match = text.match(/Ada [^<]*/)
  return match?.[0] ?? text
}

describe("Pursekin's activity in the group activity panel", () => {
  it("names who changed the main currency, from what and to what", () => {
    expect(sentence(HOUSEHOLD_EVENTS.mainCurrencyChanged, { from: `EUR`, to: `USD` })).toBe(
      `Ada changed the main currency from EUR to USD`,
    )
  })

  it("still says the main currency changed when the event kept no currencies", () => {
    expect(sentence(HOUSEHOLD_EVENTS.mainCurrencyChanged, { to: `USD` })).toBe(
      `Ada changed the main currency`,
    )
  })

  it("names the account an account event is about, and the old name of a renamed one", () => {
    expect(sentence(`account.archived`, { name: `Cash` })).toBe(`Ada archived the account “Cash”`)
    expect(sentence(`account.updated`, { name: `Cash`, from: `Wallet` })).toBe(
      `Ada renamed the account “Wallet” to “Cash”`,
    )
    expect(sentence(`account.deleted`)).toBe(`Ada changed an account`)
  })

  it("shows an account's old and new value as money, a coin's with its own decimals", () => {
    const car = { name: `Car`, currency: `EUR`, decimals: 2, from: `600000`, to: `430000` }
    expect(sentence(`account.value_set`, car)).toBe(
      `Ada updated the value of “Car” from €6,000.00 to €4,300.00`,
    )
    const coins = { name: `Coins`, currency: `BTC`, decimals: 8, from: `0`, to: `50000000` }
    expect(sentence(`account.value_set`, coins).replaceAll(`\u00a0`, ` `)).toMatch(
      /from .*0\.00000000.* to .*0\.50000000/,
    )
  })

  it("names the account alone when a value event kept no amounts", () => {
    expect(sentence(`account.value_set`, { name: `Car` })).toBe(`Ada updated the value of “Car”`)
  })

  it("counts the subcategories an archived category took along", () => {
    expect(sentence(`category.archived`, { name: `Food`, children: 2 })).toBe(
      `Ada archived the category “Food” with 2 subcategories`,
    )
  })
})

describe("Pursekin's activity in the admin audit log", () => {
  const event = activityAuditEvent(HOUSEHOLD_EVENTS.mainCurrencyChanged)

  it("titles a main-currency change and an account event with their own labels", () => {
    expect(auditEventLabel(ADMIN_ENGLISH, event)).toBe(`Main currency changed`)
    expect(auditEventLabel(ADMIN_ENGLISH, activityAuditEvent(`account.default_set`))).toBe(
      `Default finance account set`,
    )
  })

  it("offers the main-currency change in the event filter", () => {
    const option = eventOptions(ADMIN_ENGLISH).find((option) => option.value === event)
    expect(option?.label).toBe(`Group: Main currency changed`)
  })
})
