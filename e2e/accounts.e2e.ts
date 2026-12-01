import { type APIRequestContext, type Page } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { openAccounts } from "./fixtures/groups.ts"
import { payForGroup, signUpWithCode } from "./fixtures/sign-up.ts"

const apiBase = "http://app.localhost"
const headers = { origin: apiBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"

const VIEWER = 1

interface ServerAccount {
  id: string
  name: string
  currency: string
  startingBalance: number
  balance: number
  archivedAt: string | null
  aliases: string[]
}

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${apiBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

async function signUp(request: APIRequestContext, email: string): Promise<void> {
  const response = await signUpWithCode(request, `${apiBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(response.ok(), await response.text()).toBe(true)
}

async function signInOnline(page: Page, email: string): Promise<void> {
  await signIn(page, email, password)
  await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")
}

/**
 * Creates a household as the page's user, on the paid plan when the free plan allows nothing;
 * `viewer`, when given, joins it as a viewer.
 */
async function household(
  owner: Page,
  request: APIRequestContext,
  name: string,
  viewer?: string,
): Promise<string> {
  const groupId = uuidV7()
  const created = await owner.request.post(`${apiBase}/api/groups`, {
    headers,
    data: { id: groupId, name },
  })
  expect(created.status(), await created.text()).toBe(201)
  await payForGroup(owner.request, apiBase, groupId)
  if (viewer) {
    const added = await request.post(`${apiBase}/api/test/add-member`, {
      data: { login: viewer, groupId, role: VIEWER },
    })
    expect(added.status(), await added.text()).toBe(200)
  }
  return groupId
}

async function serverAccounts(page: Page, groupId: string): Promise<ServerAccount[]> {
  const response = await page.request.get(`${apiBase}/api/groups/${groupId}/accounts`)
  expect(response.ok(), await response.text()).toBe(true)
  return (await response.json()).accounts
}

/** Fills the open editor: a name, a currency picked by its code, and a starting balance. */
async function fillAccount(
  page: Page,
  { name, currency, balance }: { name: string; currency?: string; balance?: string },
): Promise<void> {
  await page.locator("[data-e2e=account-name-input]").fill(name)
  if (currency) {
    const field = page.locator("[data-e2e=account-currency-field] input")
    await field.fill(currency)
    await field.press("Enter")
  }
  if (balance !== undefined) {
    await page.locator("[data-e2e=account-starting-balance] input[type=text]").fill(balance)
  }
}

const ACCOUNT_URL = /\/accounts\/[0-9a-f-]{36}$/

/** Saves the open editor and goes back to the list. */
async function saveAndBack(page: Page): Promise<void> {
  await page.locator("[data-e2e=account-save]").click()
  await expect(page).toHaveURL(ACCOUNT_URL)
  await expect(page.locator("[data-e2e=account-save]")).toHaveCount(0)
  await page.locator("[data-e2e=page-back]").click()
  await expect(page).toHaveURL("/accounts")
}

/** Creates an account from the list's New account; the created account's page replaces the
 * create page, and the test goes back to the list from there. */
async function createAccount(
  page: Page,
  account: { name: string; currency: string; balance: string },
): Promise<void> {
  await page.locator("[data-e2e=account-new]").click()
  await expect(page).toHaveURL("/accounts/new")
  await fillAccount(page, account)
  await saveAndBack(page)
}

test.describe("accounts", () => {
  test.describe.configure({ timeout: 90_000 })

  test("an account created, edited and archived by the owner shows in a viewer's open tab without a reload, and the viewer gets no way to change it", async ({ browser, request }) => {
    const owner = "e2e_accounts_live_owner@example.com"
    const viewer = "e2e_accounts_live_viewer@example.com"
    const baseURL = test.info().project.use.baseURL
    for (const email of [owner, viewer]) await cleanup(request, email)
    const ownerContext = await browser.newContext({ baseURL })
    const viewerContext = await browser.newContext({ baseURL })
    try {
      for (const email of [owner, viewer]) await signUp(request, email)
      const ownerPage = await ownerContext.newPage()
      await signInOnline(ownerPage, owner)
      const groupId = await household(ownerPage, request, "Money team", viewer)

      // The viewer's tab counts its page loads, so a reload, which would read the accounts on its
      // own, fails the test instead of passing it.
      const viewerPage = await viewerContext.newPage()
      let viewerLoads = 0
      viewerPage.on("load", () => viewerLoads++)
      await signInOnline(viewerPage, viewer)
      await openAccounts(viewerPage, "Money team")
      await expect(viewerPage.locator("[data-e2e=accounts-read-only]")).toBeVisible()
      await expect(viewerPage.locator("[data-e2e=account-new]")).toHaveCount(0)
      const loadsBefore = viewerLoads
      const viewerNames = viewerPage.locator("[data-e2e=account-name]")

      await openAccounts(ownerPage, "Money team")
      await createAccount(ownerPage, { name: "Wallet", currency: "EUR", balance: "25.50" })
      const ownerNames = ownerPage.locator("[data-e2e=account-name]")
      await expect(ownerNames).toHaveText(["Wallet"])
      await expect(viewerNames).toHaveText(["Wallet"], { timeout: 5_000 })
      await expect(viewerPage.locator("[data-e2e=account-balance]")).toContainText("25.50")
      // The viewer's row is text, with no menu and no link to the editor.
      await expect(viewerPage.locator("a[data-e2e=account-name]")).toHaveCount(0)
      await expect(viewerPage.locator("[data-e2e=account-menu]")).toHaveCount(0)

      // Edit: the name and the starting balance, and the balance follows.
      await ownerPage.getByRole("link", { name: "Wallet" }).click()
      await expect(ownerPage).toHaveURL(ACCOUNT_URL)
      const accountPath = new URL(ownerPage.url()).pathname
      await fillAccount(ownerPage, { name: "Shared wallet", balance: "30" })
      await saveAndBack(ownerPage)
      await expect(ownerNames).toHaveText(["Shared wallet"])
      await expect(viewerNames).toHaveText(["Shared wallet"], { timeout: 5_000 })
      await expect(viewerPage.locator("[data-e2e=account-balance]")).toContainText("30.00")

      // The viewer opening the account's address gets it read-only: no Save, no menu.
      const peek = await viewerContext.newPage()
      await peek.goto(accountPath)
      await expect(peek.locator("[data-e2e=account-read-only]")).toBeVisible()
      await expect(peek.locator("[data-e2e=account-name-input]")).toBeDisabled()
      await expect(peek.locator("[data-e2e=account-save]")).toHaveCount(0)
      await expect(peek.locator("[data-e2e=account-editor-menu]")).toHaveCount(0)
      await peek.close()

      // Archive from the row's menu: the account leaves both lists and keeps its balance.
      await ownerPage.locator("[data-e2e=account-menu]").click()
      await ownerPage.locator("[data-e2e=account-archive]").click()
      await expect(ownerNames).toHaveCount(0)
      await expect(viewerNames).toHaveCount(0, { timeout: 5_000 })
      await expect(viewerPage.getByText("Every account is archived.")).toBeVisible()
      const [archived] = await serverAccounts(ownerPage, groupId)
      expect(archived.archivedAt).not.toBe(null)
      expect(archived.balance).toBe(3000)

      expect(viewerLoads).toBe(loadsBefore)
    } finally {
      await ownerContext.close()
      await viewerContext.close()
      for (const email of [owner, viewer]) await cleanup(request, email)
    }
  })

  test("the household total follows a new account, a currency with no rate and a change of the main currency in a viewer's open tab", async ({ browser, request }) => {
    const owner = "e2e_accounts_total_owner@example.com"
    const viewer = "e2e_accounts_total_viewer@example.com"
    const baseURL = test.info().project.use.baseURL
    for (const email of [owner, viewer]) await cleanup(request, email)
    const ownerContext = await browser.newContext({ baseURL })
    const viewerContext = await browser.newContext({ baseURL })
    try {
      for (const email of [owner, viewer]) await signUp(request, email)
      const ownerPage = await ownerContext.newPage()
      await signInOnline(ownerPage, owner)
      const groupId = await household(ownerPage, request, "Total team", viewer)

      const viewerPage = await viewerContext.newPage()
      let viewerLoads = 0
      viewerPage.on("load", () => viewerLoads++)
      await signInOnline(viewerPage, viewer)
      await openAccounts(viewerPage, "Total team")
      const loadsBefore = viewerLoads
      // No accounts, no card.
      await expect(viewerPage.locator("[data-e2e=accounts-total]")).toHaveCount(0)
      const amount = viewerPage.locator("[data-e2e=accounts-total-amount]")
      const leftOut = viewerPage.locator("[data-e2e=accounts-total-left-out]")

      // An account in the main currency (the euro by default): the total is exact.
      await openAccounts(ownerPage, "Total team")
      await createAccount(ownerPage, { name: "Wallet", currency: "EUR", balance: "25.50" })
      await expect(amount).toHaveText(/^.?€25\.50.?$/, { timeout: 5_000 })
      await expect(viewerPage.locator("[data-e2e=accounts-total-rates]")).toHaveCount(0)

      // The test stack stores no rate for the lari: the account is left out and named.
      await createAccount(ownerPage, { name: "Lari", currency: "GEL", balance: "100" })
      await expect(leftOut).toHaveText("Leaves out 1 account: no exchange rate for GEL yet.", {
        timeout: 5_000,
      })
      await expect(amount).toHaveText(/^.?€25\.50.?$/)

      // The owner makes the lari the main currency from the checklist's link: now the euros have
      // no rate. The dialog opens with the field focused, and marks the lari as having no rate.
      await ownerPage.goto(`/groups/${groupId}?currency=choose`)
      const field = ownerPage.locator("[data-e2e=group-currency-field] input")
      await expect(field).toBeFocused()
      await expect(ownerPage).toHaveURL(new RegExp(`/groups/${groupId}$`))
      await field.fill("GEL")
      await expect(ownerPage.getByRole("option").first()).toContainText("No daily rate here")
      await field.press("Enter")
      await ownerPage.locator("[data-e2e=group-currency-use]").click()
      await expect(ownerPage.locator("[data-e2e=group-currency-saved]")).toBeVisible()
      await expect(ownerPage.locator("[data-e2e=group-currency-value]")).toContainText("GEL")
      await expect(ownerPage.locator("[data-e2e=group-currency-change]")).toBeFocused()
      await expect(leftOut).toHaveText("Leaves out 1 account: no exchange rate for EUR yet.", {
        timeout: 5_000,
      })
      await expect(amount).toContainText("100.00")
      await expect(amount).not.toContainText("about")

      expect(viewerLoads).toBe(loadsBefore)
    } finally {
      await ownerContext.close()
      await viewerContext.close()
      for (const email of [owner, viewer]) await cleanup(request, email)
    }
  })

  test("500 yen, 12.34 dollars and 1.234 dinars typed in the editor are stored in each currency's smallest unit and shown back exactly", async ({ browser, request }) => {
    const user = "e2e_accounts_units@example.com"
    await cleanup(request, user)
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
    try {
      await signUp(request, user)
      const page = await context.newPage()
      await signInOnline(page, user)
      const groupId = await household(page, request, "Three currencies")
      await openAccounts(page, "Three currencies")

      await createAccount(page, { name: "Yen", currency: "JPY", balance: "500" })
      await createAccount(page, { name: "Dollars", currency: "USD", balance: "12.34" })
      await createAccount(page, { name: "Dinars", currency: "BHD", balance: "1.234" })

      const stored = Object.fromEntries(
        (await serverAccounts(page, groupId)).map((a) => [a.currency, a.startingBalance]),
      )
      expect(stored).toEqual({ JPY: 500, USD: 1234, BHD: 1234 })
      const balance = (name: string) =>
        page.locator("li", { has: page.getByRole("link", { name, exact: true }) })
          .locator("[data-e2e=account-balance]")
      await expect(balance("Yen")).toContainText("500")
      await expect(balance("Yen")).not.toContainText("500.")
      await expect(balance("Dollars")).toContainText("12.34")
      await expect(balance("Dinars")).toContainText("1.234")

      // The editor shows the dinars back with all three decimals, and refuses a fourth.
      await page.getByRole("link", { name: "Dinars", exact: true }).click()
      const amount = page.locator("[data-e2e=account-starting-balance] input[type=text]")
      await expect(amount).toHaveValue("1.234")
      await amount.fill("1.2345")
      await expect(page.locator("[data-e2e=account-starting-balance] [role=status]")).not
        .toBeEmpty()
    } finally {
      await context.close()
      await cleanup(request, user)
    }
  })
  test("a long unbroken alias is saved and leaves the editor without sideways scroll on a 390 px phone", async ({ page, request }) => {
    const owner = "e2e_accounts_long_alias@example.com"
    await cleanup(request, owner)
    try {
      await signUp(request, owner)
      await signInOnline(page, owner)
      const groupId = await household(page, request, "Long aliases")
      await openAccounts(page, "Long aliases")
      await page.setViewportSize({ width: 390, height: 800 })
      await page.locator("[data-e2e=account-new]").click()
      await fillAccount(page, { name: "W".repeat(60), currency: "EUR", balance: "0" })
      const long = "Hauptgirokonto".repeat(4)
      const aliases = page.locator("#account-aliases")
      for (const alias of ["card", "Наличка", long]) {
        await aliases.fill(alias)
        await aliases.press("Enter")
      }
      await expect(page.locator("[data-e2e=account-aliases] li")).toHaveCount(3)
      expect(await page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(390)
      await saveAndBack(page)
      const [stored] = await serverAccounts(page, groupId)
      expect(stored.aliases).toEqual(["card", "Наличка", long])
    } finally {
      await cleanup(request, owner)
    }
  })

  test("a crypto account offers only coins, stores 0.5 BTC as 50000000 and lists it with 8 decimals", async ({ browser, request }) => {
    const user = "e2e_accounts_crypto@example.com"
    await cleanup(request, user)
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
    try {
      await signUp(request, user)
      const page = await context.newPage()
      await signInOnline(page, user)
      const groupId = await household(page, request, "Coins")
      await openAccounts(page, "Coins")

      await page.locator("[data-e2e=account-new]").click()
      await expect(page).toHaveURL("/accounts/new")
      await page.locator("[data-e2e=account-kind]").selectOption({ label: "Crypto" })
      const currency = page.locator("[data-e2e=account-currency-field] input")
      await currency.fill("Euro")
      // The kind select has options of its own, so only the currency field's are counted.
      const offered = page.locator("[data-e2e=account-currency-field]").getByRole("option")
      await expect(offered).toHaveCount(0)
      await currency.fill("Bitcoin")
      await expect(offered).toHaveCount(1)
      await fillAccount(page, { name: "Cold wallet", currency: "BTC", balance: "0.5" })
      await saveAndBack(page)

      const [stored] = await serverAccounts(page, groupId)
      expect(stored).toMatchObject({ kind: 7, currency: "BTC", startingBalance: 50_000_000 })
      await expect(
        page.locator("li", { has: page.getByRole("link", { name: "Cold wallet", exact: true }) })
          .locator("[data-e2e=account-balance]"),
      ).toContainText("0.50000000")
    } finally {
      await context.close()
      await cleanup(request, user)
    }
  })

  test("0.01 BTC bought for €600 with a transfer from a euro account shows in the total at today's coin price, with its date and CoinGecko's credit", async ({ browser, request }) => {
    const user = "e2e_accounts_crypto_buy@example.com"
    await cleanup(request, user)
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
    try {
      // No development stack has a CoinGecko key: the price is stored the way the daily fetch would.
      const today = new Date().toISOString().slice(0, 10)
      const priced = await request.post(`${apiBase}/api/test/coin-price`, {
        data: { coin: "BTC", price: "60000", date: today },
      })
      expect(priced.status(), await priced.text()).toBe(200)
      await signUp(request, user)
      const page = await context.newPage()
      await signInOnline(page, user)
      const groupId = await household(page, request, "Coin purchase")
      await openAccounts(page, "Coin purchase")

      await createAccount(page, { name: "Euros", currency: "EUR", balance: "1000" })
      await page.locator("[data-e2e=account-new]").click()
      await expect(page).toHaveURL("/accounts/new")
      await page.locator("[data-e2e=account-kind]").selectOption({ label: "Crypto" })
      await fillAccount(page, { name: "Bitcoin", currency: "BTC", balance: "0" })
      await saveAndBack(page)
      const ids = Object.fromEntries(
        (await serverAccounts(page, groupId)).map((account) => [account.name, account.id]),
      )

      // The purchase: a transfer with both amounts, from the list's More actions menu.
      const nav = page.getByRole("navigation", { name: "Main navigation" })
      await nav.getByRole("link", { name: "Transactions" }).click()
      await page.locator("[data-e2e=transactions-menu]").click()
      await page.locator("[data-e2e=transfer-new]").click()
      await expect(page).toHaveURL("/transfers/new")
      await page.locator("#transfer-from").selectOption(ids.Euros)
      await page.locator("#transfer-to").selectOption(ids.Bitcoin)
      await expect(page.locator("label[for=transfer-received]")).toContainText("BTC")
      await page.locator("[data-e2e=transfer-sent-field] input[type=text]").fill("600")
      await page.locator("[data-e2e=transfer-received-field] input[type=text]").fill("0.01")
      await page.locator("[data-e2e=transfer-save]").click()
      await expect(page).toHaveURL("/transactions")

      await nav.getByRole("link", { name: "Accounts" }).click()
      await expect(page).toHaveURL("/accounts")
      const balance = (name: string) =>
        page.locator("li", { has: page.getByRole("link", { name, exact: true }) })
          .locator("[data-e2e=account-balance]")
      await expect(balance("Euros")).toContainText("400.00")
      await expect(balance("Bitcoin")).toContainText("0.01000000")
      // €400.00 and 0.01 BTC at €60,000.00: about €1,000.00, at the price of today.
      await expect(page.locator("[data-e2e=accounts-total-amount]")).toHaveText(
        /^about .?€1,000\.00.?$/,
      )
      const [year, , day] = today.split("-")
      const coins = page.locator("[data-e2e=accounts-total-coins]")
      await expect(coins).toHaveText(
        new RegExp(
          `^Coin prices of \\D*${Number(day)}\\D.*${year}\\. Data provided by CoinGecko\\.$`,
        ),
      )
      await expect(coins.getByRole("link", { name: "CoinGecko" }))
        .toHaveAttribute("href", "https://www.coingecko.com")
    } finally {
      await context.close()
      await cleanup(request, user)
    }
  })

  test("a car's value updated from the list moves the net worth, splits assets from debts, and Undo puts it back", async ({ browser, request }) => {
    const user = "e2e_accounts_net_worth@example.com"
    await cleanup(request, user)
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
    try {
      await signUp(request, user)
      const page = await context.newPage()
      await signInOnline(page, user)
      const groupId = await household(page, request, "Net worth")
      await openAccounts(page, "Net worth")

      for (
        const [kind, name, balance] of [["Asset", "Car", "9000"], ["Liability", "Loan", "-12000"]]
      ) {
        await page.locator("[data-e2e=account-new]").click()
        await expect(page).toHaveURL("/accounts/new")
        await page.locator("[data-e2e=account-kind]").selectOption({ label: kind })
        await fillAccount(page, { name, currency: "EUR", balance })
        await saveAndBack(page)
      }
      const total = page.locator("[data-e2e=accounts-total]")
      await expect(total.locator("h2")).toHaveText("Net worth")
      await expect(total.locator("[data-e2e=accounts-total-amount]")).toHaveText(/-€3,000\.00/)
      await expect(total.locator("[data-e2e=accounts-total-assets]")).toHaveText(/€9,000\.00/)
      await expect(total.locator("[data-e2e=accounts-total-debts]")).toHaveText(/€12,000\.00/)

      const car = page.locator("li", { has: page.getByRole("link", { name: "Car", exact: true }) })
      await car.locator("[data-e2e=account-menu]").click()
      await car.locator("[data-e2e=account-update-value]").click()
      const dialog = page.locator("[data-e2e=account-value-dialog]")
      const amount = dialog.getByLabel("Value now")
      await expect(amount).toBeFocused()
      await amount.fill("8500")
      await expect(dialog.locator("[data-e2e=account-value-change]")).toHaveText(
        /^Change: .?-€500\.00.? from .?€9,000\.00.?$/,
      )
      await dialog.locator("[data-e2e=account-value-submit]").click()
      await expect(dialog).toBeHidden()

      await expect(car.locator("[data-e2e=account-balance]")).toContainText("8,500.00")
      await expect(car.locator("[data-e2e=account-value-date]")).toHaveText(/^Value as of /)
      await expect(total.locator("[data-e2e=accounts-total-amount]")).toHaveText(/-€3,500\.00/)
      const stored = (await serverAccounts(page, groupId)).find((one) => one.name === "Car")!
      expect([stored.startingBalance, stored.balance]).toEqual([850000, 850000])

      await page.locator("[data-e2e=account-value-undo]").click()
      await expect(car.locator("[data-e2e=account-balance]")).toContainText("9,000.00")
      await expect(total.locator("[data-e2e=accounts-total-amount]")).toHaveText(/-€3,000\.00/)
    } finally {
      await context.close()
      await cleanup(request, user)
    }
  })
})
