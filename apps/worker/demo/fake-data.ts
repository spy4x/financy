import { seededRandom } from "@spy4x/platform/universal/statistics"
import { BillingStatus } from "@domain/billing"
import { GroupRole } from "@domain/groups"
import { RATE_SOURCES } from "@domain/money"
import type { TagColor } from "@domain/tags"
import { AccountKind } from "@domain/accounts"
import { type CategoryIcon, CategoryKind } from "@domain/categories"
import { TransactionKind } from "@domain/transactions"
import type { ExchangeRate } from "@spy4x/platform/universal/money"
import { isoDateInTz, zonedDateTime } from "@spy4x/time/tz"
import recordedEcbRates from "../../../libs/server/money/fixtures/frankfurter-saturday-ecb.json" with {
  type: "json",
}
import {
  DEVICES,
  FIRST_GROUP_NAMES,
  NAME_POOLS,
  PERSONAL_NOTES,
  SENT_ISSUES,
  SMALL_THEMES,
  type Theme,
  THEMES,
  VIDEO_NAMESAKES,
  VIDEO_PERSON,
  VIDEO_PERSON_DEVICES,
} from "./fake-content.ts"

/**
 * The fake data of the public demo and the development seed (docs/demo.md): people with months of
 * sign-ins on their own devices, groups with members, tags, notes and invitations written by
 * several people over weeks, the groups' subscriptions, the newsletter, and what an operator did.
 * Pure and deterministic: one `seed` and `now` always give the same data, so a test can pin it and
 * each night can use a new seed. Every time is in minutes before `now` (`…Ago`) or after it
 * (`…In`). Every address is on `example.com` and every IP address in a range reserved for
 * documentation, so nothing reaches a real person or machine.
 */

/** Minutes in an hour and in a day: every time here is counted in minutes. */
export const HOUR = 60
export const DAY = 24 * HOUR

/** How much the demo holds. */
export const FAKE_COUNTS = { users: 140, subscribers: 90 } as const

/** A way in besides the password, as `auth_keys.method` names it. */
export type FakeProvider = `oauth:google` | `oauth:github`

/** A fake person. Signs up with a random password nobody knows. */
export interface FakeUser {
  email: string
  firstName: string
  lastName: string
  joinedAgo: number
  /** Whether they confirmed their address. One who did not never signed in again. */
  verified: boolean
  /** Google or GitHub, linked `providerAgo` minutes ago; `null` for the password only. */
  provider: FakeProvider | null
  providerAgo: number
  /** An authenticator app as a second factor. */
  secondFactor: boolean
  /** When an operator blocked them, or `null`. */
  blockedAgo: number | null
  /** When they last changed their name, or `null`. */
  profileUpdatedAgo: number | null
  /** What they renamed their first group, "Personal", to, or `null` if they kept the name. */
  firstGroupName: string | null
  /** Notes they keep in their first group, oldest first, each `ago` minutes back. */
  ownNotes: { title: string; body: string; ago: number }[]
  /** The browsers they use: an entry of `DEVICES` and the address it signs in from. */
  devices: { userAgent: string; ip: string }[]
  /** Every sign-in after sign-up, oldest first, by its index in `devices`. */
  signIns: { ago: number; device: number }[]
  /** Sessions still signed in, by their index in `devices`. */
  sessions: { device: number; createdAgo: number; lastUsedAgo: number }[]
  /**
   * A passkey made on one of `devices`, added `addedAgo` minutes ago and last used
   * `lastUsedAgo` minutes ago (`null`: never); `null` for none.
   */
  passkey: { device: number; addedAgo: number; lastUsedAgo: number | null } | null
}

/** Who a fake group's row points at: a fake person by index, or the new account (`you`). */
export type FakeMember = number | `you`

export interface FakeNote {
  title: string
  body: string
  /** Names of the group's tags on the note. */
  tags: string[]
  author: FakeMember
  createdAgo: number
  /** Who last changed it, and when; `null` when nobody did. */
  edit: { by: FakeMember; ago: number } | null
  /** Files on the note, attached by its author when it was written. Only sample groups have any. */
  files?: { name: string; kind: `png` | `pdf` }[]
  /** Its author brought it in from a CSV file, with the group's other such notes (docs/imports.md). */
  fromFile?: boolean
}

/** One account of a demo household: amounts in the currency's smallest unit. */
export interface FakeAccount {
  name: string
  kind: AccountKind
  currency: string
  startingBalance: number
  author: FakeMember
  createdAgo: number
}

/**
 * The accounts every demo household starts with, in three currencies with different smallest
 * units (euro and dollar cents, and whole dong, which has none) and a bitcoin wallet in satoshi,
 * 100,000,000 to the coin, funded by a purchase from euros ({@link withTransfers}).
 */
export const DEMO_ACCOUNTS: readonly Omit<FakeAccount, "author" | "createdAgo">[] = [
  { name: `Everyday account`, kind: AccountKind.BANK, currency: `EUR`, startingBalance: 248_350 },
  { name: `Travel card`, kind: AccountKind.CARD, currency: `USD`, startingBalance: 52_000 },
  { name: `Cash in Hanoi`, kind: AccountKind.CASH, currency: `VND`, startingBalance: 1_500_000 },
  { name: `Bitcoin wallet`, kind: AccountKind.CRYPTO, currency: `BTC`, startingBalance: 0 },
]

/** One category of a demo household, with its children; `archived` ones show under "Show archived". */
export interface FakeCategory {
  name: string
  kind: CategoryKind
  icon: CategoryIcon
  color: string
  archived?: boolean
  children?: readonly Omit<FakeCategory, "author" | "createdAgo" | "children">[]
  author: FakeMember
  createdAgo: number
}

/**
 * The categories every demo household starts with: a parent with two children, so the tree shows,
 * income next to expenses, and one archived category.
 */
export const DEMO_CATEGORIES: readonly Omit<FakeCategory, "author" | "createdAgo">[] = [
  { name: `Housing`, kind: CategoryKind.EXPENSE, icon: "house", color: `#0369a1` },
  {
    name: `Food`,
    kind: CategoryKind.EXPENSE,
    icon: "utensils",
    color: `#c2410c`,
    children: [
      { name: `Groceries`, kind: CategoryKind.EXPENSE, icon: "shopping-cart", color: `#c2410c` },
      { name: `Eating out`, kind: CategoryKind.EXPENSE, icon: "coffee", color: `#c2410c` },
    ],
  },
  { name: `Transport`, kind: CategoryKind.EXPENSE, icon: "car", color: `#1d4ed8` },
  {
    name: `Gym`,
    kind: CategoryKind.EXPENSE,
    icon: "heart-pulse",
    color: `#b91c1c`,
    archived: true,
  },
  { name: `Salary`, kind: CategoryKind.INCOME, icon: "briefcase", color: `#15803d` },
]

/** How many categories {@link DEMO_CATEGORIES} makes in one household, children included. */
export const DEMO_CATEGORY_COUNT = DEMO_CATEGORIES.reduce(
  (sum, category) => sum + 1 + (category.children?.length ?? 0),
  0,
)

/** One entry of a demo household, in its account's own currency, so it needs no rate. */
export interface FakeEntry {
  /** The account, by its index in the group's `accounts`. */
  account: number
  /** The category, by its name: every name in {@link DEMO_CATEGORIES} is unique. */
  category: string
  kind: TransactionKind
  /** Above zero, in the account currency's smallest unit; the server signs it. */
  amount: number
  memo: string
  author: FakeMember
  /** When it was written; its date is that moment's day in the group's time zone. */
  ago: number
  /** It came from the group's one saved statement import ({@link withStatementImport}). */
  fromStatement?: boolean
}

/**
 * Money a demo household moves between two of its accounts, with both sides stated as the bank
 * charged them, so the seed needs no rate even months back.
 */
export interface FakeTransfer {
  /** The accounts, by their index in the group's `accounts`; never the same one. */
  from: number
  to: number
  /** Above zero, in the from account currency's smallest unit. */
  sentAmount: number
  /** Above zero, in the to account currency's smallest unit. */
  receivedAmount: number
  memo: string
  author: FakeMember
  /** When it was written; its date is that moment's day in the group's time zone. */
  ago: number
}

/** One monthly limit of a demo household, from the current month on. */
export interface FakeBudget {
  /** The expense category, by its name. */
  category: string
  /** Above zero, in `currency`'s smallest unit. */
  amount: number
  currency: string
  author: FakeMember
}

/**
 * A monthly repeating entry of a demo household ({@link withRecurring}), in its account's own
 * currency. The seed makes it through the seed day, so the hourly job writes no past entries.
 */
export interface FakeRecurringRule {
  /** The account, by its index in the group's `accounts`. */
  account: number
  /** The expense category, by its name. */
  category: string
  kind: TransactionKind
  /** Above zero, in the account currency's smallest unit. */
  amount: number
  memo: string
  /** The day of the month it repeats on, 1 to 28, so every month has it. */
  day: number
  /** When it starts: its start date is that moment's day in the group's time zone. */
  startAgo: number
  author: FakeMember
}

export interface FakeGroup {
  name: string
  /**
   * The zone the group's days are cut in: its theme's own, else one of {@link DEMO_TIME_ZONES}
   * by its name.
   */
  timeZone: string
  owner: FakeMember
  createdAgo: number
  members: { member: FakeMember; role: GroupRole; joinedAgo: number }[]
  tags: { name: string; color: TagColor; author: FakeMember; createdAgo: number }[]
  /** The household's accounts; the first is its default. */
  accounts: FakeAccount[]
  /** The household's categories, each with its children. */
  categories: FakeCategory[]
  /** The household's entries, oldest first. */
  entries: FakeEntry[]
  /** The household's transfers between its accounts, oldest first. */
  transfers: FakeTransfer[]
  /** The household's monthly limits, each starting in the current month ({@link withBudgets}). */
  budgets: FakeBudget[]
  /** The household's repeating entries ({@link withRecurring}). */
  recurring: FakeRecurringRule[]
  notes: FakeNote[]
  /** Pending invitations: tied to an address, or `null` for a link anyone may use. */
  invitations: { email: string | null; role: GroupRole; author: FakeMember; createdAgo: number }[]
  /** Members the owner made admin after they joined as editors. */
  promotions: { member: FakeMember; ago: number }[]
  /** The owner made it from an export file, so the admin panel shows an "Imported" fact. */
  imported?: boolean
}

/** A group's subscription to the paid plan, as the provider's webhooks would have left it. */
export interface FakeSubscription {
  /** The group, by its index in `groups`. */
  group: number
  status: BillingStatus
  seats: number
  customerSinceAgo: number
  /** Minutes until the paid period ends; negative once it has. */
  periodEndIn: number
  trialEndIn: number | null
  pastDueSinceAgo: number | null
  cancelAtPeriodEnd: boolean
  everActive: boolean
  /** Every payment the provider reported, oldest first. */
  paymentsAgo: number[]
}

/** Something an operator did in the admin app. Written only when an operator exists. */
export type FakeOperatorAction =
  | { kind: `blocked` | `password-reset` | `sessions-ended`; user: number; ago: number }
  | { kind: `refund` | `time-given`; subscription: number; ago: number; note: string }
  /** Pro given free to the group of a subscription that ended, until `endsIn` minutes from now. */
  | { kind: `plan-given`; subscription: number; ago: number; endsIn: number; note: string }
  | { kind: `users-exported` | `subscribers-exported`; ago: number }

export interface FakeDemoData {
  users: FakeUser[]
  groups: FakeGroup[]
  subscriptions: FakeSubscription[]
  /** Addresses on the newsletter list, and when each confirmed. */
  subscribers: { email: string; ago: number }[]
  /** Addresses that left the list, and when. */
  unsubscribed: { email: string; ago: number }[]
  /** Issues sent to the list, newest first. */
  issues: { issue: string; subject: string; sentAgo: number; failed: number }[]
  /** The operator's own sign-ins and actions, for the development seed. */
  operator: { joinedAgo: number; signIns: number[]; actions: FakeOperatorAction[] }
}

/** How recent the people are who start {@link SMALL_THEMES} groups, in days. */
const SMALL_GROUPS_DAYS = 12

/** The index of the video's person in `users`; the first person stays the day's marker. */
export const VIDEO_PERSON_INDEX = 1

/** A new account's sample groups: by theme, the role the account has in it. */
const YOUR_ROLES: readonly [number, GroupRole][] = [
  [0, GroupRole.OWNER],
  [1, GroupRole.EDITOR],
  [3, GroupRole.VIEWER],
]

/** The order subscriptions are handed out in, oldest group first. */
const PLAN_ROTA: readonly (`active` | `canceled` | `ending` | `past_due` | `trial`)[] = [
  `active`,
  `active`,
  `canceled`,
  `ending`,
  `active`,
  `past_due`,
  `active`,
  `active`,
  `trial`,
  `trial`,
]

/** The seeded helpers every builder draws from. */
function randomTools(seed: number) {
  const random = seededRandom(seed)
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1))
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)]
  const chance = (p: number) => random() < p
  const sample = <T>(items: readonly T[], count: number): T[] => {
    const copy = [...items]
    const out: T[] = []
    while (out.length < count && copy.length > 0) {
      out.push(copy.splice(int(0, copy.length - 1), 1)[0])
    }
    return out
  }
  /**
   * A time between `from` and `to` minutes ago (`from >= to`), nearer `from` with `early`. Never
   * in the future: with `from < 0` it is now, or the row would sort after rows written later.
   */
  const between = (from: number, to: number, early = false) => {
    const share = early ? random() ** 2 : random()
    return Math.max(0, Math.round(from - Math.max(0, from - to) * share))
  }
  return { random, int, pick, chance, sample, between }
}

type Tools = ReturnType<typeof randomTools>

/** How busy a day is: weekends are quiet, Fridays a little. `now` gives the weekday. */
function dayWeight(now: Date, daysAgo: number): number {
  const weekday = new Date(now.getTime() - daysAgo * DAY * 60_000).getUTCDay()
  if (weekday === 0 || weekday === 6) return 0.45
  return weekday === 5 ? 0.85 : 1
}

/** A day within the last `days`, more often a recent one and a weekday. */
function recentDay(tools: Tools, now: Date, days: number): number {
  for (;;) {
    const day = tools.int(0, days - 1)
    const growth = (1 + 4 * (1 - day / days) ** 2) / 5
    if (tools.random() < growth * dayWeight(now, day)) return day
  }
}

/** A minute inside day `day` before now, never in the last ten minutes. */
function minuteOf(tools: Tools, day: number): number {
  return Math.max(10, day * DAY + tools.int(0, DAY - 1))
}

/** The address a name signs up with: mostly first.last, sometimes shorter. */
function addressOf(tools: Tools, firstName: string, lastName: string): string {
  const plain = (text: string) => text.normalize(`NFD`).replace(/[^A-Za-z]/g, ``).toLowerCase()
  const first = plain(firstName)
  const last = plain(lastName)
  const style = tools.int(1, 10)
  const local = style <= 7
    ? `${first}.${last}`
    : style <= 9
    ? `${first}${last}`
    : `${first[0]}.${last}`
  return `${local}@example.com`
}

/** A random name from one culture's pool. */
function randomName(tools: Tools): { firstName: string; lastName: string } {
  const pool = tools.pick(NAME_POOLS)
  return { firstName: tools.pick(pool.first), lastName: tools.pick(pool.last) }
}

/** A name and address that are in neither `names` nor `addresses`; both sets get it. */
function uniquePerson(
  tools: Tools,
  names: Set<string>,
  addresses: Set<string>,
): { firstName: string; lastName: string; email: string } {
  for (;;) {
    const { firstName, lastName } = randomName(tools)
    const email = addressOf(tools, firstName, lastName)
    const name = `${firstName} ${lastName}`
    if (names.has(name) || addresses.has(email)) continue
    names.add(name)
    addresses.add(email)
    return { firstName, lastName, email }
  }
}

/** An address in a range reserved for documentation (RFC 5737, RFC 3849). */
function fakeIp(tools: Tools): string {
  if (tools.chance(0.15)) {
    return `2001:db8:${tools.int(1, 0xffff).toString(16)}::${tools.int(1, 255)}`
  }
  const net = tools.pick([`192.0.2`, `198.51.100`, `203.0.113`])
  return `${net}.${tools.int(1, 254)}`
}

/** How often each kind of person signs in, per day: the share and the chance a day. */
const HABITS = [
  { share: 0.25, perDay: 0.75, days: Infinity },
  { share: 0.4, perDay: 0.3, days: Infinity },
  { share: 0.25, perDay: 0.1, days: Infinity },
  // Tried it for a week or two and stopped.
  { share: 0.1, perDay: 0.5, days: 12 },
]

/** One person's sign-ins, from the day after `joinedAgo` until now, at most 75 days back. */
function signInsOf(
  tools: Tools,
  now: Date,
  joinedAgo: number,
  deviceCount: number,
): FakeUser["signIns"] {
  let roll = tools.random()
  const habit = HABITS.find((h) => (roll -= h.share) < 0) ?? HABITS[1]
  const joinDay = Math.floor(joinedAgo / DAY)
  const out: FakeUser["signIns"] = []
  for (let day = Math.min(joinDay - 1, 75); day >= 0; day--) {
    if (joinDay - day > habit.days) break
    if (!tools.chance(habit.perDay * dayWeight(now, day))) continue
    // The first device is the one they use most.
    const device = tools.chance(0.6) ? 0 : tools.int(0, deviceCount - 1)
    out.push({ ago: minuteOf(tools, day), device })
  }
  return out
}

/** The sessions still open: one per device used in the last two weeks, at most two. */
function sessionsOf(tools: Tools, signIns: FakeUser["signIns"]): FakeUser["sessions"] {
  const latest = new Map<number, number>()
  for (const signIn of signIns) {
    if (signIn.ago > 14 * DAY) continue
    latest.set(signIn.device, Math.min(latest.get(signIn.device) ?? Infinity, signIn.ago))
  }
  return [...latest].sort((a, b) => a[1] - b[1]).slice(0, 2).map(([device, createdAgo]) => ({
    device,
    createdAgo,
    // Last used within a day of opening it: the next sign-in opens a new one.
    lastUsedAgo: tools.int(Math.max(Math.min(5, createdAgo), createdAgo - DAY), createdAgo),
  }))
}

/** The video person's address. */
const VIDEO_PERSON_EMAIL = `claire.hartley@example.com`

/** The indexes in `users` of the people who share the video person's surname. */
const VIDEO_NAMESAKE_INDEXES: readonly number[] = [2, 3]

/**
 * The fake people's names and addresses, drawn before anything else from `tools`, so they depend
 * on the seed alone: the sample groups find people by address at any time of the day. Exactly
 * three carry the video person's surname, which no pool has, so the video's search finds three.
 */
function drawPeople(tools: Tools): { firstName: string; lastName: string; email: string }[] {
  const names = new Set<string>([`${VIDEO_PERSON.firstName} ${VIDEO_PERSON.lastName}`])
  const addresses = new Set<string>([VIDEO_PERSON_EMAIL])
  return Array.from({ length: FAKE_COUNTS.users }, (_, i) => {
    if (i === VIDEO_PERSON_INDEX) return { ...VIDEO_PERSON, email: VIDEO_PERSON_EMAIL }
    const namesake = VIDEO_NAMESAKE_INDEXES.indexOf(i)
    if (namesake < 0) return uniquePerson(tools, names, addresses)
    const firstName = VIDEO_NAMESAKES[namesake]
    const lastName = VIDEO_PERSON.lastName
    const email = addressOf(tools, firstName, lastName)
    names.add(`${firstName} ${lastName}`)
    addresses.add(email)
    return { firstName, lastName, email }
  })
}

/**
 * The fake people's names and addresses for `seed`, the same as those of
 * {@link fakeDemoData} at any `now`.
 */
export function fakePeople(seed: number): { firstName: string; lastName: string; email: string }[] {
  return drawPeople(randomTools(seed))
}

/** The fake people: sign-up times on a growing curve, devices, habits and a few special cases. */
function fakeUsers(tools: Tools, now: Date): FakeUser[] {
  const users = drawPeople(tools).map((person, i): FakeUser => {
    const video = i === VIDEO_PERSON_INDEX
    // Three in ten joined before the dashboard's window, the rest on a curve that grows to now.
    const joinedAgo = video
      ? 47 * DAY + 9 * HOUR
      : tools.chance(0.3)
      ? minuteOf(tools, tools.int(61, 240))
      : minuteOf(tools, recentDay(tools, now, 60))
    const deviceIndexes = video
      ? [...VIDEO_PERSON_DEVICES]
      : tools.sample(DEVICES.map((_, n) => n), tools.int(1, 3))
    const devices = deviceIndexes.map((n) => ({ userAgent: DEVICES[n], ip: fakeIp(tools) }))
    const signIns = signInsOf(tools, now, joinedAgo, devices.length)
    return {
      ...person,
      joinedAgo,
      verified: true,
      provider: null,
      providerAgo: 0,
      secondFactor: false,
      blockedAgo: null,
      profileUpdatedAgo: tools.chance(0.2) ? tools.between(joinedAgo - 30, 60) : null,
      firstGroupName: tools.chance(0.4) ? tools.pick(FIRST_GROUP_NAMES) : null,
      ownNotes: [],
      devices,
      signIns,
      sessions: sessionsOf(tools, signIns),
      passkey: null,
    }
  })
  const claire = users[VIDEO_PERSON_INDEX]
  // The video ends her two sessions: one on each of her browsers, both used today.
  claire.signIns = [
    ...claire.signIns.filter((s) => s.ago > 3 * DAY),
    { ago: 2 * DAY + 4 * HOUR, device: 0 },
    { ago: 6 * HOUR, device: 1 },
  ]
  claire.sessions = [
    { device: 0, createdAgo: 2 * DAY + 4 * HOUR, lastUsedAgo: 3 * HOUR },
    { device: 1, createdAgo: 6 * HOUR, lastUsedAgo: 40 },
  ]
  claire.profileUpdatedAgo = null

  const others = users.map((_, i) => i).filter((i) => i !== VIDEO_PERSON_INDEX)
  const recent = others.filter((i) => users[i].joinedAgo < 12 * DAY)
  for (const i of tools.sample(recent, 4)) {
    Object.assign(users[i], {
      verified: false,
      signIns: [],
      sessions: [],
      profileUpdatedAgo: null,
      firstGroupName: null,
    })
  }
  const verified = others.filter((i) => users[i].verified)
  const busy = verified.filter((i) => users[i].signIns.length >= 4)
  for (const i of tools.sample(busy, 2)) {
    const user = users[i]
    const blockedAgo = tools.between(user.signIns[Math.floor(user.signIns.length / 2)].ago, 2 * DAY)
    user.blockedAgo = blockedAgo
    user.signIns = user.signIns.filter((signIn) => signIn.ago > blockedAgo)
    user.sessions = []
  }
  const open = verified.filter((i) => users[i].blockedAgo === null)
  for (const [n, i] of tools.sample(open, 15).entries()) {
    const user = users[i]
    user.provider = n < 10 ? `oauth:google` : `oauth:github`
    // Half signed up with it, half linked it later.
    user.providerAgo = tools.chance(0.5) ? user.joinedAgo : tools.between(user.joinedAgo - 60, 60)
  }
  for (const i of tools.sample(open, 8)) users[i].secondFactor = true
  // About half keep a few notes of their own, written over the time since they joined.
  for (const user of users) {
    if (!user.verified || !tools.chance(0.55)) continue
    user.ownNotes = tools.sample(PERSONAL_NOTES, tools.int(1, 4))
      // Most right after they joined, fewer as time goes on.
      .map((note) => ({ ...note, ago: Math.max(0, tools.between(user.joinedAgo - 30, 20, true)) }))
      .sort((a, b) => b.ago - a.ago)
  }
  return users
}

/** Indexes of the people who may act in groups: not the video's person, address confirmed. */
function groupPeople(users: readonly FakeUser[]): number[] {
  return users.map((_, i) => i).filter((i) => users[i].verified && i !== VIDEO_PERSON_INDEX)
}

/**
 * One themed group, with members joining over time, tags, notes by several writers, a promotion
 * and pending invitations. `joined` says when a person joined the product (`Infinity` when it does
 * not matter) and `maxAgo` how old the group may be. With `yourRole`, the new account is in it
 * with that role; as the owner, it takes the place of the fake owner, the first fake person drawn
 * becomes an admin, and the content is the fake people's.
 */
function fakeGroup(
  tools: Tools,
  theme: Theme,
  people: readonly number[],
  joined: (person: number) => number,
  maxAgo: number,
  yourRole: GroupRole | null,
  taken: Set<string>,
): FakeGroup {
  const { int, pick, chance, sample, between } = tools
  // The theme's member count leaves its owner out. When that owner is the new account, no fake
  // owner is drawn, so its couple is the account and one partner.
  const owners = yourRole === GroupRole.OWNER ? 0 : 1
  const picked = sample(people, int(theme.members[0], theme.members[1]) + owners)
    .sort((a, b) => joined(b) - joined(a))
  const [ownerIndex, ...memberIndexes] = picked
  const createdAgo = Math.max(
    2 * HOUR,
    Math.min(maxAgo, joined(ownerIndex) - int(30, 3 * DAY)),
  )
  const roles = [GroupRole.ADMIN, GroupRole.EDITOR, GroupRole.EDITOR, GroupRole.VIEWER]
  // The first member may write, so even a couple's notes come from both of them.
  const members: FakeGroup["members"] = memberIndexes.map((member, index) => ({
    member,
    role: pick(index === 0 ? roles.filter((role) => role !== GroupRole.VIEWER) : roles),
    joinedAgo: between(Math.min(createdAgo - 5, joined(member)), 30, true),
  }))
  let owner: FakeMember = ownerIndex
  if (yourRole === GroupRole.OWNER) {
    owner = `you`
    members.unshift({ member: ownerIndex, role: GroupRole.ADMIN, joinedAgo: createdAgo - 5 })
  } else if (yourRole !== null) {
    members.push({ member: `you`, role: yourRole, joinedAgo: 0 })
  }
  const joinedAgo = (member: FakeMember) =>
    member === owner ? createdAgo : members.find((m) => m.member === member)!.joinedAgo
  // The new account writes nothing: the "Get started" checklist counts what a person made.
  const writers: FakeMember[] = [
    ...(owner === `you` ? [] : [owner]),
    ...members.filter((m) => m.member !== `you` && m.role !== GroupRole.VIEWER).map((m) =>
      m.member
    ),
  ]
  const lead = writers[0]
  const tags = theme.tags.map((tag) => ({
    ...tag,
    author: lead,
    createdAgo: Math.max(joinedAgo(lead) - int(2, 40), 20),
  }))
  const tagsReady = Math.min(...tags.map((tag) => tag.createdAgo))
  // No random draw here, so adding accounts left every other sample value as it was.
  const accounts = DEMO_ACCOUNTS.map((account, index) => ({
    ...account,
    author: lead,
    createdAgo: Math.max(tagsReady - index - 1, 10),
  }))
  const categories = DEMO_CATEGORIES.map((category, index) => ({
    ...category,
    author: lead,
    createdAgo: Math.max(tagsReady - index - 1, 10),
  }))
  // Each writer writes one of the first notes, so a household of few notes has several authors.
  const notes = sample(theme.notes, theme.notes.length).map((note, index): FakeNote => {
    const author = index < writers.length ? writers[index] : pick(writers)
    const createdAgo = between(Math.min(tagsReady - 1, joinedAgo(author)), 15)
    const by = pick(writers)
    const edit = chance(0.35)
      ? { by, ago: between(Math.min(createdAgo - 1, joinedAgo(by)), 5) }
      : null
    return {
      ...note,
      tags: sample(theme.tags, int(0, 2)).map((tag) => tag.name),
      author,
      createdAgo,
      edit: edit && edit.ago < createdAgo ? edit : null,
    }
  }).sort((a, b) => b.createdAgo - a.createdAgo)
  const inviter =
    writers.find((w) =>
      w === owner || members.some((m) => m.member === w && m.role === GroupRole.ADMIN)
    ) ?? lead
  const inviteAgo = () => between(Math.min(joinedAgo(inviter), 6 * DAY), 20)
  const names = new Set<string>()
  const invitations: FakeGroup["invitations"] = [{
    email: uniquePerson(tools, names, taken).email,
    role: GroupRole.EDITOR,
    author: inviter,
    createdAgo: inviteAgo(),
  }]
  if (chance(0.5)) {
    invitations.push({
      email: null,
      role: GroupRole.VIEWER,
      author: inviter,
      createdAgo: inviteAgo(),
    })
  }
  const promotions = owner === `you` ? [] : members
    .filter((m) => m.role === GroupRole.ADMIN && chance(0.6))
    .map((m) => ({ member: m.member, ago: between(m.joinedAgo - 1, 30) }))
  return {
    name: theme.name,
    timeZone: theme.timeZone ?? demoTimeZone(theme.name),
    owner,
    createdAgo,
    members,
    tags,
    accounts,
    categories,
    entries: [],
    transfers: [],
    budgets: [],
    recurring: [],
    notes,
    invitations,
    promotions,
  }
}

/** The zones the sample groups live in, west to east, so the demo shows more than one. */
export const DEMO_TIME_ZONES = [
  `America/Los_Angeles`,
  `America/New_York`,
  `America/Sao_Paulo`,
  `Europe/London`,
  `Europe/Lisbon`,
  `Europe/Berlin`,
  `Asia/Dubai`,
  `Asia/Kolkata`,
  `Asia/Ho_Chi_Minh`,
  `Asia/Singapore`,
  `Asia/Tokyo`,
] as const

/**
 * A sample group's zone, chosen by its name rather than the seed's random numbers, so adding the
 * zone left every other sample row as it was.
 */
export function demoTimeZone(name: string): string {
  let sum = 0
  for (const char of name) sum += char.codePointAt(0) ?? 0
  return DEMO_TIME_ZONES[sum % DEMO_TIME_ZONES.length]
}

/**
 * `group` as the people with an account can write it. A tag, note or edit by someone without one
 * goes to the first owner, admin or editor who has one; an invitation to the first owner or admin,
 * and is left out when there is none. Answers `null` when no fake member who may write has an
 * account. The new account `you` never stands in: the "Get started" checklist counts what it made.
 */
export function withStandIns(
  group: FakeGroup,
  hasAccount: (member: FakeMember) => boolean,
): FakeGroup | null {
  const first = (least: GroupRole) =>
    [{ member: group.owner, role: GroupRole.OWNER }, ...group.members]
      .find((m) => m.member !== `you` && m.role >= least && hasAccount(m.member))?.member ?? null
  const writer = first(GroupRole.EDITOR)
  if (writer === null) return null
  const inviter = first(GroupRole.ADMIN)
  const as = (member: FakeMember, standIn: FakeMember) => hasAccount(member) ? member : standIn
  return {
    ...group,
    tags: group.tags.map((tag) => ({ ...tag, author: as(tag.author, writer) })),
    accounts: group.accounts.map((account) => ({ ...account, author: as(account.author, writer) })),
    categories: group.categories.map((category) => ({
      ...category,
      author: as(category.author, writer),
    })),
    entries: group.entries.map((entry) => ({ ...entry, author: as(entry.author, writer) })),
    transfers: group.transfers.map((transfer) => ({
      ...transfer,
      author: as(transfer.author, writer),
    })),
    budgets: group.budgets.map((budget) => ({ ...budget, author: as(budget.author, writer) })),
    recurring: group.recurring.map((rule) => ({ ...rule, author: as(rule.author, writer) })),
    notes: group.notes.map((note) => ({
      ...note,
      author: as(note.author, writer),
      edit: note.edit && { ...note.edit, by: as(note.edit.by, writer) },
    })),
    invitations: group.invitations
      .filter((invitation) => hasAccount(invitation.author) || inviter !== null)
      .map((invitation) => ({ ...invitation, author: as(invitation.author, inviter!) })),
  }
}

/** Subscriptions for the oldest groups, in the order of {@link PLAN_ROTA}. */
function fakeSubscriptions(tools: Tools, groups: readonly FakeGroup[]): FakeSubscription[] {
  const { int } = tools
  const MONTH = 30 * DAY
  const byAge = groups.map((_, i) => i).sort((a, b) => groups[b].createdAgo - groups[a].createdAgo)
  return PLAN_ROTA.map((kind, rank): FakeSubscription => {
    const group = byAge[rank]
    const { createdAgo, members } = groups[group]
    const seats = members.length + 1
    if (kind === `trial`) {
      const since = Math.max(HOUR, Math.min(createdAgo - HOUR, int(3, 12) * DAY + int(0, DAY)))
      return {
        group,
        status: BillingStatus.Trialing,
        seats,
        customerSinceAgo: since,
        periodEndIn: 14 * DAY - since,
        trialEndIn: 14 * DAY - since,
        pastDueSinceAgo: null,
        cancelAtPeriodEnd: false,
        everActive: false,
        paymentsAgo: [],
      }
    }
    const since = Math.max(2 * DAY, createdAgo - int(1, 10) * DAY)
    const endedAgo = kind === `canceled` ? int(8, 20) * DAY : 0
    const paymentsAgo: number[] = []
    for (let at = since; at > endedAgo; at -= MONTH) paymentsAgo.push(at)
    const nextIn = MONTH - (since % MONTH)
    const pastDueSinceAgo = kind === `past_due` ? 3 * DAY + int(0, 10 * HOUR) : null
    if (pastDueSinceAgo !== null) {
      // The renewal failed: the period moved on, but its payment never came.
      while (paymentsAgo.length > 1 && paymentsAgo[paymentsAgo.length - 1] < pastDueSinceAgo) {
        paymentsAgo.pop()
      }
    }
    return {
      group,
      status: {
        active: BillingStatus.Active,
        ending: BillingStatus.Active,
        canceled: BillingStatus.Canceled,
        past_due: BillingStatus.PastDue,
      }[kind],
      seats,
      customerSinceAgo: since,
      periodEndIn: kind === `canceled`
        ? -endedAgo
        : pastDueSinceAgo !== null
        ? MONTH - pastDueSinceAgo
        : nextIn,
      trialEndIn: null,
      pastDueSinceAgo,
      cancelAtPeriodEnd: kind === `ending`,
      everActive: true,
      paymentsAgo,
    }
  })
}

/** The newsletter: members and readers joining over four months, sends, a few who left. */
function fakeNewsletter(
  tools: Tools,
  now: Date,
  users: readonly FakeUser[],
  taken: Set<string>,
): Pick<FakeDemoData, `subscribers` | `unsubscribed` | `issues`> {
  const { int, chance, pick, sample, between } = tools
  const issues = SENT_ISSUES.map((sent, n) => ({
    issue: sent.issue,
    subject: sent.subject,
    sentAgo: sent.daysAgo * DAY + int(0, 5 * HOUR),
    failed: n === 1 ? 1 : 0,
  }))
  const readerDay = () =>
    chance(0.25) ? Math.max(0, pick(SENT_ISSUES).daysAgo - int(0, 2)) : recentDay(tools, now, 120)
  const members = sample(groupPeople(users).filter((i) => users[i].blockedAgo === null), 28)
  const subscribers = members.map((i) => ({
    email: users[i].email,
    ago: between(users[i].joinedAgo - 10, 30),
  }))
  const names = new Set<string>()
  while (subscribers.length < FAKE_COUNTS.subscribers) {
    subscribers.push({
      email: uniquePerson(tools, names, taken).email,
      ago: minuteOf(tools, readerDay()),
    })
  }
  const unsubscribed = Array.from({ length: 5 }, () => ({
    email: uniquePerson(tools, names, taken).email,
    ago: minuteOf(tools, Math.max(0, pick(SENT_ISSUES).daysAgo - int(0, 3))),
  }))
  return { subscribers, unsubscribed, issues }
}

/** What the operator did: blocked people, a reset, a refund, time given, two exports. */
function fakeOperator(
  tools: Tools,
  now: Date,
  users: readonly FakeUser[],
  subscriptions: readonly FakeSubscription[],
): FakeDemoData["operator"] {
  const { int, sample } = tools
  const signIns: number[] = []
  for (let day = 60; day >= 0; day--) {
    if (dayWeight(now, day) === 1 || tools.chance(0.2)) signIns.push(minuteOf(tools, day))
  }
  const actions: FakeOperatorAction[] = users.flatMap((user, i) =>
    user.blockedAgo === null ? [] : [{ kind: `blocked` as const, user: i, ago: user.blockedAgo }]
  )
  const open = groupPeople(users).filter((i) => users[i].blockedAgo === null)
  const [reset, ended] = sample(open, 2)
  actions.push({ kind: `password-reset`, user: reset, ago: int(1, 6) * DAY + int(0, DAY) })
  actions.push({ kind: `sessions-ended`, user: ended, ago: int(5, 15) * DAY + int(0, DAY) })
  const refunded = subscriptions.findIndex((s) => s.status === BillingStatus.Active)
  const lastPayment = subscriptions[refunded].paymentsAgo.at(-1)!
  actions.push({
    kind: `refund`,
    subscription: refunded,
    ago: Math.max(30, lastPayment - int(2 * HOUR, 2 * DAY)),
    note: `Charged twice after a card retry; refunded the second payment.`,
  })
  const trial = subscriptions.findLastIndex((s) => s.status === BillingStatus.Trialing)
  actions.push({
    kind: `time-given`,
    subscription: trial,
    ago: Math.min(subscriptions[trial].customerSinceAgo - 30, int(1, 3) * DAY),
    note: `An extra week while they move their notes over from a shared drive.`,
  })
  actions.push({ kind: `users-exported`, ago: int(3, 9) * DAY + int(0, DAY) })
  actions.push({ kind: `subscribers-exported`, ago: int(10, 25) * DAY + int(0, DAY) })
  // No random draw here, so the data drawn after it stays the same for a seed.
  const lapsed = subscriptions.findIndex((s) => s.status === BillingStatus.Canceled)
  if (lapsed >= 0) {
    actions.push({
      kind: `plan-given`,
      subscription: lapsed,
      ago: Math.min(-subscriptions[lapsed].periodEndIn - HOUR, 2 * DAY),
      endsIn: 60 * DAY,
      note: `A partner school: Pro free for the spring term.`,
    })
  }
  return { joinedAgo: 210 * DAY, signIns, actions }
}

/**
 * Builds the demo's population from `seed`, with every time counted back from `now`: the fake
 * people, one group of theirs per theme, the subscriptions, the newsletter and what an operator
 * did. The same seed and `now` always give the same data; the names depend on `seed` alone.
 */
export function fakeDemoData(seed: number, now: Date): FakeDemoData {
  const tools = randomTools(seed)
  const users = fakeUsers(tools, now)
  const people = groupPeople(users)
  const taken = new Set(users.map((user) => user.email))
  const groups = THEMES.map((theme) =>
    fakeGroup(
      tools,
      theme,
      people,
      (i) => users[i].joinedAgo,
      tools.int(25, 220) * DAY,
      null,
      taken,
    )
  )
  const subscriptions = fakeSubscriptions(tools, groups)
  // Recent sign-ups start small groups of their own, so the newest groups are shared ones too.
  const recent = people.filter((i) => users[i].joinedAgo < SMALL_GROUPS_DAYS * DAY)
  const small = SMALL_THEMES.map((theme) =>
    fakeGroup(
      tools,
      theme,
      recent,
      (i) => users[i].joinedAgo,
      SMALL_GROUPS_DAYS * DAY,
      null,
      taken,
    )
  )
  // The video's person edits in one of them, so her page shows a shared group.
  const shared = small[0]
  shared.members.push({
    member: VIDEO_PERSON_INDEX,
    role: GroupRole.EDITOR,
    joinedAgo: tools.between(
      Math.min(shared.createdAgo - 5, users[VIDEO_PERSON_INDEX].joinedAgo),
      30,
      true,
    ),
  })
  // A writer of the first group brought a few notes in from a CSV file, as one saved import.
  groups[0] = withImportedNotes(groups[0])
  // The newest small group came from an export file: its owner moved it over from elsewhere.
  small[small.length - 1].imported = true
  const newsletter = fakeNewsletter(tools, now, users, taken)
  const operator = fakeOperator(tools, now, users, subscriptions)
  addPasskeys(randomTools(seed + PASSKEY_SEED_OFFSET), users)
  const entryTools = randomTools(seed + ENTRY_SEED_OFFSET)
  const transferTools = randomTools(seed + TRANSFER_SEED_OFFSET)
  const budgetTools = randomTools(seed + BUDGET_SEED_OFFSET)
  const recurringTools = randomTools(seed + RECURRING_SEED_OFFSET)
  const all = [...groups, ...small].map((group) =>
    withRecurring(
      recurringTools,
      withBudgets(budgetTools, withTransfers(transferTools, withEntries(entryTools, group)), now),
    )
  )
  return { users, groups: all, subscriptions, ...newsletter, operator }
}

/** How many of one writer's notes {@link withImportedNotes} marks. */
export const IMPORTED_NOTES = 3

/**
 * Marks up to {@link IMPORTED_NOTES} of one writer's notes as brought in from one CSV file, all
 * written the moment the oldest of them was; an edit since stays after it. The writer is the
 * owner when the owner wrote any note, else the first note's author: on some days the random
 * draw gives the owner none, and the demo must still show an import.
 */
function withImportedNotes(group: FakeGroup): FakeGroup {
  const byOwner = group.notes.some((note) => note.author === group.owner)
  const writer = byOwner ? group.owner : group.notes[0]?.author
  const picked = group.notes
    .map((note, index) => ({ note, index }))
    .filter(({ note }) => note.author === writer)
    .slice(0, IMPORTED_NOTES)
  if (picked.length === 0) return group
  const createdAgo = Math.max(...picked.map(({ note }) => note.createdAgo))
  const indexes = new Set(picked.map(({ index }) => index))
  const notes = group.notes.map((note, index) =>
    indexes.has(index) ? { ...note, createdAgo, fromFile: true } : note
  )
  return { ...group, notes }
}

/** Passkeys draw from a stream of their own, so adding them moved no other fake row. */
const PASSKEY_SEED_OFFSET = 222

/** How many fake people have a passkey. */
export const FAKE_PASSKEYS = 12

/**
 * Gives {@link FAKE_PASSKEYS} confirmed, unblocked people a passkey on one of their devices, added
 * after they joined; most used it since.
 */
function addPasskeys(tools: ReturnType<typeof randomTools>, users: FakeUser[]): void {
  // Joined two days ago or more, so the passkey came later.
  const open = users.flatMap((user, i) =>
    user.verified && user.blockedAgo === null && user.joinedAgo > 2 * DAY ? [i] : []
  )
  for (const i of tools.sample(open, FAKE_PASSKEYS)) {
    const user = users[i]
    const addedAgo = tools.between(user.joinedAgo - 30, 60)
    user.passkey = {
      device: tools.int(0, user.devices.length - 1),
      addedAgo,
      lastUsedAgo: tools.chance(0.75) ? tools.between(addedAgo - 10, 5) : null,
    }
  }
}

/**
 * The sample groups of a new account (`you`), built from `seed`: one it owns and two of fake
 * people's where it is an editor and a viewer, so every role shows somewhere. Members are fake
 * people by index into the population of {@link fakeDemoData}; the groups are one to six weeks
 * old, and the account joined the two it does not own just now. `now` sets the month their limits
 * start in and size against; the rest depends on `seed` alone.
 */
export function fakeWorkspace(seed: number, now: Date = new Date()): FakeGroup[] {
  const tools = randomTools(seed)
  const people = Array.from({ length: FAKE_COUNTS.users }, (_, i) => i)
    .filter((i) => i !== VIDEO_PERSON_INDEX)
  const taken = new Set<string>()
  const entryTools = randomTools(seed + ENTRY_SEED_OFFSET)
  const transferTools = randomTools(seed + TRANSFER_SEED_OFFSET)
  const budgetTools = randomTools(seed + BUDGET_SEED_OFFSET)
  const recurringTools = randomTools(seed + RECURRING_SEED_OFFSET)
  return YOUR_ROLES.map(([index, role]) =>
    withSampleFiles(fakeGroup(
      tools,
      THEMES[index],
      people,
      () => Infinity,
      tools.int(7, 40) * DAY + tools.int(0, DAY),
      role,
      taken,
    ))
  ).map((group) =>
    withRecurring(
      recurringTools,
      withBudgets(budgetTools, withTransfers(transferTools, withEntries(entryTools, group)), now),
    )
  ).map((group) => group.owner === `you` ? withStatementImport(group) : group)
}

/** The account a sample household's statement import belongs to: the travel card. */
export const STATEMENT_ACCOUNT = 1

/**
 * How many of that account's entries {@link withStatementImport} marks at most: a young sample
 * household's card has only two or three.
 */
export const STATEMENT_ENTRIES = 4

/**
 * Marks the {@link STATEMENT_ENTRIES} oldest entries of the {@link STATEMENT_ACCOUNT} as brought
 * in from one bank statement of it, as one saved import, so the import page shows a past batch
 * with its Undo. The seed writes it in the owner's name, saved just after the newest of them.
 */
function withStatementImport(group: FakeGroup): FakeGroup {
  const picked = new Set(
    group.entries
      .flatMap((entry, index) => entry.account === STATEMENT_ACCOUNT ? [index] : [])
      .slice(0, STATEMENT_ENTRIES),
  )
  const entries = group.entries.map((entry, index) =>
    picked.has(index) ? { ...entry, fromStatement: true } : entry
  )
  return { ...group, entries }
}

/** A photo and a PDF on the group's first note, and a photo on its second, named after them. */
function withSampleFiles(group: FakeGroup): FakeGroup {
  const slug = (title: string) =>
    title.toLowerCase().normalize(`NFKD`).replace(/[^a-z0-9]+/g, `-`).replace(/^-|-$/g, ``) ||
    `note`
  const notes = group.notes.map((note, index) => {
    if (index > 1) return note
    const files: NonNullable<FakeNote["files"]> = [{ name: `${slug(note.title)}.png`, kind: `png` }]
    if (index === 0) files.push({ name: `${slug(note.title)}.pdf`, kind: `pdf` })
    return { ...note, files }
  })
  return { ...group, notes }
}

/** Entries draw from a stream of their own, so adding them moved no other fake row. */
const ENTRY_SEED_OFFSET = 333

/** How many months of entries a demo household holds, each {@link ENTRY_MONTH} long. */
export const ENTRY_MONTHS = 3

/** One month of entries, in minutes. */
export const ENTRY_MONTH = 30 * DAY

/**
 * What a demo household books each month: an account by index into {@link DEMO_ACCOUNTS}, a
 * category of the right kind, how many entries (`per`, both ends included) and their amounts in
 * steps of `step`. Each income comes first in its month and is more than its account spends in
 * one, and each starting balance covers a month's spending, so no balance ever drops below zero,
 * even in an account made mid-month that missed that month's income. The dollar card has no
 * income: the monthly top-up from euros pays for it ({@link withTransfers}). Both hold with the
 * transfers counted as spending, so a month's spending in euros includes its top-up.
 */
export const ENTRY_PLANS: readonly {
  account: number
  category: string
  kind: TransactionKind
  memos: readonly string[]
  per: readonly [number, number]
  amount: readonly [number, number]
  step: number
}[] = [
  {
    account: 0,
    category: `Salary`,
    kind: TransactionKind.INCOME,
    memos: [`Monthly salary`],
    per: [1, 1],
    amount: [3_400_00, 4_100_00],
    step: 100,
  },
  {
    account: 0,
    category: `Housing`,
    kind: TransactionKind.EXPENSE,
    memos: [`Rent`],
    per: [1, 1],
    amount: [1_150_00, 1_350_00],
    step: 100,
  },
  {
    account: 0,
    category: `Groceries`,
    kind: TransactionKind.EXPENSE,
    memos: [`Supermarket`, `Farmers' market`, `Bakery`, `Weekly shop`],
    per: [4, 6],
    amount: [18_00, 95_00],
    step: 1,
  },
  {
    account: 1,
    category: `Eating out`,
    kind: TransactionKind.EXPENSE,
    memos: [`Lunch`, `Coffee`, `Dinner out`],
    per: [2, 3],
    amount: [5_00, 32_00],
    step: 1,
  },
  {
    account: 1,
    category: `Transport`,
    kind: TransactionKind.EXPENSE,
    memos: [`Taxi`, `Airport shuttle`],
    per: [1, 1],
    amount: [8_00, 25_00],
    step: 1,
  },
  {
    account: 2,
    category: `Salary`,
    kind: TransactionKind.INCOME,
    memos: [`English lessons, paid in cash`],
    per: [1, 1],
    amount: [2_500_000, 4_000_000],
    step: 50_000,
  },
  {
    account: 2,
    category: `Transport`,
    kind: TransactionKind.EXPENSE,
    memos: [`Grab ride`, `Fuel`, `Parking`],
    per: [2, 3],
    amount: [30_000, 150_000],
    step: 1_000,
  },
  {
    account: 2,
    category: `Groceries`,
    kind: TransactionKind.EXPENSE,
    memos: [`Street market`, `Fruit`, `Rice and vegetables`],
    per: [1, 3],
    amount: [50_000, 300_000],
    step: 1_000,
  },
]

/**
 * `group` with {@link ENTRY_MONTHS} months of entries by {@link ENTRY_PLANS}, each by a writer
 * who was a member by then (the account's author when none was) and dropped when it would be
 * older than its account, so a young household has only its last days. Every draw happens either
 * way, so a group's age changes no other group's entries.
 */
function withEntries(tools: Tools, group: FakeGroup): FakeGroup {
  const authorAt = authorPicker(group)
  const entries: FakeEntry[] = []
  for (let month = 0; month < ENTRY_MONTHS; month++) {
    for (const plan of ENTRY_PLANS) {
      const account = group.accounts[plan.account]
      for (let left = tools.int(plan.per[0], plan.per[1]); left > 0; left--) {
        // Income comes in the month's first three days, spending after them.
        const payday = (month + 1) * ENTRY_MONTH - 3 * DAY
        const ago = plan.kind === TransactionKind.INCOME
          ? tools.between(payday + 3 * DAY - 1, payday)
          : tools.between(payday - 1, month * ENTRY_MONTH + 5)
        const steps = tools.int(plan.amount[0] / plan.step, plan.amount[1] / plan.step)
        const memo = tools.pick(plan.memos)
        const share = tools.random()
        if (ago >= account.createdAgo) continue
        const author = authorAt(ago, share, account.author)
        const { category, kind } = plan
        const amount = steps * plan.step
        entries.push({ account: plan.account, category, kind, amount, memo, author, ago })
      }
    }
  }
  return { ...group, entries: entries.sort((a, b) => b.ago - a.ago) }
}

/**
 * Who writes a household's row `ago` minutes back: the writer at `share` (0 to 1) among the owner
 * and editors who had joined by then, never `you`, or `fallback` when none had.
 */
function authorPicker(group: FakeGroup) {
  const writers = [
    ...(group.owner === `you` ? [] : [{ member: group.owner, joinedAgo: group.createdAgo }]),
    ...group.members.filter((m) => m.member !== `you` && m.role >= GroupRole.EDITOR),
  ]
  return (ago: number, share: number, fallback: FakeMember): FakeMember => {
    const able = writers.filter((writer) => writer.joinedAgo > ago)
    return able.length > 0 ? able[Math.floor(share * able.length)].member : fallback
  }
}

/** The demo's coin purchase: 0.01 BTC in satoshi for 600.00 euros in cents, two weeks ago. */
export const BTC_PURCHASE = { euros: 600_00, satoshi: 1_000_000, ago: 14 * DAY } as const

/** Transfers draw from a stream of their own, so adding them moved no other fake row. */
const TRANSFER_SEED_OFFSET = 444

/**
 * `group` with {@link ENTRY_MONTHS} months of transfers, each month a top-up of the dollar card
 * from the euro account at a bank rate of 1.05 to 1.12 dollars a euro, then one or two ATM
 * withdrawals of dong cash from the card at 25,000 to 25,500 dong a dollar, so every transfer
 * crosses currencies. The top-up lands after the month's euro income and the withdrawals after
 * the top-up, and both fit the balances {@link ENTRY_PLANS} leaves, so no balance drops below
 * zero. Authors and dropped rows as in {@link withEntries}: a transfer older than either of its
 * accounts is dropped, and every draw happens either way. A household whose euro account had the
 * latest month's income also buys 0.01 BTC for 600 euros two weeks ago with no draw, so the rows
 * above stay as they were; that month's euro spending, the purchase included, fits its income.
 */
function withTransfers(tools: Tools, group: FakeGroup): FakeGroup {
  const authorAt = authorPicker(group)
  const transfers: FakeTransfer[] = []
  const add = (
    from: number,
    to: number,
    sentAmount: number,
    receivedAmount: number,
    memo: string,
    ago: number,
    share: number,
  ) => {
    const [source, target] = [group.accounts[from], group.accounts[to]]
    if (ago >= source.createdAgo || ago >= target.createdAgo) return
    const author = authorAt(ago, share, source.author)
    transfers.push({ from, to, sentAmount, receivedAmount, memo, author, ago })
  }
  for (let month = 0; month < ENTRY_MONTHS; month++) {
    // In the first half of the month's spending, after its income (ENTRY_PLANS).
    const spendingFrom = (month + 1) * ENTRY_MONTH - 3 * DAY - 1
    const topUpAgo = tools.between(spendingFrom, month * ENTRY_MONTH + 15 * DAY)
    const euros = tools.int(35, 50) * 10_00
    const dollarsPerEuro = tools.int(10_500, 11_200)
    const topUp = Math.round(euros * dollarsPerEuro / 10_000)
    add(0, 1, euros, topUp, `Top up travel card`, topUpAgo, tools.random())
    for (let left = tools.int(1, 2); left > 0; left--) {
      const ago = tools.between(topUpAgo - 1, month * ENTRY_MONTH + 5)
      const dong = tools.int(2, 5) * 500_000
      const dongPerDollar = tools.int(25_000, 25_500)
      const cents = Math.ceil(dong * 100 / dongPerDollar)
      add(1, 2, cents, dong, `ATM withdrawal`, ago, tools.random())
    }
  }
  if (group.accounts[0].createdAgo > ENTRY_MONTH) {
    add(0, 3, BTC_PURCHASE.euros, BTC_PURCHASE.satoshi, `Bitcoin purchase`, BTC_PURCHASE.ago, 0)
  }
  return { ...group, transfers: transfers.sort((a, b) => b.ago - a.ago) }
}

/** Budgets draw from a stream of their own, so adding them moved no other fake row. */
const BUDGET_SEED_OFFSET = 555

/**
 * Food's own limit, in euro cents, so its bar does not add up its children's limits and turn red
 * with Eating out. A calendar month touches the spending days of at most two of the
 * {@link ENTRY_MONTH}s, so by {@link ENTRY_PLANS} Food spends at most 2 x 6 x 95.00 = 1,140.00
 * euros of groceries, 2 x 3 x 32.00 = 192.00 dollars of eating out (or one {@link DEMO_OVER}
 * coffee instead) and 2 x 3 x 300,000 dong of groceries. The dollars are at most 192 euros while
 * a euro buys a dollar or more (the demo's rate is 1.1172), and the dong, which the ECB does not
 * quote, at most 72 euros at 25,000 dong a euro: at most 1,404 euros, 70 % of this limit, so Food
 * stays green.
 */
export const FOOD_LIMIT = 2_000_00

/** The category {@link withBudgets} puts near its limit, and the entry it adds when it has none. */
export const DEMO_NEAR = {
  category: `Housing`,
  account: 0,
  memo: `Electricity bill`,
  amount: [35_00, 60_00],
} as const

/** The category {@link withBudgets} puts over its limit, and the entry it adds when it has none. */
export const DEMO_OVER = {
  category: `Eating out`,
  account: 1,
  memo: `Coffee`,
  amount: [3_00, 6_00],
} as const

/**
 * `group` with monthly limits from the current month in its time zone: {@link DEMO_NEAR}'s at
 * about 90 % of what it spent this month, {@link DEMO_OVER}'s at about 80 % (spending at 125 %),
 * both in their one account's currency so no rate moves them, and Food's {@link FOOD_LIMIT}. Each
 * limit is a whole euro or dollar: rounded up near, down over. A category with no entry this
 * month (just after the 1st, or a young household) gets one, written between the month's start
 * and now and after its account was made, so both bars always have spending. Every draw happens
 * either way, so the month changes no other group's rows.
 */
function withBudgets(tools: Tools, group: FakeGroup, now: Date): FakeGroup {
  const authorAt = authorPicker(group)
  const month = isoDateInTz(now, group.timeZone).slice(0, 7)
  const monthStart = zonedDateTime(`${month}-01`, `00:00`, group.timeZone)
  const elapsed = Math.floor((now.getTime() - monthStart.getTime()) / 60_000)
  const thisMonth = (ago: number) =>
    isoDateInTz(new Date(now.getTime() - ago * 60_000), group.timeZone).startsWith(month)
  const entries = [...group.entries]
  const spentThisMonth = (plan: typeof DEMO_NEAR | typeof DEMO_OVER) => {
    const account = group.accounts[plan.account]
    const ago = tools.between(Math.min(elapsed, account.createdAgo) - 1, 1)
    const amount = tools.int(plan.amount[0], plan.amount[1])
    const share = tools.random()
    const spent = entries
      .filter((entry) => entry.category === plan.category && thisMonth(entry.ago))
      .reduce((sum, entry) => sum + entry.amount, 0)
    if (spent > 0) return spent
    const author = authorAt(ago, share, account.author)
    const { category, memo } = plan
    entries.push({
      account: plan.account,
      category,
      kind: TransactionKind.EXPENSE,
      amount,
      memo,
      author,
      ago,
    })
    return amount
  }
  const near = spentThisMonth(DEMO_NEAR)
  const over = spentThisMonth(DEMO_OVER)
  const author = group.accounts[0].author
  const currency = (plan: typeof DEMO_NEAR | typeof DEMO_OVER) =>
    group.accounts[plan.account].currency
  const budgets: FakeBudget[] = [
    {
      category: DEMO_NEAR.category,
      amount: Math.ceil(near / 90) * 100,
      currency: currency(DEMO_NEAR),
      author,
    },
    {
      category: DEMO_OVER.category,
      amount: Math.max(1, Math.floor(over / 125)) * 100,
      currency: currency(DEMO_OVER),
      author,
    },
    { category: `Food`, amount: FOOD_LIMIT, currency: `EUR`, author },
  ]
  return { ...group, entries: entries.sort((a, b) => b.ago - a.ago), budgets }
}

/** Repeating entries draw from a stream of their own, so adding them moved no other fake row. */
const RECURRING_SEED_OFFSET = 666

/** The rent {@link withRecurring} repeats: {@link ENTRY_PLANS}' rent, on one of the first days. */
export const DEMO_RENT = {
  ...ENTRY_PLANS.find((plan) => plan.memos.includes(`Rent`))!,
  memo: `Rent`,
  days: [1, 5],
} as const

/** The subscription {@link withRecurring} repeats on the dollar card, at x.99 dollars. */
export const DEMO_SUBSCRIPTION = {
  account: 1,
  category: `Eating out`,
  kind: TransactionKind.EXPENSE,
  memo: `Coffee subscription`,
  amount: [10_99, 15_99],
  days: [1, 28],
} as const

/**
 * `group` with two monthly repeating entries, {@link DEMO_RENT} on the euro account and
 * {@link DEMO_SUBSCRIPTION} on the dollar card, each by its account's author. Each starts
 * {@link ENTRY_MONTHS} months back, or on its account's creation day when the account is younger.
 * The rent repeats the household's latest rent entry, or a drawn amount when it has none. Every
 * draw happens either way, so no group's age moves another group's rules.
 */
function withRecurring(tools: Tools, group: FakeGroup): FakeGroup {
  const rentSteps = tools.int(
    DEMO_RENT.amount[0] / DEMO_RENT.step,
    DEMO_RENT.amount[1] / DEMO_RENT.step,
  )
  const rentDay = tools.int(...DEMO_RENT.days)
  const [low, high] = DEMO_SUBSCRIPTION.amount
  const fee = low + tools.int(0, (high - low) / 100) * 100
  const feeDay = tools.int(...DEMO_SUBSCRIPTION.days)
  const latestRent = group.entries.findLast((entry) =>
    entry.category === DEMO_RENT.category && entry.memo === DEMO_RENT.memo
  )
  const rule = (
    plan: typeof DEMO_RENT | typeof DEMO_SUBSCRIPTION,
    amount: number,
    day: number,
  ): FakeRecurringRule => {
    const account = group.accounts[plan.account]
    const { category, kind, memo } = plan
    const startAgo = Math.min(account.createdAgo, ENTRY_MONTHS * ENTRY_MONTH)
    return {
      account: plan.account,
      category,
      kind,
      amount,
      memo,
      day,
      startAgo,
      author: account.author,
    }
  }
  const recurring = [
    rule(DEMO_RENT, latestRent?.amount ?? rentSteps * DEMO_RENT.step, rentDay),
    rule(DEMO_SUBSCRIPTION, fee, feeDay),
  ]
  return { ...group, recurring }
}

/** How many working days of exchange rates the demo holds. */
export const FAKE_RATE_DAYS = 5

/**
 * The demo's exchange rates: the ECB's recorded rates of one day (the fixture the rate tests use),
 * on each of the {@link FAKE_RATE_DAYS} working days before `now`, so a demo household converts
 * without the network. They are labelled {@link RATE_SOURCES}`.demo`, never as the ECB's: the
 * daily job's real rates then never collide with them, and a lookup takes the ECB's on a day both
 * have.
 */
export function fakeRates(now: Date): ExchangeRate[] {
  const days: string[] = []
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  while (days.length < FAKE_RATE_DAYS) {
    day.setUTCDate(day.getUTCDate() - 1)
    const weekday = day.getUTCDay()
    if (weekday !== 0 && weekday !== 6) days.push(day.toISOString().slice(0, 10))
  }
  return days.flatMap((date) =>
    recordedEcbRates.map((rate) => ({
      base: rate.base,
      quote: rate.quote,
      rate: String(rate.rate),
      date,
      source: RATE_SOURCES.demo,
    }))
  )
}
