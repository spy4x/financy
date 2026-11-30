/**
 * The bank statement import kind on the import pages (`docs/imports.md`, "The bank statement
 * kind"): the account and the two fallback categories before the upload, and, in "Check the
 * rows", a category per row and the transfer the review proposes, which the person accepts or
 * rejects. The pages stay the generic ones; this file is only what the kind adds to them.
 *
 * @module
 */
import type { JSX } from "preact"
import { Button } from "@spy4x/preact-ui/button"
import { Checkbox } from "@spy4x/preact-ui/checkbox"
import { Field } from "@spy4x/preact-ui/field"
import { Notice } from "@spy4x/preact-ui/notice"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { AccountKind } from "@domain/accounts"
import { canMutateNotes } from "@domain/groups"
import {
  BANK_STATEMENT_IMPORT_KIND,
  TRANSACTION_RESTORE_DAYS,
  TransactionKind,
} from "@domain/transactions"
import { CategoryKind } from "@domain/categories"
import { useAppText } from "./i18n.ts"
import type {
  ImportChoiceProps,
  ImportKindView,
  ImportKindWords,
  ImportOptions,
} from "./import-kinds.ts"
import {
  ACCOUNT_PATHS,
  CATEGORY_PATHS,
  IMPORT_PATHS,
  type Navigate,
  TRANSACTION_PATHS,
} from "./progressive.tsx"
import { categoryGroups } from "./transaction-editor-screen.tsx"
import { categoryLabel, type TransactionCategory } from "./transaction-parts.tsx"

/** An account as the statement's form lists it. */
export interface StatementAccount {
  id: string
  name: string
  currency: string
  kind: AccountKind
  archived: boolean
  isDefault: boolean
}

/** What the statement kind reads from the app: the household's accounts and categories. */
export interface StatementImportData {
  accounts: readonly StatementAccount[]
  categories: readonly TransactionCategory[]
  /** The account the link to the picker named, chosen first when a statement can go there. */
  accountId?: string | null
  /** The open import's options as the server stored them, for each row's fallback category. */
  saved?: unknown
  /** The name of the account that holds entry `entryId`, when this device has the entry. */
  entryAccount?(entryId: string): string | null
  navigate?: Navigate
}

/** No accounts and no categories: what the kind shows before the app has read them. */
export const NO_STATEMENT_DATA: StatementImportData = { accounts: [], categories: [] }

/** The picker of the statement kind, with `accountId` chosen in the form. */
export function statementImportHref(accountId: string): string {
  return `${IMPORT_PATHS.new(BANK_STATEMENT_IMPORT_KIND.id)}&account=${
    encodeURIComponent(accountId)
  }`
}

/** The column the server's kind puts the amount in (`statement-import.ts`, `COLUMNS`). */
const AMOUNT_COLUMN = 1

/** Whether a statement can go into `account`: a live account of a currency, never a coin. */
function takesStatements(account: StatementAccount): boolean {
  return !account.archived && account.kind !== AccountKind.CRYPTO
}

/** The categories of `kind` the form offers, live ones only, by their full label. */
function categoriesOf(
  kind: CategoryKind,
  categories: readonly TransactionCategory[],
): { id: string; label: string }[] {
  return categories
    .filter((category) => category.kind === kind && !category.archived)
    .map((category) => ({ id: category.id, label: categoryLabel(category, categories) }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

/** The form's first value: the linked account, else the default one, else the only one. */
function initialOptions(data: StatementImportData): ImportOptions {
  const usable = data.accounts.filter(takesStatements)
  const account = usable.find((candidate) => candidate.id === data.accountId) ??
    usable.find((candidate) => candidate.isDefault) ??
    (usable.length === 1 ? usable[0] : undefined)
  return { accountId: account?.id ?? ``, expenseCategoryId: ``, incomeCategoryId: `` }
}

/** The statement kind's words, every key written out so the catalog check finds it. */
function statementWords(t: Translator<string>): ImportKindWords {
  const fields: Record<string, string> = {
    date: t.t(`ImportStatement.fieldDate`),
    amount: t.t(`ImportStatement.fieldAmount`),
    currency: t.t(`ImportStatement.fieldCurrency`),
    payee: t.t(`ImportStatement.fieldPayee`),
    memo: t.t(`ImportStatement.fieldMemo`),
    reference: t.t(`ImportStatement.fieldReference`),
    category: t.t(`ImportStatement.fieldCategory`),
    transfer: t.t(`ImportStatement.fieldTransfer`),
  }
  return {
    title: t.t(`ImportStatement.title`),
    submit: (count) => t.t(`ImportStatement.submit`, { count }),
    committing: (count) => t.t(`ImportStatement.committing`, { count }),
    committingUncounted: t.t(`ImportStatement.committingUncounted`),
    committed: (count) => t.t(`ImportStatement.committed`, { count }),
    undoTitle: (count) => t.t(`ImportStatement.undoTitle`, { count }),
    undoText: (days) => t.t(`ImportStatement.undoText`, { count: days }),
    undoConfirm: (count) => t.t(`ImportStatement.undoConfirm`, { count }),
    undone: (count) => t.t(`ImportStatement.undone`, { count }),
    showRemoved: t.t(`ImportStatement.showRemoved`),
    goTo: t.t(`ImportStatement.goTo`),
    viewerTitle: t.t(`ImportStatement.viewerTitle`),
    field: (key, label) => fields[key] ?? label,
  }
}

interface OptionsFormProps {
  data: StatementImportData
  value: ImportOptions
  onChange(value: ImportOptions): void
  disabled: boolean
}

/**
 * The form above the picker: the statement's account and the categories its rows fall back to,
 * money out and money in. A household without an account a statement can go into, or without a
 * category of either kind, is told what to add first, with a link to add it.
 */
function OptionsForm({ data, value, onChange, disabled }: OptionsFormProps): JSX.Element {
  const t = useAppText()
  const accounts = data.accounts.filter((account) =>
    takesStatements(account) || account.id === value.accountId
  )
  const expenses = categoriesOf(CategoryKind.EXPENSE, data.categories)
  const incomes = categoriesOf(CategoryKind.INCOME, data.categories)
  const set = (key: string) => (event: JSX.TargetedEvent<HTMLSelectElement>) =>
    onChange({ ...value, [key]: event.currentTarget.value })
  const missing = accounts.length === 0
    ? {
      text: t.t(`ImportStatement.noAccounts`),
      href: ACCOUNT_PATHS.new,
      action: t.t(`ImportStatement.addAccount`),
      e2e: `statement-no-accounts`,
    }
    : expenses.length === 0 || incomes.length === 0
    ? {
      text: t.t(`ImportStatement.noCategories`),
      href: expenses.length === 0 ? CATEGORY_PATHS.new : CATEGORY_PATHS.newIncome,
      action: t.t(`ImportStatement.addCategory`),
      e2e: `statement-no-categories`,
    }
    : null
  return (
    <>
      {missing && (
        <div data-e2e={missing.e2e}>
          <Notice
            action={
              <Button href={missing.href} navigate={data.navigate} variant="outline">
                {missing.action}
              </Button>
            }
          >
            {missing.text}
          </Notice>
        </div>
      )}
      <Field
        id="statement-account"
        label={t.t(`ImportStatement.account`)}
        hint={t.t(`ImportStatement.accountHint`)}
        required
      >
        <select
          class="pc-select"
          name="accountId"
          data-e2e="statement-account"
          value={value.accountId ?? ``}
          disabled={disabled}
          onChange={set(`accountId`)}
        >
          <option value="">{t.t(`ImportStatement.chooseAccount`)}</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {`${account.name} · ${account.currency}`}
            </option>
          ))}
        </select>
      </Field>
      <Field
        id="statement-expense-category"
        label={t.t(`ImportStatement.expenseCategory`)}
        hint={t.t(`ImportStatement.categoryHint`)}
        required
      >
        <select
          class="pc-select"
          name="expenseCategoryId"
          data-e2e="statement-expense-category"
          value={value.expenseCategoryId ?? ``}
          disabled={disabled}
          onChange={set(`expenseCategoryId`)}
        >
          <option value="">{t.t(`ImportStatement.chooseCategory`)}</option>
          {expenses.map((category) => (
            <option key={category.id} value={category.id}>{category.label}</option>
          ))}
        </select>
      </Field>
      <Field
        id="statement-income-category"
        label={t.t(`ImportStatement.incomeCategory`)}
        required
      >
        <select
          class="pc-select"
          name="incomeCategoryId"
          data-e2e="statement-income-category"
          value={value.incomeCategoryId ?? ``}
          disabled={disabled}
          onChange={set(`incomeCategoryId`)}
        >
          <option value="">{t.t(`ImportStatement.chooseCategory`)}</option>
          {incomes.map((category) => (
            <option key={category.id} value={category.id}>{category.label}</option>
          ))}
        </select>
      </Field>
    </>
  )
}

/** The upload's fallback category of each sign, from the options the server stored. */
function savedCategories(saved: unknown): { expense?: string; income?: string } {
  if (typeof saved !== `object` || saved === null) return {}
  const { expenseCategoryId, incomeCategoryId } = saved as Record<string, unknown>
  return {
    expense: typeof expenseCategoryId === `string` ? expenseCategoryId : undefined,
    income: typeof incomeCategoryId === `string` ? incomeCategoryId : undefined,
  }
}

/**
 * One row's category: the categories its sign may take (an income may take an expense category,
 * as a refund), led by "the upload's category (default)", which the empty value stands for.
 */
function CategoryChoice(
  { data, props }: { data: StatementImportData; props: ImportChoiceProps },
): JSX.Element {
  const t = useAppText()
  const out = props.row.cells[AMOUNT_COLUMN]?.trim().startsWith(`-`) ?? false
  const kind = out ? TransactionKind.EXPENSE : TransactionKind.INCOME
  const groups = categoryGroups(kind, data.categories, props.value || null)
  const fallbackId = savedCategories(data.saved)[out ? `expense` : `income`]
  const fallback = data.categories.find((category) => category.id === fallbackId)
  return (
    <select
      id={props.id}
      aria-label={props.label}
      class="pc-select min-h-11 w-full sm:min-h-9 sm:w-auto"
      data-e2e="statement-row-category"
      value={props.value}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.currentTarget.value)}
    >
      <option value="">
        {fallback
          ? t.t(`ImportStatement.defaultCategory`, {
            category: categoryLabel(fallback, data.categories),
          })
          : t.t(`ImportStatement.defaultCategoryUnknown`)}
      </option>
      {groups.own.map((category) => (
        <option key={category.id} value={category.id}>{category.label}</option>
      ))}
      {groups.refund.length > 0 && (
        <optgroup label={t.t(`TransactionEditor.refundGroup`)}>
          {groups.refund.map((category) => (
            <option key={category.id} value={category.id}>{category.label}</option>
          ))}
        </optgroup>
      )}
    </select>
  )
}

/**
 * The transfer the review proposed for one row, ticked to accept it: the row is then saved as a
 * transfer with that entry's account instead of as an entry. Cleared, the row is an entry.
 */
function TransferChoice(
  { data, props, suggestion }: {
    data: StatementImportData
    props: ImportChoiceProps
    suggestion: string
  },
): JSX.Element {
  const t = useAppText()
  const account = data.entryAccount?.(suggestion) ?? null
  const text = account
    ? t.t(`ImportStatement.transferWith`, { account })
    : t.t(`ImportStatement.transferUnknown`)
  return (
    <Checkbox
      id={props.id}
      aria-label={`${props.label}: ${text}`}
      labelClass="min-h-11 sm:min-h-9"
      data-e2e="statement-row-transfer"
      checked={props.value !== ``}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.currentTarget.checked ? suggestion : ``)}
    >
      <bdi>{text}</bdi>
    </Checkbox>
  )
}

/** The bank statement kind as the import pages draw it, with the household's `data`. */
export function statementImportView(data: StatementImportData): ImportKindView {
  return {
    limits: BANK_STATEMENT_IMPORT_KIND,
    canCreate: canMutateNotes,
    restoreDays: TRANSACTION_RESTORE_DAYS,
    href: TRANSACTION_PATHS.list,
    words: statementWords,
    options: {
      initial: initialOptions(data),
      render: (props) => <OptionsForm data={data} {...props} />,
      ready: (value) =>
        [value.accountId, value.expenseCategoryId, value.incomeCategoryId].every((id) => !!id),
    },
    review: {
      choice(field, props) {
        if (field === `category`) return <CategoryChoice data={data} props={props} />
        // Only a row the review proposed a transfer for has one to accept or reject.
        if (field === `transfer` && props.suggestion) {
          return <TransferChoice data={data} props={props} suggestion={props.suggestion} />
        }
        return null
      },
    },
  }
}
