/**
 * The accounts list and the account editor in a browser DOM (happy-dom): the starting balance in a
 * currency's own smallest unit, the grouping by kind, archived and deleted accounts, and what a
 * viewer may not touch.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render, type VNode } from "preact"
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"
import { AccountKind } from "@domain/accounts"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import {
  AccountEditorScreen,
  type AccountEditorScreenProps,
  type AccountFormValue,
} from "./account-editor-screen.tsx"
import { type AccountRow, AccountsScreen, type AccountsScreenProps } from "./accounts-screen.tsx"

const window = new Window({ url: "http://app.localhost/" })
const own = {
  document: globalThis.document,
  FormData: globalThis.FormData,
  location: globalThis.location,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  // Preact draws into `document`; a form is read with the DOM's own FormData, a link is routed
  // only on the page's own origin, and a dropdown reads styles.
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

async function mount(node: VNode): Promise<void> {
  root = document.createElement("div")
  document.body.append(root)
  await act(() => render(node, root!))
}

function find<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector(selector)
  if (!element) throw new Error(`nothing matches ${selector}`)
  return element as unknown as T
}

function count(selector: string): number {
  return document.querySelectorAll(selector).length
}

/** Types `value` into a field the way a person does: the value changes, then `input` fires. */
async function type(selector: string, value: string): Promise<void> {
  const field = find<HTMLInputElement>(selector)
  field.value = value
  await act(() => {
    field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event)
  })
}

const home = { id: "019a0000-0000-7000-8000-000000000001", name: "Home", canWrite: true }
const viewerOfHome = { ...home, canWrite: false }

function account(over: Partial<AccountRow> & Pick<AccountRow, "id" | "name">): AccountRow {
  return {
    kind: AccountKind.BANK,
    currency: "USD",
    startingBalance: 0,
    balance: 0,
    isDefault: false,
    archived: false,
    ...over,
  }
}

const noop = () => Promise.resolve()
const actions = { onArchive: noop, onSetDefault: noop, onDelete: noop, onRestore: noop }

const listDefaults: AccountsScreenProps = {
  group: home,
  accounts: [],
  deleted: null,
  showArchived: false,
  loading: false,
  listError: null,
  actions,
}

const NEW_FORM: AccountFormValue = {
  name: "",
  kind: AccountKind.CASH,
  currency: null,
  startingBalance: null,
  aliases: [],
}

/** The editor with its form value held in state, as the app's store holds it. */
function Editor(
  props: Partial<AccountEditorScreenProps> & { start: AccountFormValue; seen: AccountFormValue[] },
) {
  const [value, setValue] = useState(props.start)
  return (
    <AccountEditorScreen
      group={home}
      loading={false}
      notFound={false}
      account={null}
      errors={{ name: null, currency: null, form: null }}
      saving={false}
      dirty={false}
      {...props}
      value={value}
      onChange={(next) => {
        props.seen.push(next)
        setValue(next)
      }}
    />
  )
}

const BALANCE = "[data-e2e=account-starting-balance] input[type=text]"
const CURRENCY = "[data-e2e=account-currency-field] input"
const BALANCE_STATUS = "[data-e2e=account-starting-balance] [role=status]"

describe("AccountEditorScreen", () => {
  for (
    const [currency, typed, stored] of [
      ["JPY", "500", 500],
      ["USD", "12.34", 1234],
      ["BHD", "1.234", 1234],
    ] as const
  ) {
    it(`stores ${typed} ${currency} as ${stored} in the currency's smallest unit`, async () => {
      const seen: AccountFormValue[] = []
      await mount(<Editor start={{ ...NEW_FORM, currency }} seen={seen} />)

      await type(BALANCE, typed)

      expect(seen.at(-1)?.startingBalance).toBe(stored)
      expect(find(BALANCE_STATUS).textContent).toBe("")
    })
  }

  it("refuses a fraction of a yen, says why, and keeps the last good amount", async () => {
    const seen: AccountFormValue[] = []
    await mount(<Editor start={{ ...NEW_FORM, currency: "JPY" }} seen={seen} />)
    await type(BALANCE, "5")

    await type(BALANCE, "5.5")

    expect(seen.map((value) => value.startingBalance)).toEqual([5])
    expect(find(BALANCE_STATUS).textContent).toBe("JPY has no cents: type a whole amount.")
  })

  it("refuses a third decimal in dollars", async () => {
    const seen: AccountFormValue[] = []
    await mount(<Editor start={{ ...NEW_FORM, currency: "USD" }} seen={seen} />)

    await type(BALANCE, "1.234")

    expect(seen).toEqual([])
    expect(find(BALANCE_STATUS).textContent).not.toBe("")
  })

  /** Picks `code` in the currency field the way a person does: types it, then presses Enter. */
  async function pickCurrency(code: string): Promise<void> {
    await type(CURRENCY, code)
    await act(() => {
      find(CURRENCY).dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event,
      )
    })
  }

  it("clears 12.34 dollars and says why when the currency becomes the yen, never showing 1,234", async () => {
    const seen: AccountFormValue[] = []
    await mount(<Editor start={{ ...NEW_FORM, currency: "USD" }} seen={seen} />)
    await type(BALANCE, "12.34")

    await pickCurrency("JPY")

    expect(seen.at(-1)).toMatchObject({ currency: "JPY", startingBalance: null })
    expect(find<HTMLInputElement>(BALANCE).value).toBe("")
    expect(document.body.textContent).toContain(
      "$12.34 does not fit JPY, so the starting balance was cleared. Type it again.",
    )

    await type(BALANCE, "12")

    expect(document.body.textContent).not.toContain("does not fit")
  })

  it("ties the cleared-balance message to the balance input, so a screen reader hears it on focus", async () => {
    await mount(<Editor start={{ ...NEW_FORM, currency: "USD" }} seen={[]} />)
    await type(BALANCE, "12.34")

    await pickCurrency("JPY")

    const input = find<HTMLInputElement>(BALANCE)
    const described = (input.getAttribute("aria-describedby") ?? "").split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
    expect(
      described.some((text) =>
        text.endsWith(`12.34 does not fit JPY, so the starting balance was cleared. Type it again.`)
      ),
    ).toBe(true)
    expect(input.getAttribute("aria-invalid")).toBe("true")
    expect(find(`label[for="${input.id}"]`).textContent).toContain("Starting balance")
  })

  for (
    const [from, typed, to, shown, stored] of [
      ["USD", "12.00", "JPY", "12", 12],
      ["JPY", "500", "USD", "500.00", 50000],
    ] as const
  ) {
    it(`keeps ${typed} ${from} as ${shown} when the currency becomes ${to}`, async () => {
      const seen: AccountFormValue[] = []
      await mount(<Editor start={{ ...NEW_FORM, currency: from }} seen={seen} />)
      await type(BALANCE, typed)

      await pickCurrency(to)

      expect(seen.at(-1)).toMatchObject({ currency: to, startingBalance: stored })
      expect(find<HTMLInputElement>(BALANCE).value).toBe(shown)
      expect(document.body.textContent).not.toContain("does not fit")
    })
  }

  it("keeps the starting balance empty and disabled until a currency is chosen, even when it holds 0", async () => {
    await mount(<Editor start={{ ...NEW_FORM, startingBalance: 0 }} seen={[]} />)

    expect(find<HTMLInputElement>(BALANCE).disabled).toBe(true)
    expect(find<HTMLInputElement>(BALANCE).value).toBe("")
    expect(document.body.textContent).toContain("Choose a currency first")
  })

  const CRYPTO_FORM: AccountFormValue = { ...NEW_FORM, kind: AccountKind.CRYPTO, currency: "BTC" }

  it("stores 0.5 BTC as 50000000 and refuses a ninth decimal (R2)", async () => {
    const seen: AccountFormValue[] = []
    await mount(<Editor start={CRYPTO_FORM} seen={seen} />)

    await type(BALANCE, "0.5")
    await type(BALANCE, "0.123456789")

    expect(seen.map((value) => value.startingBalance)).toEqual([50_000_000])
    expect(find(BALANCE_STATUS).textContent).toBe("BTC takes at most 8 decimals.")
  })

  it("refuses a BTC balance past the safe bound with a message, never a rounded amount (R3)", async () => {
    const seen: AccountFormValue[] = []
    await mount(<Editor start={CRYPTO_FORM} seen={seen} />)

    await type(BALANCE, "90071992.54740991")
    await type(BALANCE, "90071992.54740992")

    expect(seen.map((value) => value.startingBalance)).toEqual([Number.MAX_SAFE_INTEGER])
    expect(find(BALANCE_STATUS).textContent).toBe("Type an amount, like 12.34.")
  })

  /** The codes the open currency picker lists for `query`. */
  async function offered(query: string): Promise<string[]> {
    await type(CURRENCY, query)
    return Array.from(document.querySelectorAll("[role=option]"), (option) => option.textContent!)
  }

  it("offers only the listed coins on a crypto account, and only ISO currencies on any other", async () => {
    await mount(<Editor start={{ ...CRYPTO_FORM, currency: null }} seen={[]} />)
    expect((await offered("Bitcoin")).join()).toContain("BTC")
    expect(await offered("Euro")).toEqual([])
    await act(() => render(null, root!))

    await mount(<Editor start={NEW_FORM} seen={[]} />)
    expect((await offered("Euro")).join()).toContain("EUR")
    expect(await offered("Bitcoin")).toEqual([])
  })

  /** Picks `kind` in the kind select the way a person does. */
  async function pickKind(kind: AccountKind): Promise<void> {
    const select = find<HTMLSelectElement>("[data-e2e=account-kind]")
    select.value = String(kind)
    await act(() => {
      select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event)
    })
  }

  it("empties a currency and its amount that the new kind cannot hold, and keeps one it can", async () => {
    const seen: AccountFormValue[] = []
    await mount(
      <Editor start={{ ...NEW_FORM, currency: "USD", startingBalance: 1234 }} seen={seen} />,
    )

    await pickKind(AccountKind.BANK)
    expect(seen.at(-1)).toMatchObject({
      kind: AccountKind.BANK,
      currency: "USD",
      startingBalance: 1234,
    })

    await pickKind(AccountKind.CRYPTO)
    expect(seen.at(-1)).toMatchObject({
      kind: AccountKind.CRYPTO,
      currency: null,
      startingBalance: null,
    })
  })

  it("shows a viewer the account read-only, with no Save and no menu", async () => {
    const saved = account({
      id: "019a0000-0000-7000-8000-0000000000a1",
      name: "Wallet",
      currency: "EUR",
      startingBalance: 1000,
      balance: 1000,
    })
    await mount(
      <Editor
        group={viewerOfHome}
        account={saved}
        dirty
        start={{
          name: "Wallet",
          kind: AccountKind.BANK,
          currency: "EUR",
          startingBalance: 1000,
          aliases: [],
        }}
        seen={[]}
      />,
    )

    expect(find("[data-e2e=account-name-input]").closest("fieldset")?.hasAttribute("disabled"))
      .toBe(true)
    expect(count("[data-e2e=account-save]")).toBe(0)
    expect(count("[data-e2e=account-editor-menu]")).toBe(0)
    expect(count("[data-e2e=account-read-only]")).toBe(1)
  })

  it("hides a saved asset's starting balance and offers Update value with its key instead", async () => {
    const car = account({
      id: "019a0000-0000-7000-8000-0000000000a2",
      name: "Car",
      kind: AccountKind.ASSET,
      currency: "EUR",
      startingBalance: 900000,
      balance: 900000,
    })
    let asked = 0
    await mount(
      <Editor
        account={car}
        start={{
          name: "Car",
          kind: AccountKind.ASSET,
          currency: "EUR",
          startingBalance: 900000,
          aliases: [],
        }}
        seen={[]}
        onUpdateValue={() => void asked++}
        valueKey
      />,
    )

    expect(count("[data-e2e=account-starting-balance]")).toBe(0)
    const action = find("[data-e2e=account-update-value]")
    expect(action.getAttribute("aria-keyshortcuts")).toBe("U")
    await act(() => {
      action.dispatchEvent(new window.MouseEvent("click", { bubbles: true }) as unknown as Event)
    })
    expect(asked).toBe(1)
  })

  it("asks a new asset for its value now, with the hint under the field", async () => {
    await mount(<Editor start={{ ...NEW_FORM, kind: AccountKind.ASSET }} seen={[]} />)

    const field = find("[data-e2e=account-starting-balance]")
    expect(field.querySelector("label")?.textContent).toContain("Value now")
    expect(count("[data-e2e=account-update-value]")).toBe(0)
  })

  it("adds an alias typed into Also known as, with the hint under it, and names each remove button for the alias", async () => {
    const seen: AccountFormValue[] = []
    await mount(<Editor start={{ ...NEW_FORM, name: "Cash", aliases: ["Wallet"] }} seen={seen} />)
    const field = find("[data-e2e=account-aliases]")
    expect(field.textContent).toContain("Also known as")
    expect(field.textContent).toContain("Search finds the account by them too.")

    await type("#account-aliases", "Наличка,")

    expect(seen.at(-1)?.aliases).toEqual(["Wallet", "Наличка"])
    const removes = [...field.querySelectorAll("button")].map((button) =>
      (button.getAttribute("aria-label") ?? "").replace(/[\u2068\u2069]/g, "")
    )
    expect(removes).toEqual(["Remove alias Wallet", "Remove alias Наличка"])
  })

  it("puts an alias refusal under Also known as and marks the field invalid", async () => {
    await mount(
      <Editor
        start={{ ...NEW_FORM, name: "Cash" }}
        errors={{ name: null, aliases: "Keep it to 20 items.", currency: null, form: null }}
        seen={[]}
      />,
    )
    expect(find("[data-e2e=account-aliases]").textContent).toContain("Keep it to 20 items.")
    expect(find("#account-aliases").getAttribute("aria-invalid")).toBe("true")
  })

  it("shows a viewer the aliases as plain text, never as markup", async () => {
    const markup = `<img src=x onerror="alert(1)">`
    await mount(
      <Editor
        group={viewerOfHome}
        account={account({ id: "019a0000-0000-7000-8000-0000000000a2", name: "Cash" })}
        start={{ ...NEW_FORM, name: "Cash", currency: "USD", aliases: ["Card", markup] }}
        seen={[]}
      />,
    )
    const field = find("[data-e2e=account-aliases]")
    expect(field.textContent).toContain(markup)
    expect(field.querySelector("img")).toBe(null)
    expect(field.querySelector("input, button")).toBe(null)
  })

  it("wraps a long account name in the title to two lines instead of cutting it, and keeps the full name as its tooltip", async () => {
    const name = "Joint savings account for the summer holiday in Portugal"
    const saved = account({ id: "019a0000-0000-7000-8000-0000000000a2", name, currency: "EUR" })
    await mount(
      <Editor
        account={saved}
        start={{ name, kind: AccountKind.BANK, currency: "EUR", startingBalance: 0, aliases: [] }}
        seen={[]}
      />,
    )

    const title = find("[data-e2e=account-title]")
    expect(title.getAttribute("title")).toBe(name)
    expect(title.textContent).toBe(name)
    const text = title.firstElementChild!
    expect(text.className).toMatch(/\bline-clamp-2\b/)
    expect(text.className).not.toMatch(/\btruncate\b/)
    // `block` sets a display of its own, which overrides the clamp's: the name would run past two
    // lines.
    expect(text.className).not.toMatch(/\bblock\b/)
  })
})

describe("AccountsScreen", () => {
  const wallet = account({
    id: "019a0000-0000-7000-8000-0000000000b1",
    name: "Wallet",
    kind: AccountKind.CASH,
    currency: "JPY",
    balance: 500,
  })
  const checking = account({
    id: "019a0000-0000-7000-8000-0000000000b2",
    name: "Checking",
    kind: AccountKind.BANK,
    currency: "USD",
    balance: 1234,
    isDefault: true,
  })
  const dinars = account({
    id: "019a0000-0000-7000-8000-0000000000b3",
    name: "Dinars",
    kind: AccountKind.BANK,
    currency: "BHD",
    balance: 1234,
  })
  const loan = account({
    id: "019a0000-0000-7000-8000-0000000000b4",
    name: "Loan",
    kind: AccountKind.LIABILITY,
    currency: "EUR",
    balance: -50000,
  })
  const old = account({
    id: "019a0000-0000-7000-8000-0000000000b5",
    name: "Old card",
    kind: AccountKind.CARD,
    currency: "USD",
    archived: true,
  })

  it("shows 500 yen, 12.34 dollars and 1.234 dinars back exactly from their smallest units", async () => {
    await mount(<AccountsScreen {...listDefaults} accounts={[wallet, checking, dinars]} />)

    const balance = (id: string) =>
      find(`[data-e2e=account-${id}] [data-e2e=account-balance]`).textContent
    expect(balance(wallet.id)).toContain("500")
    expect(balance(wallet.id)).not.toContain("500.")
    expect(balance(checking.id)).toContain("12.34")
    expect(balance(dinars.id)).toContain("1.234")
  })

  it("shows a coin's balance with its 8 decimals: 50000000 BTC units is 0.50000000", async () => {
    const coins = account({
      id: "019a0000-0000-7000-8000-0000000000b6",
      name: "Cold wallet",
      kind: AccountKind.CRYPTO,
      currency: "BTC",
      balance: 50_000_000,
    })
    await mount(<AccountsScreen {...listDefaults} accounts={[coins]} />)

    expect(find(`[data-e2e=account-${coins.id}] [data-e2e=account-balance]`).textContent)
      .toContain("0.50000000")
  })

  it("groups accounts by kind in a fixed order, cash first and liabilities last, and marks the default", async () => {
    await mount(<AccountsScreen {...listDefaults} accounts={[loan, dinars, wallet, checking]} />)

    const lists = [...document.querySelectorAll("[data-e2e^=account-list-]")]
      .map((list) => list.getAttribute("data-e2e"))
    expect(lists).toEqual([
      `account-list-${AccountKind.CASH}`,
      `account-list-${AccountKind.BANK}`,
      `account-list-${AccountKind.LIABILITY}`,
    ])
    expect(find(`[data-e2e=account-${checking.id}]`).textContent).toContain("Default")
    expect(find(`[data-e2e=account-${dinars.id}]`).textContent).not.toContain("Default")
  })

  it("hides archived accounts until asked, and says so when every account is archived", async () => {
    await mount(<AccountsScreen {...listDefaults} accounts={[old]} />)
    expect(count(`[data-e2e=account-${old.id}]`)).toBe(0)
    expect(document.body.textContent).toContain("Every account is archived.")

    await act(() =>
      render(<AccountsScreen {...listDefaults} accounts={[old]} showArchived />, root!)
    )
    expect(find(`[data-e2e=account-${old.id}]`).textContent).toContain("Archived")
  })

  it("puts the Default and Archived badges on the currency line, so the name keeps its own line and wraps to two", async () => {
    const long = account({
      id: "019a0000-0000-7000-8000-0000000000b9",
      name: "Main account for the household's everyday spending",
      currency: "EUR",
      isDefault: true,
      archived: true,
    })
    await mount(<AccountsScreen {...listDefaults} accounts={[long]} showArchived />)

    const row = `[data-e2e=account-${long.id}]`
    const name = find(`${row} [data-e2e=account-name]`)
    expect(name.className).toMatch(/\bline-clamp-2\b/)
    expect(name.className).not.toMatch(/\btruncate\b/)
    // Nothing else shares the name's line: the badges sit with the currency code under it.
    expect(name.textContent).toBe(long.name)
    const meta = find(`${row} [data-e2e=account-meta]`)
    // The name sits in a column with the value date, and the meta line follows that column.
    expect(name.parentElement?.nextElementSibling === meta).toBe(true)
    expect(meta.textContent).toContain("EUR")
    expect(meta.textContent).toContain("Default")
    expect(meta.textContent).toContain("Archived")
    expect(meta.contains(name)).toBe(false)
  })

  it("marks an archived row by its badge and a muted name, never by fading the row's text", async () => {
    await mount(<AccountsScreen {...listDefaults} accounts={[old, wallet]} showArchived />)

    // Every text the row shows, and each element between it and the row, keeps full opacity.
    const row = find(`[data-e2e=account-${old.id}]`)
    const faded = ["account-name", "account-currency", "account-balance"].flatMap((part) => {
      const chain: string[] = []
      for (
        let at: Element | null = row.querySelector(`[data-e2e=${part}]`);
        at;
        at = at.parentElement
      ) {
        chain.push(at.getAttribute("class") ?? "")
        if (at === row) break
      }
      return chain.filter((names) => /\bopacity-/.test(names))
    })
    expect(row.textContent).toContain("Archived")
    expect(faded).toEqual([])
    const name = (id: string) => find(`[data-e2e=account-${id}] [data-e2e=account-name]`).className
    expect(name(old.id)).toMatch(/\btext-muted\b/)
    expect(name(wallet.id)).not.toMatch(/\btext-muted\b/)
  })

  it("offers one filled button on an empty list, and both buttons say Add account", async () => {
    await mount(<AccountsScreen {...listDefaults} />)

    const header = find("[data-e2e=account-new]")
    const empty = find("[data-e2e=account-new-empty]")
    expect(header.textContent).toContain("Add account")
    expect(empty.textContent).toContain("Add account")
    expect(document.body.textContent).not.toContain("New account")
    expect(count(".bg-accent-900")).toBe(1)
    expect(empty.className).not.toMatch(/\bbg-accent-900\b/)
  })

  it("gives a viewer no New button, no row menu and no links to the editor", async () => {
    await mount(
      <AccountsScreen {...listDefaults} group={viewerOfHome} accounts={[wallet, checking]} />,
    )

    expect(count("[data-e2e=account-new]")).toBe(0)
    expect(count("[data-e2e=account-menu]")).toBe(0)
    expect(count("a[data-e2e=account-name]")).toBe(0)
    expect(count("[data-e2e=accounts-read-only]")).toBe(1)
  })

  it("gives an editor a menu on every row and a link to each account's page", async () => {
    await mount(<AccountsScreen {...listDefaults} accounts={[wallet, checking]} />)

    expect(count("[data-e2e=account-menu]")).toBe(2)
    expect(find<HTMLAnchorElement>(`[data-e2e=account-${wallet.id}] a`).getAttribute("href"))
      .toBe(`/accounts/${wallet.id}`)
  })

  it("offers Update value on an asset, Update balance on a liability, and neither on a bank account", async () => {
    const car = account({
      id: "019a0000-0000-7000-8000-0000000000b6",
      name: "Car",
      kind: AccountKind.ASSET,
      currency: "EUR",
      balance: 900000,
      valueSetOn: "2026-11-20",
    })
    const opened: string[] = []
    // The date line is written in the region format: a fixed one, whatever the machine's locale.
    await mount(
      <FormatContext.Provider
        value={createFormatters({ locale: "en-GB", timeZone: "UTC", hourCycle: null })}
      >
        <AccountsScreen
          {...listDefaults}
          accounts={[car, loan, checking]}
          actions={{ ...actions, onUpdateValue: (id) => void opened.push(id) }}
        />
      </FormatContext.Provider>,
    )

    const item = (id: string) =>
      document.querySelector(`[data-e2e=account-${id}] [data-e2e=account-update-value]`)
    expect(item(car.id)?.textContent).toBe("Update value…")
    expect(item(loan.id)?.textContent).toBe("Update balance…")
    expect(item(checking.id)).toBeNull()
    expect(find(`[data-e2e=account-${car.id}] [data-e2e=account-value-date]`).textContent)
      .toBe("Value as of 20 Nov 2026")
    expect(count(`[data-e2e=account-${loan.id}] [data-e2e=account-value-date]`)).toBe(0)
    await act(() => {
      item(car.id)!.dispatchEvent(
        new window.MouseEvent("click", { bubbles: true }) as unknown as Event,
      )
    })
    expect(opened).toEqual([car.id])
  })

  it("lists deleted accounts in the trash with Restore, and hands the restore to the app", async () => {
    const restored: string[] = []
    await mount(
      <AccountsScreen
        {...listDefaults}
        accounts={[wallet]}
        deleted={[loan]}
        actions={{ ...actions, onRestore: (id) => Promise.resolve(void restored.push(id)) }}
      />,
    )

    expect(count(`[data-e2e=account-trash] [data-e2e=account-${loan.id}]`)).toBe(1)
    expect(count(`[data-e2e=account-${wallet.id}]`)).toBe(0)
    await act(() => {
      find("[data-e2e=account-restore]").dispatchEvent(
        new window.MouseEvent("click", { bubbles: true }) as unknown as Event,
      )
    })
    expect(restored).toEqual([loan.id])
  })

  it("names the account limit when a plan caps accounts, and asks for a plan when the cap is 0", async () => {
    const refusal = {
      code: "PLAN_LIMIT_REACHED" as const,
      entitlement: "maxAccounts" as const,
      limit: 2,
      canUpgrade: true,
    }
    await mount(<AccountsScreen {...listDefaults} listPlan={refusal} />)
    const notice = find("[data-e2e=plan-refusal]")
    expect(notice.textContent).toContain("This group has reached its account limit")
    expect(notice.textContent).toContain("Its plan allows up to 2 accounts.")

    await mount(<AccountsScreen {...listDefaults} listPlan={{ ...refusal, limit: 0 }} />)
    expect(document.querySelectorAll("[data-e2e=plan-refusal]")[1].textContent).toContain(
      "This group has no paid plan",
    )
  })
})
