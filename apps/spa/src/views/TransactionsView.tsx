import { useEffect } from "preact/hooks"
import { useSignal } from "@preact/signals"
import { useLocation, useSearchParams } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { useUrlFilters } from "@spy4x/preact-signals/use-url-filters"
import { useFormat } from "@spy4x/preact-ui/format"
import { todayInTz } from "@spy4x/time/tz"
import { canMutateNotes, groupTimeZone } from "@domain/groups"
import { hasFinePointer, singleKeys } from "@platform/shortcuts.ts"
import { TransactionKind } from "@domain/transactions"
import { TransactionsScreen } from "@ui/transactions-screen.tsx"
import {
  type ListKind,
  type ListRow,
  type TransactionFilters,
  TRANSFERS_KIND,
} from "@ui/transaction-parts.tsx"
import { useAppText } from "@ui/i18n.ts"
import { accountsStore } from "../state/accounts.ts"
import { categoriesStore } from "../state/categories.ts"
import { groupsStore } from "../state/groups.ts"
import { membersStore } from "../state/members.ts"
import { sessionState } from "../state/session.ts"
import { tagsStore } from "../state/tags.ts"
import { toasts } from "../state/toasts.ts"
import { transactionsStore } from "../state/transactions.ts"
import { byDate, byDeletedAt } from "../state/transaction-order.ts"
import { transfersStore } from "../state/transfers.ts"
import {
  discardGoneEntry,
  discardGoneTransfer,
  goneEntries,
  goneTransfers,
  OfflineStatus,
} from "../modules.ts"
import {
  amountInCategory,
  transactionAccounts,
  transactionCategories,
  transactionRow,
  transactionUndoText,
} from "./transaction-rows.ts"
import { transferRow, transferUndoText, transferWhat } from "./transfer-rows.ts"
import { useLinkedGroup } from "./linked-group.ts"
import { useUndoToast } from "./use-undo-toast.ts"

const network = createOnlineStatus()

const text = (value: string | number | null) => String(value ?? "")
/** A `YYYY-MM-DD` value from the address, or nothing for anything else. */
const isDate = (value: string | null) =>
  value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ""
/** The kind filter's values in the address: Expense, Income and Transfers. */
const KINDS: readonly (string | null)[] = [
  String(TransactionKind.EXPENSE),
  String(TransactionKind.INCOME),
  String(TRANSFERS_KIND),
]

/**
 * Wires the transactions page to the stores for `/transactions`: the selected household's entries
 * from the device's copy, the accounts and categories that name them, and the members who added
 * them, with the household's transfers among the entries by date. The search and filters live in
 * the address (`?q=`, `?account=`, `?category=`, `?kind=1|2|3`, `?tag=`, `?from=` and `?to=`), and
 * `?deleted=1` shows the deleted entries and transfers. `?group=` opens a household other than the
 * selected one (`useLinkedGroup`).
 */
export function TransactionsView() {
  const [, navigate] = useLocation()
  const t = useAppText()
  const { locale } = useFormat()
  const store = transactionsStore
  // The overview names its household in the link (`?group=`), which may not be the selected one.
  const groupId = useLinkedGroup()
  useEffect(() => network.watch(), [])
  useEffect(() => {
    if (!groupId) return
    void store.open(groupId)
    void transfersStore.open(groupId)
    void accountsStore.open(groupId)
    void categoriesStore.open(groupId)
    void tagsStore.open(groupId)
    void membersStore.open(groupId)
  }, [groupId])

  const q = useSignal<string | number | null>("")
  const account = useSignal<string | number | null>("")
  const category = useSignal<string | number | null>("")
  const kind = useSignal<string | number | null>("")
  const tag = useSignal<string | number | null>("")
  const from = useSignal<string | number | null>("")
  const to = useSignal<string | number | null>("")
  useUrlFilters({
    q: { signal: q, urlParam: "q", initialValue: "" },
    account: { signal: account, urlParam: "account", initialValue: "" },
    category: { signal: category, urlParam: "category", initialValue: "" },
    kind: {
      signal: kind,
      urlParam: "kind",
      initialValue: "",
      parser: (value) => KINDS.includes(value) ? value : "",
    },
    tag: { signal: tag, urlParam: "tag", initialValue: "" },
    from: { signal: from, urlParam: "from", initialValue: "", parser: isDate },
    to: { signal: to, urlParam: "to", initialValue: "", parser: isDate },
  })
  const tagsRead = tagsStore.groupId.value === groupId && !tagsStore.loading.value
  const tags = tagsStore.groupId.value === groupId ? tagsStore.tags.value : []
  const filters: TransactionFilters = {
    q: text(q.value),
    accountId: text(account.value) || null,
    categoryId: text(category.value) || null,
    kind: KINDS.includes(text(kind.value)) ? Number(kind.value) as ListKind : null,
    // A tag that is gone filters nothing once the household's tags are read.
    tagId: text(tag.value) && (!tagsRead || tags.some((one) => one.id === text(tag.value)))
      ? text(tag.value)
      : null,
    from: text(from.value),
    to: text(to.value),
  }
  const [params, setParams] = useSearchParams()
  const showDeleted = params.get("deleted") === "1"
  useEffect(() => {
    void store.showDeleted(showDeleted)
    void transfersStore.showDeleted(showDeleted)
  }, [showDeleted, groupId])

  const membership = groupId
    ? groupsStore.groups.value.find((group) => group.id === groupId)
    : undefined
  const canWrite = membership ? canMutateNotes(membership.role) : false
  const accounts = transactionAccounts(accountsStore.accounts.value)
  const categories = transactionCategories(categoriesStore.categories.value)
  const context = {
    accounts,
    categories,
    youId: sessionState.value.user?.id ?? null,
    members: membersStore.groupId.value === groupId ? membersStore.members.value : null,
  }
  const rowContext = { ...context, t }
  useUndoToast(store, transactionUndoText(context, locale))
  useUndoToast(transfersStore, transferUndoText(context, locale))
  const today = todayInTz(groupTimeZone(membership ?? {}))
  const gone = groupId ? goneEntries(groupId) : new Map()
  const goneTransfer = groupId ? goneTransfers(groupId) : new Set()
  return (
    <TransactionsScreen
      group={membership ? { id: membership.id, name: membership.name, canWrite } : null}
      intro={groupId && (
        <OfflineStatus
          groupId={groupId}
          onResolved={() => {
            void store.refresh().catch(() => {})
            void transfersStore.refresh()
          }}
        />
      )}
      rows={[
        ...store.transactions.value.map((entry): ListRow => ({
          ...transactionRow(entry, rowContext),
          gone: gone.get(entry.id) ?? null,
        })),
        ...transfersStore.transfers.value.map((transfer) => ({
          ...transferRow(transfer, rowContext),
          gone: goneTransfer.has(transfer.id),
        })),
      ].sort(byDate)}
      deleted={showDeleted && canWrite
        ? [
          ...(store.deleted.value ?? []).map((entry) => transactionRow(entry, rowContext)),
          ...(transfersStore.deleted.value ?? []).map((transfer) =>
            transferRow(transfer, rowContext)
          ),
        ].sort(byDeletedAt)
        : null}
      accounts={accounts}
      categories={categories}
      tags={tags}
      loading={store.loading.value || groupsStore.loading.value || groupId === null}
      loaded={store.loaded.value}
      offline={!network.online.value}
      listError={store.listError.value ?? transfersStore.listError.value}
      listPlan={store.listPlan.value ?? transfersStore.listPlan.value}
      filters={filters}
      onFiltersChange={(next) => {
        if (next.q !== undefined) q.value = next.q
        if (next.accountId !== undefined) account.value = next.accountId ?? ""
        if (next.categoryId !== undefined) category.value = next.categoryId ?? ""
        if (next.kind !== undefined) kind.value = next.kind === null ? "" : String(next.kind)
        if (next.tagId !== undefined) tag.value = next.tagId ?? ""
        if (next.from !== undefined) from.value = next.from
        if (next.to !== undefined) to.value = next.to
      }}
      onClearFilters={() => {
        q.value = ""
        account.value = ""
        category.value = ""
        kind.value = ""
        tag.value = ""
        from.value = ""
        to.value = ""
      }}
      today={today}
      newKey={singleKeys.on.value && hasFinePointer() ? "T" : undefined}
      onShowDeleted={(show) =>
        setParams((previous) => {
          const next = new URLSearchParams(previous)
          if (show) next.set("deleted", "1")
          else next.delete("deleted")
          return next
        })}
      onRestore={canWrite
        ? async (id) => {
          if (transfersStore.deleted.value?.some((transfer) => transfer.id === id)) {
            const restored = await transfersStore.restore(id)
            if (!restored) return
            toasts.success({
              title: t.t(`TransferToasts.restoredTitle`),
              body: t.t(`TransferToasts.restored`, {
                what: transferWhat(t, transferRow(restored, rowContext), locale),
              }),
              dataE2E: "transfer-restored",
            })
            return
          }
          const restored = await store.restore(id)
          if (!restored) return
          toasts.success({
            title: t.t(`TransactionToasts.restoredTitle`),
            body: t.t(`TransactionToasts.restored`, {
              what: amountInCategory(t, transactionRow(restored, rowContext), locale),
            }),
            dataE2E: "transaction-restored",
          })
        }
        : undefined}
      pendingId={store.pendingId.value ?? transfersStore.pendingId.value}
      onDiscard={canWrite
        ? async (id) => {
          // The id is an entry's or a transfer's; the other discard finds nothing and does nothing.
          await discardGoneEntry(id)
          await discardGoneTransfer(id)
          await store.refresh().catch(() => {})
          await transfersStore.refresh()
        }
        : undefined}
      navigate={navigate}
    />
  )
}
