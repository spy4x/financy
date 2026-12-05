import { expect, test } from "./fixtures/stack.ts"
import { expectTabStaysIn, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { payForGroup, signUpWithCode } from "./fixtures/sign-up.ts"
import { PRODUCT_NAME } from "../libs/ui/brand.ts"

/**
 * The group overview: the rail's first link opens the selected group's overview, a widget
 * hidden from its card's menu stays hidden after a reload (the layout is kept in the person's
 * preferences on the server), and "Reset layout" brings it back. A group the person is not in
 * reads as one that does not exist. The Customise dialog keeps Tab inside and, closed, gives focus
 * back to the More actions button.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"

test.describe("group overview", () => {
  test("a widget hidden from its menu stays hidden after a reload, and Reset layout shows it again", async ({ page, request }) => {
    // Under load, signing in alone can spend 60 s on its own retries of the landing page.
    test.setTimeout(150_000)
    const email = `e2e-overview-${uuidV7().slice(-8)}@example.com`
    const cleanup = async () => {
      const response = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(response.status(), await response.text()).toBe(200)
    }
    try {
      const signUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signUp.ok(), await signUp.text()).toBe(true)
      await signIn(page, email, password)

      // Under load the group and the stored layout arrive well after the page draws: each step
      // waits for the overview to say both are known, not for a card the default layout also has.
      const ready = page.locator(`[data-e2e=overview][data-layout=ready]`)
      await page.getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: "Overview" }).click()
      await ready.waitFor()
      await expect(page).toHaveURL(/\/overview\/[0-9a-f-]{36}$/)
      await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
      const added = page.locator(`[data-e2e="overview-widget-notes.added"]`)
      await expect(added).toBeVisible()
      await expect(page.locator(`[data-e2e="overview-widget-notes.total"]`)).toBeVisible()

      await page.getByRole("button", { name: "Actions for Notes added" }).click()
      await page.getByRole("menuitem", { name: "Hide widget" }).click()
      await expect(page.getByText("Notes added hidden.")).toBeVisible()
      await expect(added).toHaveCount(0)

      const overview = page.url()
      await gotoApp(page, overview, ready, () => page.reload())
      await expect(page.locator(`[data-e2e="overview-widget-notes.total"]`)).toBeVisible()
      await expect(added).toHaveCount(0)

      await page.locator("[data-e2e=overview-menu]").click()
      await page.getByRole("menuitem", { name: "Reset layout" }).click()
      await expect(added).toBeVisible()
      // The toast shows once the server saved the layout: a reload before that could lose the save.
      await expect(page.getByText("Default layout restored.")).toBeVisible()
      await gotoApp(page, overview, ready, () => page.reload())
      await expect(added).toBeVisible()

      await gotoApp(page, `/overview/${uuidV7()}`, page.getByText("This group does not exist."))
    } finally {
      await cleanup()
    }
  })

  test("Customise keeps Tab inside and gives focus back to More actions on Done, the ✕ and Escape", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-overview-${uuidV7().slice(-8)}@example.com`
    try {
      const signUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signUp.ok(), await signUp.text()).toBe(true)
      await signIn(page, email, password)
      await page.getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: "Overview" }).click()
      await expect(page.locator(`[data-e2e="overview-widget-notes.total"]`)).toBeVisible()
      await expect(page).toHaveTitle(`Overview · ${PRODUCT_NAME}`)

      const menu = page.locator("[data-e2e=overview-menu]")
      const dialog = page.locator("dialog[data-e2e=overview-customiser]")
      const open = async () => {
        await menu.click()
        await page.getByRole("menuitem", { name: "Customise overview" }).click()
        await expect(dialog).toBeVisible()
      }

      await open()
      await expectTabStaysIn(page, "dialog[data-e2e=overview-customiser]")
      await dialog.getByRole("button", { name: "Done" }).click()
      await expect(dialog).toBeHidden()
      await expect(menu).toBeFocused()

      await open()
      await dialog.getByRole("button", { name: "Close" }).click()
      await expect(dialog).toBeHidden()
      await expect(menu).toBeFocused()

      await open()
      await page.keyboard.press("Escape")
      await expect(dialog).toBeHidden()
      await expect(menu).toBeFocused()
    } finally {
      const response = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(response.status(), await response.text()).toBe(200)
    }
  })

  test("a money card opens its own household's transactions while another household is selected, with no 'No notes' card above the money", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-overview-money-${uuidV7().slice(-8)}@example.com`
    try {
      const signUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signUp.ok(), await signUp.text()).toBe(true)
      await signIn(page, email, password)

      /** Runs one operation as the signed-in person, the way the app's HTTP transport does. */
      const call = async (name: string, data: unknown) => {
        const me = await page.request.get(`${appBase}/api/auth/me`)
        const response = await page.request.post(`${appBase}/api/call/${name}`, {
          headers: {
            ...headers,
            "x-realtime-user": String((await me.json()).id),
            "idempotency-key": uuidV7(),
          },
          data,
        })
        expect(response.ok(), `${name}: ${await response.text()}`).toBe(true)
      }
      const household = async (name: string) => {
        const groupId = uuidV7()
        const created = await page.request.post(`${appBase}/api/groups`, {
          headers,
          // In UTC, the zone this spec picks its days and months in; left out, the household
          // takes the browser's zone, whose day and month differ from UTC's near midnight.
          data: { id: groupId, name, timeZone: `UTC` },
        })
        expect(created.status(), await created.text()).toBe(201)
        await payForGroup(page.request, appBase, groupId)
        return groupId
      }
      const home = await household("Home")
      const accountId = uuidV7()
      const salary = uuidV7()
      await call(`account.create`, {
        groupId: home,
        id: accountId,
        name: "Wallet",
        kind: 1,
        currency: "EUR",
        startingBalance: 0,
      })
      await call(`category.create`, {
        groupId: home,
        id: salary,
        name: "Salary",
        kind: 2,
        icon: "shopping-cart",
        color: "#16a34a",
        parentId: null,
      })
      await call(`transaction.create`, {
        groupId: home,
        id: uuidV7(),
        accountId,
        categoryId: salary,
        kind: 2,
        amount: 300_000,
        currency: "EUR",
        memo: "Salary of Home",
      })
      const work = await household("Work")
      await call(`group.select`, { groupId: work })

      const income = page.locator(`[data-e2e="overview-widget-money.income"]`)
      await gotoApp(page, `/overview/${home}`, income)
      await expect(income).toContainText("€3,000.00")
      await expect(page.locator(`[data-e2e=overview-empty-group]`)).toHaveCount(0)

      await income.getByRole("link", { name: "See income transactions" }).click()
      await expect(page).toHaveURL(/\/transactions\?kind=2&from=[\d-]+&to=[\d-]+$/)
      await expect(page.getByText("Salary of Home")).toBeVisible()
    } finally {
      const response = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(response.status(), await response.text()).toBe(200)
    }
  })

  test("the budgets card names a long category far over in dong on a phone, without sideways scrolling, and opens that month's Budgets screen of its own household", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-overview-budgets-${uuidV7().slice(-8)}@example.com`
    try {
      const signUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signUp.ok(), await signUp.text()).toBe(true)
      await page.setViewportSize({ width: 390, height: 844 })
      await signIn(page, email, password)

      /** Runs one operation as the signed-in person, the way the app's HTTP transport does. */
      const call = async (name: string, data: unknown) => {
        const me = await page.request.get(`${appBase}/api/auth/me`)
        const response = await page.request.post(`${appBase}/api/call/${name}`, {
          headers: {
            ...headers,
            "x-realtime-user": String((await me.json()).id),
            "idempotency-key": uuidV7(),
          },
          data,
        })
        expect(response.ok(), `${name}: ${await response.text()}`).toBe(true)
      }
      const household = async (name: string) => {
        const groupId = uuidV7()
        const created = await page.request.post(`${appBase}/api/groups`, {
          headers,
          // In UTC, the zone this spec picks its days and months in; left out, the household
          // takes the browser's zone, whose day and month differ from UTC's near midnight.
          data: { id: groupId, name, timeZone: `UTC` },
        })
        expect(created.status(), await created.text()).toBe(201)
        await payForGroup(page.request, appBase, groupId)
        return groupId
      }
      const home = await household("Home")
      const accountId = uuidV7()
      const supplies = uuidV7()
      await call(`account.create`, {
        groupId: home,
        id: accountId,
        name: "Ví",
        kind: 1,
        currency: "VND",
        startingBalance: 0,
      })
      await call(`category.create`, {
        groupId: home,
        id: supplies,
        name: "Groceries and household supplies for the whole family",
        kind: 1,
        icon: "shopping-cart",
        color: "#c2410c",
        parentId: null,
      })
      const month = new Date().toISOString().slice(0, 7)
      await call(`budget.set`, {
        groupId: home,
        categoryId: supplies,
        month,
        amount: 1_000_000,
        currency: "VND",
        expectedVersion: null,
      })
      await call(`transaction.create`, {
        groupId: home,
        id: uuidV7(),
        accountId,
        categoryId: supplies,
        kind: 1,
        amount: 125_000_000,
        currency: "VND",
        memo: "Supplies of Home",
      })
      const work = await household("Work")
      await call(`group.select`, { groupId: work })

      const card = page.locator(`[data-e2e="overview-widget-budgets.month"]`)
      await gotoApp(page, `/overview/${home}`, card)
      await expect(card.locator(`[data-e2e=budget-widget-sentence]`)).toHaveText(
        /^0 of 1 budget on track; .Groceries and household supplies for the whole family. is .₫124,000,000. over\.$/,
      )
      await expect(card.locator(`[data-e2e=budget-${supplies}]`).getByRole("meter")).toBeVisible()
      await expect(card.locator(`[data-e2e=budget-widget-bars]`).getByRole("button")).toHaveCount(0)
      expect(
        await page.evaluate(() =>
          document.documentElement.scrollWidth <= document.documentElement.clientWidth
        ),
      ).toBe(true)
      await card.scrollIntoViewIfNeeded()
      await page.screenshot({ path: test.info().outputPath(`overview-budgets-390.png`) })

      await card.getByRole("link", { name: "Change limits or see other months" }).click()
      await expect(page).toHaveURL(/\/budgets\??$/)
      await expect(page.locator(`[data-e2e=budget-${supplies}]`).getByRole("meter"))
        .toContainText("₫125,000,000 of ₫1,000,000")
    } finally {
      const response = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(response.status(), await response.text()).toBe(200)
    }
  })

  test("where the money went shows a long category name whole and a long dong amount on a phone, without sideways scrolling, and a row opens that category's transactions of its own household, and hides every share while a currency has no rate", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-overview-categories-${uuidV7().slice(-8)}@example.com`
    try {
      const signUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signUp.ok(), await signUp.text()).toBe(true)
      await page.setViewportSize({ width: 390, height: 844 })
      await signIn(page, email, password)

      /** Runs one operation as the signed-in person, the way the app's HTTP transport does. */
      const call = async (name: string, data: unknown) => {
        const me = await page.request.get(`${appBase}/api/auth/me`)
        const response = await page.request.post(`${appBase}/api/call/${name}`, {
          headers: {
            ...headers,
            "x-realtime-user": String((await me.json()).id),
            "idempotency-key": uuidV7(),
          },
          data,
        })
        expect(response.ok(), `${name}: ${await response.text()}`).toBe(true)
        return (await response.json()).result
      }
      const household = async (name: string) => {
        const groupId = uuidV7()
        const created = await page.request.post(`${appBase}/api/groups`, {
          headers,
          // In UTC, the zone this spec picks its days and months in; left out, the household
          // takes the browser's zone, whose day and month differ from UTC's near midnight.
          data: { id: groupId, name, timeZone: `UTC` },
        })
        expect(created.status(), await created.text()).toBe(201)
        await payForGroup(page.request, appBase, groupId)
        return groupId
      }
      const home = await household("Home")
      // In dong, so no rate is needed and no figure says "about".
      const { settings } = await call(`household.settings`, { groupId: home })
      await call(`household.updateSettings`, {
        groupId: home,
        baseCurrency: "VND",
        version: settings.version,
      })
      const accountId = uuidV7()
      await call(`account.create`, {
        groupId: home,
        id: accountId,
        name: "Ví",
        kind: 1,
        currency: "VND",
        startingBalance: 0,
      })
      const category = async (name: string, parentId: string | null = null) => {
        const id = uuidV7()
        await call(`category.create`, {
          groupId: home,
          id,
          name,
          kind: 1,
          icon: "shopping-cart",
          color: "#c2410c",
          parentId,
        })
        return id
      }
      // The longest name a category may have: 60 characters.
      const longName = "Groceries and household supplies for the whole family weekly"
      const supplies = await category(longName)
      const rice = await category("Rice", supplies)
      const rent = await category("Rent")
      const spend = (categoryId: string, amount: number, memo: string, kind = 1) =>
        call(`transaction.create`, {
          groupId: home,
          id: uuidV7(),
          accountId,
          categoryId,
          kind,
          amount,
          currency: "VND",
          memo,
        })
      await spend(supplies, 125_000_000, "Supplies of Home")
      await spend(rice, 3_000_000, "Rice of Home")
      await spend(rent, 50_000_000, "Rent of Home")
      await spend(rent, 10_000_000, "Rent refund of Home", 2)
      const work = await household("Work")
      await call(`group.select`, { groupId: work })

      const card = page.locator(`[data-e2e="overview-widget-money.categories"]`)
      await gotoApp(page, `/overview/${home}`, card)
      // 128,000,000 of 168,000,000 is 76%, rounded down; Rice counts under its parent only.
      await expect(card.locator(`[data-e2e=category-widget-sentence]`)).toHaveText(
        `Most went to ⁨${longName}⁩: 76% of the spending in your categories.`,
      )
      const rows = card.locator(`[data-e2e=category-widget-rows] tbody tr`)
      await expect(rows).toHaveCount(2)
      const first = rows.first()
      await expect(first.getByRole("link")).toHaveText(longName)
      await expect(first.locator("td").first()).toHaveText(/^.?₫128,000,000.?$/)
      await expect(rows.nth(1).getByRole("link")).toHaveText("Rent")
      // The whole name shows: its box is not cut to fewer lines than its text needs.
      const label = first.locator("th span").first()
      expect(await label.evaluate((element) => element.scrollHeight <= element.clientHeight))
        .toBe(true)
      expect(
        await page.evaluate(() =>
          document.documentElement.scrollWidth <= document.documentElement.clientWidth
        ),
      ).toBe(true)
      // The row is the link's touch target: at least 44 px high.
      expect((await first.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
      await card.scrollIntoViewIfNeeded()
      await page.screenshot({ path: test.info().outputPath(`overview-categories-390.png`) })

      await first.getByRole("link").click()
      await expect(page).toHaveURL(
        new RegExp(`/transactions\\?category=${supplies}&from=[\\d-]+&to=[\\d-]+$`),
      )
      await expect(page.getByText("Supplies of Home")).toBeVisible()
      await expect(page.getByText("Rice of Home")).toBeVisible()
      await expect(page.getByText("Rent of Home")).toHaveCount(0)

      // Lari has no rate to dong here, so the card counts what it can and shows no share.
      const lariAccount = uuidV7()
      await call(`account.create`, {
        groupId: home,
        id: lariAccount,
        name: "Lari",
        kind: 1,
        currency: "GEL",
        startingBalance: 0,
      })
      await call(`transaction.create`, {
        groupId: home,
        id: uuidV7(),
        accountId: lariAccount,
        categoryId: rent,
        kind: 1,
        amount: 30000,
        currency: "GEL",
        memo: "Rent in lari",
      })
      await gotoApp(page, `/overview/${home}`, card)
      await expect(card.locator(`[data-e2e=category-widget-left-out]`)).toHaveText(
        "Leaves out spending in ⁨GEL⁩: no exchange rate for it yet.",
      )
      await expect(card.locator(`[data-e2e=category-widget-sentence]`)).toHaveText(
        `Most of the spending we could count went to ⁨${longName}⁩.`,
      )
      await expect(card).not.toContainText(/\d%/)
      await card.scrollIntoViewIfNeeded()
      await page.screenshot({
        path: test.info().outputPath(`overview-categories-left-out-390.png`),
      })
    } finally {
      const response = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(response.status(), await response.text()).toBe(200)
    }
  })

  test("how much do we have shows a long dong total and a long account name whole on a phone, without sideways scrolling, moves two balances on a transfer, and opens its own household's accounts", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-overview-balances-${uuidV7().slice(-8)}@example.com`
    try {
      const signUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signUp.ok(), await signUp.text()).toBe(true)
      await page.setViewportSize({ width: 390, height: 844 })
      await signIn(page, email, password)

      /** Runs one operation as the signed-in person, the way the app's HTTP transport does. */
      const call = async (name: string, data: unknown) => {
        const me = await page.request.get(`${appBase}/api/auth/me`)
        const response = await page.request.post(`${appBase}/api/call/${name}`, {
          headers: {
            ...headers,
            "x-realtime-user": String((await me.json()).id),
            "idempotency-key": uuidV7(),
          },
          data,
        })
        expect(response.ok(), `${name}: ${await response.text()}`).toBe(true)
        return (await response.json()).result
      }
      const household = async (name: string) => {
        const groupId = uuidV7()
        const created = await page.request.post(`${appBase}/api/groups`, {
          headers,
          // In UTC, the zone this spec picks its days and months in; left out, the household
          // takes the browser's zone, whose day and month differ from UTC's near midnight.
          data: { id: groupId, name, timeZone: `UTC` },
        })
        expect(created.status(), await created.text()).toBe(201)
        await payForGroup(page.request, appBase, groupId)
        return groupId
      }
      const home = await household("Home")
      // In dong, so no rate is needed and the total says no "about".
      const { settings } = await call(`household.settings`, { groupId: home })
      await call(`household.updateSettings`, {
        groupId: home,
        baseCurrency: "VND",
        version: settings.version,
      })
      const account = async (name: string, startingBalance: number) => {
        const id = uuidV7()
        await call(`account.create`, {
          groupId: home,
          id,
          name,
          kind: 1,
          currency: "VND",
          startingBalance,
        })
        return id
      }
      // The longest name an account may have: 60 characters.
      const longName = "Joint everyday account for the whole family and the children"
      const joint = await account(longName, 9_876_543_210_000)
      const pot = await account("Pot", 1_000_000)
      const work = await household("Work")
      await call(`group.select`, { groupId: work })

      const card = page.locator(`[data-e2e="overview-widget-accounts.balances"]`)
      await gotoApp(page, `/overview/${home}`, card)
      await expect(card.locator(`[data-e2e=accounts-total-amount]`)).toHaveText(
        /^.?₫9,876,544,210,000.?$/,
      )
      const rows = card.locator(`[data-e2e=account-widget-row]`)
      await expect(rows).toHaveCount(2)
      await expect(rows.first().locator(`[data-e2e=account-widget-name]`)).toHaveText(longName)
      await expect(rows.first().locator(`[data-e2e=account-widget-balance]`)).toHaveText(
        /^.?₫9,876,543,210,000.?$/,
      )
      // The whole name shows, on more than one line: it wraps, never cut or shortened.
      const name = rows.first().locator(`[data-e2e=account-widget-name]`)
      expect(await name.evaluate((element) => element.scrollHeight <= element.clientHeight))
        .toBe(true)
      expect((await name.boundingBox())?.height ?? 0).toBeGreaterThan(30)
      expect(
        await page.evaluate(() =>
          document.documentElement.scrollWidth <= document.documentElement.clientWidth
        ),
      ).toBe(true)
      const link = card.locator(`[data-e2e=account-widget-link]`)
      expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
      await card.scrollIntoViewIfNeeded()
      await page.screenshot({ path: test.info().outputPath(`overview-balances-390.png`) })

      // A transfer moves two balances and leaves the total as it was.
      await call(`transfer.create`, {
        groupId: home,
        id: uuidV7(),
        fromAccountId: joint,
        toAccountId: pot,
        sentAmount: 210_000,
        date: new Date().toISOString().slice(0, 10),
        memo: "To the pot",
      })
      await gotoApp(page, `/overview/${home}`, card)
      await expect(rows.nth(1).locator(`[data-e2e=account-widget-balance]`)).toHaveText(
        /^.?₫1,210,000.?$/,
      )
      await expect(rows.first().locator(`[data-e2e=account-widget-balance]`)).toHaveText(
        /^.?₫9,876,543,000,000.?$/,
      )
      await expect(card.locator(`[data-e2e=accounts-total-amount]`)).toHaveText(
        /^.?₫9,876,544,210,000.?$/,
      )

      // Work is still the selected household: the link names Home, the Accounts screen opens it
      // and drops the parameter.
      await expect(link).toHaveAttribute("href", `/accounts?group=${home}`)
      await link.click()
      await expect(page).toHaveURL(/\/accounts\??$/)
      await expect(page.locator(`[data-e2e=account-${joint}]`)).toBeVisible()
    } finally {
      const response = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(response.status(), await response.text()).toBe(200)
    }
  })

  test("an entry added elsewhere moves the income card without a reload", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-overview-live-${uuidV7().slice(-8)}@example.com`
    try {
      const signUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signUp.ok(), await signUp.text()).toBe(true)
      await signIn(page, email, password)
      const me = await (await page.request.get(`${appBase}/api/auth/me`)).json()
      /** Runs one operation as the signed-in person over HTTP, as another device would. */
      const call = async (name: string, data: unknown) => {
        const response = await page.request.post(`${appBase}/api/call/${name}`, {
          headers: { ...headers, "x-realtime-user": String(me.id), "idempotency-key": uuidV7() },
          data,
        })
        expect(response.ok(), `${name}: ${await response.text()}`).toBe(true)
      }
      const home = uuidV7()
      const created = await page.request.post(`${appBase}/api/groups`, {
        headers,
        data: { id: home, name: `Home` },
      })
      expect(created.status(), await created.text()).toBe(201)
      await payForGroup(page.request, appBase, home)
      const accountId = uuidV7()
      const salary = uuidV7()
      await call(`account.create`, {
        groupId: home,
        id: accountId,
        name: `Wallet`,
        kind: 1,
        currency: `EUR`,
        startingBalance: 0,
      })
      await call(`category.create`, {
        groupId: home,
        id: salary,
        name: `Salary`,
        kind: 2,
        icon: `shopping-cart`,
        color: `#16a34a`,
        parentId: null,
      })
      const entry = (amount: number) =>
        call(`transaction.create`, {
          groupId: home,
          id: uuidV7(),
          accountId,
          categoryId: salary,
          kind: 2,
          amount,
          currency: `EUR`,
          memo: `Salary`,
        })
      await entry(300_000)

      const income = page.locator(`[data-e2e="overview-widget-money.income"]`)
      await gotoApp(page, `/overview/${home}`, income)
      await expect(income).toContainText(`€3,000.00`)
      await entry(100_000)

      await expect(income).toContainText(`€4,000.00`)
    } finally {
      const response = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(response.status(), await response.text()).toBe(200)
    }
  })
})
