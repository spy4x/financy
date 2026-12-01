/**
 * The household total card on the accounts list, in a browser DOM (happy-dom): "about" and the
 * rate date only when a rate was used, a negative total in the plain colour, the currencies left
 * out, and when the card shows at all.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render, type VNode } from "preact"
import { act } from "preact/test-utils"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import { AccountKind, type HouseholdTotal } from "@domain/accounts"
import { AccountsScreen, type AccountsScreenProps } from "./accounts-screen.tsx"

const window = new Window({ url: "http://app.localhost/" })
const own = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle }

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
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

/** Draws `node` in a British format, so a date reads `6 Nov 2026` whatever the machine's. */
async function mount(node: VNode): Promise<void> {
  root = document.createElement("div")
  document.body.append(root)
  await act(() =>
    render(
      <FormatContext.Provider
        value={createFormatters({ locale: "en-GB", timeZone: "UTC", hourCycle: null })}
      >
        {node}
      </FormatContext.Provider>,
      root!,
    )
  )
}

/** How many elements match: a count, so a failure prints a number, not a DOM node. */
function count(selector: string): number {
  return document.querySelectorAll(selector).length
}

function text(selector: string): string | null {
  return document.querySelector(selector)?.textContent ?? null
}

const wallet = {
  id: "019a0000-0000-7000-8000-0000000000b1",
  name: "Wallet",
  kind: AccountKind.CASH,
  currency: "JPY",
  startingBalance: 500,
  balance: 500,
  isDefault: false,
  archived: false,
}
const screen: AccountsScreenProps = {
  group: { id: "019a0000-0000-7000-8000-000000000001", name: "Home", canWrite: true },
  accounts: [wallet],
  deleted: null,
  showArchived: false,
  loading: false,
  listError: null,
}
const exact: HouseholdTotal = {
  amount: 1_234_567,
  currency: "EUR",
  rateDate: null,
  coinPriceDate: null,
  leftOut: [],
  tooLarge: false,
  assets: 1_234_567,
  debts: 0,
}

describe("the household total card", () => {
  it("reads 'about' the total, as one text, with the oldest rate date when a rate was used", async () => {
    await mount(<AccountsScreen {...screen} total={{ ...exact, rateDate: "2026-11-06" }} />)

    const amount = document.querySelector("[data-e2e=accounts-total-amount]")!
    expect(amount.textContent).toBe("about \u2068€12,345.67\u2069")
    expect(amount.childNodes.length).toBe(1)
    expect(text("[data-e2e=accounts-total-rates]")).toBe("At the exchange rates of 6 Nov 2026")
    expect(text("[data-e2e=accounts-total] h2")).toBe("Net worth")
  })

  it("splits the net worth into assets and debts once the household owes something", async () => {
    await mount(
      <AccountsScreen {...screen} total={{ ...exact, amount: 1_000_000, debts: 234_567 }} />,
    )

    expect(text("[data-e2e=accounts-total-assets]")).toBe("⁨€12,345.67⁩")
    expect(text("[data-e2e=accounts-total-debts]")).toBe("⁨€2,345.67⁩")
  })

  it("shows no assets and debts line while nothing is owed", async () => {
    await mount(<AccountsScreen {...screen} total={exact} />)

    expect(count("[data-e2e=accounts-total-split]")).toBe(0)
  })

  it("shows an exact total, with no 'about' and no rate date, when no rate was used", async () => {
    await mount(<AccountsScreen {...screen} total={exact} />)

    expect(text("[data-e2e=accounts-total-amount]")).toBe("\u2068€12,345.67\u2069")
    expect(count("[data-e2e=accounts-total-rates]")).toBe(0)
  })

  it("reads 'about' with the coin price date and CoinGecko's credit line when a coin was valued", async () => {
    await mount(<AccountsScreen {...screen} total={{ ...exact, coinPriceDate: "2026-11-05" }} />)

    expect(text("[data-e2e=accounts-total-amount]")).toBe("about \u2068€12,345.67\u2069")
    expect(text("[data-e2e=accounts-total-coins]")).toBe(
      "Coin prices of 5 Nov 2026. Data provided by CoinGecko.",
    )
    const link = document.querySelector("[data-e2e=accounts-total-coins] a")!
    expect(link.getAttribute("href")).toBe("https://www.coingecko.com")
    expect(link.getAttribute("rel")).toBe("noopener")
    expect(link.textContent).toBe("CoinGecko")
    expect(count("[data-e2e=accounts-total-rates]")).toBe(0)
  })

  it("shows no coin price line when no coin was valued, or when no number is shown", async () => {
    await mount(<AccountsScreen {...screen} total={{ ...exact, rateDate: "2026-11-06" }} />)
    expect(count("[data-e2e=accounts-total-coins]")).toBe(0)
    await act(() => render(null, root!))

    await mount(
      <AccountsScreen
        {...screen}
        total={{ ...exact, amount: null, tooLarge: true, coinPriceDate: "2026-11-05" }}
      />,
    )
    expect(count("[data-e2e=accounts-total-coins]")).toBe(0)
  })

  it("shows a negative total with its minus sign and not in the danger colour", async () => {
    await mount(<AccountsScreen {...screen} total={{ ...exact, amount: -50_000 }} />)

    const amount = document.querySelector("[data-e2e=accounts-total-amount]")!
    expect(amount.textContent).toBe("\u2068-€500.00\u2069")
    expect(count("[data-e2e=accounts-total] .text-danger")).toBe(0)
  })

  it("names the accounts left out for lack of a rate, and shows no number when none converted", async () => {
    await mount(
      <AccountsScreen
        {...screen}
        total={{ ...exact, amount: 5_000, leftOut: [{ currency: "GEL", accounts: 1 }] }}
      />,
    )
    expect(text("[data-e2e=accounts-total-left-out]")).toBe(
      "Leaves out 1 account: no exchange rate for GEL yet.",
    )
    await act(() => render(null, root!))

    await mount(
      <AccountsScreen
        {...screen}
        total={{
          ...exact,
          amount: null,
          leftOut: [{ currency: "AMD", accounts: 1 }, { currency: "GEL", accounts: 2 }],
        }}
      />,
    )

    expect(text("[data-e2e=accounts-total-left-out]")).toBe(
      "Leaves out 3 accounts: no exchange rate for AMD and GEL yet.",
    )
    expect(count("[data-e2e=accounts-total-amount]")).toBe(0)
  })

  it("says a total too large to hold exactly is not shown", async () => {
    await mount(<AccountsScreen {...screen} total={{ ...exact, amount: null, tooLarge: true }} />)

    expect(text("[data-e2e=accounts-total-too-large]")).toBe("The total is too large to show.")
    expect(count("[data-e2e=accounts-total-amount]")).toBe(0)
  })

  it("holds the card's place with a bar while the total loads", async () => {
    await mount(<AccountsScreen {...screen} total={null} />)

    expect(count("[data-e2e=accounts-total] [aria-hidden=true]")).toBe(1)
    expect(count("[data-e2e=accounts-total-amount]")).toBe(0)
  })

  it("shows no card for a household with no accounts, in the trash, or when the total failed", async () => {
    await mount(<AccountsScreen {...screen} accounts={[]} total={exact} />)
    expect(count("[data-e2e=accounts-total]")).toBe(0)
    await act(() => render(null, root!))

    await mount(<AccountsScreen {...screen} deleted={[]} total={exact} />)
    expect(count("[data-e2e=accounts-total]")).toBe(0)
    await act(() => render(null, root!))

    await mount(<AccountsScreen {...screen} total={undefined} />)
    expect(count("[data-e2e=accounts-total]")).toBe(0)
  })
})
