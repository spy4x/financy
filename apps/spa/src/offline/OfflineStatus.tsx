import { useEffect, useRef, useState } from "preact/hooks"
import { signal } from "@preact/signals"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { ConflictChooser, type ConflictItem } from "@spy4x/preact-system/conflict-chooser"
import { SyncStatus } from "@spy4x/preact-system/sync-status"
import { Button } from "@spy4x/preact-ui/button"
import { ConfirmDialog } from "@spy4x/preact-ui/confirm-dialog"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { colorName } from "@ui/tag-parts.tsx"
import { useAppText } from "@ui/i18n.ts"
import { type Message, messageText } from "@ui/message.ts"
import { activeLayer } from "./index.ts"
import type { NoteEntry } from "./notes-cache.ts"
import type { TagEntry } from "./tags-cache.ts"
import type { TransactionEntry } from "./transactions-cache.ts"
import { goneReference } from "./transactions-collection.ts"
import type { TransferEntry } from "./transfers-cache.ts"
import { goneAccount } from "./transfers-collection.ts"
import { formatMoney } from "@spy4x/platform/universal/money-core"
import { amountDecimals } from "@domain/money"
import { isolate } from "@spy4x/preact-ui/bdi"

const network = createOnlineStatus()

/**
 * The group whose conflict chooser takes focus the next time this strip shows it: "Review changes"
 * in the sign-out dialog sets it (`reviewConflicts` in `modules.ts`) when a write the strip shows
 * waits on a choice, and the strip clears it. Entries refused for a deleted account or category, and
 * transfers refused for a deleted account, are reviewed on the transactions list instead, which
 * does not read it.
 */
export const conflictsToReview = signal<string | null>(null)

/** One conflict, in the words of the aggregate it is about. */
interface ConflictView {
  /** The queue it came from, and the first part of its id. */
  kind: "note" | "tag" | "transaction" | "transfer"
  seq: number
  label: string
  reason: "version" | "gone" | "rejected"
  /**
   * What the queue kept about the conflict: a key of the `app` catalog, or the server's own words
   * for a refusal. An entry queued before the keys holds English, shown as it is.
   */
  message: Message | null
  mine: string
  theirs: string
  /** The server's copy is not known (an edit it refused, or one saved by an older version). */
  theirsUnknown: boolean
  canKeepMine: boolean
}

/**
 * The server's side of a conflict that carries no server copy: `gone` when the server deleted it,
 * and otherwise that its version is unknown. A refusal (`rejected`) never reads the server's copy,
 * and the queue fetches one for every version conflict, so an entry without it, such as one saved
 * by an older version, must not claim the item is gone.
 */
function theirsUnknown(
  t: Translator<string>,
  reason: ConflictView["reason"] | undefined,
  gone:
    | `OfflineStatus.noteGone`
    | `OfflineStatus.tagGone`
    | `OfflineStatus.transactionGone`
    | `OfflineStatus.transferGone`,
): string {
  return reason === "gone" ? t.t(gone) : t.t(`OfflineStatus.theirsUnknown`)
}

function noteView(t: Translator<string>, entry: NoteEntry): ConflictView {
  const server = entry.conflict?.server
  return {
    kind: "note",
    seq: entry.seq!,
    label: entry.kind === "delete"
      ? t.t(`OfflineStatus.deletedNote`)
      : entry.payload.title || t.t(`OfflineStatus.untitledNote`),
    reason: entry.conflict?.reason ?? "version",
    message: entry.conflict?.message ?? null,
    mine: entry.kind === "delete"
      ? t.t(`OfflineStatus.youDeletedNote`)
      : `${entry.payload.title}\n${entry.payload.body}`.trim(),
    theirs: server
      ? `${server.title}\n${server.body}`.trim()
      : theirsUnknown(t, entry.conflict?.reason, `OfflineStatus.noteGone`),
    theirsUnknown: !server && entry.conflict?.reason !== "gone",
    // A server that no longer has the note has nothing to keep mine against.
    canKeepMine: Boolean(server),
  }
}

/** An entry as a line in a conflict: its date, amount and memo. */
function entryLine(
  value: { date: string; amount: number; currency: string; memo: string },
  locale: string,
): string {
  const money = formatMoney(Math.abs(value.amount), value.currency, locale, {
    decimals: amountDecimals(value.currency),
  })
  return [value.date, money, value.memo].filter(Boolean).join(" · ")
}

function transactionView(
  t: Translator<string>,
  entry: TransactionEntry,
  locale: string,
): ConflictView {
  const server = entry.conflict?.server
  return {
    kind: "transaction",
    seq: entry.seq!,
    label: entry.kind === "delete"
      ? t.t(`OfflineStatus.deletedTransaction`)
      : t.t(`OfflineStatus.transaction`, { line: isolate(entryLine(entry.payload, locale)) }),
    reason: entry.conflict?.reason ?? "version",
    message: entry.conflict?.message ?? null,
    mine: entry.kind === "delete"
      ? t.t(`OfflineStatus.youDeletedTransaction`)
      : entryLine(entry.payload, locale),
    theirs: server
      ? entryLine(server, locale)
      : theirsUnknown(t, entry.conflict?.reason, `OfflineStatus.transactionGone`),
    theirsUnknown: !server && entry.conflict?.reason !== "gone",
    canKeepMine: Boolean(server),
  }
}

/**
 * A transfer as a line in a conflict: its date, sent amount and memo. The amount is in the from
 * account's currency as the device knew it when the write was queued; without one it is left out.
 */
function transferLine(
  value: { date: string; sentAmount: number; memo: string },
  currency: string,
  locale: string,
): string {
  const money = currency
    ? formatMoney(value.sentAmount, currency, locale, { decimals: amountDecimals(currency) })
    : ``
  return [value.date, money, value.memo].filter(Boolean).join(" · ")
}

function transferView(
  t: Translator<string>,
  entry: TransferEntry,
  locale: string,
): ConflictView {
  const server = entry.conflict?.server
  const currency = entry.payload.fromCurrency
  return {
    kind: "transfer",
    seq: entry.seq!,
    label: entry.kind === "delete"
      ? t.t(`OfflineStatus.deletedTransfer`)
      : t.t(`OfflineStatus.transfer`, {
        line: isolate(transferLine(entry.payload, currency, locale)),
      }),
    reason: entry.conflict?.reason ?? "version",
    message: entry.conflict?.message ?? null,
    mine: entry.kind === "delete"
      ? t.t(`OfflineStatus.youDeletedTransfer`)
      : transferLine(entry.payload, currency, locale),
    theirs: server
      ? transferLine(server, currency, locale)
      : theirsUnknown(t, entry.conflict?.reason, `OfflineStatus.transferGone`),
    theirsUnknown: !server && entry.conflict?.reason !== "gone",
    canKeepMine: Boolean(server),
  }
}

function tagView(t: Translator<string>, entry: TagEntry): ConflictView {
  const server = entry.conflict?.server
  return {
    kind: "tag",
    seq: entry.seq!,
    label: entry.kind === "delete"
      ? t.t(`OfflineStatus.deletedTag`)
      : entry.payload.name
      ? t.t(`OfflineStatus.tag`, { name: isolate(entry.payload.name) })
      : t.t(`OfflineStatus.tagNoName`),
    reason: entry.conflict?.reason ?? "version",
    message: entry.conflict?.message ?? null,
    mine: entry.kind === "delete"
      ? t.t(`OfflineStatus.youDeletedTag`)
      : `${entry.payload.name} (${colorName(entry.payload.color)})`,
    theirs: server
      ? `${server.name} (${colorName(server.color)})`
      : theirsUnknown(t, entry.conflict?.reason, `OfflineStatus.tagGone`),
    theirsUnknown: !server && entry.conflict?.reason !== "gone",
    canKeepMine: Boolean(server),
  }
}

/**
 * What happened, as the queue kept it, then both sides of one conflict, and a way to keep this
 * person's text before choosing. The chooser shows this in place of its own explanation.
 */
function Sides({ view }: { view: ConflictView }) {
  const t = useAppText()
  // The entry's seq when the copy worked, its negative when the browser refused.
  const [copied, setCopied] = useState(0)
  const said = messageText(t, view.message)
  return (
    <div class="mt-2 grid gap-3 sm:grid-cols-2" data-e2e={`${view.kind}-sync-conflict`}>
      {said && <p class="text-sm sm:col-span-2" data-e2e="conflict-message">{said}</p>}
      <div>
        <h3 class="text-sm font-semibold">{t.t(`OfflineStatus.mine`)}</h3>
        <p class="whitespace-pre-wrap text-sm" data-e2e="conflict-mine" translate={false}>
          {view.mine}
        </p>
      </div>
      <div>
        <h3 class="text-sm font-semibold">{t.t(`OfflineStatus.theirs`)}</h3>
        <p
          class={`whitespace-pre-wrap text-sm${view.theirsUnknown ? " text-muted" : ""}`}
          data-e2e="conflict-theirs"
          translate={false}
        >
          {view.theirs}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button
          type="button"
          variant="outline"
          // The chooser's own button look and size, and 44 px tall on a phone: the touch target.
          class="max-sm:min-h-11"
          data-e2e="conflict-copy"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(view.mine)
              setCopied(view.seq)
            } catch (_denied) {
              setCopied(-view.seq)
            }
          }}
        >
          {t.t(`OfflineStatus.copy`)}
        </Button>
        {copied === view.seq && (
          <span role="status" class="text-sm">{t.t(`OfflineStatus.copied`)}</span>
        )}
        {copied === -view.seq && (
          <span role="status" class="text-sm">{t.t(`OfflineStatus.copyFailed`)}</span>
        )}
      </div>
    </div>
  )
}

/**
 * Whether this group's notes and tags writes have reached the server, and the ones the server did
 * not take, each with both sides and a choice. Notes held back by a tag in conflict, and tags the
 * layer took off queued notes, are named too. Nothing here changes a note until the person picks: a conflict
 * never overwrites the other side on its own. `onResolved` runs after a choice so the list can
 * reread. The words and the keyboard behaviour come from `SyncStatus` and `ConflictChooser`.
 */
export function OfflineStatus(
  { groupId, onResolved }: { groupId: string; onResolved: () => void },
) {
  const t = useAppText()
  const layer = activeLayer.value
  const [runner, setRunner] = useState(() => layer?.runner.getState())
  useEffect(() => {
    setRunner(layer?.runner.getState())
    const stop = network.watch()
    const unsubscribe = layer?.runner.subscribe(setRunner)
    return () => {
      stop()
      unsubscribe?.()
    }
  }, [layer])
  const strip = useRef<HTMLElement>(null)
  /** The conflict whose "Discard mine" waits on the question, and how to end the chooser's wait. */
  const [discarding, setDiscarding] = useState<
    { id: string; settle: (outcome: unknown) => void } | null
  >(null)
  const reviewing = layer !== null && conflictsToReview.value === groupId
  useEffect(() => {
    if (!reviewing) return
    // Asked once: a chooser that shows later, after the person moved on, takes no focus.
    conflictsToReview.value = null
    // A task later: the route change to this page moves focus to its `<h1>` in an effect of the
    // app's frame, which runs after this one.
    setTimeout(() => {
      const chooser = strip.current?.querySelector("[aria-labelledby]")
      const id = chooser?.getAttribute("aria-labelledby")
      if (id) chooser?.ownerDocument.getElementById(id)?.focus()
    })
  }, [reviewing])
  if (!layer) return null
  const entries = layer.entries.value.filter((entry) => entry.payload.groupId === groupId)
  const tagEntries = layer.tagEntries.value.filter((entry) => entry.payload.groupId === groupId)
  const transactionEntries = layer.transactionEntries.value.filter((entry) =>
    entry.payload.groupId === groupId
  )
  const transferEntries = layer.transferEntries.value.filter((entry) =>
    entry.payload.groupId === groupId
  )
  const pending = [...entries, ...tagEntries, ...transactionEntries, ...transferEntries]
    .filter((entry) => entry.status === "pending").length
  const conflicts = [
    ...tagEntries.filter((entry) => entry.status === "conflict").map((entry) => tagView(t, entry)),
    ...entries.filter((entry) => entry.status === "conflict").map((entry) => noteView(t, entry)),
    // An entry refused for a deleted account or category waits on the transactions list, which
    // offers another one and a confirmed Discard, so the strip leaves it out.
    ...transactionEntries.filter((entry) =>
      entry.status === "conflict" && goneReference(entry) === null
    ).map((entry) => transactionView(t, entry, t.language)),
    // So does a transfer refused for a deleted account.
    ...transferEntries.filter((entry) => entry.status === "conflict" && !goneAccount(entry))
      .map((entry) => transferView(t, entry, t.language)),
  ]
  // Notes that wait for the person's choice about a tag they name.
  const held = layer.collections.waiting().filter((w) => w.onPerson).length
  const notices = layer.notices.value
  if (
    pending === 0 && conflicts.length === 0 && held === 0 && notices.length === 0 &&
    network.online.value
  ) return null

  const items: ConflictItem[] = conflicts.map((view) => ({
    id: `${view.kind}:${view.seq}`,
    label: view.label,
    // A version conflict with no server copy has nothing to "use": the chooser's `rejected` reason
    // labels that button "Discard mine", which is what it does. `Sides` replaces the explanation.
    reason: view.reason === "version" && view.theirsUnknown ? "rejected" : view.reason,
    message: <Sides view={view} />,
    canKeepMine: view.canKeepMine,
  }))
  const choose = (id: string, choice: "keepMine" | "useTheirs") => {
    const [kind, seq] = id.split(":")
    const queued = kind === "tag"
      ? tagEntries
      : kind === "transaction"
      ? transactionEntries
      : kind === "transfer"
      ? transferEntries
      : entries
    const entry = queued.find((candidate) => String(candidate.seq) === seq)
    if (!entry) return
    const outbox = kind === "tag"
      ? layer.tags.outbox
      : kind === "transaction"
      ? layer.transactions.outbox
      : kind === "transfer"
      ? layer.transfers.outbox
      : layer.notes.outbox
    return outbox[choice](entry as never).then(onResolved)
  }

  return (
    // Under the page header, in the screen's `intro` slot: the page's own gap spaces it.
    <section
      ref={strip}
      class="w-full"
      aria-label={t.t(`OfflineStatus.sync`)}
      data-e2e="offline-status"
    >
      <SyncStatus
        online={network.online.value}
        pending={pending}
        syncing={runner?.running}
        failed={(runner?.failures ?? 0) > 0 && runner?.lastError != null}
        onRetry={() => void layer.runner.kick()}
        labels={{ synced: "" }}
        class="data-[sync-state=waiting]:text-muted"
      />
      {held > 0 && (
        <p class="mt-2 text-sm" role="status" data-e2e="sync-waiting">
          {t.t(`OfflineStatus.held`, { count: held })}
        </p>
      )}
      {notices.map((message, index) => (
        <p key={index} class="mt-2 text-sm" role="status" data-e2e="sync-notice">
          {messageText(t, message)}{" "}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-e2e="sync-notice-dismiss"
            onClick={() =>
              layer.notices.value = layer.notices.value.filter((m) =>
                m !== message
              )}
          >
            {t.t(`OfflineStatus.dismiss`)}
          </Button>
        </p>
      ))}
      {conflicts.length > 0 && (
        <ConflictChooser
          conflicts={items}
          onKeepMine={(id) => choose(id, "keepMine")}
          onUseTheirs={(id) =>
            items.find((item) => item.id === id)?.reason === "version"
              ? choose(id, "useTheirs")
              // "Discard mine" drops a change only this device has, so it asks first. The promise
              // keeps the button busy, and focusable for the dialog to give focus back, until the
              // person answers: "Keep it" ends it, a confirm hands it the discard's own outcome.
              : new Promise((settle) => setDiscarding({ id, settle }))}
          labels={{ useTheirs: { version: t.t(`OfflineStatus.useServers`) } }}
        />
      )}
      {discarding && (
        <ConfirmDialog
          title={t.t(`OfflineStatus.discardTitle`)}
          message={t.t(`OfflineStatus.discardMessage`)}
          confirmLabel={t.t(`OfflineStatus.discardConfirm`)}
          cancelLabel={t.t(`OfflineStatus.discardCancel`)}
          tone="danger"
          onConfirm={() => {
            discarding.settle(choose(discarding.id, "useTheirs"))
            setDiscarding(null)
          }}
          onCancel={() => {
            discarding.settle(undefined)
            setDiscarding(null)
          }}
          dataE2E="conflict-discard-dialog"
          confirmDataE2E="conflict-discard-confirm"
          cancelDataE2E="conflict-discard-cancel"
        />
      )}
    </section>
  )
}
