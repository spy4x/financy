/**
 * What the sync strip shows a person: a tag write the server refused, with both sides and a way to
 * choose, and the notice that a tag was taken off their notes. Drawn in a browser DOM (happy-dom)
 * over a layer that holds the queue in memory.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { type ComponentChildren, render } from "preact"
import { useEffect } from "preact/hooks"
import { act } from "preact/test-utils"
import type { CallPort } from "@spy4x/realtime/calls"
import { createTranslator, type Translator } from "@spy4x/platform/universal/i18n"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import app from "@i18n/app/en.ts"
import appRu from "@i18n/app/ru.ts"
import { conflictsToReview, OfflineStatus } from "./OfflineStatus.tsx"
import { startOffline, stopOffline } from "./index.ts"
import { createMemoryStorage } from "./memory-storage.ts"
import { REFERENCE_GONE } from "./transactions-collection.ts"
import { TRANSFER_ACCOUNT_GONE } from "./transfers-collection.ts"
import { TransactionKind } from "@domain/transactions"

const window = new Window({ url: "http://app.localhost/" })
const own = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle }

beforeAll(() => {
  // The Discard question's dialog reads the page's styles to lock its scroll.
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
  root = null
  conflictsToReview.value = null
  await stopOffline()
})

/** Lets the layer read its queues. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** The `app` catalog in Russian, as the SPA reads it for a person who chose Russian. */
const RU = createTranslator({ language: `ru`, catalogs: [{ source: app, translation: appRu }] })

/**
 * A layer that may not send, on a device that holds `storage`, drawn as the strip, in English or
 * in `translator`'s language.
 */
async function mountStrip(
  storage: ReturnType<typeof createMemoryStorage>,
  translator?: Translator<string>,
  Frame: (props: { children: ComponentChildren }) => ComponentChildren = ({ children }) => children,
) {
  const layer = startOffline(
    7,
    { calls: {} as unknown as CallPort, canSend: () => false },
    storage,
  )
  await settle()
  root = window.document.createElement("div") as unknown as HTMLElement
  window.document.body.append(root as never)
  const strip = (
    <Frame>
      <OfflineStatus groupId="g-1" onResolved={() => {}} />
    </Frame>
  )
  await act(() =>
    render(
      translator ? <I18nContext.Provider value={translator}>{strip}</I18nContext.Provider> : strip,
      root!,
    )
  )
  return layer
}

const text = () => root!.textContent ?? ""

/**
 * A frame that, like the app's route announcer, moves focus to its page heading in an effect that
 * runs after the strip's own.
 */
function PageThatTakesFocus({ children }: { children: ComponentChildren }) {
  useEffect(() => {
    ;(window.document.getElementById("page-heading") as unknown as HTMLElement | null)?.focus()
  }, [])
  return (
    <main>
      <h1 id="page-heading" tabIndex={-1}>Notes</h1>
      {children}
    </main>
  )
}

/** The server's side of a tag the person changed offline. */
const SERVER_TAG = {
  id: "t-1",
  groupId: "g-1",
  name: "Theirs",
  color: "#1d4ed8",
  version: 2,
  changeSequence: "2",
  createdByUserId: 7,
  updatedByUserId: 8,
  createdAt: "2026-10-02T00:00:00.000Z",
  updatedAt: "2026-10-02T00:00:00.000Z",
}

/** A queued rename of the tag Mine that the server did not take. */
const TAG_CONFLICT = {
  key: "tag-key",
  entityId: "t-1",
  kind: "update" as const,
  baseVersion: 1,
  payload: { groupId: "g-1", name: "Mine", color: "#b91c1c" },
  attempted: true,
  status: "conflict" as const,
  queuedAt: "2026-10-01T08:00:00.000Z",
}

/** A queued entry the server refused, with `message` as the conflict's reason. */
function refusedEntry(id: string, memo: string, message: string) {
  return {
    key: `key-${id}`,
    entityId: id,
    kind: "create" as const,
    payload: {
      groupId: "g-1",
      accountId: "a-1",
      categoryId: "c-1",
      kind: TransactionKind.EXPENSE,
      amount: 450,
      currency: "EUR",
      accountAmount: null,
      memo,
      date: "2026-11-12",
      accountCurrency: "EUR",
    },
    baseVersion: 0,
    attempted: true,
    status: "conflict" as const,
    conflict: { reason: "rejected" as const, message, server: null },
    queuedAt: "2026-11-12T08:00:00.000Z",
  }
}

/** A queued transfer the server refused, with `message` as the conflict's reason. */
function refusedTransfer(id: string, memo: string, message: string) {
  return {
    key: `key-${id}`,
    entityId: id,
    kind: "create" as const,
    payload: {
      groupId: "g-1",
      fromAccountId: "a-1",
      toAccountId: "a-2",
      sentAmount: 5000,
      receivedAmount: null,
      memo,
      date: "2026-11-12",
      fromCurrency: "EUR",
      toCurrency: "EUR",
    },
    baseVersion: 0,
    attempted: true,
    status: "conflict" as const,
    conflict: { reason: "rejected" as const, message, server: null },
    queuedAt: "2026-11-12T08:00:00.000Z",
  }
}

describe("OfflineStatus", () => {
  it("shows a transfer changed by someone else with the transfers' own words, leaving out one whose account was deleted", async () => {
    const storage = createMemoryStorage()
    const queue = storage.of(7).transfersQueue
    await queue.putEntry(refusedTransfer("x-1", "Savings", TRANSFER_ACCOUNT_GONE))
    await queue.putEntry({
      ...refusedTransfer("x-2", "Rent pot", `TransferSync.version`),
      kind: "update",
      baseVersion: 1,
      conflict: { reason: "version", message: `TransferSync.version`, server: null },
    })

    await mountStrip(storage)

    const messages = [...root!.querySelectorAll("[data-e2e=conflict-message]")]
      .map((message) => message.textContent)
    expect(messages).toEqual(["Someone changed this transfer while you were offline."])
    expect(text()).toContain("1 change needs your choice")
    expect(text()).toContain("Rent pot")
    expect(text()).not.toContain("Savings")
  })

  it("hides itself when the only conflict is a transfer whose account was deleted", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).transfersQueue.putEntry(
      refusedTransfer("x-1", "Savings", TRANSFER_ACCOUNT_GONE),
    )

    await mountStrip(storage)

    expect(root!.innerHTML).toBe("")
  })

  /** A device whose queued edit of transfer x-2 met the server's newer version 3. */
  async function transferConflict() {
    const storage = createMemoryStorage()
    const server = {
      id: "x-2",
      groupId: "g-1",
      fromAccountId: "a-1",
      toAccountId: "a-2",
      sentAmount: 7000,
      receivedAmount: 7000,
      converted: false,
      memo: "Theirs",
      date: "2026-11-12",
      version: 3,
      changeSequence: "3",
      createdByUserId: 7,
      updatedByUserId: 8,
      createdAt: "2026-11-12T08:00:00.000Z",
      updatedAt: "2026-11-12T09:00:00.000Z",
    }
    await storage.of(7).transfersQueue.putEntry({
      ...refusedTransfer("x-2", "Mine", `TransferSync.version`),
      kind: "update",
      baseVersion: 1,
      conflict: { reason: "version", message: `TransferSync.version`, server },
    })
    await mountStrip(storage)
    const click = (choice: string) =>
      act(() => (root!.querySelector(`[data-conflict-choice=${choice}]`) as HTMLElement).click())
    return { storage, click }
  }

  it("queues a transfer edit again over the server's version when the person keeps their own", async () => {
    const { storage, click } = await transferConflict()

    await click("mine")
    await settle()

    expect(await storage.of(7).transfersQueue.readOutbox()).toMatchObject([
      { entityId: "x-2", status: "pending", baseVersion: 3 },
    ])
  })

  it("drops a queued transfer edit when the person uses the server's", async () => {
    const { storage, click } = await transferConflict()

    await click("theirs")
    await settle()

    expect(await storage.of(7).transfersQueue.readOutbox()).toEqual([])
  })

  it("leaves out entries refused for a deleted account or category, which the list handles", async () => {
    const storage = createMemoryStorage()
    const queue = storage.of(7).transactionsQueue
    await queue.putEntry(refusedEntry("t-1", "Market stall", REFERENCE_GONE.account))
    await queue.putEntry(refusedEntry("t-2", "Flowers", REFERENCE_GONE.category))
    await queue.putEntry({
      ...refusedEntry("t-3", "Coffee", `TransactionSync.version`),
      kind: "update",
      baseVersion: 1,
      conflict: { reason: "version", message: `TransactionSync.version`, server: null },
    })

    await mountStrip(storage)

    const messages = [...root!.querySelectorAll("[data-e2e=conflict-message]")]
      .map((message) => message.textContent)
    expect(messages).toEqual(["Someone changed this transaction while you were offline."])
    expect(text()).toContain("1 change needs your choice")
    expect(text()).toContain("Coffee")
    expect(text()).not.toContain("Market stall")
    expect(text()).not.toContain("Flowers")
  })

  it("hides itself when the only conflicts are entries refused for a deleted account or category", async () => {
    const storage = createMemoryStorage()
    const queue = storage.of(7).transactionsQueue
    await queue.putEntry(refusedEntry("t-1", "Market stall", REFERENCE_GONE.account))
    await queue.putEntry(refusedEntry("t-2", "Flowers", REFERENCE_GONE.category))

    await mountStrip(storage)

    expect(root!.innerHTML).toBe("")
  })

  it("shows a tag the server refused with both sides, so the person can choose", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).tagsQueue.putEntry({
      key: "tag-key",
      entityId: "t-1",
      kind: "update",
      baseVersion: 1,
      payload: { groupId: "g-1", name: "Mine", color: "#b91c1c" },
      attempted: true,
      status: "conflict",
      queuedAt: "2026-10-01T08:00:00.000Z",
      conflict: {
        reason: "version",
        message: "Someone changed this tag.",
        server: {
          id: "t-1",
          groupId: "g-1",
          name: "Theirs",
          color: "#1d4ed8",
          version: 2,
          changeSequence: "2",
          createdByUserId: 7,
          updatedByUserId: 8,
          createdAt: "2026-10-02T00:00:00.000Z",
          updatedAt: "2026-10-02T00:00:00.000Z",
        },
      },
    })

    await mountStrip(storage)

    expect(root!.querySelector("[data-e2e=tag-sync-conflict]")).not.toBeNull()
    expect(root!.querySelector("[data-e2e=conflict-mine]")?.textContent).toBe("Mine (Red)")
    expect(root!.querySelector("[data-e2e=conflict-theirs]")?.textContent).toBe("Theirs (Blue)")
    expect(text()).toContain("Tag \u2068Mine\u2069")
  })

  it("puts focus on the conflict chooser's heading when Review changes sent the person here", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).tagsQueue.putEntry(TAG_CONFLICT)
    conflictsToReview.value = "g-1"

    await mountStrip(storage, undefined, PageThatTakesFocus)
    await settle()

    const focused = window.document.activeElement
    expect(focused?.tagName).toBe("H2")
    expect(focused?.textContent).toBe(root!.querySelector("[aria-labelledby] h2")?.textContent)
    expect(root!.contains(focused as never)).toBe(true)
    // Asked once: a later chooser takes no focus on its own.
    expect(conflictsToReview.value).toBeNull()
  })

  it("leaves focus where it was when Review changes named another group", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).tagsQueue.putEntry(TAG_CONFLICT)
    conflictsToReview.value = "g-2"
    const before = window.document.createElement("button")
    before.id = "outside"
    window.document.body.append(before)
    before.focus()

    try {
      await mountStrip(storage)
      await settle()

      // By id: a failing diff of two happy-dom elements never finishes printing.
      expect(window.document.activeElement?.id).toBe("outside")
      expect(conflictsToReview.value).toBe("g-2")
    } finally {
      before.remove()
    }
  })

  it("brings no margin of its own, so the page's gap spaces it under the page header", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).tagsQueue.putEntry({
      key: "tag-key",
      entityId: "t-1",
      kind: "create",
      baseVersion: 0,
      payload: { groupId: "g-1", name: "Mine", color: "#b91c1c" },
      attempted: false,
      status: "pending",
      queuedAt: "2026-10-01T08:00:00.000Z",
    })

    await mountStrip(storage)

    const classes = [...root!.querySelector("[data-e2e=offline-status]")!.classList]
    expect(classes.filter((name) => /^-?m[trblxy]?-/.test(name))).toEqual([])
  })

  it("tells the person a tag was taken off their notes, until they dismiss it", async () => {
    const layer = await mountStrip(createMemoryStorage())
    await act(() => {
      layer.notices.value = [{ key: `OfflineStatus.tagTakenOff`, values: { count: 2 } }]
    })
    expect(root!.querySelector("[data-e2e=sync-notice]")?.textContent).toContain(
      "A tag you created offline could not be saved, so we removed it from 2 notes.",
    )

    await act(() => {
      ;(root!.querySelector("[data-e2e=sync-notice-dismiss]") as HTMLElement).click()
    })
    expect(root!.querySelector("[data-e2e=sync-notice]")).toBeNull()
  })
  it("shows a conflict and its stored message in the person's language", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).tagsQueue.putEntry({
      ...TAG_CONFLICT,
      conflict: { reason: "version", message: `TagSync.version`, server: SERVER_TAG },
    })

    await mountStrip(storage, RU)

    expect(root!.querySelector("[data-e2e=conflict-message]")?.textContent).toBe(
      "Пока вы были не в сети, кто-то изменил эту метку.",
    )
    expect(text()).toContain("Ваша версия")
    expect(text()).toContain("Версия на сервере")
    expect(text()).toContain("Метка \u2068Mine\u2069")
    expect(text()).not.toContain("Your version")
  })

  it("shows the server's own words for a refused tag as they came", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).tagsQueue.putEntry({
      ...TAG_CONFLICT,
      conflict: { reason: "rejected", message: "Your role no longer allows tags.", server: null },
    })

    await mountStrip(storage, RU)

    expect(root!.querySelector("[data-e2e=conflict-message]")?.textContent).toBe(
      "Your role no longer allows tags.",
    )
  })

  /** A queued edit of the note Plan that the server did not take, for `conflict`. */
  function noteConflict(conflict: { reason: "version" | "gone" | "rejected"; message: string }) {
    return {
      key: "note-key",
      entityId: "n-1",
      kind: "update" as const,
      baseVersion: 1,
      payload: { groupId: "g-1", title: "Plan", body: "" },
      attempted: true,
      status: "conflict" as const,
      queuedAt: "2026-10-01T08:00:00.000Z",
      conflict: { ...conflict, server: null },
    }
  }

  it("says in muted text that the server's version is unknown, not that the note is gone, for a refused edit", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).queue.putEntry(
      noteConflict({ reason: "rejected", message: "Your role no longer allows edits." }),
    )

    await mountStrip(storage)

    const theirs = root!.querySelector("[data-e2e=conflict-theirs]")
    expect(theirs?.textContent).toBe("Not available right now.")
    expect(theirs?.classList.contains("text-muted")).toBe(true)
  })

  it("says the note is no longer in this group when the server deleted it", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).queue.putEntry(
      noteConflict({ reason: "gone", message: "NoteSync.gone" }),
    )

    await mountStrip(storage)

    const theirs = root!.querySelector("[data-e2e=conflict-theirs]")
    expect(theirs?.textContent).toBe("The note is no longer in this group.")
    expect(theirs?.classList.contains("text-muted")).toBe(false)
  })

  /** The labels of the chooser's buttons for the one conflict shown, "mine" first. */
  const choices = () =>
    [...root!.querySelectorAll("[data-conflict-choice]")].map((button) => button.textContent)

  it("offers Discard mine and a muted not-available line for a version conflict without a server copy", async () => {
    const storage = createMemoryStorage()
    // As an entry saved by an older version can hold it: the reason, and no server copy.
    await storage.of(7).tagsQueue.putEntry({
      ...TAG_CONFLICT,
      conflict: { reason: "version", message: `TagSync.version`, server: null },
    })

    await mountStrip(storage)

    expect(choices()).toEqual(["Discard mine"])
    const theirs = root!.querySelector("[data-e2e=conflict-theirs]")
    expect(theirs?.textContent).toBe("Not available right now.")
    expect(theirs?.classList.contains("text-muted")).toBe(true)
  })

  it("offers Keep mine and Use the server's, and shows the server copy unmuted, when there is one", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).tagsQueue.putEntry({
      ...TAG_CONFLICT,
      conflict: { reason: "version", message: `TagSync.version`, server: SERVER_TAG },
    })

    await mountStrip(storage)

    expect(choices()).toEqual(["Keep mine", "Use the server's"])
    const theirs = root!.querySelector("[data-e2e=conflict-theirs]")
    expect(theirs?.textContent).toBe("Theirs (Blue)")
    expect(theirs?.classList.contains("text-muted")).toBe(false)
  })

  describe("Discard mine", () => {
    const dialog = () => root!.querySelector("[data-e2e=conflict-discard-dialog]")
    const theirsButton = () =>
      root!.querySelector("[data-conflict-choice=theirs]") as HTMLElement | null

    /** Focuses the chooser's "use theirs" button and presses it, as a person would. */
    async function pressDiscard() {
      const button = theirsButton()!
      button.focus()
      await act(() => button.click())
    }

    /** A device whose refused tag rename waits in the strip, and its tags outbox, spied on. */
    async function refusedTag(
      conflict: { reason: "version" | "gone" | "rejected"; message: string; server: unknown } = {
        reason: "rejected",
        message: "Your role no longer allows edits.",
        server: null,
      },
    ) {
      const storage = createMemoryStorage()
      await storage.of(7).tagsQueue.putEntry({ ...TAG_CONFLICT, conflict } as never)
      const layer = await mountStrip(storage)
      const outbox = layer!.tags.outbox
      const real = outbox.useTheirs.bind(outbox)
      let calls = 0
      let fail = false
      outbox.useTheirs = ((entry: never) => {
        calls++
        return fail ? Promise.reject(new Error("storage full")) : real(entry)
      }) as typeof outbox.useTheirs
      return {
        storage,
        calls: () => calls,
        failNext: () => fail = true,
      }
    }

    it("asks before discarding a refused change, and discards nothing yet", async () => {
      const { calls } = await refusedTag()

      await pressDiscard()

      expect(dialog()?.textContent).toContain(
        "This change exists only on this device. Once discarded, it can't be brought back.",
      )
      expect(calls()).toBe(0)
    })

    it("discards the change once the person confirms, and the item leaves", async () => {
      const { storage, calls } = await refusedTag()
      await pressDiscard()

      await act(() =>
        (root!.querySelector("[data-e2e=conflict-discard-confirm]") as HTMLElement).click()
      )
      await settle()

      expect(calls()).toBe(1)
      expect(dialog()).toBe(null)
      expect(await storage.of(7).tagsQueue.readOutbox()).toEqual([])
      expect(theirsButton()).toBe(null)
    })

    it("keeps the change and puts focus back on Discard mine when the person picks Keep it", async () => {
      const { storage, calls } = await refusedTag()
      await pressDiscard()

      await act(() =>
        (root!.querySelector("[data-e2e=conflict-discard-cancel]") as HTMLElement).click()
      )
      await settle()

      expect(dialog()).toBe(null)
      expect(calls()).toBe(0)
      expect(await storage.of(7).tagsQueue.readOutbox()).toHaveLength(1)
      expect(window.document.activeElement).toBe(theirsButton() as never)
      expect(theirsButton()?.getAttribute("aria-busy")).not.toBe("true")
    })

    it("keeps the change and puts focus back on Discard mine on Escape", async () => {
      const { storage, calls } = await refusedTag()
      await pressDiscard()

      const element = root!.querySelector("dialog")!
      await act(() => {
        element.dispatchEvent(
          new window.KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }) as never,
        )
        element.dispatchEvent(new window.Event("cancel") as never)
      })
      await settle()

      expect(dialog()).toBe(null)
      expect(calls()).toBe(0)
      expect(await storage.of(7).tagsQueue.readOutbox()).toHaveLength(1)
      expect(window.document.activeElement).toBe(theirsButton() as never)
    })

    it("asks before discarding a note the server deleted", async () => {
      const storage = createMemoryStorage()
      await storage.of(7).queue.putEntry(noteConflict({ reason: "gone", message: "NoteSync.gone" }))
      await mountStrip(storage)

      await pressDiscard()

      expect(dialog()).not.toBe(null)
      expect(await storage.of(7).queue.readOutbox()).toHaveLength(1)
    })

    it("asks before discarding a version conflict that has no server copy", async () => {
      const { calls } = await refusedTag({
        reason: "version",
        message: `TagSync.version`,
        server: null,
      })

      await pressDiscard()

      expect(dialog()).not.toBe(null)
      expect(calls()).toBe(0)
    })

    it("takes the server's copy at once, with no question, when there is one", async () => {
      const { storage, calls } = await refusedTag({
        reason: "version",
        message: `TagSync.version`,
        server: SERVER_TAG,
      })

      await pressDiscard()
      await settle()

      expect(dialog()).toBe(null)
      expect(calls()).toBe(1)
      expect(await storage.of(7).tagsQueue.readOutbox()).toEqual([])
    })

    it("keeps the item and says the choice failed when the discard cannot be saved", async () => {
      const { calls, failNext } = await refusedTag()
      failNext()
      await pressDiscard()

      await act(() =>
        (root!.querySelector("[data-e2e=conflict-discard-confirm]") as HTMLElement).click()
      )
      await settle()

      expect(calls()).toBe(1)
      expect(theirsButton()).not.toBe(null)
      expect(text()).toContain("Couldn't save your choice. Try again.")
    })
  })

  it("draws Copy my text with the look and size of the chooser's button, 44 px tall on a phone", async () => {
    const storage = createMemoryStorage()
    await storage.of(7).tagsQueue.putEntry({
      ...TAG_CONFLICT,
      conflict: { reason: "version", message: `TagSync.version`, server: SERVER_TAG },
    })

    await mountStrip(storage)

    const copy = root!.querySelector("[data-e2e=conflict-copy]")!
    const chooser = root!.querySelector("[data-conflict-choice=theirs]")!
    expect(copy.textContent).toBe("Copy my text")
    expect([...chooser.classList].filter((name) => !copy.classList.contains(name))).toEqual([])
    expect(copy.classList.contains("max-sm:min-h-11")).toBe(true)
  })

  it("says in the person's language that a tag was taken off notes, and dismisses it", async () => {
    const layer = await mountStrip(createMemoryStorage(), RU)

    await act(() => {
      layer.notices.value = [{ key: `OfflineStatus.tagTakenOff`, values: { count: 2 } }]
    })
    expect(root!.querySelector("[data-e2e=sync-notice]")?.textContent).toContain(
      "сняли её с 2 заметок",
    )
    expect(root!.querySelector("[data-e2e=sync-notice-dismiss]")?.textContent).toBe("Скрыть")
  })
})
