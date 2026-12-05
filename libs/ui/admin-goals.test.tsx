/** The admin Savings goals screen in a browser DOM (happy-dom): its counts, states and links. */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render, type VNode } from "preact"
import { act } from "preact/test-utils"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import type { AdminGoalsOverview } from "@domain/goals"
import { AdminGoalsScreen } from "./admin-goals-screen.tsx"

const window = new Window({ url: "http://admin.localhost/goals" })
const own = { document: globalThis.document, location: globalThis.location }

beforeAll(() => {
  Object.assign(globalThis, { document: window.document, location: window.location })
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

const format = createFormatters({
  locale: "en-GB",
  timeZone: "America/Los_Angeles",
  hourCycle: null,
})

async function mount(node: VNode): Promise<void> {
  root = document.createElement("div")
  document.body.append(root)
  await act(() =>
    render(<FormatContext.Provider value={format}>{node}</FormatContext.Provider>, root!)
  )
}

function text(selector: string): string {
  const element = document.querySelector(selector)
  if (!element) throw new Error(`nothing matches ${selector}`)
  return element.textContent ?? ""
}

const home = "019a0000-0000-7000-8000-000000000001"
const flat = "019a0000-0000-7000-8000-000000000002"
const gone = "019a0000-0000-7000-8000-000000000003"
const overview: AdminGoalsOverview = {
  households: 2,
  goals: 1235,
  reached: 2,
  dated: 1001,
  topHouseholds: [
    {
      groupId: home,
      groupName: "Home",
      goals: 1234,
      reached: 1,
      dated: 1000,
      lastChangeDate: `2026-11-01`,
    },
    {
      groupId: flat,
      groupName: "Flat",
      goals: 1,
      reached: 1,
      dated: 1,
      lastChangeDate: `2026-10-31`,
    },
    {
      groupId: gone,
      groupName: "Gone",
      goals: 0,
      reached: 0,
      dated: 0,
      lastChangeDate: `2026-10-30`,
    },
  ],
}

describe("AdminGoalsScreen", () => {
  it("shows the totals and each household's goals, reached and dated counts and day, linked to its page", async () => {
    await mount(<AdminGoalsScreen overview={overview} error={null} onRetry={() => {}} />)

    const stats = text("[data-e2e=admin-goals-stats]")
    expect(stats).toContain("Households using them2")
    expect(stats).toContain("Savings goals1,235")
    expect(stats).toContain("Reached2")
    expect(stats).toContain("With a target date1,001")
    const rows = [...document.querySelectorAll("[data-e2e=admin-goals-households] li")]
      .map((row) => row.textContent)
    // A date-only value is a calendar day: it shows as itself in every time zone. A household
    // whose goals are all deleted still shows, with nothing live.
    expect(rows).toEqual([
      "Home1,234 goals · 1 reached · 1,000 with a dateLatest change 1 Nov 2026",
      "Flat1 goal · 1 reached · 1 with a dateLatest change 31 Oct 2026",
      "Gone0 goals · 0 reached · 0 with a dateLatest change 30 Oct 2026",
    ])
    const links = [...document.querySelectorAll("[data-e2e=admin-goals-households] a")]
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      `/groups/${home}`,
      `/groups/${flat}`,
      `/groups/${gone}`,
    ])
  })

  it("draws no goal name, amount, currency or target date, even when the answer carries them", async () => {
    // The server never sends these; a screen that printed whatever it got would show them.
    const leaky = {
      ...overview,
      targetAmount: 987654321,
      topHouseholds: overview.topHouseholds.map((household) => ({
        ...household,
        name: "SECRET-GOAL-425",
        targetAmount: 987654321,
        savedAmount: 876543219,
        currency: "JPY",
        targetDate: "2031-07-19",
      })),
    } as AdminGoalsOverview
    await mount(<AdminGoalsScreen overview={leaky} error={null} onRetry={() => {}} />)

    const html = document.body.innerHTML
    expect(html).toContain("Home")
    expect(html).not.toContain("SECRET-GOAL-425")
    expect(html).not.toContain("987654321")
    expect(html).not.toContain("987,654,321")
    expect(html).not.toContain("876543219")
    expect(html).not.toContain("876,543,219")
    expect(html).not.toContain("JPY")
    expect(html).not.toContain("2031")
  })

  it("says the page shows counts only, in a wrapping paragraph under the title", async () => {
    await mount(<AdminGoalsScreen overview={overview} error={null} onRetry={() => {}} />)

    expect(text("[data-e2e=admin-goals-title]")).toBe("Savings goals")
    const intro = document.querySelector("[data-e2e=admin-goals-intro]")
    expect(intro?.tagName).toBe("P")
    expect(intro?.textContent).toContain("no names, amounts, currencies or dates")
  })

  it("shows an empty state instead of the list when no household has a goal", async () => {
    await mount(
      <AdminGoalsScreen
        overview={{ households: 0, goals: 0, reached: 0, dated: 0, topHouseholds: [] }}
        error={null}
        onRetry={() => {}}
      />,
    )

    expect(text("[data-e2e=admin-goals-empty]")).toContain("No savings goals yet")
    expect(document.querySelector("[data-e2e=admin-goals-stats]")).toBe(null)
    expect(document.querySelector("[data-e2e=admin-goals-households]")).toBe(null)
  })

  it("says it is loading until the counts arrive, and offers a retry when they fail", async () => {
    await mount(<AdminGoalsScreen overview={null} error={null} onRetry={() => {}} />)
    expect(document.querySelector("[data-e2e=admin-goals-loading]")).not.toBe(null)

    let retried = 0
    await mount(
      <AdminGoalsScreen overview={null} error="Server error" onRetry={() => retried++} />,
    )
    expect(text("[data-e2e=admin-goals-error]")).toContain("Server error")
    await act(() => {
      ;[...document.querySelectorAll("button")].at(-1)!.dispatchEvent(
        new window.MouseEvent("click", { bubbles: true }) as unknown as Event,
      )
    })
    expect(retried).toBe(1)
  })
})
