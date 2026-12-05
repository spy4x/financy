import type postgres from "postgres"
import {
  assertCanWriteTransactions,
  assertEntryReferences,
  deriveAmounts,
  type EntryRateLookup,
  type EntryReferences,
  type Ledger,
  type LedgerCategory,
  type LedgerRow,
  summarizeLedger,
  summarizeLedgerMonths,
  type Transaction,
  TRANSACTION_EVENTS,
  type TransactionCreateInput,
  type TransactionDeleteInput,
  TransactionError,
  type TransactionFields,
  type TransactionKind,
  type TransactionRepository,
  type TransactionRestoreInput,
  type TransactionUpdateInput,
  TransactionVersionConflictError,
  type TransactionWriteResult,
} from "@domain/transactions"
import {
  GroupNotActiveError,
  lockActorRole,
  recordGroupChange,
} from "@server/groups/group-change-log.ts"
import { recordTombstones } from "@server/groups/group-changes.ts"
import { amountOf } from "@server/accounts/postgres-account-repository.ts"
import { PostgresRateRepository } from "@server/money/postgres-rate-repository.ts"
import type { GroupRole } from "@domain/groups"
import { assertRoomFor } from "@domain/billing"
import { countPlanTransactions } from "./plan-count.ts"

/** A row as postgres.js reads it: the BIGINT columns come as decimal text, the date as text. */
interface TransactionRow extends postgres.Row, Omit<Transaction, "accountAmount" | "amount"> {
  accountAmount: string
  amount: string
}

/**
 * Sets the tags of an entry to those of `tagIds` that exist in its household, as a note's are set.
 * An id the household has no tag for (unknown, another household's, already deleted) is ignored,
 * never an error: a device may have queued an entry naming a tag that is gone. Nothing here
 * touches the entry's row; the write that calls it raises the version and records the change.
 */
async function setTransactionTags(
  transaction: postgres.TransactionSql,
  groupId: string,
  transactionId: string,
  tagIds: readonly string[],
): Promise<void> {
  await transaction`DELETE FROM transaction_tags WHERE transaction_id = ${transactionId}`
  if (tagIds.length === 0) return
  await transaction`
    INSERT INTO transaction_tags (transaction_id, tag_id)
    SELECT ${transactionId}, id FROM tags WHERE group_id = ${groupId} AND id IN ${
    transaction(tagIds)
  }
    ON CONFLICT DO NOTHING
  `
}

/** Reads a rate on a day, as the rate repository does. */
interface RateReader {
  lookup: PostgresRateRepository["lookup"]
  lookupRun: PostgresRateRepository["lookupRun"]
}

/**
 * Records an entry's change on its group. A group deleted since the role check is answered as a
 * missing group, and the write rolls back with it.
 */
async function recordTransactionChange(
  sql: postgres.TransactionSql,
  groupId: string,
  actorId: number,
  eventKind: string,
): Promise<string> {
  try {
    return await recordGroupChange(sql, groupId, actorId, eventKind)
  } catch (error) {
    if (error instanceof GroupNotActiveError) {
      throw new TransactionError("GROUP_NOT_FOUND", "Group not found")
    }
    throw error
  }
}

/**
 * Checks, in the write's own transaction, that the actor may still change the entries, and returns
 * their role. The lock it takes on the group makes every other write of the household wait, so an
 * account or a category cannot change under the entry being written.
 */
async function assertWriterNow(
  transaction: postgres.TransactionSql,
  groupId: string,
  actorId: number,
): Promise<GroupRole> {
  try {
    const role = await lockActorRole(transaction, groupId, actorId)
    assertCanWriteTransactions(role)
    return role as GroupRole
  } catch (error) {
    if (error instanceof GroupNotActiveError) {
      throw new TransactionError("GROUP_NOT_FOUND", "Group not found")
    }
    throw error
  }
}

/**
 * Entries in Postgres. Every write runs in one transaction that checks the actor's role on the
 * locked group row (`lockActorRole`), reads the entry's account and category inside the household
 * under that lock, derives the stored amounts ({@link deriveAmounts}) and records the change on the
 * group. Every statement names the group, so an id from another household matches no row; the
 * table's foreign keys on `(group_id, account_id)` and `(group_id, category_id)` hold the same if a
 * statement forgot it (R17).
 *
 * An entry's tags live in `transaction_tags` ({@link setTransactionTags}); every read returns their
 * ids in id order. A deleted entry keeps its links, so a restore shows them again, and deleting a
 * tag drops its links through the foreign key without touching any entry.
 *
 * Entries write no audit event: the group's activity lists changes to its setup (members,
 * accounts, categories), and an entry's author and editor stay on its row.
 */
export class PostgresTransactionRepository implements TransactionRepository {
  private readonly rates: RateReader

  constructor(private readonly sql: postgres.Sql, rates?: RateReader) {
    this.rates = rates ?? new PostgresRateRepository(sql)
  }

  async get(groupId: string, id: string): Promise<Transaction | null> {
    const row = (
      await this.sql<TransactionRow[]>`
        SELECT ${this.columns()} FROM transactions
        WHERE id = ${id} AND group_id = ${groupId} AND deleted_at IS NULL
      `
    )[0]
    return row ? toTransaction(row) : null
  }

  async listDeleted(groupId: string, limit: number): Promise<Transaction[]> {
    const rows = await this.sql<TransactionRow[]>`
      SELECT ${this.columns()} FROM transactions
      WHERE group_id = ${groupId} AND deleted_at IS NOT NULL
      ORDER BY deleted_at DESC, id
      LIMIT ${limit}
    `
    return rows.map(toTransaction)
  }

  async count(groupId: string): Promise<number> {
    const [{ count }] = await this.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM transactions
      WHERE group_id = ${groupId} AND deleted_at IS NULL
    `
    return count
  }

  /**
   * The household's live entries with `after < change_sequence <= through`, oldest change first:
   * what the changes pull sends (`transaction-changes.ts`). A deleted entry is left out; its
   * tombstone tells a device it is gone.
   */
  async listChanged(groupId: string, after: number, through: number): Promise<Transaction[]> {
    const rows = await this.sql<TransactionRow[]>`
      SELECT ${this.columns()} FROM transactions
      WHERE group_id = ${groupId}
        AND deleted_at IS NULL
        AND change_sequence > ${after}
        AND change_sequence <= ${through}
      ORDER BY change_sequence, id
    `
    return rows.map(toTransaction)
  }

  async timeZoneOf(groupId: string): Promise<string | null> {
    const row = (
      await this.sql<{ timeZone: string }[]>`
        SELECT time_zone FROM groups WHERE id = ${groupId} AND deleted_at IS NULL
      `
    )[0]
    return row?.timeZone ?? null
  }

  async firstDate(groupId: string): Promise<string | null> {
    const [row] = await this.sql<{ first: string | null }[]>`
      SELECT to_char(min(date), 'YYYY-MM-DD') AS first FROM transactions
      WHERE group_id = ${groupId} AND deleted_at IS NULL
    `
    return row?.first ?? null
  }

  /** Through the author index (`idx_transactions_created_by`): one person's entries only. */
  async latest(
    groupId: string,
    userId: number,
    kind: TransactionKind,
  ): Promise<Transaction | null> {
    const [row] = await this.sql<TransactionRow[]>`
      SELECT ${this.columns()} FROM transactions
      WHERE created_by_user_id = ${userId} AND group_id = ${groupId} AND kind = ${kind}
        AND deleted_at IS NULL
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `
    return row ? toTransaction(row) : null
  }

  async create(input: TransactionCreateInput, actorId: number): Promise<TransactionWriteResult> {
    return await this.sql.begin(async (transaction: postgres.TransactionSql) => {
      const repository = new PostgresTransactionRepository(transaction, this.rates)
      const role = await assertWriterNow(transaction, input.groupId, actorId)
      const existing = await repository.find(input.groupId, input.id)
      if (existing) {
        if (
          existing.deletedAt === null && existing.createdByUserId === actorId &&
          sameEntry(existing, input)
        ) {
          return { transaction: existing, created: false }
        }
        throw new TransactionError("ID_ALREADY_EXISTS", "Transaction id is already in use")
      }
      const created = await repository.writeNew(input, actorId, role, null)
      if (!created) {
        throw new TransactionError("ID_ALREADY_EXISTS", "Transaction id is already in use")
      }
      return { transaction: created, created: true }
    })
  }

  /**
   * Writes a new entry: checks its account and category ({@link assertEntryReferences}), derives
   * its stored amounts at its own date's rate ({@link deriveAmounts}), inserts it, checks the plan's
   * room under the household's lock and records its change on the group. Call it on a repository
   * built over a transaction in which the caller already locked the group and read the actor's
   * `role` (`lockActorRole`), as {@link create} and the repeating job do.
   *
   * `occurrence` links an entry the repeating job makes to its rule and date. Returns `null` when
   * the insert hit a unique key instead: the id is taken, or the occurrence was made already.
   */
  async writeNew(
    input: TransactionCreateInput,
    actorId: number,
    role: GroupRole,
    occurrence: { ruleId: string; date: string } | null,
  ): Promise<Transaction | null> {
    const transaction = this.sql as postgres.TransactionSql
    const references = await this.references(input)
    assertEntryReferences(input.kind, references)
    const amounts = await deriveAmounts(input, references.account.currency, null, this.rate)
    // The id is the primary key: another household's entry under it inserts nothing.
    const inserted = (
      await transaction<{ id: string }[]>`
        INSERT INTO transactions (
          id, group_id, account_id, category_id, kind, account_amount, amount, currency,
          converted, memo, date, change_sequence, created_by_user_id, updated_by_user_id,
          recurring_rule_id, occurrence_date
        ) VALUES (
          ${input.id}, ${input.groupId}, ${input.accountId}, ${input.categoryId}, ${input.kind},
          ${amounts.accountAmount}, ${amounts.amount}, ${input.currency}, ${amounts.converted},
          ${input.memo}, ${input.date}::date, 1, ${actorId}, ${actorId},
          ${occurrence?.ruleId ?? null}, ${occurrence?.date ?? null}::date
        )
        ON CONFLICT DO NOTHING
        RETURNING id
      `
    )[0]
    if (!inserted) return null
    if (input.tagIds?.length) {
      await setTransactionTags(transaction, input.groupId, input.id, input.tagIds)
    }
    await this.assertRoom(input.groupId, input.allowance, role)
    return await this.stamp(transaction, input, actorId, TRANSACTION_EVENTS.created)
  }

  async update(input: TransactionUpdateInput, actorId: number): Promise<Transaction> {
    return await this.sql.begin(async (transaction: postgres.TransactionSql) => {
      const repository = new PostgresTransactionRepository(transaction, this.rates)
      await assertWriterNow(transaction, input.groupId, actorId)
      const current = (
        await transaction<TransactionRow[]>`
          SELECT ${repository.columns()} FROM transactions
          WHERE id = ${input.id} AND group_id = ${input.groupId} AND deleted_at IS NULL
          FOR UPDATE
        `
      )[0]
      if (!current) throw new TransactionError("TRANSACTION_NOT_FOUND", "Transaction not found")
      if (current.version !== input.expectedVersion) {
        throw new TransactionVersionConflictError(current.version)
      }
      const references = await repository.references(input)
      assertEntryReferences(input.kind, references)
      const amounts = await deriveAmounts(
        input,
        references.account.currency,
        toTransaction(current),
        repository.rate,
      )
      await transaction`
        UPDATE transactions
        SET account_id = ${input.accountId}, category_id = ${input.categoryId},
            kind = ${input.kind}, account_amount = ${amounts.accountAmount},
            amount = ${amounts.amount}, currency = ${input.currency},
            converted = ${amounts.converted}, memo = ${input.memo}, date = ${input.date}::date,
            version = version + 1, updated_by_user_id = ${actorId},
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ${input.id} AND group_id = ${input.groupId}
      `
      // Left out, the tags stay as they are; given, they replace the whole set.
      if (input.tagIds !== undefined) {
        await setTransactionTags(transaction, input.groupId, input.id, input.tagIds)
      }
      return await repository.stamp(transaction, input, actorId, TRANSACTION_EVENTS.updated)
    })
  }

  async delete(input: TransactionDeleteInput, actorId: number): Promise<Transaction> {
    return await this.sql.begin(async (transaction: postgres.TransactionSql) => {
      const repository = new PostgresTransactionRepository(transaction, this.rates)
      await assertWriterNow(transaction, input.groupId, actorId)
      // A person's own delete is not an import's: the import's Undo never brings the entry back.
      const [row] = await transaction<{ id: string }[]>`
        UPDATE transactions
        SET deleted_at = CURRENT_TIMESTAMP,
            version = version + 1,
            updated_by_user_id = ${actorId},
            updated_at = CURRENT_TIMESTAMP,
            replaced_by_import_id = NULL
        WHERE id = ${input.id} AND group_id = ${input.groupId} AND deleted_at IS NULL
          AND version = ${input.expectedVersion}
        RETURNING id
      `
      if (!row) return await repository.refuseStaleWrite(input.groupId, input.id)
      const deleted = await repository.stamp(
        transaction,
        input,
        actorId,
        TRANSACTION_EVENTS.deleted,
      )
      await recordTombstones(
        transaction,
        input.groupId,
        `transactions`,
        [input.id],
        deleted.changeSequence,
      )
      return deleted
    })
  }

  async restore(input: TransactionRestoreInput, actorId: number): Promise<Transaction> {
    return await this.sql.begin(async (transaction: postgres.TransactionSql) => {
      const repository = new PostgresTransactionRepository(transaction, this.rates)
      const role = await assertWriterNow(transaction, input.groupId, actorId)
      // Restored by hand, the entry no longer waits on the import that replaced it, so a later
      // delete by hand is not undone by that import's Undo.
      const [row] = await transaction<{ id: string }[]>`
        UPDATE transactions
        SET deleted_at = NULL,
            version = version + 1,
            updated_by_user_id = ${actorId},
            updated_at = CURRENT_TIMESTAMP,
            replaced_by_import_id = NULL
        WHERE id = ${input.id} AND group_id = ${input.groupId} AND deleted_at IS NOT NULL
        RETURNING id
      `
      if (!row) throw new TransactionError("TRANSACTION_NOT_FOUND", "Transaction not found")
      await repository.assertRoom(input.groupId, input.allowance, role)
      return await repository.stamp(transaction, input, actorId, TRANSACTION_EVENTS.restored)
    })
  }

  /**
   * The household's live entries from `from` to `to` as one {@link Ledger} in `currency`. The
   * database sums them per category, day and currency; {@link summarizeLedger} converts each sum
   * at its day's rate. An entry paid in `currency` counts its original amount, exact; any other
   * counts what moved in its account, in the account's currency (R4).
   */
  async ledger(groupId: string, currency: string, from: string, to: string): Promise<Ledger> {
    const { rows, categories } = await this.ledgerRows(groupId, currency, from, to)
    const rate = await this.ratesOf(rows, currency, from, to)
    return await summarizeLedger(rows, categories, { currency, from, to }, rate)
  }

  /**
   * {@link ledger} for each calendar month from `from` to `to`, from one read of the entries: the
   * database sums them per category, day and currency over the whole range, and
   * {@link summarizeLedgerMonths} cuts the sums into months.
   */
  async ledgerMonths(
    groupId: string,
    currency: string,
    from: string,
    to: string,
  ): Promise<Ledger[]> {
    const { rows, categories } = await this.ledgerRows(groupId, currency, from, to)
    const rate = await this.ratesOf(rows, currency, from, to)
    return await summarizeLedgerMonths(rows, categories, { currency, from, to }, rate)
  }

  /**
   * The rates a ledger's `rows` convert at into `currency`, from one read of the period's rates
   * ({@link PostgresRateRepository.lookupRun}); no read when every row is in `currency`.
   */
  private async ratesOf(
    rows: readonly LedgerRow[],
    currency: string,
    from: string,
    to: string,
  ): Promise<EntryRateLookup> {
    const foreign = [...new Set(rows.map((row) => row.currency))].filter((code) =>
      code !== currency
    )
    return foreign.length === 0
      ? this.rate
      : await this.rates.lookupRun(foreign, currency, from, to)
  }

  /** The sums a ledger converts, per category, day and currency, and the household's categories. */
  private async ledgerRows(
    groupId: string,
    currency: string,
    from: string,
    to: string,
  ): Promise<{ rows: LedgerRow[]; categories: LedgerCategory[] }> {
    const [rows, categories] = await Promise.all([
      this.sql<(Omit<LedgerRow, "amount"> & { amount: string })[]>`
        SELECT
          transactions.category_id,
          CASE WHEN transactions.currency = ${currency} THEN transactions.currency
            ELSE accounts.currency END AS currency,
          to_char(transactions.date, 'YYYY-MM-DD') AS date,
          sum(
            CASE WHEN transactions.currency = ${currency} THEN transactions.amount
              ELSE transactions.account_amount END
          )::text AS amount
        FROM transactions
        INNER JOIN accounts
          ON accounts.id = transactions.account_id AND accounts.group_id = transactions.group_id
        WHERE transactions.group_id = ${groupId} AND transactions.deleted_at IS NULL
          AND transactions.date BETWEEN ${from}::date AND ${to}::date
        GROUP BY 1, 2, 3
      `,
      this.sql<LedgerCategory[]>`
        SELECT id, kind, parent_id FROM categories WHERE group_id = ${groupId}
      `,
    ])
    return {
      // A sum past the safe range reads as an unsafe number, which the summary reports as too large.
      rows: rows.map((row) => ({ ...row, amount: Number(row.amount) })),
      categories,
    }
  }

  /** The rate lookup {@link deriveAmounts} and {@link summarizeLedger} take. */
  private readonly rate: EntryRateLookup = async (base, quote, date) => {
    const lookup = await this.rates.lookup(base, quote, date)
    return lookup.found ? lookup.rate : null
  }

  /** The entry's account, live, and its category, archived ones included, inside the household. */
  private async references(
    input: { groupId: string; accountId: string; categoryId: string },
  ): Promise<EntryReferences> {
    const [account, category] = await Promise.all([
      this.sql<{ currency: string }[]>`
        SELECT currency FROM accounts
        WHERE id = ${input.accountId} AND group_id = ${input.groupId} AND deleted_at IS NULL
      `,
      this.sql<{ kind: number }[]>`
        SELECT kind FROM categories WHERE id = ${input.categoryId} AND group_id = ${input.groupId}
      `,
    ])
    return { account: account[0] ?? null, category: category[0] ?? null }
  }

  /**
   * Refuses a write that just added a live entry to a household past its plan's `allowance`, which
   * counts entries and transfers together. It runs after the write, under the lock on the household
   * that every other entry and transfer write takes. No cap needs no count.
   */
  private async assertRoom(
    groupId: string,
    allowance: number | null,
    role: GroupRole,
  ): Promise<void> {
    if (allowance === null) return
    assertRoomFor(
      "maxTransactions",
      allowance,
      (await countPlanTransactions(this.sql, groupId)) - 1,
      role,
    )
  }

  /** An entry of the group, live or deleted. */
  private async find(groupId: string, id: string): Promise<Transaction | null> {
    const row = (
      await this.sql<TransactionRow[]>`
        SELECT ${this.columns()} FROM transactions WHERE id = ${id} AND group_id = ${groupId}
      `
    )[0]
    return row ? toTransaction(row) : null
  }

  /**
   * Records the change of an entry written in this transaction on its group, stores the sequence
   * on the entry and returns the entry as it now reads.
   */
  private async stamp(
    transaction: postgres.TransactionSql,
    input: { groupId: string; id: string },
    actorId: number,
    eventKind: string,
  ): Promise<Transaction> {
    const sequence = await recordTransactionChange(transaction, input.groupId, actorId, eventKind)
    const row = (
      await this.sql<TransactionRow[]>`
        UPDATE transactions SET change_sequence = ${sequence}::bigint
        WHERE id = ${input.id} AND group_id = ${input.groupId}
        RETURNING ${this.columns()}
      `
    )[0]
    if (!row) {
      throw new Error(`Transaction ${input.id} vanished while its change was being recorded`)
    }
    return toTransaction(row)
  }

  /** Explains why a write matched no row: the entry is gone, or it is at another version. */
  private async refuseStaleWrite(groupId: string, id: string): Promise<never> {
    const current = (
      await this.sql<{ version: number }[]>`
        SELECT version FROM transactions
        WHERE id = ${id} AND group_id = ${groupId} AND deleted_at IS NULL
      `
    )[0]
    if (!current) throw new TransactionError("TRANSACTION_NOT_FOUND", "Transaction not found")
    throw new TransactionVersionConflictError(current.version)
  }

  private columns() {
    return this.sql`
      transactions.id,
      transactions.group_id,
      transactions.account_id,
      transactions.category_id,
      transactions.kind,
      transactions.account_amount::text AS account_amount,
      transactions.amount::text AS amount,
      transactions.currency,
      transactions.converted,
      transactions.memo,
      to_char(transactions.date, 'YYYY-MM-DD') AS date,
      transactions.version,
      transactions.change_sequence::text AS change_sequence,
      transactions.created_by_user_id,
      transactions.updated_by_user_id,
      transactions.created_at,
      transactions.updated_at,
      transactions.deleted_at,
      COALESCE(
        (
          SELECT array_agg(tag_id ORDER BY tag_id) FROM transaction_tags
          WHERE transaction_id = transactions.id
        ),
        '{}'
      ) AS tag_ids
    `
  }
}

/** Whether a stored entry is what a retried create asks for, sign and stated account amount aside. */
function sameEntry(existing: Transaction, input: TransactionFields): boolean {
  return existing.accountId === input.accountId && existing.categoryId === input.categoryId &&
    existing.kind === input.kind && Math.abs(existing.amount) === input.amount &&
    existing.currency === input.currency && existing.memo === input.memo &&
    existing.date === input.date &&
    (input.accountAmount === undefined || Math.abs(existing.accountAmount) === input.accountAmount)
}

function toTransaction(row: TransactionRow): Transaction {
  return {
    id: row.id,
    groupId: row.groupId,
    accountId: row.accountId,
    categoryId: row.categoryId,
    kind: row.kind,
    accountAmount: amountOf(row.accountAmount),
    amount: amountOf(row.amount),
    currency: row.currency,
    converted: row.converted,
    memo: row.memo,
    date: row.date,
    tagIds: row.tagIds,
    version: row.version,
    changeSequence: row.changeSequence,
    createdByUserId: row.createdByUserId,
    updatedByUserId: row.updatedByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  }
}
