/**
 * Every comparison the website draws (`/alternatives/<slug>`), and the hub that lists them
 * (`/alternatives`). Each comparison names first when the other tool suits a reader better, and
 * every fact about the other tool links the page of its own documentation it was read on. Every
 * word is a key of the `site` catalog (`i18n/site/`), so each page exists in every language the
 * site serves; product names are not keys, since they stay in Latin letters in every language.
 *
 * @module
 */
import type { ComparisonValue } from "@spy4x/preact-ui/comparison-table"
import type { Language } from "@domain/identity"
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { FeatureQuestion } from "./features-data.tsx"
import { DEFAULT_LANGUAGE, localePath } from "./languages.ts"

/** The page a row's facts about the other tool were read on. */
export interface AlternativeSource {
  /** A short name of the page, such as "Firefly III FAQ": the page dates the whole table. */
  label: string
  href: string
}

/** One capability of a comparison: a value per product, Pursekin first. */
export interface AlternativeRow {
  capability: string
  values: readonly [ComparisonValue, ComparisonValue]
  note?: string
  source: AlternativeSource
}

/**
 * One comparison page. In {@link ALTERNATIVES} every text field is a key of the `site` catalog;
 * {@link alternativeIn} turns them into the words of one language. `competitor` and the `href`s
 * are never translated.
 */
export interface Alternative {
  /** The page's address: `/alternatives/<slug>`. Never renamed. */
  slug: string
  /** The other tool's name, as its makers write it: the table's column and the last crumb. */
  competitor: string
  /** The `<title>`, under 60 characters with " · Pursekin" after it, in the words people search. */
  title: string
  /** The meta description, under 155 characters. */
  description: string
  h1: string
  /** Two sentences: when to stay on the other tool, then when to choose Pursekin. */
  answer: string
  rows: readonly AlternativeRow[]
  /** How the table was made: a message with a `<mail>` tag around `{email}`. */
  method: string
  /** What Pursekin is not, for a reader it does not fit. */
  fit: string
  /** "When another tool fits better": a message whose tags are the keys of `betterLinks`. */
  better: string
  /** The address of each tool `better` names, each the tool's own site or repository. */
  betterLinks: Readonly<Record<string, string>>
  /** "Moving from …": one honest paragraph. */
  moving: string
  /** 3 to 5 questions people type, with answers that stand alone. */
  questions: readonly FeatureQuestion[]
  /**
   * The feature pages the page's closing band shows as cards, by slug. Each of them links back
   * with "Coming from …? Read the comparison", to the first comparison that names it.
   */
  features: readonly string[]
  /**
   * The day every row was last read against the other tool's own pages: the page's "Checked on"
   * line, the table's footer and the sitemap's `lastmod`. Changed only when every row is re-read.
   */
  checked: string
}

/** Firefly III's own documentation, the pages each row and answer was read on. */
const FIREFLY = {
  faq: `https://docs.firefly-iii.org/references/faq/firefly-iii/general/`,
  currencies: `https://docs.firefly-iii.org/how-to/firefly-iii/features/currencies/`,
  rates: `https://docs.firefly-iii.org/explanation/financial-concepts/exchange-rates/`,
  importer: `https://docs.firefly-iii.org/tutorials/firefly-iii/importing-data/`,
  readme: `https://github.com/firefly-iii/firefly-iii`,
} as const

/** YNAB's own website, the pages each row and answer was read on. */
const YNAB = {
  site: `https://www.ynab.com/`,
  pricing: `https://www.ynab.com/pricing`,
  currencies: `https://support.ynab.com/en_us/using-multiple-currencies-in-ynab-a-guide-SyBF6PHno`,
  together: `https://www.ynab.com/features/subscription-sharing`,
} as const

/** Actual Budget's own website, documentation and repository, each row's and answer's source. */
const ACTUAL = {
  site: `https://actualbudget.org/`,
  currencies: `https://actualbudget.org/docs/budgeting/multi-currency/`,
  multiUser: `https://actualbudget.org/docs/config/multi-user/`,
  bankSync: `https://actualbudget.org/docs/advanced/bank-sync/`,
  importing: `https://actualbudget.org/docs/transactions/importing/`,
  install: `https://actualbudget.org/docs/install/`,
  readme: `https://github.com/actualbudget/actual`,
} as const

/** Monarch Money's own website, help center and terms, the pages each row and answer was read on. */
const MONARCH = {
  site: `https://www.monarch.com/`,
  pricing: `https://www.monarch.com/pricing`,
  terms: `https://www.monarch.com/terms`,
  currencies:
    `https://help.monarch.com/hc/en-us/articles/360048393552-International-Accounts-and-Currency`,
  faq: `https://help.monarch.com/hc/en-us/articles/19985735202068-Monarch-FAQs`,
  providers:
    `https://help.monarch.com/hc/en-us/articles/33707613533972-Understanding-Data-Providers-and-Connections`,
  households:
    `https://help.monarch.com/hc/en-us/articles/20926382202004-Monarch-for-Couples-and-Households`,
  investments: `https://help.monarch.com/hc/en-us/articles/41855507661076-Investments-in-Monarch`,
} as const

/** Sure's repository: the open-source tracker closest to Pursekin, named on every comparison. */
const SURE = `https://github.com/we-promise/sure`

/**
 * The comparisons, in the order the hub lists them: the largest search first. Each YNAB and Actual
 * Budget fact was read on that tool's own pages on 2026-11-19 (pursekin#381 has each quote), each
 * Firefly III fact in Firefly III's docs and README on 2026-11-18 (pursekin#107 has each quote),
 * each Monarch Money fact on Monarch's help center, pricing page and terms on 2026-11-29
 * (pursekin#435 has each quote), and each Pursekin row in the app on the day its page was checked.
 */
export const ALTERNATIVES: readonly Alternative[] = [
  {
    slug: `ynab-multiple-currencies`,
    competitor: `YNAB`,
    title: `AlternativeYnab.title`,
    description: `AlternativeYnab.description`,
    h1: `AlternativeYnab.h1`,
    answer: `AlternativeYnab.answer`,
    rows: [
      {
        capability: `AlternativeYnab.rowCurrencies`,
        values: [`yes`, `no`],
        note: `AlternativeYnab.rowCurrenciesNote`,
        source: { label: `AlternativeYnab.sourceFaq`, href: YNAB.pricing },
      },
      {
        capability: `AlternativeYnab.rowTotal`,
        values: [`yes`, `no`],
        note: `AlternativeYnab.rowTotalNote`,
        source: { label: `AlternativeYnab.sourceCurrencies`, href: YNAB.currencies },
      },
      {
        capability: `AlternativeYnab.rowSharing`,
        values: [`yes`, `yes`],
        source: { label: `AlternativeYnab.sourceTogether`, href: YNAB.together },
      },
      {
        capability: `AlternativeYnab.rowBankImport`,
        values: [`no`, `partial`],
        note: `AlternativeYnab.rowBankImportNote`,
        source: { label: `AlternativeYnab.sourceFaq`, href: YNAB.pricing },
      },
      {
        capability: `AlternativeYnab.rowPrice`,
        values: [`yes`, `no`],
        note: `AlternativeYnab.rowPriceNote`,
        source: { label: `AlternativeYnab.sourcePricing`, href: YNAB.pricing },
      },
    ],
    method: `AlternativeYnab.method`,
    fit: `AlternativeYnab.fit`,
    better: `AlternativeYnab.better`,
    betterLinks: { ynab: YNAB.site, actual: ACTUAL.site, sure: SURE },
    moving: `AlternativeYnab.moving`,
    questions: [
      {
        id: `faq-multiple-currencies`,
        question: `AlternativeYnab.currenciesQuestion`,
        answer: `AlternativeYnab.currenciesAnswer`,
      },
      {
        id: `faq-household`,
        question: `AlternativeYnab.householdQuestion`,
        answer: `AlternativeYnab.householdAnswer`,
      },
      {
        id: `faq-bring-data`,
        question: `AlternativeYnab.dataQuestion`,
        answer: `AlternativeYnab.dataAnswer`,
      },
      {
        id: `faq-cost`,
        question: `AlternativeYnab.costQuestion`,
        answer: `AlternativeYnab.costAnswer`,
      },
    ],
    features: [`multi-currency`, `live-sync`],
    checked: `2026-11-19`,
  },
  {
    slug: `actual-budget`,
    competitor: `Actual Budget`,
    title: `AlternativeActual.title`,
    description: `AlternativeActual.description`,
    h1: `AlternativeActual.h1`,
    answer: `AlternativeActual.answer`,
    rows: [
      {
        capability: `AlternativeActual.rowCurrencies`,
        values: [`yes`, `no`],
        note: `AlternativeActual.rowCurrenciesNote`,
        source: { label: `AlternativeActual.sourceCurrencies`, href: ACTUAL.currencies },
      },
      {
        capability: `AlternativeActual.rowTotal`,
        values: [`yes`, `partial`],
        note: `AlternativeActual.rowTotalNote`,
        source: { label: `AlternativeActual.sourceCurrencies`, href: ACTUAL.currencies },
      },
      {
        capability: `AlternativeActual.rowLogins`,
        values: [`yes`, `partial`],
        note: `AlternativeActual.rowLoginsNote`,
        source: { label: `AlternativeActual.sourceMultiUser`, href: ACTUAL.multiUser },
      },
      {
        capability: `AlternativeActual.rowEnvelopes`,
        values: [`no`, `yes`],
        source: { label: `AlternativeActual.sourceSite`, href: ACTUAL.site },
      },
      {
        capability: `AlternativeActual.rowBankSync`,
        values: [`no`, `yes`],
        note: `AlternativeActual.rowBankSyncNote`,
        source: { label: `AlternativeActual.sourceBankSync`, href: ACTUAL.bankSync },
      },
      {
        capability: `AlternativeActual.rowImport`,
        values: [`yes`, `yes`],
        note: `AlternativeActual.rowImportNote`,
        source: { label: `AlternativeActual.sourceImporting`, href: ACTUAL.importing },
      },
      {
        capability: `AlternativeActual.rowNoServer`,
        values: [`no`, `yes`],
        source: { label: `AlternativeActual.sourceInstall`, href: ACTUAL.install },
      },
      {
        capability: `AlternativeActual.rowOpenSource`,
        values: [`yes`, `yes`],
        note: `AlternativeActual.rowOpenSourceNote`,
        source: { label: `AlternativeActual.sourceReadme`, href: ACTUAL.readme },
      },
    ],
    method: `AlternativeActual.method`,
    fit: `AlternativeActual.fit`,
    better: `AlternativeActual.better`,
    betterLinks: { actual: ACTUAL.site, sure: SURE },
    moving: `AlternativeActual.moving`,
    questions: [
      {
        id: `faq-multiple-currencies`,
        question: `AlternativeActual.currenciesQuestion`,
        answer: `AlternativeActual.currenciesAnswer`,
      },
      {
        id: `faq-envelopes`,
        question: `AlternativeActual.envelopesQuestion`,
        answer: `AlternativeActual.envelopesAnswer`,
      },
      {
        id: `faq-bring-data`,
        question: `AlternativeActual.dataQuestion`,
        answer: `AlternativeActual.dataAnswer`,
      },
      {
        id: `faq-cost`,
        question: `AlternativeActual.costQuestion`,
        answer: `AlternativeActual.costAnswer`,
      },
    ],
    features: [`self-hosting`, `multi-currency`],
    checked: `2026-11-19`,
  },
  {
    slug: `firefly-iii`,
    competitor: `Firefly III`,
    title: `AlternativeFirefly.title`,
    description: `AlternativeFirefly.description`,
    h1: `AlternativeFirefly.h1`,
    answer: `AlternativeFirefly.answer`,
    rows: [
      {
        capability: `AlternativeFirefly.rowLogins`,
        values: [`yes`, `no`],
        note: `AlternativeFirefly.rowLoginsNote`,
        source: { label: `AlternativeFirefly.sourceFaq`, href: FIREFLY.faq },
      },
      {
        capability: `AlternativeFirefly.rowCurrencies`,
        values: [`yes`, `yes`],
        source: { label: `AlternativeFirefly.sourceCurrencies`, href: FIREFLY.currencies },
      },
      {
        capability: `AlternativeFirefly.rowTotal`,
        values: [`yes`, `yes`],
        note: `AlternativeFirefly.rowTotalNote`,
        source: { label: `AlternativeFirefly.sourceRates`, href: FIREFLY.rates },
      },
      {
        capability: `AlternativeFirefly.rowNoRate`,
        values: [`yes`, `no`],
        note: `AlternativeFirefly.rowNoRateNote`,
        source: { label: `AlternativeFirefly.sourceRates`, href: FIREFLY.rates },
      },
      {
        capability: `AlternativeFirefly.rowDoubleEntry`,
        values: [`no`, `yes`],
        source: { label: `AlternativeFirefly.sourceReadme`, href: FIREFLY.readme },
      },
      {
        capability: `AlternativeFirefly.rowImport`,
        values: [`yes`, `partial`],
        note: `AlternativeFirefly.rowImportNote`,
        source: { label: `AlternativeFirefly.sourceImporter`, href: FIREFLY.importer },
      },
      {
        capability: `AlternativeFirefly.rowSelfHost`,
        values: [`yes`, `yes`],
        source: { label: `AlternativeFirefly.sourceReadme`, href: FIREFLY.readme },
      },
    ],
    method: `AlternativeFirefly.method`,
    fit: `AlternativeFirefly.fit`,
    better: `AlternativeFirefly.better`,
    betterLinks: {
      firefly: FIREFLY.readme,
      gnucash: `https://www.gnucash.org/`,
      beancount: `https://beancount.github.io/`,
      hledger: `https://hledger.org/`,
      sure: SURE,
    },
    moving: `AlternativeFirefly.moving`,
    questions: [
      {
        id: `faq-own-login`,
        question: `AlternativeFirefly.loginQuestion`,
        answer: `AlternativeFirefly.loginAnswer`,
      },
      {
        id: `faq-double-entry`,
        question: `AlternativeFirefly.doubleEntryQuestion`,
        answer: `AlternativeFirefly.doubleEntryAnswer`,
      },
      {
        id: `faq-bring-data`,
        question: `AlternativeFirefly.dataQuestion`,
        answer: `AlternativeFirefly.dataAnswer`,
      },
      {
        id: `faq-cost`,
        question: `AlternativeFirefly.costQuestion`,
        answer: `AlternativeFirefly.costAnswer`,
      },
    ],
    features: [`households`, `multi-currency`],
    checked: `2026-11-18`,
  },
  {
    slug: `monarch-money-europe`,
    competitor: `Monarch Money`,
    title: `AlternativeMonarch.title`,
    description: `AlternativeMonarch.description`,
    h1: `AlternativeMonarch.h1`,
    answer: `AlternativeMonarch.answer`,
    rows: [
      {
        capability: `AlternativeMonarch.rowCurrencies`,
        values: [`yes`, `no`],
        note: `AlternativeMonarch.rowCurrenciesNote`,
        source: { label: `AlternativeMonarch.sourceCurrencies`, href: MONARCH.currencies },
      },
      {
        capability: `AlternativeMonarch.rowTotal`,
        values: [`yes`, `no`],
        note: `AlternativeMonarch.rowTotalNote`,
        source: { label: `AlternativeMonarch.sourceCurrencies`, href: MONARCH.currencies },
      },
      {
        capability: `AlternativeMonarch.rowEurope`,
        values: [`yes`, `no`],
        note: `AlternativeMonarch.rowEuropeNote`,
        source: { label: `AlternativeMonarch.sourceFaq`, href: MONARCH.faq },
      },
      {
        capability: `AlternativeMonarch.rowLogins`,
        values: [`yes`, `yes`],
        source: { label: `AlternativeMonarch.sourceHouseholds`, href: MONARCH.households },
      },
      {
        capability: `AlternativeMonarch.rowBankSync`,
        values: [`no`, `yes`],
        note: `AlternativeMonarch.rowBankSyncNote`,
        source: { label: `AlternativeMonarch.sourceProviders`, href: MONARCH.providers },
      },
      {
        capability: `AlternativeMonarch.rowInvestments`,
        values: [`no`, `yes`],
        source: { label: `AlternativeMonarch.sourceInvestments`, href: MONARCH.investments },
      },
      {
        capability: `AlternativeMonarch.rowOpenSource`,
        values: [`yes`, `no`],
        note: `AlternativeMonarch.rowOpenSourceNote`,
        source: { label: `AlternativeMonarch.sourceTerms`, href: MONARCH.terms },
      },
      {
        capability: `AlternativeMonarch.rowPrice`,
        values: [`yes`, `no`],
        note: `AlternativeMonarch.rowPriceNote`,
        source: { label: `AlternativeMonarch.sourcePricing`, href: MONARCH.pricing },
      },
    ],
    method: `AlternativeMonarch.method`,
    fit: `AlternativeMonarch.fit`,
    better: `AlternativeMonarch.better`,
    betterLinks: { monarch: MONARCH.site, sure: SURE },
    moving: `AlternativeMonarch.moving`,
    questions: [
      {
        id: `faq-multiple-currencies`,
        question: `AlternativeMonarch.currenciesQuestion`,
        answer: `AlternativeMonarch.currenciesAnswer`,
      },
      {
        id: `faq-europe`,
        question: `AlternativeMonarch.europeQuestion`,
        answer: `AlternativeMonarch.europeAnswer`,
      },
      {
        id: `faq-bring-data`,
        question: `AlternativeMonarch.dataQuestion`,
        answer: `AlternativeMonarch.dataAnswer`,
      },
      {
        id: `faq-cost`,
        question: `AlternativeMonarch.costQuestion`,
        answer: `AlternativeMonarch.costAnswer`,
      },
    ],
    features: [`multi-currency`, `self-hosting`],
    checked: `2026-11-29`,
  },
]

/** The hub's address in `language`: `/alternatives`, `/de/alternatives`. */
export function alternativesPath(language: Language = DEFAULT_LANGUAGE): string {
  return localePath(language, `/alternatives`)
}

/** The address of the comparison `slug` in `language`: `/alternatives/<slug>`. */
export function alternativePath(slug: string, language: Language = DEFAULT_LANGUAGE): string {
  return localePath(language, `/alternatives/${slug}`)
}

/** The comparison at `/alternatives/<slug>`, or `undefined` for an address that has none. */
export function alternative(slug: string): Alternative | undefined {
  return ALTERNATIVES.find((page) => page.slug === slug)
}

/**
 * The day the hub last changed: the newest comparison's check, since the hub shows each one's
 * date.
 */
export const ALTERNATIVES_UPDATED: string = ALTERNATIVES.map(({ checked }) => checked).sort()
  .at(-1)!

/**
 * One of {@link ALTERNATIVES} in the language of `t`: every key replaced by its words, except
 * `method` and `better`, which carry links and stay keys for the page's `rich`.
 */
export function alternativeIn(t: Translator<string>, page: Alternative): Alternative {
  return {
    ...page,
    title: t.t(page.title),
    description: t.t(page.description),
    h1: t.t(page.h1),
    answer: t.t(page.answer),
    rows: page.rows.map((row) => ({
      ...row,
      capability: t.t(row.capability),
      note: row.note && t.t(row.note),
      source: { ...row.source, label: t.t(row.source.label) },
    })),
    fit: t.t(page.fit),
    moving: t.t(page.moving),
    questions: page.questions.map(({ id, question, answer }) => ({
      id,
      question: t.t(question),
      answer: t.t(answer),
    })),
  }
}

/** The hub's title and description in the language of `t`. */
export function alternativesHead(t: Translator<string>): { title: string; description: string } {
  return { title: t.t(`Alternatives.title`), description: t.t(`Alternatives.description`) }
}
