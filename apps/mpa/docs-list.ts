/**
 * The guides Pursekin's website publishes at `/docs/<slug>`, and the address their pointer lines
 * name: Pursekin's own guides for a person who runs it, none of Seed's. Pursekin owns this file
 * (`.seed/skip`, `docs/start-a-product.md`, "The product's own guides"); `docs-site.ts` renders
 * them.
 *
 * @module
 */
import type { PublishedDocGroup } from "./docs-site.ts"
import backups from "../../docs/pursekin/backups.md" with { type: "text" }
import exchangeRates from "../../docs/pursekin/exchange-rates.md" with { type: "text" }
import selfHost from "../../docs/pursekin/self-host.md" with { type: "text" }
import upgrade from "../../docs/pursekin/upgrade.md" with { type: "text" }

/** The address of the website the guides' own pointer lines name (`docs/pursekin/*.md`). */
export const DOCS_SITE_ORIGIN = `https://pursekin.com`

/**
 * The docs index's words: its title and description, which its head, the sitemap and `llms.txt`
 * show, and the intro under its heading, where a part in backticks is drawn as code. The index puts
 * the first guide of `PUBLISHED_DOCS` above the groups, as the way in for a new reader.
 */
export const DOCS_INDEX = {
  title: `Pursekin docs: self-host it, upgrade it, back it up`,
  description:
    `How to run Pursekin on your own server, upgrade it and back it up. The same guides as the repository's docs folder, kept in step with main.`,
  intro:
    `How to run Pursekin on your own server, upgrade it and back it up. The same guides as the repository's \`docs\` folder, kept in step with \`main\`.`,
}

/**
 * The guides the website publishes, in reading order. Every other file under `docs/` stays in the
 * repository only. A file listed here needs its import above, its line in `.dockerignore` and
 * `infra/deploy/include.txt`, and the pointer line at its top (`docs-site.test.ts` and
 * `tests/dockerignore.test.ts` check all four).
 */
export const PUBLISHED_DOCS: readonly PublishedDocGroup[] = [
  {
    title: `Self-hosting`,
    docs: [
      {
        file: `docs/pursekin/self-host.md`,
        slug: `self-host`,
        text: selfHost,
        summary: `Run Pursekin for your household on your own server.`,
      },
      {
        file: `docs/pursekin/upgrade.md`,
        slug: `upgrade`,
        text: upgrade,
        summary: `Move to a newer release and keep your records.`,
      },
      {
        file: `docs/pursekin/backups.md`,
        slug: `backups`,
        text: backups,
        summary: `Turn on the daily backup, check it ran, and rehearse a restore.`,
      },
    ],
  },
  {
    title: `Reference`,
    docs: [
      {
        file: `docs/pursekin/exchange-rates.md`,
        slug: `exchange-rates`,
        text: exchangeRates,
        summary: `Where rates and coin prices come from, and how a rate is chosen.`,
      },
    ],
  },
]
