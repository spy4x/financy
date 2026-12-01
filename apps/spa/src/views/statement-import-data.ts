import { useEffect } from "preact/hooks"
import type { StatementImportData } from "@ui/statement-import.tsx"
import type { Navigate } from "@ui/progressive.tsx"
import { accountsStore } from "../state/accounts.ts"
import { categoriesStore } from "../state/categories.ts"
import { transactionsStore } from "../state/transactions.ts"
import { transactionCategories } from "./transaction-rows.ts"

/**
 * What the bank statement kind of the import pages reads from the app: the selected household's
 * accounts and categories, opened here so the form and the review have them, and the account of
 * an entry a transfer proposal names. `accountId` is the account the link named; `saved` the open
 * import's stored options.
 */
export function useStatementImportData(
  groupId: string | null,
  { accountId, saved, navigate }: {
    accountId?: string | null
    saved?: unknown
    navigate?: Navigate
  },
): StatementImportData {
  useEffect(() => {
    if (!groupId) return
    void accountsStore.open(groupId)
    void categoriesStore.open(groupId)
    void transactionsStore.open(groupId)
  }, [groupId])
  return {
    accounts: accountsStore.accounts.value.map((account) => ({
      id: account.id,
      name: account.name,
      currency: account.currency,
      kind: account.kind,
      archived: account.archivedAt !== null,
      isDefault: account.isDefault,
    })),
    categories: transactionCategories(categoriesStore.categories.value),
    accountId,
    saved,
    entryAccount(entryId) {
      const entry = transactionsStore.byId.value.get(entryId)
      return entry ? accountsStore.byId.value.get(entry.accountId)?.name ?? null : null
    },
    navigate,
  }
}
