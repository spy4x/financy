import { Buffer } from "node:buffer"
import { type APIRequestContext, type BrowserContext, type Page } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { openNotes } from "./fixtures/groups.ts"
import { payForGroup, signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * Importing notes from a CSV: an editor uploads a file with one bad row, matches a column, sees the
 * problem by its spreadsheet line, imports the rest as one batch and undoes it. An operator then
 * finds the import in the admin app by its status and counts, without the file's content. A second
 * upload of the same file skips the titles the group has, until the person imports one anyway.
 * Importing a bank statement: an owner opens it from the account's menu, imports and undoes it,
 * and a viewer of the same household gets no upload and no Undo.
 */

const apiBase = "http://app.localhost"
const adminBase = "http://admin.localhost"
const headers = { origin: apiBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const OPERATOR = 2

// Two apps, a read job and a commit job: past the config's 60 s on a busy dev server.
test.describe.configure({ timeout: 120_000 })

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${apiBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** Line 1 names the columns; line 3 has no title. "Details" is no body name, so it is mapped by hand. */
const CSV = `Title,Details\nGroceries,milk and eggs\n,an orphan body\nHoliday plan,beach\n`

/** A new person signed in on `page`, with a paid group of their own. */
async function editorWithGroup(page: Page, request: APIRequestContext, email: string) {
  const groupName = `Import ${uuidV7().slice(-6)}`
  const signedUp = await signUpWithCode(request, `${apiBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(signedUp.ok(), await signedUp.text()).toBe(true)
  await signIn(page, email, password)
  const groupId = uuidV7()
  const created = await page.request.post(`${apiBase}/api/groups`, {
    headers,
    data: { id: groupId, name: groupName },
  })
  expect(created.status(), await created.text()).toBe(201)
  await payForGroup(page.request, apiBase, groupId)
  return groupName
}

/** Uploads `csv` on the notes picker and waits until the import is read. */
async function upload(page: Page, csv: string): Promise<void> {
  await page.locator("input[type=file]").setInputFiles({
    name: "plan.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  })
  await expect(page).toHaveURL(/\/imports\/[0-9a-f-]{36}$/)
  await expect(page.locator("[data-e2e=import-step]")).toHaveAttribute("data-status", "ready")
}

test.describe("importing notes from a file", () => {
  test("an editor imports a CSV with one bad row as one batch, undoes it, and an operator sees only its counts", async ({ page, browser, request }) => {
    const email = `e2e-import-${uuidV7().slice(-8)}@example.com`
    let admin: BrowserContext | null = null
    try {
      const groupName = await editorWithGroup(page, request, email)

      // The notes menu leads to the picker of the notes kind.
      await openNotes(page, groupName)
      await page.locator("[data-e2e=notes-menu]").click()
      await page.locator("[data-e2e=notes-import]").click()
      await expect(page).toHaveURL("/imports/new?kind=notes")
      await expect(page.getByRole("heading", { level: 1, name: "Import notes" })).toBeVisible()

      await upload(page, CSV)
      const importId = page.url().split("/").at(-1)!

      // Matching the body column checks every row again, with no button to press.
      await expect(page.locator("#import-mapper-title")).toHaveValue("0")
      await page.locator("#import-mapper-body").selectOption("1")
      await expect(page.locator("[data-e2e=import-check]")).toHaveText(
        "2 of 3 rows can be imported.",
      )
      // Counted as a spreadsheet counts: the header is line 1, so the bad row is line 3.
      await expect(page.getByRole("button", { name: /Line 3/ })).toBeVisible()

      await page.locator("[data-e2e=import-submit]").click()
      await expect(page.locator("[data-e2e=import-step]")).toHaveAttribute(
        "data-status",
        "committed",
      )
      await expect(page.locator("[data-e2e=import-heading]")).toHaveText("2 notes imported")
      await expect(page.locator("[data-e2e=import-left-out]")).toBeVisible()

      await page.locator("[data-e2e=import-go]").click()
      const titles = page.locator("[data-e2e=note-item-title]")
      // Saved in one transaction, so their order in the list is not the test's to fix.
      await expect(titles).toHaveCount(2)
      expect((await titles.allInnerTexts()).toSorted()).toEqual(["Groceries", "Holiday plan"])

      // Undo, behind a confirmation; focus lands on the new heading once the dialog closes.
      await page.goBack()
      await page.locator("[data-e2e=import-undo]").click()
      const dialog = page.locator("[data-e2e=import-undo-dialog]")
      await dialog.getByRole("button", { name: "Delete 2 notes", exact: true }).click()
      const heading = page.locator("[data-e2e=import-heading]")
      await expect(heading).toHaveText("Import undone")
      await expect(heading).toBeFocused()

      // The batch left the live list for the deleted notes.
      await page.locator("[data-e2e=import-show-removed]").click()
      await expect(page.locator("[data-e2e=notes-deleted-banner]")).toBeVisible()
      await expect(titles).toHaveCount(2)
      await page.locator("[data-e2e=notes-show-live]").click()
      await expect(titles).toHaveCount(0)

      // The operator's list: the import's status and counts, never its file or cells.
      const promoted = await request.post(`${apiBase}/api/test/set-role`, {
        data: { login: email, role: OPERATOR },
      })
      expect(promoted.ok(), await promoted.text()).toBe(true)
      admin = await browser.newContext({ baseURL: adminBase })
      const ops = await admin.newPage()
      await ops.goto(`${adminBase}/sign-in`)
      await ops.locator("[data-e2e=auth-form-login]").fill(email)
      await ops.locator("[data-e2e=auth-form-password]").fill(password)
      await ops.locator("[data-e2e=auth-form-submit]").click()
      await expect(ops.locator("[data-e2e=admin-dashboard-title]")).toBeVisible()
      await ops.getByRole("link", { name: "Imports" }).first().click()
      await expect(ops).toHaveURL(`${adminBase}/imports`)
      // A choice chip hides its radio, so the chip's label takes the click.
      await ops.locator("label", { has: ops.locator("[data-e2e=admin-imports-chip-undone]") })
        .click()
      await expect(ops).toHaveURL(`${adminBase}/imports?status=undone`)
      const row = ops.locator("tr", { has: ops.locator(`[data-e2e=admin-import-${importId}]`) })
      await expect(row.locator("[data-e2e=admin-import-group]")).toHaveText(groupName)
      // A wide window shows the status and counts in their columns, after the phone line's copy.
      await expect(row.locator("[data-e2e=admin-import-status]").last()).toHaveAttribute(
        "data-status",
        "undone",
      )
      await expect(row.locator("[data-e2e=admin-import-counts]").last()).toHaveText(
        "3 rows · 2 saved · 1 left out",
      )
      const shown = await ops.locator("main").innerText()
      for (const secret of ["plan.csv", "Groceries", "milk and eggs", "an orphan body"]) {
        expect(shown).not.toContain(secret)
      }
    } finally {
      await admin?.close()
      await cleanup(request, email)
    }
  })

  test("importing the same file again skips the notes the group has, and Import anyway saves one", async ({ page, request }) => {
    const email = `e2e-import-${uuidV7().slice(-8)}@example.com`
    const file = `Title,Body\nGroceries,milk and eggs\nHoliday plan,beach\n`
    try {
      const groupName = await editorWithGroup(page, request, email)
      await openNotes(page, groupName)
      await page.goto("/imports/new?kind=notes")
      await upload(page, file)
      await page.locator("[data-e2e=import-submit]").click()
      await expect(page.locator("[data-e2e=import-heading]")).toHaveText("2 notes imported")

      // The second upload of the same file: both titles are taken, so both rows are skipped.
      await page.goto("/imports/new?kind=notes")
      await upload(page, file)
      const statuses = page.locator("[data-e2e=import-review-status]")
      await expect(statuses).toHaveText([
        "A note with this title exists",
        "A note with this title exists",
      ])
      await expect(page.locator("[data-e2e=import-review-summary]")).toHaveText(
        "0 to import · 2 skipped",
      )
      // Line 2 is the first row: the header is line 1.
      await page.getByRole("checkbox", { name: "Import anyway, line 2" }).check()
      await expect(page.locator("[data-e2e=import-review-summary]")).toHaveText(
        "1 to import · 1 skipped",
      )
      await page.locator("[data-e2e=import-submit]").click()
      await expect(page.locator("[data-e2e=import-heading]")).toHaveText("1 note imported")

      await page.locator("[data-e2e=import-go]").click()
      const titles = page.locator("[data-e2e=note-item-title]")
      await expect(titles).toHaveCount(3)
      expect((await titles.allInnerTexts()).toSorted()).toEqual(
        ["Groceries", "Groceries", "Holiday plan"],
      )
    } finally {
      await cleanup(request, email)
    }
  })
})

/** Runs one operation as the page's signed-in person, the way the app's HTTP transport does. */
async function call(page: Page, name: string, data: unknown): Promise<void> {
  const me = await page.request.get(`${apiBase}/api/auth/me`)
  expect(me.ok(), await me.text()).toBe(true)
  const response = await page.request.post(`${apiBase}/api/call/${name}`, {
    headers: {
      ...headers,
      "x-realtime-user": String((await me.json()).id),
      "idempotency-key": uuidV7(),
    },
    data,
  })
  expect(response.ok(), `${name}: ${await response.text()}`).toBe(true)
}

/** Selects the household and opens `url` in the app, with the socket online. */
async function openApp(page: Page, groupId: string, url: string): Promise<void> {
  const selected = await page.request.put(`${apiBase}/api/groups/selected`, {
    headers,
    data: { groupId },
  })
  expect(selected.ok(), await selected.text()).toBe(true)
  const status = page.locator("[data-e2e=shell-ws-status]")
  await gotoApp(page, url, status)
  await expect(status).toHaveText("Online")
}

const VIEWER = 1
const BANK = 2
const EXPENSE = 1
const INCOME = 2

/** A built-in CSV layout, with balances that add up: one salary in, one grocery bill out. */
const STATEMENT = `Date,Description,Amount,Currency,Balance\n` +
  `2026-01-02,Salary,2500.00,EUR,3500.00\n` +
  `2026-01-03,Grocer,-84.37,EUR,3415.63\n`

test.describe("importing a bank statement", () => {
  test("an owner imports a statement from the account's menu and undoes it, and a viewer gets neither the upload nor the Undo", async ({ browser, page, request }) => {
    const email = `e2e-statement-${uuidV7().slice(-8)}@example.com`
    const viewer = `e2e-statement-viewer-${uuidV7().slice(-8)}@example.com`
    let viewerContext: BrowserContext | null = null
    try {
      for (const login of [email, viewer]) {
        const signedUp = await signUpWithCode(request, `${apiBase}/api/auth/password/sign-up`, {
          headers,
          data: { email: login, password },
        })
        expect(signedUp.ok(), await signedUp.text()).toBe(true)
      }
      await signIn(page, email, password)
      const groupId = uuidV7()
      const created = await page.request.post(`${apiBase}/api/groups`, {
        headers,
        data: { id: groupId, name: `Statement ${uuidV7().slice(-6)}` },
      })
      expect(created.status(), await created.text()).toBe(201)
      await payForGroup(page.request, apiBase, groupId)
      const added = await request.post(`${apiBase}/api/test/add-member`, {
        data: { login: viewer, groupId, role: VIEWER },
      })
      expect(added.status(), await added.text()).toBe(200)
      const accountId = uuidV7()
      await call(page, `account.create`, {
        groupId,
        id: accountId,
        name: "Checking",
        kind: BANK,
        currency: "EUR",
        startingBalance: 100_000,
      })
      for (const [name, kind] of [["Food", EXPENSE], ["Pay", INCOME]] as const) {
        await call(page, `category.create`, {
          groupId,
          id: uuidV7(),
          name,
          kind,
          icon: "tag",
          color: "#3b82f6",
          parentId: null,
        })
      }

      // The account's menu leads to the statement picker with this account chosen.
      await openApp(page, groupId, `/accounts/${accountId}`)
      await page.locator("[data-e2e=account-editor-menu]").click()
      await page.locator("[data-e2e=account-editor-import]").click()
      await expect(page).toHaveURL(`/imports/new?kind=bank-statement&accountId=${accountId}`)
      await expect(page.getByRole("heading", { level: 1, name: "Import a bank statement" }))
        .toBeVisible()
      await expect(page.locator("[data-e2e=statement-account]")).toHaveValue(accountId)
      await page.locator("[data-e2e=statement-expense-category]").selectOption({ label: "Food" })
      await page.locator("[data-e2e=statement-income-category]").selectOption({ label: "Pay" })

      await page.locator("input[type=file]").setInputFiles({
        name: "january.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(STATEMENT),
      })
      await expect(page).toHaveURL(/\/imports\/[0-9a-f-]{36}$/)
      const importUrl = new URL(page.url()).pathname
      await expect(page.locator("[data-e2e=import-step]")).toHaveAttribute("data-status", "ready")

      // Each row takes its sign's category from the upload unless the person picks another.
      const categories = page.locator("[data-e2e=statement-row-category]")
      await expect(categories).toHaveCount(2)
      await expect(categories.nth(0)).toHaveValue("")
      await expect(categories.nth(0).locator("option").first()).toHaveText("Pay (default)")
      await expect(categories.nth(1).locator("option").first()).toHaveText("Food (default)")

      const submit = page.locator("[data-e2e=import-submit]")
      await expect(submit).toHaveText("Import 2 transactions")
      await submit.click()
      await expect(page.locator("[data-e2e=import-step]")).toHaveAttribute(
        "data-status",
        "committed",
      )
      await expect(page.locator("[data-e2e=import-heading]")).toHaveText("2 transactions imported")

      // A viewer finds no import in the account's menu, no upload, and no Undo on the import.
      viewerContext = await browser.newContext({ baseURL: test.info().project.use.baseURL })
      const peek = await viewerContext.newPage()
      await signIn(peek, viewer, password)
      await openApp(peek, groupId, `/accounts/${accountId}`)
      await expect(peek.locator("[data-e2e=account-name-input]")).toBeDisabled()
      await expect(peek.locator("[data-e2e=account-editor-menu]")).toHaveCount(0)
      await peek.goto(`/imports/new?kind=bank-statement&accountId=${accountId}`)
      await expect(peek.locator("[data-e2e=import-viewer]")).toBeVisible()
      await expect(peek.locator("input[type=file]")).toHaveCount(0)
      await expect(peek.locator("[data-e2e=statement-account]")).toHaveCount(0)
      await peek.goto(importUrl)
      await expect(peek.locator("main")).toBeVisible()
      await expect(peek.locator("[data-e2e=import-undo]")).toHaveCount(0)
      await expect(peek.locator("[data-e2e=import-submit]")).toHaveCount(0)

      // Undo, behind a confirmation, moves the batch to the deleted transactions.
      await page.locator("[data-e2e=import-undo]").click()
      const dialog = page.locator("[data-e2e=import-undo-dialog]")
      await dialog.getByRole("button", { name: "Delete 2 transactions", exact: true }).click()
      await expect(page.locator("[data-e2e=import-heading]")).toHaveText("Import undone")
      await page.locator("[data-e2e=import-show-removed]").click()
      await expect(page).toHaveURL("/transactions?deleted=1")
    } finally {
      await viewerContext?.close()
      for (const login of [email, viewer]) await cleanup(request, login)
    }
  })
})
