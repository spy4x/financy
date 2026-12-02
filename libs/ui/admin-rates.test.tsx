/**
 * The Exchange rates screen, driven in a browser DOM (happy-dom): loading, a failed read, no fetch
 * yet, the three facts with the fallback off, in use or capped, the coin prices, and the last 7
 * days.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { createTranslator, type Translator } from "@spy4x/platform/universal/i18n"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import app from "@i18n/app/en.ts"
import appAr from "@i18n/app/ar.ts"
import admin from "@i18n/admin/en.ts"
import adminAr from "@i18n/admin/ar.ts"
import type { AdminRatesSnapshot } from "@domain/money"
import { AdminRatesScreen, type AdminRatesScreenProps } from "./admin-rates-screen.tsx"
import { ADMIN_ENGLISH } from "./i18n-testing.ts"

/** The operator area's words in Arabic, as the admin app loads them. */
const AR = createTranslator({
  language: `ar`,
  catalogs: [{ source: app, translation: appAr }, { source: admin, translation: adminAr }],
})

const window = new Window({ url: "http://admin.localhost/rates" })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    // A link hands a click to `navigate` only for an address of the page's own origin.
    location: window.location,
    getComputedStyle: window.getComputedStyle.bind(window),
  })
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

let root: HTMLElement | null = null

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ""
  root = null
})

/** Fri 6 Nov to Thu 12 Nov 2026, newest first: the weekend has no rows. */
const SNAPSHOT: AdminRatesSnapshot = {
  lastRun: { at: "2026-11-12T16:02:00.000Z", failed: false },
  fetches: [{ source: "frankfurter:ECB", fetchedAt: "2026-11-12T16:02:00.000Z", count: 30 }],
  missing: { date: "2026-11-12", currencies: ["ARS", "NGN"] },
  fallback: { used: 12, cap: 1000, resetsOn: "2026-12-01" },
  days: [
    "2026-11-12",
    "2026-11-11",
    "2026-11-10",
    "2026-11-09",
    "2026-11-08",
    "2026-11-07",
    "2026-11-06",
  ].map((date) => ({
    date,
    rows: date === "2026-11-08" || date === "2026-11-07"
      ? []
      : [{ source: "frankfurter:ECB", currencies: 30, fetchedAt: `${date}T16:02:00.000Z` }],
  })),
  coins: {
    prices: [{
      coin: "BTC",
      price: "69608.44966893936",
      date: "2026-11-12",
      fetchedAt: "2026-11-12T16:01:00.000Z",
    }],
    unpriced: ["ETH"],
    calls: { used: 24, cap: 10000, resetsOn: "2026-12-01" },
  },
}

async function draw(
  props: Partial<AdminRatesScreenProps> = {},
  words: Translator<string> = ADMIN_ENGLISH,
): Promise<{ retries: number }> {
  const calls = { retries: 0 }
  if (!root) {
    root = document.createElement("div")
    document.body.append(root)
  }
  await act(() =>
    render(
      <I18nContext.Provider value={words}>
        <AdminRatesScreen
          snapshot={SNAPSHOT}
          error={null}
          pending={false}
          onRetry={() => void calls.retries++}
          {...props}
        />
      </I18nContext.Provider>,
      root!,
    )
  )
  return calls
}

function find<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector(selector)
  if (!element) throw new Error(`nothing matches ${selector}`)
  return element as unknown as T
}

const has = (selector: string) => document.querySelector(selector) !== null
const text = (selector: string) => find(selector).textContent ?? ""

describe("AdminRatesScreen", () => {
  it("shows a loading skeleton before the first reading", async () => {
    await draw({ snapshot: null, pending: true })
    expect(find("[data-e2e=admin-rates-loading]").getAttribute("role")).toBe("status")
    expect(has("[data-e2e=admin-rates-facts]")).toBe(false)
  })

  it("says why the first reading failed, with Try again", async () => {
    const calls = await draw({ snapshot: null, error: "Couldn't load the rates." })
    expect(text("[data-e2e=admin-rates-error]")).toContain("Couldn't load the rates.")
    expect(has("[data-e2e=admin-rates-loading]")).toBe(false)
    const retry = [...document.querySelectorAll("button")].find((b) =>
      b.textContent === "Try again"
    )!
    await act(() => retry.click())
    expect(calls.retries).toBe(1)
  })

  it("says no rates were fetched yet, with no facts or table", async () => {
    await draw({
      snapshot: { ...SNAPSHOT, lastRun: null, fetches: [], days: [] },
    })
    expect(document.body.textContent).toContain("No rates yet")
    expect(has("[data-e2e=admin-rates-facts]")).toBe(false)
    expect(has("[data-e2e=admin-rates-days]")).toBe(false)
  })

  it("shows the last fetch, the currencies with no rate and the fallback's calls this month", async () => {
    await draw()
    expect(text("[data-e2e=admin-rates-last-fetch]")).toContain("ECB, through Frankfurter")
    expect(text("[data-e2e=admin-rates-last-fetch]")).toContain("30")
    expect(text("[data-e2e=admin-rates-missing]")).toContain("ARS and NGN")
    const meter = find("[data-e2e=admin-rates-fallback] [role=meter]")
    expect(meter.getAttribute("aria-valuenow")).toBe("12")
    expect(meter.getAttribute("aria-valuemax")).toBe("1000")
    expect(meter.textContent).toContain("Calls this month")
    expect(meter.textContent).toContain("12 of 1,000")
    expect(text("[data-e2e=admin-rates-fallback]")).not.toContain("cap is reached")
  })

  it("says every currency in use has a rate when none is missing", async () => {
    await draw({ snapshot: { ...SNAPSHOT, missing: { date: "2026-11-12", currencies: [] } } })
    expect(text("[data-e2e=admin-rates-missing]")).toContain("Every currency in use has a rate")
  })

  it("says the fallback is off, with no meter, when no key is set", async () => {
    await draw({ snapshot: { ...SNAPSHOT, fallback: null } })
    expect(text("[data-e2e=admin-rates-fallback]")).toContain("Fallback is off")
    expect(has("[data-e2e=admin-rates-fallback] [role=meter]")).toBe(false)
  })

  it("warns that the fallback stopped once its monthly cap is reached", async () => {
    await draw({
      snapshot: { ...SNAPSHOT, fallback: { used: 1000, cap: 1000, resetsOn: "2026-12-01" } },
    })
    expect(text("[data-e2e=admin-rates-fallback]")).toContain("The monthly cap is reached")
    expect(text("[data-e2e=admin-rates-fallback]")).toContain("December")
  })

  it("lists the last 7 days, with the weekend's days muted and saying why they have no rates", async () => {
    await draw()
    const rows = [...document.querySelectorAll("[data-e2e=admin-rates-days] tbody tr")]
    expect(rows.length).toBe(7)
    const weekend = rows.filter((row) => row.querySelector("[data-weekend]"))
    expect(weekend.length).toBe(2)
    for (const row of weekend) {
      expect(row.textContent).toContain("No ECB rates on weekends")
    }
    expect(rows[0].textContent).toContain("Thu")
  })

  it("shows a weekday with no rows as missing, in the warning style, not as a weekend", async () => {
    await draw({
      snapshot: {
        ...SNAPSHOT,
        days: SNAPSHOT.days.map((day) => day.date === "2026-11-10" ? { ...day, rows: [] } : day),
      },
    })
    const rows = [...document.querySelectorAll("[data-e2e=admin-rates-days] tbody tr")]
    const tuesday = rows.find((row) => row.textContent?.includes("Tuesday"))!
    expect(tuesday.querySelector("[data-weekend]")).toBe(null)
    expect(tuesday.querySelector("[data-missing]")).not.toBe(null)
    expect(tuesday.textContent).toContain("No rates fetched")
    expect(tuesday.textContent).not.toContain("weekend")
    expect(tuesday.querySelector(".text-warning")).not.toBe(null)
    expect(rows.filter((row) => row.querySelector("[data-weekend]")).length).toBe(2)
  })

  it("shows a Saturday with no rows as a weekend, not as missing", async () => {
    await draw()
    const rows = [...document.querySelectorAll("[data-e2e=admin-rates-days] tbody tr")]
    const saturday = rows.find((row) => row.textContent?.includes("Saturday"))!
    expect(saturday.querySelector("[data-weekend]")).not.toBe(null)
    expect(saturday.querySelector("[data-missing]")).toBe(null)
    expect(saturday.querySelector(".text-warning")).toBe(null)
    expect(has("[data-missing]")).toBe(false)
  })

  it("shows no danger notice after a run that worked", async () => {
    await draw()
    expect(has("[data-e2e=admin-rates-failed]")).toBe(false)
  })

  it("says when the last run failed, with a link to the failed jobs", async () => {
    await draw({
      snapshot: { ...SNAPSHOT, lastRun: { at: "2026-11-12T16:02:00.000Z", failed: true } },
    })
    expect(text("[data-e2e=admin-rates-failed]")).toContain("The last fetch failed at")
    const link = find<HTMLAnchorElement>("[data-e2e=admin-rates-failed] a")
    expect(link.getAttribute("href")).toBe("/jobs?state=failed")
    expect(link.textContent).toBe("Open Jobs")
    expect(link.classList.contains("min-h-11")).toBe(true)
  })

  it("links Open Jobs in the header to the Jobs page as a text link", async () => {
    await draw()
    const link = find<HTMLAnchorElement>("a[data-e2e=admin-rates-jobs]")
    expect(link.getAttribute("href")).toBe("/jobs")
    expect(link.textContent).toBe("Open Jobs")
    expect(link.classList.contains("pc-link")).toBe(true)
    expect(link.classList.contains("min-h-11")).toBe(true)
  })

  it("keeps the last reading on screen when a later read fails, and says so", async () => {
    await draw({ error: "Couldn't load the rates." })
    expect(text("[data-e2e=admin-rates-error]")).toContain("Couldn't load the rates.")
    expect(has("[data-e2e=admin-rates-facts]")).toBe(true)
  })

  it("shows each coin price in euros with its day and fetch time, and credits CoinGecko", async () => {
    await draw()
    const coins = text("[data-e2e=admin-rates-coins]")
    expect(coins).toContain("Coin prices")
    expect(coins).toContain("BTC")
    expect(coins).toContain("€69,608.45 on ")
    expect(coins).toContain("November")
    expect(coins).toMatch(/Fetched .*Nov.*UTC/)
    expect(coins).toContain("Data provided by CoinGecko")
  })

  it("names the coins accounts hold that have no price", async () => {
    await draw()
    expect(text("[data-e2e=admin-rates-coins-unpriced]")).toContain("ETH")
    expect(text("[data-e2e=admin-rates-coins-unpriced]")).toContain("they have no price")
  })

  it("says coin prices are off without a CoinGecko key, with no count of calls", async () => {
    await draw({ snapshot: { ...SNAPSHOT, coins: { ...SNAPSHOT.coins, calls: null } } })
    expect(text("[data-e2e=admin-rates-coins]")).toContain("Coin prices are off")
    expect(text("[data-e2e=admin-rates-coins]")).not.toContain("CoinGecko calls this month")
    expect(has("[data-e2e=admin-rates-coins] [role=meter]")).toBe(false)
  })

  it("does not say coin prices are off while a key is set", async () => {
    await draw()
    expect(text("[data-e2e=admin-rates-coins]")).not.toContain("Coin prices are off")
  })

  it("joins both lists as Arabic does, with no Latin comma", async () => {
    await draw({
      snapshot: {
        ...SNAPSHOT,
        missing: { date: "2026-11-12", currencies: ["ARS", "EGP", "NGN"] },
        coins: { ...SNAPSHOT.coins, unpriced: ["BTC", "ETH"] },
      },
    }, AR)
    expect(text("[data-e2e=admin-rates-missing]")).toContain("ARS وEGP وNGN")
    expect(text("[data-e2e=admin-rates-coins-unpriced]")).toContain("BTC وETH")
  })

  it("says no account holds a coin when there is no price and none is missing", async () => {
    await draw({
      snapshot: { ...SNAPSHOT, coins: { ...SNAPSHOT.coins, prices: [], unpriced: [] } },
    })
    expect(text("[data-e2e=admin-rates-coins]")).toContain("No account holds a coin")
    expect(has("[data-e2e=admin-rates-coins-unpriced]")).toBe(false)
  })

  it("shows CoinGecko's calls this month against the monthly limit", async () => {
    await draw()
    const meter = find("[data-e2e=admin-rates-coins] [role=meter]")
    expect(meter.getAttribute("aria-valuenow")).toBe("24")
    expect(meter.getAttribute("aria-valuemax")).toBe("10000")
    expect(meter.textContent).toContain("CoinGecko calls this month")
    expect(text("[data-e2e=admin-rates-coins]")).toMatch(/The count starts again on .*December/)
    expect(text("[data-e2e=admin-rates-coins]")).not.toContain("monthly limit is reached")
  })

  it("warns that coin prices stopped once CoinGecko's monthly limit is reached", async () => {
    await draw({
      snapshot: {
        ...SNAPSHOT,
        coins: { ...SNAPSHOT.coins, calls: { used: 10000, cap: 10000, resetsOn: "2026-12-01" } },
      },
    })
    expect(text("[data-e2e=admin-rates-coins]")).toContain("The monthly limit is reached")
  })
})
