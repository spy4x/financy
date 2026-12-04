/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import { unzipSync } from "fflate"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { DataExportStatus, TELEGRAM_METHOD } from "@domain/identity"
import { NotificationKind } from "@domain/notifications"
import {
  DATA_EXPORT_BUILD_JOB,
  dataExportKey,
  latestDataExport,
  readyDataExportFile,
  requestDataExport,
} from "@server/auth/data-export.ts"
import type { ServerFiles } from "@server/files/files.ts"
import {
  buildDataExport,
  DATA_EXPORT_EXPIRE_JOB,
  DATA_EXPORT_MAIL_JOB,
  dataExportBuildJob,
  dataExportExpireJob,
} from "@server/jobs/data-export.ts"
import { DATA_EXPORT_SECTIONS } from "@server/jobs/data-export-sections.ts"
import { type JobDeps, JOBS } from "@server/jobs/registry.ts"
import { NOTES_OFF, NOTES_ON, type NotesSetup } from "@server/notes/setup.ts"
import { team, withSchema } from "./group-team.ts"

/**
 * A person's data export against a real Postgres built from schema.sql: what the ZIP holds and
 * leaves out, one request a day, the build job and the file's expiry. Needs "DB_HOST", "DB_USER",
 * "DB_PASS" and "DB_NAME" (recipe in docs/handoff.md); it fails when they are missing.
 */

/** Values that must never leave the database in an export. */
const SECRETS = {
  password: `argon2id$secret-password-hash`,
  session: `a1`.repeat(32),
  totp: `JBSWY3DPEHPK3PXPSECRET`,
  apiToken: `b2`.repeat(32),
  invitation: `c3`.repeat(32),
  pushAuth: `push-auth-secret`,
  pushKey: `push-p256dh-secret`,
  pushEndpoint: `https://push.example.com/send/endpoint-secret`,
  subscriberKey: `subscriber-unsubscribe-key`,
}

/** A fake store that keeps what it was given. */
function memoryFiles() {
  const stored = new Map<string, Uint8Array>()
  const files: ServerFiles = {
    put: (key, body) => (stored.set(key, body), Promise.resolve()),
    read: (key) => Promise.resolve(stored.get(key) ?? null),
    delete: (key) => (stored.delete(key), Promise.resolve()),
    deleteOlderThan: () => Promise.resolve(0),
  }
  return { files, stored }
}

async function note(sql: postgres.Sql, groupId: string, userId: number, title: string) {
  const id = uuidV7()
  await sql`
    INSERT INTO notes (id, group_id, title, body, change_sequence, created_by_user_id,
      updated_by_user_id)
    VALUES (${id}, ${groupId}, ${title}, ${`Body of ${title}`}, 1, ${userId}, ${userId})
  `
  return id
}

/** The person's sign-in rows, every one holding a secret from {@link SECRETS}. */
/** A liability of -1.234 BHD named `name` in `groupId`, created by `userId`; answers its id. */
async function account(sql: postgres.Sql, groupId: string, userId: number, name: string) {
  const id = uuidV7()
  await sql`
    INSERT INTO accounts (
      id, group_id, name, kind, currency, starting_balance, change_sequence, created_by_user_id
    ) VALUES (${id}, ${groupId}, ${name}, 6, 'BHD', -1234, 1, ${userId})
  `
  return id
}

/** An archived income category named `name` in `groupId`, created by `userId`; answers its id. */
async function category(sql: postgres.Sql, groupId: string, userId: number, name: string) {
  const id = uuidV7()
  await sql`
    INSERT INTO categories (
      id, group_id, name, kind, icon, color, archived_at, change_sequence, created_by_user_id
    ) VALUES (${id}, ${groupId}, ${name}, 2, 'wallet', '#15803d', now(), 1, ${userId})
  `
  return id
}

/**
 * An expense of 5.000 BHD paid as 13.30 USD, entered by `userId` in `groupId` on `accountId` and
 * `categoryId`, deleted when `deleted`; answers its id.
 */
async function entry(
  sql: postgres.Sql,
  ids: { groupId: string; userId: number; accountId: string; categoryId: string },
  memo: string,
  deleted = false,
) {
  const id = uuidV7()
  await sql`
    INSERT INTO transactions (
      id, group_id, account_id, category_id, kind, account_amount, amount, currency, converted,
      memo, date, change_sequence, created_by_user_id, deleted_at
    ) VALUES (${id}, ${ids.groupId}, ${ids.accountId}, ${ids.categoryId}, 1, -5000, -1330, 'USD',
      true, ${memo}, '2026-11-02', 1, ${ids.userId}, ${deleted ? new Date() : null})
  `
  return id
}

async function signInRows(sql: postgres.Sql, userId: number, groupId: string) {
  const email = `person-${userId}@example.com`
  await sql`INSERT INTO auth_email_owners (email, user_id) VALUES (${email}, ${userId})`
  const [key] = await sql<{ id: number }[]>`
    INSERT INTO auth_keys (user_id, method, subject, email, secret, proven_at)
    VALUES (${userId}, 'password', ${email}, ${email}, ${SECRETS.password}, now())
    RETURNING id
  `
  await sql`
    INSERT INTO auth_sessions (user_id, key_id, token_hash, status, second_factor, expires_at,
      device_name)
    VALUES (${userId}, ${key.id}, ${SECRETS.session}, 1, 1, now() + interval '1 day',
      'Firefox on Linux')
  `
  await sql`INSERT INTO user_totp (user_id, secret, confirmed_at) VALUES (${userId}, ${SECRETS.totp}, now())`
  await sql`
    INSERT INTO api_tokens (id, user_id, group_id, name, token_hash, access)
    VALUES (${uuidV7()}, ${userId}, ${groupId}, 'Zapier', ${SECRETS.apiToken}, 1)
  `
  await sql`
    INSERT INTO group_invitations (id, group_id, token_hash, role, email, created_by_user_id,
      expires_at)
    VALUES (${uuidV7()}, ${groupId}, ${SECRETS.invitation}, 1, 'invitee@example.com', ${userId},
      now() + interval '7 days')
  `
  await sql`
    INSERT INTO user_push_tokens (user_id, device_id, endpoint, auth, p256dh)
    VALUES (${userId}, 'device-1', ${SECRETS.pushEndpoint}, ${SECRETS.pushAuth}, ${SECRETS.pushKey})
  `
  await sql`
    INSERT INTO subscribers (list_id, email, key, subscribed_at)
    VALUES ('news', ${email}, ${SECRETS.subscriberKey}, now())
  `
}

/** The ZIP's files as text, a byte-order mark kept. */
function unzip(bytes: Uint8Array): Record<string, string> {
  const decoder = new TextDecoder(`utf-8`, { ignoreBOM: true })
  return Object.fromEntries(
    Object.entries(unzipSync(bytes)).map(([name, file]) => [name, decoder.decode(file)]),
  )
}

Deno.test("data export: holds the person's own rows, as JSON and one CSV per section", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor } = await team(sql)
    await sql`UPDATE users SET first_name = 'Ada', last_name = 'Lovelace' WHERE id = ${editor}`
    const mine = await note(sql, groupId, editor, `Mine, with "quotes", commas`)
    await signInRows(sql, editor, groupId)

    const files = unzip(await buildDataExport(sql, editor, new Date(`2026-10-23T10:00:00Z`)))

    expect(Object.keys(files).sort()).toEqual(
      [`README.txt`, `data.json`, ...DATA_EXPORT_SECTIONS.map((s) => `${s.name}.csv`)].sort(),
    )
    const data = JSON.parse(files[`data.json`])
    expect(data).toMatchObject({
      format: `seed.data-export`,
      exportedAt: `2026-10-23T10:00:00.000Z`,
    })
    expect(data.sections.profile).toEqual([expect.objectContaining({
      firstName: `Ada`,
      lastName: `Lovelace`,
    })])
    expect(data.sections.notes.map((n: { id: string }) => n.id)).toEqual([mine])
    expect(data.sections.groups.map((g: { role: string }) => g.role).sort()).toEqual([
      `editor`,
      `owner`,
    ])
    expect(data.sections.sessions[0]).toMatchObject({
      device: `Firefox on Linux`,
      status: `active`,
    })
    // Dates are ISO 8601 in UTC.
    expect(data.sections.notes[0].createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
    // A CSV file is UTF-8 with a byte-order mark and a header row, its cells quoted as needed.
    const notes = files[`notes.csv`].split(`\r\n`)
    expect(notes[0]).toBe(`\uFEFFid,groupId,title,body,tagIds,createdAt,updatedAt,deletedAt`)
    expect(notes[1]).toContain(`"Mine, with ""quotes"", commas"`)
  })
})

Deno.test("data export: leaves out other people's notes, tags and groups, even in a shared group", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner, stranger } = await team(sql)
    const [strangers] = await sql<{ groupId: string }[]>`
      SELECT group_id FROM group_members WHERE user_id = ${stranger}
    `
    await note(sql, groupId, editor, `Editor's note`)
    await note(sql, groupId, owner, `Owner's note in the shared group`)
    await note(sql, strangers.groupId, stranger, `Stranger's note`)
    await sql`
      INSERT INTO tags (id, group_id, name, change_sequence, created_by_user_id)
      VALUES (${uuidV7()}, ${groupId}, 'Owner tag', 1, ${owner})
    `
    await account(sql, groupId, owner, `Owner account`)
    await category(sql, groupId, owner, `Owner category`)

    const text = Object.values(unzip(await buildDataExport(sql, editor, new Date()))).join(`\n`)

    expect(text).toContain(`Editor's note`)
    expect(text).not.toContain(`Owner's note`)
    expect(text).not.toContain(`Stranger's note`)
    expect(text).not.toContain(`Owner tag`)
    expect(text).not.toContain(`Owner account`)
    expect(text).not.toContain(`Owner category`)
    expect(text).not.toContain(strangers.groupId)
  })
})

Deno.test("data export: lists the finance accounts the person created, the kind as a word, the amount in the smallest unit and the aliases as a list", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor } = await team(sql)
    const id = await account(sql, groupId, editor, `Wallet`)
    await sql`UPDATE accounts SET aliases = ${sql.array([`Purse`, `Наличка`])}::text[]
      WHERE id = ${id}`

    const files = unzip(await buildDataExport(sql, editor, new Date()))

    expect(JSON.parse(files[`data.json`]).sections.finance_accounts).toEqual([
      expect.objectContaining({
        id,
        groupId,
        name: `Wallet`,
        kind: `liability`,
        currency: `BHD`,
        startingBalance: `-1234`,
        aliases: [`Purse`, `Наличка`],
        isDefault: false,
        archivedAt: null,
        deletedAt: null,
      }),
    ])
    expect(files[`finance_accounts.csv`].split(`\r\n`)[0]).toBe(
      `\uFEFFid,groupId,name,kind,currency,startingBalance,aliases,isDefault,archivedAt,createdAt,updatedAt,deletedAt`,
    )
    expect(files[`finance_accounts.csv`].split(`\r\n`)[1])
      .toContain(`"[""Purse"",""Наличка""]"`)
  })
})

Deno.test("data export: lists the finance categories the person created, archived ones included, the kind as a word and the aliases as a list", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor } = await team(sql)
    const id = await category(sql, groupId, editor, `Side income`)
    await sql`UPDATE categories SET aliases = ${sql.array([`Freelance`, `Side gig`])}::text[]
      WHERE id = ${id}`

    const files = unzip(await buildDataExport(sql, editor, new Date()))

    expect(JSON.parse(files[`data.json`]).sections.finance_categories).toEqual([
      expect.objectContaining({
        id,
        groupId,
        parentId: null,
        name: `Side income`,
        kind: `income`,
        icon: `wallet`,
        color: `#15803d`,
        aliases: [`Freelance`, `Side gig`],
        archivedAt: expect.stringMatching(/^\d{4}-/),
      }),
    ])
    expect(files[`finance_categories.csv`].split(`\r\n`)[0]).toBe(
      `\uFEFFid,groupId,parentId,name,kind,icon,color,aliases,archivedAt,createdAt,updatedAt`,
    )
    expect(files[`finance_categories.csv`].split(`\r\n`)[1])
      .toContain(`"[""Freelance"",""Side gig""]"`)
  })
})

Deno.test("data export: lists the finance entries the person created, deleted ones included, never another member's", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner } = await team(sql)
    const accountId = await account(sql, groupId, owner, `Shared wallet`)
    // An expense needs an expense category; the helper's is an income one, which takes a refund.
    const categoryId = uuidV7()
    await sql`
      INSERT INTO categories (id, group_id, name, kind, icon, color, change_sequence)
      VALUES (${categoryId}, ${groupId}, 'Food', 1, 'tag', '#c2410c', 1)
    `
    const refs = { groupId, accountId, categoryId }
    const mine = await entry(sql, { ...refs, userId: editor }, `Editor's lunch`)
    const binned = await entry(sql, { ...refs, userId: editor }, `Editor's binned`, true)
    await entry(sql, { ...refs, userId: owner }, `Owner's dinner`)
    // The entry's tags the person made are listed; another member's tag id stays out, as notes do.
    const [editorsTag, ownersTag] = [uuidV7(), uuidV7()]
    await sql`
      INSERT INTO tags (id, group_id, name, change_sequence, created_by_user_id) VALUES
        (${editorsTag}, ${groupId}, 'Trip', 1, ${editor}),
        (${ownersTag}, ${groupId}, 'Wedding', 1, ${owner})
    `
    await sql`
      INSERT INTO transaction_tags (transaction_id, tag_id)
      VALUES (${mine}, ${editorsTag}), (${mine}, ${ownersTag})
    `

    const files = unzip(await buildDataExport(sql, editor, new Date()))

    const rows: { id: string }[] = JSON.parse(files[`data.json`]).sections.finance_entries
    expect(rows.map((row) => row.id).sort()).toEqual([mine, binned].sort())
    expect(rows.find((row) => row.id === mine)).toEqual({
      id: mine,
      groupId,
      accountId,
      categoryId,
      kind: `expense`,
      amount: `-1330`,
      currency: `USD`,
      accountAmount: `-5000`,
      converted: true,
      memo: `Editor's lunch`,
      date: `2026-11-02`,
      tagIds: editorsTag,
      createdAt: expect.stringMatching(/^\d{4}-/),
      updatedAt: expect.stringMatching(/^\d{4}-/),
      deletedAt: null,
    })
    expect(rows.find((row) => row.id === binned)).toMatchObject({
      tagIds: ``,
      deletedAt: expect.stringMatching(/^\d{4}-/),
    })
    expect(Object.values(files).join(`\n`)).not.toContain(`Owner's dinner`)
    expect(files[`finance_entries.csv`].split(`\r\n`)[0]).toBe(
      `\uFEFFid,groupId,accountId,categoryId,kind,amount,currency,accountAmount,converted,memo,date,tagIds,createdAt,updatedAt,deletedAt`,
    )
  })
})

Deno.test("data export: lists the transfers the person created, deleted ones included, never another member's", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner } = await team(sql)
    const from = await account(sql, groupId, owner, `Shared wallet`)
    const to = await account(sql, groupId, owner, `Shared savings`)
    const transfer = async (userId: number, memo: string, deleted = false) => {
      const id = uuidV7()
      await sql`
        INSERT INTO transfers (
          id, group_id, from_account_id, to_account_id, sent_amount, received_amount, converted,
          memo, date, change_sequence, created_by_user_id, deleted_at
        ) VALUES (${id}, ${groupId}, ${from}, ${to}, 5000, 5000, false, ${memo}, '2026-11-03', 1,
          ${userId}, ${deleted ? new Date() : null})
      `
      return id
    }
    const mine = await transfer(editor, `Editor's savings`)
    const binned = await transfer(editor, `Editor's binned`, true)
    await transfer(owner, `Owner's savings`)

    const files = unzip(await buildDataExport(sql, editor, new Date()))

    const rows: { id: string }[] = JSON.parse(files[`data.json`]).sections.finance_transfers
    expect(rows.map((row) => row.id).sort()).toEqual([mine, binned].sort())
    expect(rows.find((row) => row.id === mine)).toEqual({
      id: mine,
      groupId,
      fromAccountId: from,
      toAccountId: to,
      sentAmount: `5000`,
      receivedAmount: `5000`,
      converted: false,
      memo: `Editor's savings`,
      date: `2026-11-03`,
      createdAt: expect.stringMatching(/^\d{4}-/),
      updatedAt: expect.stringMatching(/^\d{4}-/),
      deletedAt: null,
    })
    expect(rows.find((row) => row.id === binned)).toMatchObject({
      deletedAt: expect.stringMatching(/^\d{4}-/),
    })
    expect(Object.values(files).join(`\n`)).not.toContain(`Owner's savings`)
    expect(files[`finance_transfers.csv`].split(`\r\n`)[0]).toBe(
      `\uFEFFid,groupId,fromAccountId,toAccountId,sentAmount,receivedAmount,converted,memo,date,createdAt,updatedAt,deletedAt`,
    )
  })
})

Deno.test("data export: lists the budget limits, methods and envelope moves the person set, never another member's or a former household's", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner } = await team(sql)
    const left = uuidV7()
    // A household the editor never joined or has left: only the owner belongs to it.
    await sql`
      INSERT INTO groups (id, name, owner_user_id) VALUES (${left}, 'Former household', ${owner})
    `
    const expense = async (inGroup: string, name: string) => {
      const id = uuidV7()
      await sql`
        INSERT INTO categories (id, group_id, name, kind, icon, color, change_sequence)
        VALUES (${id}, ${inGroup}, ${name}, 1, 'tag', '#c2410c', 1)
      `
      return id
    }
    const food = await expense(groupId, `Food`)
    const fun = await expense(groupId, `Fun`)
    const elsewhere = await expense(left, `Food`)
    const elsewhereFun = await expense(left, `Fun`)
    const budget = async (inGroup: string, categoryId: string, month: string, userId: number) => {
      const id = uuidV7()
      await sql`
        INSERT INTO budgets (id, group_id, category_id, month, amount, currency, change_sequence,
          created_by_user_id)
        VALUES (${id}, ${inGroup}, ${categoryId}, ${month}, 40000, 'EUR', 1, ${userId})
      `
      return id
    }
    const mine = await budget(groupId, food, `2026-11-01`, editor)
    await budget(groupId, food, `2026-12-01`, owner)
    await budget(left, elsewhere, `2026-11-01`, editor)
    const method = uuidV7()
    await sql`
      INSERT INTO budget_methods (id, group_id, month, method, change_sequence, created_by_user_id)
      VALUES (${method}, ${groupId}, '2026-11-01', 2, 1, ${editor}),
        (${uuidV7()}, ${groupId}, '2026-12-01', 1, 1, ${owner}),
        (${uuidV7()}, ${left}, '2026-11-01', 2, 1, ${editor})
    `
    const move = uuidV7()
    await sql`
      INSERT INTO budget_moves (id, group_id, month, from_category_id, to_category_id, amount,
        currency, change_sequence, created_by_user_id)
      VALUES (${move}, ${groupId}, '2026-11-01', ${food}, ${fun}, 2500, 'EUR', 1, ${editor}),
        (${uuidV7()}, ${groupId}, '2026-11-01', ${fun}, ${food}, 100, 'EUR', 1, ${owner}),
        (${uuidV7()}, ${left}, '2026-11-01', ${elsewhere}, ${elsewhereFun}, 300, 'EUR', 1, ${editor})
    `

    const files = unzip(await buildDataExport(sql, editor, new Date()))

    const sections = JSON.parse(files[`data.json`]).sections
    expect(sections.finance_budgets).toEqual([{
      id: mine,
      groupId,
      categoryId: food,
      month: `2026-11`,
      amount: `40000`,
      currency: `EUR`,
      createdAt: expect.stringMatching(/^\d{4}-/),
      updatedAt: expect.stringMatching(/^\d{4}-/),
    }])
    expect(sections.finance_budget_methods).toEqual([{
      id: method,
      groupId,
      month: `2026-11`,
      method: 2,
      createdAt: expect.stringMatching(/^\d{4}-/),
      updatedAt: expect.stringMatching(/^\d{4}-/),
    }])
    expect(sections.finance_budget_moves).toEqual([{
      id: move,
      groupId,
      month: `2026-11`,
      fromCategoryId: food,
      toCategoryId: fun,
      amount: `2500`,
      currency: `EUR`,
      createdAt: expect.stringMatching(/^\d{4}-/),
    }])
    expect(files[`finance_budgets.csv`].split(`\r\n`)[0]).toBe(
      `﻿id,groupId,categoryId,month,amount,currency,createdAt,updatedAt`,
    )
  })
})

Deno.test("data export: lists the repeating entries the person created, deleted ones included, never another member's or a former household's", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner } = await team(sql)
    const left = uuidV7()
    // A household the editor never joined or has left: only the owner belongs to it.
    await sql`
      INSERT INTO groups (id, name, owner_user_id) VALUES (${left}, 'Former household', ${owner})
    `
    const accountId = await account(sql, groupId, owner, `Shared wallet`)
    const categoryId = await category(sql, groupId, owner, `Salary`)
    const elsewhereAccount = await account(sql, left, owner, `Old wallet`)
    const elsewhereCategory = await category(sql, left, owner, `Old salary`)
    const rule = async (
      inGroup: string,
      refs: { accountId: string; categoryId: string },
      userId: number,
      memo: string,
      deleted = false,
    ) => {
      const id = uuidV7()
      await sql`
        INSERT INTO recurring_rules (id, group_id, account_id, category_id, kind, amount,
          account_amount, currency, memo, rrule, start_date, count, skipped_dates, made_through,
          paused_reason, change_sequence, created_by_user_id, deleted_at)
        VALUES (${id}, ${inGroup}, ${refs.accountId}, ${refs.categoryId}, 2, 250000, 9500,
          'USD', ${memo}, 'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1', '2026-10-31', 12,
          '{2026-12-31,2026-11-30}', '2026-11-30', 2, 1, ${userId},
          ${deleted ? new Date() : null})
      `
      return id
    }
    const mine = await rule(groupId, { accountId, categoryId }, editor, `Editor's salary`)
    const binned = await rule(groupId, { accountId, categoryId }, editor, `Editor's binned`, true)
    await rule(groupId, { accountId, categoryId }, owner, `Owner's salary`)
    await rule(
      left,
      { accountId: elsewhereAccount, categoryId: elsewhereCategory },
      editor,
      `Former household's salary`,
    )

    const files = unzip(await buildDataExport(sql, editor, new Date()))

    const rows: { id: string }[] = JSON.parse(files[`data.json`]).sections
      .finance_recurring_rules
    expect(rows.map((row) => row.id).sort()).toEqual([mine, binned].sort())
    expect(rows.find((row) => row.id === mine)).toEqual({
      id: mine,
      groupId,
      accountId,
      categoryId,
      kind: `income`,
      amount: `250000`,
      currency: `USD`,
      accountAmount: `9500`,
      memo: `Editor's salary`,
      rrule: `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1`,
      startDate: `2026-10-31`,
      endDate: null,
      count: 12,
      skippedDates: [`2026-11-30`, `2026-12-31`],
      madeThrough: `2026-11-30`,
      pausedReason: 2,
      createdAt: expect.stringMatching(/^\d{4}-/),
      updatedAt: expect.stringMatching(/^\d{4}-/),
      deletedAt: null,
    })
    expect(rows.find((row) => row.id === binned)).toMatchObject({
      deletedAt: expect.stringMatching(/^\d{4}-/),
    })
    const everything = Object.values(files).join(`\n`)
    expect(everything).not.toContain(`Owner's salary`)
    expect(everything).not.toContain(`Former household's salary`)
    const csv = files[`finance_recurring_rules.csv`].split(`\r\n`)
    expect(csv[0]).toBe(
      `\uFEFFid,groupId,accountId,categoryId,kind,amount,currency,accountAmount,memo,rrule,startDate,endDate,count,skippedDates,madeThrough,pausedReason,createdAt,updatedAt,deletedAt`,
    )
  })
})

Deno.test("data export: lists the goals the person created, deleted ones included, never another member's or a former household's", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner } = await team(sql)
    const left = uuidV7()
    // A household the editor never joined or has left: only the owner belongs to it.
    await sql`
      INSERT INTO groups (id, name, owner_user_id) VALUES (${left}, 'Former household', ${owner})
    `
    const goal = async (inGroup: string, userId: number, name: string, deleted = false) => {
      const id = uuidV7()
      await sql`
        INSERT INTO goals (id, group_id, name, target_amount, saved_amount, currency, target_date,
          change_sequence, created_by_user_id, deleted_at)
        VALUES (${id}, ${inGroup}, ${name}, 2000000, 150000, 'NZD', '2027-06-30', 1, ${userId},
          ${deleted ? new Date() : null})
      `
      return id
    }
    const mine = await goal(groupId, editor, `Editor's van fund`)
    const binned = await goal(groupId, editor, `Editor's binned goal`, true)
    await goal(groupId, owner, `Owner's goal`)
    await goal(left, editor, `Former household's goal`)

    const files = unzip(await buildDataExport(sql, editor, new Date()))

    const rows: { id: string }[] = JSON.parse(files[`data.json`]).sections.finance_goals
    expect(rows.map((row) => row.id).sort()).toEqual([mine, binned].sort())
    expect(rows.find((row) => row.id === mine)).toEqual({
      id: mine,
      groupId,
      name: `Editor's van fund`,
      targetAmount: `2000000`,
      savedAmount: `150000`,
      currency: `NZD`,
      targetDate: `2027-06-30`,
      createdAt: expect.stringMatching(/^\d{4}-/),
      updatedAt: expect.stringMatching(/^\d{4}-/),
      deletedAt: null,
    })
    expect(rows.find((row) => row.id === binned)).toMatchObject({
      deletedAt: expect.stringMatching(/^\d{4}-/),
    })
    const everything = Object.values(files).join(`\n`)
    expect(everything).not.toContain(`Owner's goal`)
    expect(everything).not.toContain(`Former household's goal`)
    expect(files[`finance_goals.csv`].split(`\r\n`)[0]).toBe(
      `﻿id,groupId,name,targetAmount,savedAmount,currency,targetDate,createdAt,updatedAt,deletedAt`,
    )
  })
})

Deno.test("data export: lists the payees whose category the person chose last, never another member's or a former household's", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner } = await team(sql)
    const left = uuidV7()
    await sql`
      INSERT INTO groups (id, name, owner_user_id) VALUES (${left}, 'Former household', ${owner})
    `
    const food = await category(sql, groupId, owner, `Food`)
    const elsewhere = await category(sql, left, owner, `Food`)
    const mine = uuidV7()
    await sql`
      INSERT INTO payee_memory (id, group_id, payee_key, category_id, updated_by_user_id)
      VALUES (${mine}, ${groupId}, 'coffee bar', ${food}, ${editor}),
        (${uuidV7()}, ${groupId}, 'example grocer', ${food}, ${owner}),
        (${uuidV7()}, ${left}, 'coffee bar', ${elsewhere}, ${editor})
    `

    const files = unzip(await buildDataExport(sql, editor, new Date()))

    expect(JSON.parse(files[`data.json`]).sections.finance_payee_memory).toEqual([{
      id: mine,
      groupId,
      payeeKey: `coffee bar`,
      categoryId: food,
      createdAt: expect.stringMatching(/^\d{4}-/),
      updatedAt: expect.stringMatching(/^\d{4}-/),
    }])
    expect(files[`finance_payee_memory.csv`].split(`\r\n`)[0]).toBe(
      `﻿id,groupId,payeeKey,categoryId,createdAt,updatedAt`,
    )
  })
})

Deno.test("data export: lists the files the person attached, never another person's or the stored key", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner } = await team(sql)
    const shared = await note(sql, groupId, owner, `Owner's note`)
    const [mine, theirs] = [uuidV7(), uuidV7()]
    await sql`
      INSERT INTO note_attachments (
        id, note_id, object_key, name, content_type, size_bytes, created_by_user_id
      ) VALUES
        (${mine}, ${shared}, ${`attachments/${mine}`}, 'scan.pdf', 'application/pdf', 700, ${editor}),
        (${theirs}, ${shared}, ${`attachments/${theirs}`}, 'owner.png', 'image/png', 300, ${owner})
    `

    const files = unzip(await buildDataExport(sql, editor, new Date()))
    const rows = JSON.parse(files[`data.json`]).sections.note_attachments

    expect(rows).toEqual([expect.objectContaining({
      id: mine,
      noteId: shared,
      groupId,
      name: `scan.pdf`,
      contentType: `application/pdf`,
      sizeBytes: 700,
    })])
    const text = Object.values(files).join(`\n`)
    expect(text).not.toContain(`owner.png`)
    expect(text).not.toContain(`attachments/${mine}`)
    expect(files[`note_attachments.csv`].split(`\r\n`)[0]).toBe(
      `\uFEFFid,noteId,groupId,name,contentType,sizeBytes,createdAt`,
    )
  })
})

Deno.test("data export: lists the imports the person started, never the file or another person's", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner } = await team(sql)
    const [mine, theirs] = [uuidV7(), uuidV7()]
    await sql`
      INSERT INTO imports (id, group_id, user_id, kind, status, file_name, file_size, file)
      VALUES
        (${mine}, ${groupId}, ${editor}, 'notes', 1, 'mine.csv', 15, ${
      new TextEncoder().encode(`file-secret-row`)
    }),
        (${theirs}, ${groupId}, ${owner}, 'notes', 1, 'owners.csv', 3, NULL)
    `

    const files = unzip(await buildDataExport(sql, editor, new Date()))

    const { imports } = JSON.parse(files[`data.json`]).sections
    expect(imports[0]).not.toHaveProperty(`file`)
    expect(imports).toEqual([expect.objectContaining({
      id: mine,
      groupId,
      kind: `notes`,
      fileName: `mine.csv`,
      fileSize: 15,
    })])
    const text = Object.values(files).join(`\n`)
    expect(text).not.toContain(`owners.csv`)
    expect(text).not.toContain(`file-secret-row`)
  })
})

Deno.test("data export: holds no secret, token, hash or key, nor another person's address", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor } = await team(sql)
    await signInRows(sql, editor, groupId)

    const files = unzip(await buildDataExport(sql, editor, new Date()))
    const text = Object.values(files).join(`\n`)

    for (const [name, secret] of Object.entries(SECRETS)) {
      expect({ name, found: text.includes(secret) }).toEqual({ name, found: false })
    }
    expect(text).not.toContain(`invitee@example.com`)
    const fields = DATA_EXPORT_SECTIONS.flatMap((section) => section.columns)
    expect(fields.filter((field) => /token|hash|secret|password|p256dh|^auth$|^key$/i.test(field)))
      .toEqual([])
    // Each section still held the person's row, so the check above read real data.
    const data = JSON.parse(files[`data.json`]).sections
    for (
      const name of [`sign_in_methods`, `sessions`, `api_tokens`, `push_devices`, `newsletters`]
    ) {
      expect({ name, rows: data[name].length }).toEqual({ name, rows: 1 })
    }
  })
})

Deno.test("data export: lists the person's linked Telegram account and when it was linked, not as a sign-in method, and no one else's", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor, owner } = await team(sql)
    await signInRows(sql, editor, groupId)
    await sql`
      INSERT INTO auth_keys (user_id, method, subject, created_at)
      VALUES (${editor}, ${TELEGRAM_METHOD}, '900000001', '2026-10-20T08:00:00Z'),
        (${owner}, ${TELEGRAM_METHOD}, '900000002', now())
    `

    const files = unzip(await buildDataExport(sql, editor, new Date()))
    const data = JSON.parse(files[`data.json`]).sections

    expect(data.telegram).toEqual([
      { telegramUserId: `900000001`, linkedAt: `2026-10-20T08:00:00.000Z` },
    ])
    expect(data.sign_in_methods.map((row: { method: string }) => row.method)).toEqual([`password`])
    expect(files[`telegram.csv`].split(`\r\n`)[0]).toBe(`﻿telegramUserId,linkedAt`)
    expect(Object.values(files).join(`\n`)).not.toContain(`900000002`)
  })
})

Deno.test("data export: keeps an operator's action on the person but not the operator's address or browser", async () => {
  await withSchema(async (sql) => {
    const { editor } = await team(sql)
    await sql`
      INSERT INTO auth_audits (user_id, event_type, identifier, ip, user_agent) VALUES
        (${editor}, 1, 'operator:1', '198.51.100.77', 'OperatorBrowser/1.0'),
        (${editor}, 1, ${`own@example.com`}, '192.0.2.10', 'MyBrowser/2.0')
    `

    const files = unzip(await buildDataExport(sql, editor, new Date()))
    const text = Object.values(files).join(`\n`)

    expect(text).not.toContain(`198.51.100.77`)
    expect(text).not.toContain(`OperatorBrowser/1.0`)
    // The person's own sign-in keeps its address and browser, and the operator's row stays.
    const activity = JSON.parse(files[`data.json`]).sections.account_activity
    expect(activity).toContainEqual(
      expect.objectContaining({ ip: `192.0.2.10`, userAgent: `MyBrowser/2.0` }),
    )
    expect(activity).toContainEqual(expect.objectContaining({ ip: null, userAgent: null }))
  })
})

Deno.test("data export: one request a day; a second, even at the same moment, gets the first", async () => {
  await withSchema(async (sql) => {
    const { editor, viewer } = await team(sql)

    const [first, second] = await Promise.all([
      requestDataExport(sql, editor),
      requestDataExport(sql, editor),
    ])
    const made = [first, second].filter((result) => result.success)
    const refused = [first, second].filter((result) => !result.success)
    expect(made.length).toBe(1)
    expect(refused[0]).toMatchObject({ error: `TOO_SOON`, output: { id: made[0].output.id } })
    expect(made[0].output.status).toBe(DataExportStatus.Preparing)
    const jobs = await sql`
      SELECT 1 FROM outbox_events
      WHERE event_kind = ${DATA_EXPORT_BUILD_JOB} AND aggregate_id = ${made[0].output.id}
    `
    expect(jobs.length).toBe(1)

    // Another person is not held back by it.
    expect((await requestDataExport(sql, viewer)).success).toBe(true)

    // A day later the person may ask again.
    await sql`UPDATE data_exports SET requested_at = now() - interval '25 hours' WHERE user_id = ${editor}`
    expect((await requestDataExport(sql, editor)).success).toBe(true)
  })
})

Deno.test("data export: the build job stores the file once, tells the person, and queues mail and expiry", async () => {
  await withSchema(async (sql) => {
    const { editor } = await team(sql)
    const { output } = await requestDataExport(sql, editor)
    const { files, stored } = memoryFiles()
    const puts: string[] = []
    const counted: ServerFiles = {
      ...files,
      put: (key, body) => (puts.push(key), files.put(key, body)),
    }
    const job = dataExportBuildJob({ sql, files: counted })
    const event = { aggregateId: output.id } as Parameters<typeof job>[0]

    await job(event)
    await job(event)

    expect(puts).toEqual([dataExportKey(output.id)])
    expect(Object.keys(unzipSync(stored.get(dataExportKey(output.id))!))).toContain(`data.json`)
    const latest = await latestDataExport(sql, editor)
    expect(latest).toMatchObject({ status: DataExportStatus.Ready })
    expect(latest!.sizeBytes).toBe(stored.get(dataExportKey(output.id))!.length)
    expect(await readyDataExportFile(sql, editor)).toEqual({
      key: dataExportKey(output.id),
      filename: expect.stringMatching(/^my-data-\d{4}-\d\d-\d\d\.zip$/),
    })
    const inbox = await sql`SELECT kind, link FROM notifications WHERE user_id = ${editor}`
    expect(inbox).toEqual([{ kind: NotificationKind.DataExportReady, link: `/profile/account` }])
    const queued = await sql<{ eventKind: string }[]>`
      SELECT event_kind FROM outbox_events WHERE aggregate_id = ${output.id} ORDER BY event_kind
    `
    expect(queued.map((row) => row.eventKind)).toEqual([
      DATA_EXPORT_BUILD_JOB,
      DATA_EXPORT_EXPIRE_JOB,
      DATA_EXPORT_MAIL_JOB,
    ])
  })
})

Deno.test("data export: the expiry job deletes the file, and no one downloads it after", async () => {
  await withSchema(async (sql) => {
    const { editor } = await team(sql)
    const { output } = await requestDataExport(sql, editor)
    const { files, stored } = memoryFiles()
    const event = { aggregateId: output.id } as Parameters<ReturnType<typeof dataExportBuildJob>>[0]
    await dataExportBuildJob({ sql, files })(event)

    await dataExportExpireJob({ sql, files })(event)

    expect(stored.has(dataExportKey(output.id))).toBe(false)
    expect((await latestDataExport(sql, editor))!.status).toBe(DataExportStatus.Expired)
    expect(await readyDataExportFile(sql, editor)).toBeNull()
  })
})

Deno.test("data export: a person downloads only their own file", async () => {
  await withSchema(async (sql) => {
    const { editor, viewer } = await team(sql)
    const { output } = await requestDataExport(sql, editor)
    const { files } = memoryFiles()
    await dataExportBuildJob({ sql, files })(
      { aggregateId: output.id } as Parameters<ReturnType<typeof dataExportBuildJob>>[0],
    )

    expect(await readyDataExportFile(sql, viewer)).toBeNull()
    expect(await latestDataExport(sql, viewer)).toBeNull()
    expect((await readyDataExportFile(sql, editor))!.key).toBe(dataExportKey(output.id))
  })
})

/** The worker's build job as the registry wires it, run with the notes switch `notes`. */
async function exportThroughRegistry(sql: postgres.Sql, userId: number, notes: NotesSetup) {
  const { output } = await requestDataExport(sql, userId)
  const { files, stored } = memoryFiles()
  const job = JOBS.find((definition) => definition.kind === DATA_EXPORT_BUILD_JOB)!
  await job.handler({ sql, files, notes } as unknown as JobDeps)(
    { aggregateId: output.id } as Parameters<ReturnType<typeof dataExportBuildJob>>[0],
  )
  return unzip(stored.get(dataExportKey(output.id))!)
}

/** A note, a tag on it and a file attached to it, all the person's own. */
async function notesOf(sql: postgres.Sql, groupId: string, userId: number) {
  const noted = await note(sql, groupId, userId, `My own note`)
  const tag = uuidV7()
  await sql`
    INSERT INTO tags (id, group_id, name, change_sequence, created_by_user_id)
    VALUES (${tag}, ${groupId}, 'My own tag', 1, ${userId})
  `
  await sql`INSERT INTO note_tags (note_id, tag_id) VALUES (${noted}, ${tag})`
  const attachment = uuidV7()
  await sql`
    INSERT INTO note_attachments (
      id, note_id, object_key, name, content_type, size_bytes, created_by_user_id
    ) VALUES (${attachment}, ${noted}, ${`attachments/${attachment}`}, 'my-scan.pdf',
      'application/pdf', 700, ${userId})
  `
}

Deno.test("data export: with the notes off, the build job writes the person's tags and no note or attachment", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor } = await team(sql)
    await notesOf(sql, groupId, editor)

    const files = await exportThroughRegistry(sql, editor, NOTES_OFF)

    const left = [`notes`, `note_attachments`]
    const kept = DATA_EXPORT_SECTIONS.filter((section) => !left.includes(section.name))
    expect(Object.keys(files).sort()).toEqual(
      [`README.txt`, `data.json`, ...kept.map((section) => `${section.name}.csv`)].sort(),
    )
    expect(Object.keys(JSON.parse(files[`data.json`]).sections)).toEqual(
      kept.map((section) => section.name),
    )
    expect(files[`tags.csv`]).toContain(`My own tag`)
    expect(files[`README.txt`]).toContain(`Tags are the ones you created`)
    const text = Object.values(files).join(`\n`)
    for (const word of [`My own note`, `my-scan.pdf`, `Notes and tags`]) {
      expect(text, word).not.toContain(word)
    }
  })
})

Deno.test("data export: with the notes on, the build job writes the person's notes, tags and attachments", async () => {
  await withSchema(async (sql) => {
    const { groupId, editor } = await team(sql)
    await notesOf(sql, groupId, editor)

    const files = await exportThroughRegistry(sql, editor, NOTES_ON)

    const text = Object.values(files).join(`\n`)
    for (const word of [`My own note`, `My own tag`, `my-scan.pdf`, `Notes and tags`]) {
      expect(text, word).toContain(word)
    }
  })
})
