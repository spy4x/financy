/**
 * The "Update value" dialog in a browser DOM (happy-dom): the amount prefilled with the balance,
 * the change line as the person types, the liability's wording, and what offline refuses.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { AccountKind } from "@domain/accounts"
import type { AccountRow } from "./account-parts.tsx"
import {
  ACCOUNT_VALUE_INPUT_ID,
  AccountValueDialog,
  type AccountValueDialogProps,
} from "./account-value-dialog.tsx"

const window = new Window({ url: "http://app.localhost/" })
const own = {
  document: globalThis.document,
  FormData: globalThis.FormData,
  location: globalThis.location,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  // A form is read with the DOM's own FormData, and a dialog reads the page's style.
  Object.assign(globalThis, {
    document: window.document,
    FormData: window.FormData,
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

const CAR: AccountRow = {
  id: "019a0000-0000-7000-8000-0000000000c1",
  name: "Car",
  kind: AccountKind.ASSET,
  currency: "EUR",
  startingBalance: 900000,
  balance: 900000,
  isDefault: false,
  archived: false,
}

async function draw(props: Partial<AccountValueDialogProps> = {}): Promise<number[]> {
  const sent: number[] = []
  root = document.createElement("div")
  document.body.append(root)
  await act(() =>
    render(
      <AccountValueDialog
        account={CAR}
        pending={false}
        offline={false}
        error={null}
        onSubmit={(value) => void sent.push(value)}
        onClose={() => {}}
        {...props}
      />,
      root!,
    )
  )
  return sent
}

function find<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector(selector)
  if (!element) throw new Error(`nothing matches ${selector}`)
  return element as unknown as T
}

async function type(value: string): Promise<void> {
  const input = find<HTMLInputElement>(`#${ACCOUNT_VALUE_INPUT_ID}`)
  input.value = value
  await act(() => {
    input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event)
  })
}

describe("AccountValueDialog", () => {
  it("starts from the balance and shows the change from it as the person types", async () => {
    await draw()

    expect(find<HTMLInputElement>(`#${ACCOUNT_VALUE_INPUT_ID}`).value).toBe("9000.00")
    await type("8500")

    expect(find("[data-e2e=account-value-change]").textContent).toBe(
      "Change: ⁨-€500.00⁩ from ⁨€9,000.00⁩",
    )
    expect(find(`#${ACCOUNT_VALUE_INPUT_ID}`).getAttribute("aria-describedby"))
      .toContain("account-value-change")
  })

  it("sends the typed amount in the currency's smallest unit", async () => {
    const sent = await draw()
    await type("8500.5")

    await act(() => {
      find("[data-e2e=account-value-submit]").dispatchEvent(
        new window.MouseEvent("click", { bubbles: true }) as unknown as Event,
      )
    })

    expect(sent).toEqual([850050])
  })

  it("names a liability's amount its balance", async () => {
    await draw({ account: { ...CAR, kind: AccountKind.LIABILITY, balance: -1200000 } })

    expect(find("[data-e2e=account-value-submit]").textContent).toBe("Update balance")
  })

  it("disables Update and says why while offline", async () => {
    await draw({ offline: true })

    expect(find<HTMLButtonElement>("[data-e2e=account-value-submit]").disabled).toBe(true)
    expect(find("[data-e2e=account-value-offline]").textContent).not.toBe("")
  })
})
