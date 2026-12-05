import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { HONEYPOT_FIELD_NAME } from "@spy4x/platform/universal/honeypot"
import { App } from "@spy4x/preact-server"
import { h } from "preact"
import { renderToString } from "preact-render-to-string"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import Features from "./routes/[[lang]]/features.tsx"
import { handler as featurePage } from "./routes/[[lang]]/features/[slug].tsx"
import { handler as audiencePage } from "./routes/[[lang]]/for/[slug].tsx"
import { handler as alternativesHub } from "./routes/[[lang]]/alternatives/index.tsx"
import { handler as alternativePage } from "./routes/[[lang]]/alternatives/[slug].tsx"
import Home, { HOME_HEAD, STATUS_UPDATED } from "./routes/index.tsx"
import Pricing, { PRICING_UPDATED } from "./routes/[[lang]]/pricing.tsx"
import Privacy, { PRIVACY_HEAD } from "./routes/[[lang]]/privacy.tsx"
import Terms, { TERMS_HEAD } from "./routes/[[lang]]/terms.tsx"
import ApiDocs, { handler as apiDocs } from "./routes/[[lang]]/docs/api.tsx"
import DocsIndex from "./routes/[[lang]]/docs/index.tsx"
import { handler as doc } from "./routes/[[lang]]/docs/[slug].tsx"
import { handler as changelog } from "./routes/[[lang]]/changelog.tsx"
import { handler as changelogFeed } from "./routes/changelog.xml.ts"
import { handler as robots } from "./routes/robots.txt.ts"
import { handler as subscribe } from "./routes/[[lang]]/subscribe/index.ts"
import { handler as theme } from "./routes/theme.js.ts"
import { handler as sitemap } from "./routes/sitemap.xml.ts"
import { handler as llms } from "./routes/llms.txt.ts"
import { handler as unsubscribe } from "./routes/[[lang]]/unsubscribe.ts"
import { languageMiddleware, pageMiddleware } from "./middleware.ts"
import { machineText, ogImageAlt, type OgImageKey, REPOSITORY_URL } from "./site.tsx"
import { NotYetList } from "./components/features-section.tsx"
import { SiteLanguage } from "./use-site.tsx"
import { SITE_PAGES, type SitePage } from "./pages.ts"
import { DOC_SLUGS } from "./docs-site.ts"
import { AUDIENCE_PAGES } from "./audience-data.ts"
import { FEATURE_PAGES } from "./features-data.tsx"
import { ALTERNATIVES, ALTERNATIVES_UPDATED } from "./alternatives-data.ts"
import { localePath, pathLanguage, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import type { MpaConfig } from "./config.ts"
import type { State } from "./utils.ts"
import { findPlan, PRO_PLAN_ID } from "@domain/billing"

/** Every address of `pages` the sitemap lists, in its order: each language of a translated page. */
const everyLanguage = (pages: readonly SitePage[]) =>
  pages.flatMap(({ path, oneLanguage }) =>
    oneLanguage ? [path] : SITE_LANGUAGES.map((language) => localePath(language, path))
  )

/** The website on its own domain, so a link to the website and a link to the SPA differ. */
const config = {
  apiUrl: "http://api:8000",
  webAppOrigin: "https://www.example.com",
  apiOrigin: "https://app.example.com",
}
const site = config.webAppOrigin
const spa = config.apiOrigin
const info = {
  remoteAddr: { transport: "tcp", hostname: "192.0.2.7", port: 4000 },
  completed: Promise.resolve(),
} as Deno.ServeHandlerInfo<Deno.NetAddr>

/** The plan /pricing sells, read from the catalog the page reads. */
const HOUSEHOLD = findPlan(PRO_PLAN_ID)!

const neverCalled = () => Promise.reject(new Error("the website called the API"))

/** A page component, typed for `App.route`: `define.page` types its props for one handler. */
const view = (component: unknown) => component as Parameters<App<State>["appWrapper"]>[0]

/** The website's pages behind its middleware and its `_app` document, as in production. */
function siteWith(newsletter: () => boolean, siteConfig: MpaConfig = config) {
  return new App<State>()
    .use(pageMiddleware(siteConfig, neverCalled, newsletter))
    .appWrapper(view(AppWrapper))
    .layout("*", view(Layout))
    .route("/", { component: view(Home) })
    .route("{/:lang}?/features", { component: view(Features) })
    .get("{/:lang}?/features/:slug", featurePage.GET!)
    .get("{/:lang}?/for/:slug", audiencePage.GET!)
    .get("{/:lang}?/alternatives", alternativesHub.GET!)
    .get("{/:lang}?/alternatives/:slug", alternativePage.GET!)
    .route("/pricing", { component: view(Pricing) })
    .route("/privacy", { component: view(Privacy) })
    .route("{/:lang}?/docs/api", { component: view(ApiDocs), handler: apiDocs })
    .route("/docs", { component: view(DocsIndex) })
    .get("/docs/:slug", doc.GET!)
    .get("/:lang/docs/:slug", doc.GET!)
    .get("/changelog", changelog.GET!)
    .get("/changelog.xml", changelogFeed.GET!)
    .route("/terms", { component: view(Terms) })
    .get("/subscribe", subscribe.GET!)
    .get("/robots.txt", robots.GET!)
    .get("/theme.js", theme.GET!)
    .get("/sitemap.xml", sitemap.GET!)
    .get("/llms.txt", llms.GET!)
    .get("/unsubscribe", unsubscribe.GET!)
    // Last: the server takes the first route that fits, and `/:lang` fits `/llms.txt` too.
    .route("/:lang", { component: view(Home) }, { middlewares: [languageMiddleware] })
    .handler()
}
const handler = siteWith(() => true)
/**
 * The home page in another language (`/de`, `/fr`). `siteWith` has no `/:lang` route, since one
 * would answer every unknown address with the home page.
 */
const languageHome = new App<State>()
  .use(pageMiddleware(config, neverCalled, () => true))
  .appWrapper(view(AppWrapper))
  .layout("*", view(Layout))
  .route("/:lang", { component: view(Home) })
  .handler()
/** The same website while the API takes no subscriptions. */
const withoutNewsletter = siteWith(() => false)
/** The same website of a product that turns the notes example off (`NOTES=false`). */
const withoutNotes = siteWith(() => true, { ...config, notes: false })
/** The same website counting visits in a Umami. */
const UMAMI = {
  origin: "https://stats.example.com",
  websiteId: "0199f1a2-0000-7000-8000-000000000001",
}
const withAnalytics = siteWith(() => true, { ...config, analytics: UMAMI })

async function page(path: string, app = handler): Promise<{ status: number; html: string }> {
  const response = await app(new Request(`${site}${path}`), info)
  return { status: response.status, html: await response.text() }
}

/** The `<a>` whose text is `text`, or `undefined`: its whole opening tag, to read `href` from. */
function linkNamed(html: string, text: string): string | undefined {
  return [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)]
    .find((match) => linkText(match[1]) === text)?.[0]
}

/** A link's text as a reader hears it: its tags dropped and its whitespace collapsed. */
function linkText(inner: string): string {
  return inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
}

function hrefOf(tag: string | undefined): string | undefined {
  return tag?.match(/href="([^"]*)"/)?.[1]
}

function headingOne(html: string): string | undefined {
  return html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, "").trim()
}

/** The `content` of the `<meta>` whose `property` or `name` is `key`. */
function metaContent(html: string, key: string): string | undefined {
  // The text a reader sees, so a quote in a description counts as one character, not as `&quot;`.
  return html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1]
    .replaceAll("&quot;", `"`).replaceAll("&#39;", "'").replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">").replaceAll("&amp;", "&")
}

/** The entities of the page's JSON-LD `@graph`, or none when the page has no structured data. */
function jsonLdGraph(html: string): Record<string, unknown>[] {
  const scripts = [
    ...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g),
  ]
  return scripts.flatMap((match) => JSON.parse(match[1])["@graph"])
}

/** Whether a JSON-LD entity has the type `type`, alone or among several. */
function isType(entity: Record<string, unknown>, type: string): boolean {
  return [entity["@type"]].flat().includes(type)
}

/**
 * Every `@id` a graph defines (an object with more than its id) and every one it only points at
 * (an object that holds nothing but `@id`), at any depth.
 */
function graphIds(graph: unknown): { defined: Set<string>; referenced: Set<string> } {
  const defined = new Set<string>()
  const referenced = new Set<string>()
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk)
    if (!value || typeof value !== "object") return
    const record = value as Record<string, unknown>
    if (typeof record["@id"] === "string") {
      ;(Object.keys(record).length === 1 ? referenced : defined).add(record["@id"])
    }
    Object.values(record).forEach(walk)
  }
  walk(graph)
  return { defined, referenced }
}

/** The markup between the first opening `<tag` and its matching close, for a tag never nested. */
function element(html: string, tag: string): string | undefined {
  return html.match(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`))?.[0]
}

/** The home hero's buttons in order: each one's `data-e2e`, address and look (`Button`'s fill). */
function heroActions(html: string): [string, string | undefined, string][] {
  return [...html.matchAll(/<a\b[^>]*data-e2e="(home-(?:self-host|notify|github))"[^>]*>/g)]
    .map(([tag, name]) => {
      const look = tag.includes(`bg-accent-900`)
        ? `primary`
        : tag.includes(`border-control`)
        ? `outline`
        : `other`
      return [name, hrefOf(tag), look]
    })
}

describe("the public website", () => {
  it("answers the home page with what Pursekin is as its heading, self-hosting first, then Get notified, and its head tags", async () => {
    const { status, html } = await page("/")
    const main = element(html, "main")!

    expect(status).toBe(200)
    expect(headingOne(html)).toBe(
      "Pursekin is a free, open-source (AGPL\u20113.0) finance tracker for a person or a family, in any mix of currencies: self-host it, or wait for the paid cloud.",
    )
    expect(heroActions(html)).toEqual([
      ["home-self-host", "/docs/self-host", "primary"],
      ["home-notify", "#newsletter", "outline"],
    ])
    expect(hrefOf(linkNamed(main, "Read the self-hosting guide"))).toBe("/docs/self-host")
    expect(linkNamed(main, "Follow the build on GitHub")).toBeUndefined()
    expect(html).toContain(`<title>Pursekin: self-hosted multi-currency finance tracker</title>`)
    expect(html).toContain(`<link rel="canonical" href="${site}/"`)
    expect(metaContent(html, "og:url")).toBe(`${site}/`)
    expect(metaContent(html, "description")).toBe(machineText(HOME_HEAD.description))
    expect(html.match(/<title>/g)).toHaveLength(1)
  })

  it("opens the home page with the sentence that says what Pursekin is, in every language", async () => {
    for (const language of SITE_LANGUAGES) {
      const path = localePath(language, "/")
      const { status, html } = await page(path)
      const heading = headingOne(html)?.replaceAll("&#39;", "'").replaceAll("&quot;", '"')

      expect(status, path).toBe(200)
      expect(heading, path).toBe(siteTranslator(language).t(`HomeHero.title`))
      expect(heading, path).toContain("Pursekin")
      expect(heading, path).toContain("AGPL\u20113.0")
    }
  })

  it("answers the home page with self-hosting first and GitHub second while the newsletter is off", async () => {
    const { html } = await page("/", withoutNewsletter)
    const main = element(html, "main")!

    expect(linkNamed(html, "Get notified")).toBeUndefined()
    expect(main).not.toContain(`id="newsletter"`)
    expect(heroActions(html)).toEqual([
      ["home-self-host", "/docs/self-host", "primary"],
      ["home-github", REPOSITORY_URL, "outline"],
    ])
  })

  it("leads the hero's and the header's self-host buttons to the guide in the page's language", async () => {
    for (const language of SITE_LANGUAGES) {
      for (const app of [handler, withoutNewsletter]) {
        const { html } = await page(localePath(language, "/"), app)
        const guide = localePath(language, "/docs/self-host")
        const button = element(html, "header")!
          .match(/<a\b[^>]*data-e2e="site-self-host"[^>]*>([\s\S]*?)<\/a>/)

        expect(hrefOf(button?.[0]), language).toBe(guide)
        expect(linkText(button?.[1] ?? ""), language)
          .toBe(siteTranslator(language).t(`HeaderAction.selfHost`))
        expect(heroActions(html)[0], language).toEqual(["home-self-host", guide, "primary"])
      }
    }
  })

  // Their 404 comes from the built server's routing, which e2e/mpa/features.mpa.ts walks.
  it("links /compare, /admin and /mvp from no page, in any language", async () => {
    for (const path of everyLanguage(SITE_PAGES)) {
      const { html } = await page(path)
      expect(html, path).not.toMatch(/href="[^"]*\/(?:compare|admin|mvp)"/)
    }
  })

  it("names a page after its own title, then the site, when the title does not name Pursekin", async () => {
    const { html } = await page("/features/no-such-feature")

    expect(html).toContain(`<title>This feature page isn't here · Pursekin</title>`)
  })

  it("keeps every title within 60 characters and naming Pursekin once, and every description within 155", async () => {
    // The changelog still describes Seed: #90 rewrites it.
    for (
      const { path } of SITE_PAGES.filter(({ path }) => path !== "/changelog")
    ) {
      const { html } = await page(path)
      const title = html.match(/<title>([^<]*)<\/title>/)![1].replaceAll("&#39;", "'")
      const description = metaContent(html, "description")!

      expect(title.length, `${path}: ${title}`).toBeLessThanOrEqual(60)
      expect(title.match(/Pursekin/g), `${path}: ${title}`).toHaveLength(1)
      expect(description.length, `${path}: ${description}`).toBeLessThanOrEqual(155)
    }
  })

  it("gives every page its tab icon and the canvas of the page's palette as its theme colour", async () => {
    for (const path of ["/", "/pricing", "/subscribe"]) {
      const { html } = await page(path)

      expect(html, path).toContain(`<link rel="icon" type="image/svg+xml" href="/favicon.svg"`)
      // Dark only with JavaScript on, since only /theme.js darkens the page.
      expect(html, path).toContain(
        `<meta name="theme-color" content="#f3f4f6" media="not all and (prefers-color-scheme: dark) and (scripting: enabled)"`,
      )
      expect(html, path).toContain(
        `<meta name="theme-color" content="#080b10" media="(prefers-color-scheme: dark) and (scripting: enabled)"`,
      )
    }
  })

  it("opens the self-hosting guide from Read the deploy guide on /pricing", async () => {
    const { html } = await page("/pricing")

    expect(hrefOf(linkNamed(html, "Read the deploy guide"))).toBe("/docs/self-host")
  })

  it("starts every page with a link that skips to the main content, then one header, main and footer", async () => {
    for (const path of ["/", "/privacy", "/subscribe"]) {
      const { html } = await page(path)
      const body = html.slice(html.indexOf("<body"))

      expect(body.match(/<a\b[^>]*>/)?.[0], path).toContain(`href="#main"`)
      expect(linkNamed(body, "Skip to content"), path).toContain(`href="#main"`)
      expect(body.match(/<main\b[^>]*>/g), path).toEqual([
        `<main id="main" tabindex="-1" class="outline-none">`,
      ])
      // The site's own header and footer; a page may add a header of its own inside `<main>`.
      expect(body.slice(0, body.indexOf("<main")).match(/<header\b/g), path).toHaveLength(1)
      expect(body.slice(body.indexOf("</main>")).match(/<footer\b/g), path).toHaveLength(1)
    }
  })

  it("leads the header to every section of the site and the self-hosting guide, and links no sign-in", async () => {
    const { html } = await page("/")
    const header = element(html, "header")!
    const footer = element(html, "footer")!

    const nav = [...header.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)]
      .map((match) => [linkText(match[1]), hrefOf(match[0])])
    expect(nav).toEqual(expect.arrayContaining([
      ["Features", "/features"],
      ["Docs", "/docs"],
      ["GitHub", REPOSITORY_URL],
      ["Self-host", "/docs/self-host"],
    ]))
    expect(nav.map(([name]) => name)).not.toContain("Pricing")
    expect(linkNamed(header, "Sign in")).toBeUndefined()
    expect(linkNamed(footer, "Sign in")).toBeUndefined()
    expect(header).not.toContain(`href="${site}/sign-`)
  })

  it("marks the header's Docs as the current page on the docs index, and as its section on every guide", async () => {
    const pages = [["/docs", "Docs", "page"], ["/docs/upgrade", "Docs", "true"], [
      "/de/docs/backups",
      "Doku",
      "true",
    ]]
    for (const [path, docs, current] of pages) {
      const header = element((await page(path)).html, "header")!
      expect(linkNamed(header, docs), path).toContain(`aria-current="${current}"`)
    }
    const header = element((await page("/features")).html, "header")!
    expect(linkNamed(header, "Docs")).not.toContain(`aria-current`)
  })

  const ogCards: [string, OgImageKey][] = [
    ["/", "home"],
    ["/subscribe", "subscribe"],
    ["/pricing", "pricing"],
    ["/privacy", "home"],
    ["/terms", "home"],
  ]
  for (const [path, key] of ogCards) {
    it(`shares ${path} with the ${key} card, its size and its alt text`, async () => {
      const { html } = await page(path)

      expect(metaContent(html, "og:image")).toBe(`${site}/og/${key}.png`)
      expect(metaContent(html, "og:image:width")).toBe("1200")
      expect(metaContent(html, "og:image:height")).toBe("630")
      expect(metaContent(html, "og:image:alt")).toBe(ogImageAlt(key))
      expect(metaContent(html, "og:site_name")).toBe("Pursekin")
    })
  }

  it("shows the Household plan's prices, member cap and guarantee from the plan catalog on /pricing", async () => {
    const { html } = await page("/pricing")
    const monthly = `$${HOUSEHOLD.amount / 100}`
    const yearly = `$${HOUSEHOLD.yearlyAmount! / 100}`
    const months = (HOUSEHOLD.amount * 12 - HOUSEHOLD.yearlyAmount!) / HOUSEHOLD.amount
    const members = HOUSEHOLD.entitlements.limits.maxMembers
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

    expect(html).toContain(
      `<title>Pursekin pricing: cloud ${monthly} a month, self-hosting free</title>`,
    )
    expect(headingOne(html)).toBe(`${monthly} a month for your whole household`)
    expect(text).toContain(`Or ${yearly} a year, for up to ${members} people,`)
    expect(text).toContain(`${monthly} a month or ${yearly} a year, ${months} months free`)
    expect(text).toContain(`${HOUSEHOLD.refundDays}-day money-back guarantee`)
    for (const key of ["description", "og:description"]) {
      expect(metaContent(html, key), key).toContain(
        `costs ${monthly} a month or ${yearly} a year per household, up to ${members} members, ` +
          `with a ${HOUSEHOLD.refundDays}-day money-back guarantee.`,
      )
    }
  })

  it("calls 2FA, groups and per-member billing by one name, the app's, on every page", async () => {
    // The guides are the repository's docs, written for developers and shown as they are: Stripe's
    // "seats" and the "second factor" of the code are their words.
    for (const { path } of SITE_PAGES.filter(({ path }) => !path.startsWith("/docs/"))) {
      const { html } = await page(path)
      // What a reader hears or a crawler reads: the text, and the alt, title, label and meta words.
      const words = [...html.matchAll(/\b(?:alt|title|aria-label|content)="([^"]*)"/g)]
        .map((match) => match[1])
      const text = [html.replace(/<[^>]+>/g, " "), ...words].join(" ").replace(/\s+/g, " ")

      expect(text, path).not.toMatch(/second factor/i)
      expect(text, path).not.toMatch(/\b(?:teams?|seats?)\b/i)
      expect(text, path).not.toMatch(/server you own/i)
    }
  })

  it('names every link for where it goes, never a bare "Learn more"', async () => {
    // The generic texts Lighthouse's "Links do not have descriptive text" audit flags.
    const generic =
      /^(?:click here|click this|go|here|information|learn more|more|more info|more information|read more|right here|see more|start|this)$/i
    for (const { path } of SITE_PAGES) {
      const { html } = await page(path)
      const names = [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map((match) =>
        linkText(match[1])
      )

      expect(names.filter((name) => generic.test(name)), path).toEqual([])
    }
  })

  it("says where the footer's link to antonshubin.com goes, and offers no hire link", async () => {
    const footer = element((await page("/")).html, "footer")!

    expect(hrefOf(linkNamed(footer, "About Anton (opens antonshubin.com)"))).toBe(
      "https://antonshubin.com",
    )
    expect(linkNamed(footer, "Hire me")).toBeUndefined()
  })

  it("never announces a footer link to a part of the home page as the current page", async () => {
    const sections = [
      [`/`, handler, `#`],
      [`/fr`, languageHome, `#`],
      [`/fr/features`, handler, `/fr#`],
    ] as const
    for (const [path, app, prefix] of sections) {
      const { html } = await page(path, app)
      if (prefix === `#`) expect(html, path).toContain(`id="status"`)
      const footer = element(html, `footer`)!
      const anchors = [...footer.matchAll(/<a\b[^>]*href="[^"]*#[^"]*"[^>]*>/g)].map((m) => m[0])
      expect(anchors.map(hrefOf), path).toEqual([`${prefix}status`])
      for (const anchor of anchors) expect(anchor, path).not.toContain(`aria-current="page"`)
    }
  })

  it("links a Not built yet item that has an open issue to that issue, by its number", () => {
    // No item on /features has an issue today, so the list is drawn with one of its own.
    const tracked = { label: `Right-to-left`, issue: `${REPOSITORY_URL}/issues/215` }
    const html = renderToString(
      h(SiteLanguage, { language: `en`, children: h(NotYetList, { items: [tracked] }) }),
    )

    const links = [...html.matchAll(/<a href="([^"]*)"[^>]*>issue #(\d+)<\/a>/g)]
      .map(([, href, number]) => ({ href, number }))
    expect(links).toEqual([{ href: tracked.issue, number: `215` }])
  })

  it("says on /features that Pursekin is translated, and names every language (#276)", async () => {
    const { html } = await page("/features")

    expect(html).toContain(`In nine languages`)
    expect(html).toContain(
      `speak English, Russian, Spanish, German, Brazilian Portuguese, Arabic, French, Japanese, and Simplified Chinese.`,
    )
  })

  it("lists categories on /features as built, right after accounts, and on the home page's Works today", async () => {
    const { html } = await page("/features")

    expect(html.indexOf(`<section id="categories"`)).toBeGreaterThan(
      html.indexOf(`<section id="accounts"`),
    )
    expect(html.indexOf(`<section id="categories"`)).toBeLessThan(
      html.indexOf(`<section id="sign-in"`),
    )
    expect(html).toContain(`Categories, one level deep`)
    expect(html).toContain(
      `Accounts in any currency, their categories, transactions, transfers between accounts and monthly budgets are here`,
    )
    expect((await page("/")).html).toContain(`Categories with one level of subcategories`)
  })

  it("lists transactions on /features as built, right after categories, and no longer calls them unbuilt", async () => {
    const { html } = await page("/features")

    expect(html.indexOf(`<section id="transactions"`)).toBeGreaterThan(
      html.indexOf(`<section id="categories"`),
    )
    expect(html.indexOf(`<section id="transactions"`)).toBeLessThan(
      html.indexOf(`<section id="budgets"`),
    )
    expect(html).toContain(`Every expense and income, in the currency you paid`)
    expect(html).toContain(`/tree/main/libs/domain/transactions"`)
    expect(html).not.toContain(`Transactions are not built yet`)
    expect(html).not.toContain(`Transfers are not built yet`)
    expect(html).toContain(`The monthly overview is not built yet`)
    expect(html).toContain(`transactions, transfers between accounts and monthly budgets`)
  })

  it("lists transactions on the home page's Works today, not under Building now", async () => {
    const { html } = await page("/")
    const card = html.slice(html.indexOf(`data-e2e="home-status"`))
    const building = card.indexOf(`Building now`)
    const transactions = card.indexOf(`Income and expenses, with the original amount kept`)

    expect(transactions).toBeGreaterThan(card.indexOf(`Works today`))
    expect(transactions).toBeLessThan(building)
    expect(card.indexOf(`Income and expenses`, building)).toBe(-1)
    expect(card).not.toContain(`/issues/96"`)
  })

  it("lists transfers on the home page's Works today, not under Building now", async () => {
    const { html } = await page("/")
    const card = html.slice(html.indexOf(`data-e2e="home-status"`))
    const building = card.indexOf(`Building now`)
    const transfers = card.indexOf(
      `Transfers between your own accounts, across currencies, with both amounts kept`,
    )

    expect(transfers).toBeGreaterThan(card.indexOf(`Works today`))
    expect(transfers).toBeLessThan(building)
    expect(card).not.toContain(`/issues/97"`)
  })

  it("says under Building now that the overview shows each account's balance and the household total", async () => {
    const { html } = await page("/")
    const card = html.slice(html.indexOf(`data-e2e="home-status"`))
    const line = card.indexOf(
      `This month's money and each account's balance at a glance, with the household total in one currency`,
    )

    expect(line).toBeGreaterThan(card.indexOf(`Building now`))
    expect(card.indexOf(`/issues/99"`)).toBeGreaterThan(line)
  })

  it("lists budgets on /features as built, right after transactions, and on the home page's Works today, not under Later", async () => {
    const { html } = await page("/features")

    expect(html.indexOf(`<section id="budgets"`)).toBeGreaterThan(
      html.indexOf(`<section id="transactions"`),
    )
    expect(html.indexOf(`<section id="budgets"`)).toBeLessThan(
      html.indexOf(`<section id="sign-in"`),
    )
    expect(html).toContain(`A monthly limit for each category`)
    expect(html).not.toContain(`Transactions and budgets are not built yet`)
    const home = (await page("/")).html
    expect(home).toContain(`A monthly limit for each category`)
    expect(home).not.toContain(`Budgets, bank statement import`)
  })

  it("lists repeating entries on /features as built, right after budgets, and on the home page's Works today", async () => {
    const { html } = await page("/features")

    expect(html.indexOf(`<section id="recurring"`)).toBeGreaterThan(
      html.indexOf(`<section id="budgets"`),
    )
    expect(html.indexOf(`<section id="recurring"`)).toBeLessThan(
      html.indexOf(`<section id="sign-in"`),
    )
    expect(html).toContain(`Rent, salary and subscriptions that add themselves`)
    expect(html).toContain(`/tree/main/libs/domain/recurring"`)
    const home = (await page("/")).html
    const card = home.slice(home.indexOf(`data-e2e="home-status"`), home.indexOf(`Building now`))
    expect(card).toContain(`Repeating entries for rent, salary and subscriptions`)
  })

  it("lists passkeys on /features as built, not under Not built yet", async () => {
    const { html } = await page("/features")

    expect(html).toContain(`continue with Google or GitHub, use a passkey`)
    expect(html).not.toContain(`issues/222`)
  })

  it("ends /features with its questions, listed under On this page and in its structured data", async () => {
    const { html } = await page("/features")
    const graph = jsonLdGraph(html)

    const faqAt = html.indexOf(`<section id="faq"`)
    expect(faqAt).toBeGreaterThan(html.indexOf(`id="deploy"`))
    expect(html).toContain(`href="#faq"`)
    const faq = graph.find((entity) => entity["@type"] === "FAQPage")!
    const questions = (faq.mainEntity as { name: string }[]).map((question) => question.name)
    expect(questions.length).toBeGreaterThanOrEqual(3)
    for (const question of questions) expect(html).toContain(`>${question}<`)
  })

  it("describes the home page as the site, the source code, its author and its questions", async () => {
    const { html } = await page("/")
    const graph = jsonLdGraph(html)

    expect(graph.flatMap((entity) => entity["@type"])).toEqual(
      expect.arrayContaining(["WebSite", "SoftwareSourceCode", "Person", "FAQPage"]),
    )
    const source = graph.find((entity) => isType(entity, "SoftwareSourceCode"))!
    expect(source.codeRepository).toBe(REPOSITORY_URL)
    const faq = graph.find((entity) => entity["@type"] === "FAQPage")!
    const questions = (faq.mainEntity as { name: string }[]).map((question) => question.name)
    expect(questions.length).toBeGreaterThan(0)
    for (const question of questions) expect(html).toContain(`>${question}<`)
  })

  it("describes Pursekin as one product, with one id that the pages about it point at", async () => {
    const home = graphIds(jsonLdGraph((await page("/")).html))

    for (const { path } of SITE_PAGES) {
      const graph = jsonLdGraph((await page(path)).html)
      const { defined, referenced } = graphIds(graph)

      for (const id of referenced) {
        expect(defined.has(id) || home.defined.has(id), `${path} points at ${id}`).toBe(true)
      }
      for (const entity of graph) {
        if (isType(entity, "SoftwareApplication") || isType(entity, "SoftwareSourceCode")) {
          expect(entity["@id"], path).toBe(`${site}/#software`)
        }
      }
    }
    for (const path of ["/", "/features", "/pricing"]) {
      const { defined, referenced } = graphIds(jsonLdGraph((await page(path)).html))
      expect(defined.has(`${site}/#software`) || referenced.has(`${site}/#software`), path)
        .toBe(true)
    }
  })

  it("gives Pursekin the AGPL-3.0 licence in its structured data on every page that describes it", async () => {
    for (const path of ["/", "/features", "/pricing"]) {
      const software = jsonLdGraph((await page(path)).html)
        .find((entity) => isType(entity, "SoftwareApplication"))

      expect(software?.license, path).toBe("https://www.gnu.org/licenses/agpl-3.0.html")
    }
  })

  it("names the author's profiles and company, as antonshubin.com does", async () => {
    const graph = jsonLdGraph((await page("/")).html)

    const person = graph.find((entity) => isType(entity, "Person"))!
    expect(person.sameAs).toEqual(expect.arrayContaining([
      "https://github.com/spy4x",
      "https://www.linkedin.com/in/anton-shubin",
      "https://www.upwork.com/freelancers/ashubin",
    ]))
    expect(person.worksFor).toMatchObject({
      "@type": "Organization",
      "@id": "https://neatsoft.dev/#org",
      name: "NeatSoft PTE LTD",
    })
  })

  it("roots every page's breadcrumb trail at the home page's full address", async () => {
    // The home page is the root itself, and the newsletter page has no structured data.
    for (const { path } of SITE_PAGES.filter(({ path }) => path !== "/" && path !== "/subscribe")) {
      const graph = jsonLdGraph((await page(path)).html)
      const crumbs = graph.find((entity) => isType(entity, "BreadcrumbList"))

      expect(crumbs, path).toBeDefined()
      expect((crumbs!.itemListElement as unknown[])[0], path).toEqual({
        "@type": "ListItem",
        position: 1,
        name: "Pursekin",
        item: `${site}/`,
      })
    }
  })

  it("describes a legal page as a page of the site, one step below the home page", async () => {
    for (const [path, name] of [["/privacy", "Privacy"], ["/terms", "Terms"]]) {
      const graph = jsonLdGraph((await page(path)).html)

      const webPage = graph.find((entity) => entity["@type"] === "WebPage")
      expect(webPage, path).toMatchObject({
        url: `${site}${path}`,
        isPartOf: { "@id": `${site}/#website` },
      })
      const crumbs = graph.find((entity) => entity["@type"] === "BreadcrumbList")
      expect(crumbs?.itemListElement, path).toEqual([
        { "@type": "ListItem", position: 1, name: "Pursekin", item: `${site}/` },
        { "@type": "ListItem", position: 2, name, item: `${site}${path}` },
      ])
    }
  })

  it("serves the theme script from its own origin, as the content security policy requires", async () => {
    const { html } = await page("/")
    const response = await handler(new Request(`${site}/theme.js`), info)

    expect(html).toMatch(/<head>[\s\S]*<script src="\/theme.js"[^>]*><\/script>[\s\S]*<\/head>/)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
    expect(await response.text()).toContain("prefers-color-scheme")
  })

  it("links the Household card to the app's sign-up and the Self-host card to GitHub, each named for Umami", async () => {
    const { html } = await page("/pricing")

    const signUp = html.match(/<a[^>]*data-e2e="pricing-signup"[^>]*>/)?.[0]
    expect(hrefOf(signUp)).toBe(`${spa}/sign-up`)
    expect(signUp).toContain(`data-umami-event="signup"`)
    expect(signUp).toContain(`data-umami-event-from="pricing"`)
    const github = html.match(/<a[^>]*data-e2e="pricing-github"[^>]*>/)?.[0]
    expect(hrefOf(github)).toBe(REPOSITORY_URL)
    expect(github).toContain(`data-umami-event="github"`)
    expect(github).toContain(`data-umami-event-from="pricing"`)
  })

  it("offers self-hosting at no cost and the Household plan monthly and yearly, before tax, in the pricing page's structured data", async () => {
    const graph = jsonLdGraph((await page("/pricing")).html)
    const paid = (period: string, amount: number) => ({
      "@type": "Offer",
      name: `Household, ${period === "P1M" ? "monthly" : "yearly"}`,
      description: HOUSEHOLD.description,
      price: amount / 100,
      priceCurrency: "USD",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: amount / 100,
        priceCurrency: "USD",
        billingDuration: period,
        valueAddedTaxIncluded: false,
      },
    })

    const software = graph.find((entity) => isType(entity, "SoftwareApplication"))!
    expect(software.offers).toEqual([
      {
        "@type": "Offer",
        name: "Self-hosted",
        description: "Free to run on your own server under AGPL-3.0.",
        price: 0,
        priceCurrency: "USD",
      },
      paid("P1M", HOUSEHOLD.amount),
      paid("P1Y", HOUSEHOLD.yearlyAmount!),
    ])
    expect(software).not.toHaveProperty("isAccessibleForFree")
    expect(graph.map((entity) => entity["@type"])).toEqual(
      expect.arrayContaining(["Person", "FAQPage", "BreadcrumbList"]),
    )
  })

  it("shows the API reference from docs/token-api.md, with its sections and the footer link to it", async () => {
    const { status, html } = await page("/docs/api")

    expect(status).toBe(200)
    expect(headingOne(html)).toBe("API reference")
    expect(html).toContain(`<h2 id="quick-start">Quick start</h2>`)
    expect(hrefOf(linkNamed(html, "Quick start"))).toBe("#quick-start")
    expect(hrefOf(linkNamed(html, "API docs"))).toBe("/docs/api")
    expect(hrefOf(linkNamed(html, "docs/token-api.md"))).toBe(
      `${REPOSITORY_URL}/blob/main/docs/token-api.md`,
    )
  })

  it("leads /docs with the self-hosting guide, then lists every published guide and the API reference in Pursekin's two sections", async () => {
    const { status, html } = await page("/docs")

    expect(status).toBe(200)
    expect(headingOne(html)).toBe("Pursekin docs")
    const groups = [...html.matchAll(/<h2 id="docs-[^"]*"[^>]*>([\s\S]*?)<\/h2>/g)]
      .map((m) => linkText(m[1]))
    expect(groups).toEqual(["New to Pursekin?", "Self-hosting", "Reference"])
    const first = /<section[^>]*data-e2e="docs-first"[\s\S]*?<\/section>/.exec(html)![0]
    expect(hrefOf(linkNamed(first, "Self-host Pursekin"))).toBe("/docs/self-host")
    expect(html.indexOf(`href="/docs/self-host"`)).toBeLessThan(
      html.indexOf(`href="/docs/upgrade"`),
    )
    for (const slug of DOC_SLUGS) expect(html, slug).toContain(`href="/docs/${slug}"`)
    expect(html).toMatch(/<a href="\/docs\/api"[^>]*><span[^>]*>API reference<\/span>/)
  })

  it("answers the API reference with the site's 404 in every language while the notes are off", async () => {
    expect((await page("/de/docs/api")).status).toBe(200)
    for (const path of ["/docs/api", "/de/docs/api"]) {
      const { status, html } = await page(path, withoutNotes)

      expect(status, path).toBe(404)
      expect(html, path).not.toContain(`<h2 id="quick-start">`)
      expect(html, path).toContain(`<footer`)
    }
  })

  it("links the API reference from no footer and no docs card while the notes are off", async () => {
    for (const path of ["/", "/pricing", "/docs", "/de/docs/backups"]) {
      const { status, html } = await page(path, withoutNotes)

      expect(status, path).toBe(200)
      expect(html, path).toMatch(/href="(?:\/de)?\/docs"/)
      expect(html, path).not.toMatch(/href="(?:\/[a-z]{2})?\/docs\/api[#"]/)
    }
    const { html } = await page("/docs", withoutNotes)
    expect(html).not.toContain(`API reference`)
  })

  it("draws a guide with its trail, its TechArticle and its links pointed at the website", async () => {
    const { status, html } = await page("/docs/self-host")

    expect(status).toBe(200)
    expect(headingOne(html)).toBe("Self-host Pursekin")
    expect(html).toContain(`<link rel="canonical" href="${site}/docs/self-host"`)
    const article = jsonLdGraph(html).find((entity) => isType(entity, "TechArticle"))
    expect(article?.headline).toBe("Self-host Pursekin")
    expect(html).toContain(`href="/docs/backups"`)
    expect(html).toContain(`href="${REPOSITORY_URL}/blob/main/docs/deploy.md#the-server"`)
    expect(html).not.toContain(`href="backups.md`)
    expect(html).not.toContain("Also on the website")
  })

  it("draws a guide in English at a translated address, with its canonical in English", async () => {
    const { status, html } = await page("/de/docs/self-host")

    expect(status).toBe(200)
    expect(html).toContain(`data-e2e="english-only"`)
    expect(html).toMatch(/<div lang="en" dir="ltr"/)
    expect(html).toContain(`<link rel="canonical" href="${site}/docs/self-host"`)
    expect(html).toContain(`href="/de/docs/backups"`)
  })

  it("answers 404 for an internal doc, as for an unknown one, with the way to the docs", async () => {
    for (const path of ["/docs/handoff", "/docs/no-such-doc"]) {
      const { status, html } = await page(path)

      expect(status, path).toBe(404)
      expect(headingOne(html), path).toBe("This doc isn't here")
      expect(html, path).toContain(`href="/docs"`)
      expect(html, path).toContain(`name="robots" content="noindex`)
    }
  })

  it("shows the changelog's empty state when the build read no history", async () => {
    const { status, html } = await page("/changelog")

    expect(status).toBe(200)
    expect(html).toContain(`data-e2e="changelog-empty"`)
    expect(html).toMatch(
      /<link rel="alternate" type="application\/rss\+xml"[^>]*href="https:\/\/www\.example\.com\/changelog\.xml"/,
    )
  })

  it("serves the changelog feed as RSS, and names it in robots.txt", async () => {
    const response = await handler(new Request(`${site}/changelog.xml`), info)
    const xml = await response.text()

    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8")
    expect(xml).toMatch(/^<\?xml[^>]*\?>\s*<rss version="2.0"/)
    expect(xml).toContain(`<link>${site}/changelog</link>`)
    const robots = await (await handler(new Request(`${site}/robots.txt`), info)).text()
    expect(robots).toContain(`# Changelog feed: ${site}/changelog.xml`)
  })

  it("links the docs and the changelog from every page's footer", async () => {
    const footer = element((await page("/")).html, "footer")!

    expect(hrefOf(linkNamed(footer, "Docs"))).toBe("/docs")
    expect(hrefOf(linkNamed(footer, "Changelog"))).toBe("/changelog")
  })

  for (const [path, title] of [["/privacy", "Privacy"], ["/terms", "Terms"]]) {
    it(`answers ${path} with its heading, its "In short" summary in place of the template notice, and its canonical address`, async () => {
      const { status, html } = await page(path)

      expect(status).toBe(200)
      expect(headingOne(html)).toBe(title)
      expect(html).toContain(`data-e2e="tldr-box"`)
      expect(html).not.toContain("A starting point, not legal advice")
      expect(html).toContain(`<link rel="canonical" href="${site}${path}"`)
    })
  }

  it("links both legal pages and posts the footer's newsletter form to /subscribe", async () => {
    const { html } = await page("/pricing")

    expect(hrefOf(linkNamed(html, "Privacy"))).toBe("/privacy")
    expect(hrefOf(linkNamed(html, "Terms"))).toBe("/terms")
    const form = html.match(/<form method="post" action="\/subscribe"[\s\S]*?<\/form>/)?.[0]
    expect(form).toContain(`name="list" value="news"`)
    expect(form).toContain(`name="email"`)
  })

  it("puts the honeypot field in the home page's and the footer's newsletter forms", async () => {
    for (const path of ["/", "/pricing"]) {
      const { html } = await page(path)
      const form = html.match(/<form method="post" action="\/subscribe"[\s\S]*?<\/form>/)?.[0]
      expect(form).toContain(`name="${HONEYPOT_FIELD_NAME}"`)
    }
  })

  it("offers the newsletter form once on the home page, in its content, and not again in the footer", async () => {
    const home = (await page("/")).html
    const pricing = (await page("/pricing")).html

    expect(home.match(/<form method="post" action="\/subscribe"/g)).toHaveLength(1)
    expect(home).not.toContain(`id="footer-news"`)
    expect(hrefOf(linkNamed(home, "Privacy"))).toBe("/privacy")
    // A page without the form in its content keeps the footer's.
    expect(pricing).toContain(`id="footer-news"`)
  })

  it("offers no newsletter form on any page while subscriptions are off, and keeps the rest of the footer", async () => {
    for (const path of ["/", "/pricing", "/privacy", "/terms"]) {
      const { status, html } = await page(path, withoutNewsletter)

      expect(status, path).toBe(200)
      expect(html, path).not.toContain(`action="/subscribe"`)
      expect(html, path).not.toContain(`id="footer-news"`)
      expect(hrefOf(linkNamed(html, "Privacy")), path).toBe("/privacy")
    }
  })

  it("leaves the newsletter page out of the sitemap while subscriptions are off", async () => {
    const response = await withoutNewsletter(new Request(`${site}/sitemap.xml`), info)

    const locs = [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
    expect(locs).toEqual(
      everyLanguage(SITE_PAGES.filter(({ path }) => path !== "/subscribe")).map((path) =>
        `${site}${path}`
      ),
    )
  })

  it("leaves the API reference out of the sitemap while the notes are off", async () => {
    const response = await withoutNotes(new Request(`${site}/sitemap.xml`), info)

    const locs = [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
    expect(locs).toEqual(
      everyLanguage(SITE_PAGES.filter(({ path }) => path !== "/docs/api")).map((path) =>
        `${site}${path}`
      ),
    )
  })

  it("keeps a page a mailed link opens out of search results", async () => {
    const { html } = await page("/unsubscribe")

    expect(html).toContain(`<meta name="robots" content="noindex, nofollow"`)
  })

  it("points robots.txt at the sitemap on the website's own origin", async () => {
    const response = await handler(new Request(`${site}/robots.txt`), info)

    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    expect(await response.text()).toContain(`Sitemap: ${site}/sitemap.xml`)
  })

  it("lists every public page in the sitemap at the website's own origin", async () => {
    const response = await handler(new Request(`${site}/sitemap.xml`), info)
    const xml = await response.text()

    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8")
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])
    // A translated page is listed in every language; an English-only one once.
    expect(locs).toEqual(
      [
        "/",
        "/ru",
        "/es",
        "/de",
        "/pt-BR",
        "/ar",
        "/fr",
        "/ja",
        "/zh-CN",
        "/features",
        "/ru/features",
        "/es/features",
        "/de/features",
        "/pt-BR/features",
        "/ar/features",
        "/fr/features",
        "/ja/features",
        "/zh-CN/features",
        ...FEATURE_PAGES.flatMap(({ slug }) =>
          SITE_LANGUAGES.map((language) => localePath(language, `/features/${slug}`))
        ),
        ...AUDIENCE_PAGES.flatMap(({ slug }) =>
          SITE_LANGUAGES.map((language) => localePath(language, `/for/${slug}`))
        ),
        ...SITE_LANGUAGES.map((language) => localePath(language, `/alternatives`)),
        ...ALTERNATIVES.flatMap(({ slug }) =>
          SITE_LANGUAGES.map((language) => localePath(language, `/alternatives/${slug}`))
        ),
        "/docs/api",
        "/docs",
        ...DOC_SLUGS.map((slug) => `/docs/${slug}`),
        "/changelog",
        "/subscribe",
        "/ru/subscribe",
        "/es/subscribe",
        "/de/subscribe",
        "/pt-BR/subscribe",
        "/ar/subscribe",
        "/fr/subscribe",
        "/ja/subscribe",
        "/zh-CN/subscribe",
        "/privacy",
        "/terms",
      ]
        .map((path) => `${site}${path}`),
    )
  })

  it("dates every sitemap entry with the day its page last changed", async () => {
    const xml = await (await handler(new Request(`${site}/sitemap.xml`), info)).text()
    const lastmods = Object.fromEntries(
      [...xml.matchAll(/<loc>([^<]+)<\/loc>\n(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)]
        .map((match) => [match[1].slice(site.length), match[2]]),
    )

    // Every language of a page carries the English page's date: the translation says the same.
    expect(lastmods["/de/subscribe"]).toBe("2026-11-04T00:00:00.000Z")
    expect(lastmods["/ar"]).toBe("2026-11-16T00:00:00.000Z")
    expect(lastmods["/ar/alternatives/monarch-money-europe"]).toBe("2026-11-29T00:00:00.000Z")
    expect(Object.values(lastmods)).not.toContain(undefined)
    const english = Object.fromEntries(
      Object.entries(lastmods).filter(([path]) => pathLanguage(path).language === "en"),
    )
    expect(english).toEqual({
      "/": "2026-11-16T00:00:00.000Z",
      "/features": "2026-12-05T00:00:00.000Z",
      ...Object.fromEntries(
        FEATURE_PAGES.map(({ slug, updated }) => [`/features/${slug}`, `${updated}T00:00:00.000Z`]),
      ),
      ...Object.fromEntries(
        AUDIENCE_PAGES.map(({ slug, updated }) => [`/for/${slug}`, `${updated}T00:00:00.000Z`]),
      ),
      "/alternatives": `${ALTERNATIVES_UPDATED}T00:00:00.000Z`,
      ...Object.fromEntries(
        ALTERNATIVES.map(({ slug, checked }) => [
          `/alternatives/${slug}`,
          `${checked}T00:00:00.000Z`,
        ]),
      ),
      "/docs/api": "2026-10-23T00:00:00.000Z",
      // With no history to read, as under `deno test`, the guides and the changelog carry the day
      // they were first published.
      "/docs": "2026-11-01T00:00:00.000Z",
      ...Object.fromEntries(DOC_SLUGS.map((slug) => [`/docs/${slug}`, "2026-11-01T00:00:00.000Z"])),
      "/changelog": "2026-11-01T00:00:00.000Z",
      "/subscribe": "2026-11-04T00:00:00.000Z",
      "/privacy": "2026-12-05T00:00:00.000Z",
      "/terms": "2026-11-07T00:00:00.000Z",
    })
  })

  it("names on the privacy page the controller, every company that handles data and every kind of record Pursekin stores (#86)", async () => {
    const { html } = await page("/privacy", withAnalytics)

    expect(html).toContain(`NeatSoft PTE LTD in Singapore`)
    for (
      const processor of [
        `Stripe`,
        `The mail provider`,
        `Exchange-rate sources`,
        `Umami`,
        `DeepSeek`,
        `Google or GitHub`,
        `Your browser&#39;s push service`,
        `Telegram`,
      ]
    ) expect(html).toContain(`<strong>${processor}</strong>`)
    for (
      const group of [
        `Your account`,
        `Your household`,
        `Your finances`,
        `Imports`,
        `Connections`,
        `Payments`,
      ]
    ) expect(html).toContain(`>${group}</h3>`)
    for (
      const record of [
        `your passkeys`,
        `the Google or GitHub account you linked`,
        `API tokens, if you create any`,
        `The time zone and language of the first device you signed in on`,
        `short-lived cookies hold the step you are on`,
        `its invitations`,
        `crypto holdings`,
        `every transaction: the amount, the currency, the date, the category, the memo, who added it`,
        `A deleted transaction is kept for 30 days so it can be restored, then removed for good`,
        `Every transfer between your accounts: the two accounts, the amount sent and the amount`,
        `Categories, monthly budgets and recurring transactions`,
        `Savings goals: the name, the target, the amount saved so far, the currency, the target`,
        `A bank statement you upload, until its import is saved or fails`,
        `your Telegram account&#39;s id`,
        `Stripe&#39;s customer and subscription numbers`,
      ]
    ) expect(html).toContain(record)
    expect(html).toContain(`Frankfurter`)
    expect(html).toContain(`It is not end-to-end encrypted`)
  })

  it("says on the privacy page what passes through Telegram's servers when you use the bot, and that Telegram keeps that chat (#348)", async () => {
    const { html } = await page("/privacy")
    const connections = html.slice(
      html.indexOf(`>Connections</h3>`),
      html.indexOf(`>Payments</h3>`),
    )
    const text = connections.replace(/\s+/g, ` `).replaceAll(`&#39;`, `'`)

    for (
      const fact of [
        `pass through Telegram's servers`,
        `the account and category names`,
        `your balances and the month's totals`,
        `under Telegram's own privacy policy`,
        `does not remove it from the chat`,
      ]
    ) expect(text).toContain(fact)
  })

  it("says on the privacy page what a statement import keeps and when its file is deleted (#370)", async () => {
    const { html } = await page("/privacy")
    const imports = html.slice(html.indexOf(`>Imports</h3>`), html.indexOf(`>Connections</h3>`))
    const text = imports.replace(/\s+/g, ` `).replaceAll(`&#39;`, `'`)

    for (
      const fact of [
        `until its import is saved or fails. Then the file is deleted.`,
        `by the nightly cleanup once it is a day old, so within two days of the upload`,
        `its first 20 rows as Pursekin read them`,
        `It is deleted with its household, or with the member who uploaded it.`,
        `the bank's own reference for that payment and which import it came from`,
        `The payee memory: for each payee`,
        `never the file, its name or its rows`,
      ]
    ) expect(text).toContain(fact)
  })

  it("says on the privacy page that a deleted household stays restorable for 30 days and leaves the backups about seven months after the delete (#86)", async () => {
    const { html } = await page("/privacy")
    const summary = html.slice(html.indexOf(`data-e2e="tldr-box"`), html.indexOf(`</section>`))

    expect(html).not.toContain(`leaves the live database at once`)
    expect(html).toContain(`stays restorable for 30 days and is then removed for good`)
    expect(html).toContain(`deleted for good 7 days later`)
    expect(html).toContain(`gone from them about seven months after the delete`)
    expect(html).toContain(`activity log is kept for a year, and outlives a deleted household`)
    expect(summary).toContain(
      `can be restored for 30 days and is gone from the backups about seven months`,
    )
  })

  it("lists on the privacy page what operators see in the admin panel, uploaded files included, and when anyone looks at a household's finances (#86)", async () => {
    const { html } = await page("/privacy")

    expect(html).toContain(
      `its sign-in records with IP addresses, its devices, notifications and API`,
    )
    expect(html).toContain(`and each household&#39;s members, plan and overview`)
    expect(html).toContain(
      `and how many accounts and categories a household has, never their names`,
    )
    expect(html).toContain(
      `open and download a household&#39;s uploaded files, and each time they open one, it is recorded`,
    )
    expect(html).toContain(`The small image previews in the file list are not recorded`)
    expect(html).toContain(
      `except when the household asks for help with a problem, or when the law requires it`,
    )
  })

  it("says on the privacy page that a sign-in cookie holds a reference to the code, never the code (#86)", async () => {
    const { html } = await page("/privacy")

    expect(html).toContain(`a signed reference to the code we sent you (never the code itself)`)
  })

  it("says on the privacy page that the app's search runs on the device and sends nothing typed (#80)", async () => {
    const { html } = await page("/privacy")

    expect(html).toContain(
      `The app&#39;s search looks through that copy on your device: what you type into it is never sent to Pursekin or anyone else.`,
    )
  })

  it("states on the terms page the price in US dollars, the renewal, the 30-day money-back guarantee and that Pursekin gives no financial advice (#86)", async () => {
    const { html } = await page("/terms")

    expect(html).toContain(`$4 a month or $40 a year, in US dollars, per household of up to 6`)
    expect(html).toContain(`$40 today, then $40 every year until you cancel.`)
    expect(html).toContain(`$4 today, then $4 every month until you cancel.`)
    expect(html).toContain(`If you are a consumer in Germany`)
    expect(html).toContain(`If you ask within 30 days of your first payment, I refund it in full`)
    expect(html).toContain(
      `Your rights under the consumer law of the country you live in come on top of these`,
    )
    expect(html).toContain(`It does not give financial, tax or investment advice`)
    expect(html).toContain(`A total in your base currency is an estimate`)
  })

  it("says on the privacy page that data stays in Singapore on an unencrypted disk, with no EU representative yet (#86)", async () => {
    const { html } = await page("/privacy")

    expect(html).toContain(`stored in Singapore, on a server NeatSoft runs itself`)
    expect(html).toContain(`NeatSoft&#39;s own machines in Singapore and Vietnam`)
    expect(html).toContain(`the EU has not recognised Singapore`)
    expect(html).toContain(`a contact that EU residents and regulators can write to`)
    expect(html).toContain(`>the GitHub issue about it</a> or write to`)
    expect(html).toContain(`Pursekin has none yet. It will name one once 10 households in the EU`)
    expect(html).toContain(`The server&#39;s own disk is not encrypted`)
    expect(html).not.toMatch(/encrypted[^.]*(on (the server&#39;s )?disk|at rest)/)
    expect(html).toContain(
      `Your data is encrypted on its way to Pursekin and in backups. It is not end-to-end encrypted.`,
    )
    expect(html).toContain(`Pursekin&#39;s cloud uses DeepSeek, a company in China.`)
    expect(html).toContain(`<strong>DeepSeek</strong> (China)`)
    expect(html).toContain(`own API key for another AI provider, with the API address`)
    expect(html).toContain(`href="mailto:privacy@pursekin.com"`)
  })

  it("states on the terms page the renewal refund windows, Singapore law and the contact address (#86)", async () => {
    const { html } = await page("/terms")

    expect(html).toContain(`If you have not used Pursekin since the renewal, ask within 14 days`)
    expect(html).toContain(`which means you opened the app or wrote to the Pursekin bot`)
    expect(html).toContain(`ask within 5 days of the charge and I still refund it in full.`)
    expect(html).toContain(`<h2 id="law">Law and courts</h2>`)
    expect(html).toContain(`follow the law of Singapore`)
    expect(html).toContain(`href="mailto:hi@pursekin.com"`)
  })

  it("keeps Seed's site, Seed's demo and any trial offer off both legal pages (#86)", async () => {
    for (const path of ["/privacy", "/terms"]) {
      const { html } = await page(path, withAnalytics)
      const article = html.slice(html.indexOf("<h1"), html.indexOf("<footer"))

      expect(article, path).not.toMatch(/seedsaas|Seed demo|demo of Seed|Seed&#39;s demo/i)
      for (const [trial] of article.matchAll(/[\w ]{0,8}trial/gi)) {
        expect(trial, path).toBe(`no free trial`)
      }
    }
  })

  it("shows on each legal page the same day its sitemap entry carries", async () => {
    const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" })
    for (
      const [path, updated] of [["/privacy", PRIVACY_HEAD.updated], ["/terms", TERMS_HEAD.updated]]
    ) {
      const { html } = await page(path)

      expect(html, path).toContain(`Last updated ${day.format(new Date(`${updated}T00:00:00Z`))}`)
    }
  })

  it("names the author and the page's day under the hero of /pricing and /features", async () => {
    const updated: Record<string, string> = {
      "/pricing": PRICING_UPDATED,
      "/features": SITE_PAGES.find(({ path }) => path === "/features")!.updated,
    }
    const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" })
    for (const path of ["/pricing", "/features"]) {
      const { html } = await page(path)
      const meta = html.match(/<p [^>]*data-e2e="page-hero-meta"[^>]*>([\s\S]*?)<\/p>/)?.[1]

      expect(meta, path).toContain(`By <a`)
      expect(hrefOf(linkNamed(meta ?? "", "Anton Shubin")), path).toBe("https://antonshubin.com")
      expect(meta, path).toContain(
        `Updated <time datetime="${updated[path]}">` +
          `${day.format(new Date(`${updated[path]}T00:00:00Z`))}</time>`,
      )
      expect(html.indexOf("page-hero-meta"), path).toBeGreaterThan(html.indexOf("</h1>"))
    }
  })

  it("dates the home page in its status line under the actions, not in a byline", async () => {
    const { html } = await page("/")
    const status = html.match(/<p [^>]*data-e2e="home-status-line"[^>]*>([\s\S]*?)<\/p>/)?.[1]

    expect(html).not.toContain("page-hero-meta")
    expect(linkText(status ?? "")).toBe(
      `Being rebuilt in public, not ready to use yet. Updated ${
        new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" })
          .format(new Date(`${STATUS_UPDATED}T00:00:00Z`))
      }. Where it stands`,
    )
    expect(hrefOf(linkNamed(status ?? "", "Where it stands"))).toBe("#status")
  })

  it("takes each page's title and description in the page list from the page's own head", async () => {
    for (const { path, title, description } of SITE_PAGES) {
      const { html } = await page(path)

      expect(metaContent(html, "description"), path).toBe(machineText(description))
      const shown = html.match(/<title>([^<]*)<\/title>/)![1].replaceAll("&#39;", "'")
      expect(shown.startsWith(title), `${path}: ${shown}`).toBe(true)
    }
  })

  it("lists every public page in llms.txt with its title, address and description", async () => {
    const response = await handler(new Request(`${site}/llms.txt`), info)
    const text = await response.text()

    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    expect(text).toMatch(
      /^# Pursekin\n\n> Pursekin is a free, open-source \(AGPL-3\.0\) finance tracker for a person or a family/,
    )
    for (const { path, title, description } of SITE_PAGES) {
      expect(text, path).toContain(`- [${title}](${site}${path}): ${machineText(description)}\n`)
    }
    expect(text).toContain(`(${REPOSITORY_URL})`)
  })

  it("keeps AGPL-3.0 on one line in every language, and gives machines its plain hyphen", async () => {
    for (const language of SITE_LANGUAGES) {
      const path = localePath(language, "/")
      const { html } = await page(path)
      const [head, body] = html.split("<body")

      expect(headingOne(html), path).toContain("AGPL\u20113.0")
      expect(body, path).not.toContain("AGPL-3.0")
      expect(head, path).not.toContain("\u2011")
    }
    const llms = await (await handler(new Request(`${site}/llms.txt`), info)).text()
    expect(llms).not.toContain("\u2011")
  })

  it("breaks no word of the home page's status card at a hyphen, in any language", async () => {
    for (const language of SITE_LANGUAGES) {
      const path = localePath(language, "/")
      const { html } = await page(path)
      // The card ends with its one paragraph, the plan's line.
      const start = html.indexOf(`data-e2e="home-status"`)
      const card = html.slice(start, html.indexOf("</p>", start))

      expect(start, path).toBeGreaterThan(-1)
      expect(linkText(`<${card}`), path).not.toMatch(/\p{L}-\p{L}/u)
    }
  })

  it("ends the home page's status line with one full stop before its link, in every language", async () => {
    for (const language of SITE_LANGUAGES) {
      const path = localePath(language, "/")
      const { html } = await page(path)
      const status = html.match(/<p [^>]*data-e2e="home-status-line"[^>]*>([\s\S]*?)<\/p>/)?.[1]

      expect(status, path).toBeDefined()
      expect(linkText(status ?? ""), path).not.toMatch(/[.。]\s*[.。]/)
    }
  })

  it("loads the focus script on the home page, naming the newsletter section and its email field", async () => {
    const { html } = await page("/")
    const script = html.match(/<script [^>]*src="\/field-focus\.js"[^>]*>/)?.[0] ?? ""

    expect(script).toContain(`data-hash="newsletter"`)
    expect(script).toContain(`data-field="home-email"`)
    expect(script).toContain(`defer`)
    expect(html).toContain(`id="newsletter"`)
    expect(html).toMatch(/<input [^>]*id="home-email"/)
  })

  it("names the source code's licence in llms.txt as AGPL-3.0, Pursekin's own", async () => {
    const text = await (await handler(new Request(`${site}/llms.txt`), info)).text()

    expect(text).toContain(
      `(${REPOSITORY_URL}): The code, the README and the docs, under the AGPL-3.0`,
    )
  })

  it("leaves the newsletter page out of llms.txt while subscriptions are off", async () => {
    const text = await (await withoutNewsletter(new Request(`${site}/llms.txt`), info)).text()

    expect(text).not.toContain(`${site}/subscribe)`)
    expect(text).toContain(`${site}/terms)`)
  })

  it("leaves the API reference out of llms.txt while the notes are off", async () => {
    const text = await (await withoutNotes(new Request(`${site}/llms.txt`), info)).text()

    expect(text).not.toContain(`${site}/docs/api)`)
    expect(text).toContain(`${site}/docs/self-host)`)
    expect(text).toContain(`${site}/terms)`)
  })

  it("names each AI search bot in robots.txt with the same rules as every other crawler", async () => {
    const text = await (await handler(new Request(`${site}/robots.txt`), info)).text()
    const rules = "Disallow: /subscribe/confirm\nDisallow: /unsubscribe\nAllow: /\n"

    for (const agent of ["*", "OAI-SearchBot", "PerplexityBot", "Claude-SearchBot", "Bingbot"]) {
      expect(text, agent).toContain(`User-agent: ${agent}\n${rules}`)
    }
    expect(text).not.toContain("Google-Extended")
    expect(text).not.toMatch(/Disallow: \/\n/)
    expect(text).not.toContain("video-sitemap")
  })

  it("loads no tracker and no script of its own while analytics is off", async () => {
    for (const path of ["/", "/pricing", "/privacy"]) {
      const { html } = await page(path)
      expect(html, path).not.toContain("script.js")
      expect(html, path).not.toContain("/analytics.js")
    }
  })

  it("loads Umami's tracker, counting only on its own host and honouring Do Not Track, then its own events", async () => {
    const { html } = await page("/", withAnalytics)

    const tracker = html.match(/<script[^>]*src="https:\/\/stats\.example\.com\/script\.js"[^>]*>/)
      ?.[0]
    expect(tracker).toContain(`data-website-id="${UMAMI.websiteId}"`)
    expect(tracker).toContain(`data-domains="www.example.com"`)
    expect(tracker).toContain(`data-do-not-track="true"`)
    expect(tracker).toContain("defer")
    const own = html.match(/<script[^>]*src="\/analytics\.js"[^>]*>/)?.[0]
    expect(own).toContain(`data-spa-origin="${spa}"`)
    expect(own).toContain(`data-repository="${REPOSITORY_URL}"`)
    // Umami runs first: the website's events call the tracker it defines.
    expect(html.indexOf("stats.example.com/script.js")).toBeLessThan(html.indexOf("/analytics.js"))
  })

  it("leaves the tracker out of a page whose address carries a newsletter token", async () => {
    const { html } = await page("/unsubscribe?list=news&token=secret-token", withAnalytics)

    expect(html).not.toContain("script.js")
    expect(html).not.toContain("/analytics.js")
  })

  it("names the self-host links of the header and the hero, the hero's notify and GitHub links and the newsletter form for Umami", async () => {
    const { html } = await page("/", withAnalytics)
    const umami = (source: string, e2e: string) => {
      const tag = source.match(new RegExp(`<a[^>]*data-e2e="${e2e}"[^>]*>`))?.[0] ?? ``
      return [
        tag.match(/data-umami-event="([^"]*)"/)?.[1],
        tag.match(/data-umami-event-from="([^"]*)"/)?.[1],
      ]
    }

    expect(umami(html, `site-self-host`)).toEqual([`self-host`, `header`])
    expect(umami(html, `home-self-host`)).toEqual([`self-host`, `hero`])
    expect(umami(html, `home-notify`)).toEqual([`notify`, `hero`])
    const withoutForm = siteWith(() => false, { ...config, analytics: UMAMI })
    expect(umami((await page("/", withoutForm)).html, `home-github`)).toEqual([`github`, `hero`])
    expect(html.match(/<form[^>]*data-e2e="home-subscribe"[^>]*>/)?.[0]).toContain(
      `data-analytics-submit="newsletter-subscribe"`,
    )
  })

  it("says on the privacy page that visits are counted in a self-hosted Umami without cookies, and what it records", async () => {
    const { html } = await page("/privacy", withAnalytics)

    expect(html).toContain(`<h2 id="website">This website and its statistics</h2>`)
    expect(html).toContain("counts visits with Umami, which I host myself")
    expect(html).toContain("It sets no cookies")
    expect(html).toContain("If your browser sends Do Not Track, nothing is counted.")
    expect(html).not.toContain("There are no advertising cookies, no analytics")
  })

  it("says on the privacy page that no visits are counted while analytics is off", async () => {
    const { html } = await page("/privacy")

    expect(html).toContain("This website keeps no visitor statistics, and neither does the app.")
    expect(html).not.toContain("Umami")
  })
})

describe("a demo on its own host (DEMO_ORIGIN)", () => {
  const demo = "https://demo.example.com"

  it("tells the analytics script the demo's origin, so a click on a try link counts as try-demo", async () => {
    const app = siteWith(() => true, { ...config, demoOrigin: demo, analytics: UMAMI })
    const { html } = await page("/", app)
    expect(html.match(/<script[^>]*src="\/analytics\.js"[^>]*>/)?.[0]).toContain(
      `data-demo-origin="${demo}"`,
    )
  })
})
