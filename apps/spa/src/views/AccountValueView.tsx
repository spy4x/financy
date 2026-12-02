import { useEffect } from "preact/hooks"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { AccountValueDialog } from "@ui/account-value-dialog.tsx"
import { useAppText } from "@ui/i18n.ts"
import { accountsStore } from "../state/accounts.ts"
import { householdTotalStore } from "../state/household-total.ts"
import { toasts } from "../state/toasts.ts"
import { updateAccountValue } from "./account-actions.ts"
import { accountRow } from "./AccountsView.tsx"

const network = createOnlineStatus()

/**
 * Wires "Update value" to the accounts store for the account `accountId`, or keeps it closed for
 * `null`. A saved value closes it, reads the household's total again and shows the toast with
 * Undo; a refusal stays in the dialog under the form.
 */
export function AccountValueView(
  { accountId, onClose }: { accountId: string | null; onClose: () => void },
) {
  const t = useAppText()
  const store = accountsStore
  useEffect(() => network.watch(), [])
  // Each opening starts without the last opening's refusal.
  useEffect(() => void (store.valueError.value = null), [accountId])
  const account = accountId === null ? undefined : store.byId.value.get(accountId)
  return (
    <AccountValueDialog
      account={account ? accountRow(account) : null}
      pending={accountId !== null && store.pendingId.value === accountId}
      offline={!network.online.value}
      error={store.valueError.value}
      onClose={onClose}
      onSubmit={async (value) => {
        if (accountId === null) return
        const saved = await updateAccountValue(
          t,
          store,
          toasts,
          accountId,
          value,
          () => void householdTotalStore.refresh().catch(() => {}),
        )
        if (saved) onClose()
      }}
    />
  )
}
