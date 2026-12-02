import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { CategoryKind } from "@domain/categories"
import { GroupRole } from "@domain/groups"
import { TransactionKind, TransactionLatestQuery } from "@domain/transactions"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { MemoryTransactionRepository } from "../../_testing/memory-transactions.ts"
import { createTransactionLatestHandler } from "./handlers.ts"

/**
 * The latest-entry read the bot's defaults come from, over the in-memory twin of the entries. The
 * SQL is in `tests/integration/telegram-entries.integration.test.ts`.
 */

const OWNER = 1
const FORMER = 2
const groupId = uuidV7()
const accountId = uuidV7()
const categoryId = uuidV7()

describe(`the latest-entry read`, () => {
  it(`tells a person no longer in the household it does not exist, never their old entry`, async () => {
    const transactions = new MemoryTransactionRepository({
      accounts: new Map([[accountId, { groupId, currency: `USD` }]]),
      categories: new Map([[categoryId, { groupId, kind: CategoryKind.EXPENSE }]]),
      timeZones: new Map([[groupId, `UTC`]]),
      rates: () => Promise.resolve(null),
    })
    await transactions.create({
      groupId,
      id: uuidV7(),
      accountId,
      categoryId,
      kind: TransactionKind.EXPENSE,
      amount: 100,
      currency: `USD`,
      memo: ``,
      date: `2026-11-01`,
      allowance: null,
    }, FORMER)
    const roles = new Map([[OWNER, GroupRole.OWNER]])
    const handler = createTransactionLatestHandler({
      transactions,
      groups: { roleOf: (_group, userId) => Promise.resolve(roles.get(userId) ?? null) },
      now: () => new Date(`2026-11-02T10:00:00.000Z`),
    })
    const read = (userId: number) =>
      handler(
        new TransactionLatestQuery({
          actor: { userId } as TransactionLatestQuery[`data`][`actor`],
          groupId,
          kind: TransactionKind.EXPENSE,
        }),
      )

    await expect(read(FORMER)).rejects.toMatchObject({ code: `GROUP_NOT_FOUND` })
    expect(await read(OWNER)).toEqual({ transaction: null })
  })
})
