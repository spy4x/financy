# AGENTS.md — Pursekin

Pursekin is a self-hosted finance tracker for a person or a family, in any mix of currencies,
licensed AGPL-3.0. The global agent instructions own Git Flow, review and cleanup; this file adds
what is specific to this repo.

The product was called Financy until 2026-12-01, when it was renamed Pursekin and moved from
financy.dev to pursekin.com; the old hosts redirect there. Quotes and research from before then say
Financy.

## Pursekin is a product built on Seed

Pursekin is built on [Seed](https://github.com/spy4x/seed), the SaaS starter, the same way any
product starts from it: this tree began as a copy of Seed's `main`, and `.seed/` records which
Seed commit it last took. Seed and the shared libraries keep growing while Pursekin is built: when
Pursekin needs something they lack, or builds something they would benefit from, it goes there
first and Pursekin takes it from there.

While Pursekin is planned and built, every gap in Seed it finds is fixed in Seed, and so is every
wrong or missing step in Seed's instructions for starting a product: its docs (`docs/products.md`
first), its README and its blog posts. The fix is a Seed PR of its own; Pursekin takes it with the
next sync and never keeps a local workaround. The owner asked for this on 2026-11-03: "While we
are planning and then building Financy we should update Seed where it lacks or where it's
instructions about "how to start a product with Seed" are incorrect, including blog posts, docs,
etc etc. This is a local (or global?) AGENTS.md rule."

## The old Financy is a reference for what, never for how

The first version, called Financy, lives on the branch `legacy`, frozen. Read it, and its docs
(`docs/`, `MULTI_CURRENCIES_FEATURE.md`, `DASHBOARD_ISSUES.md`), for what Pursekin does: its
features, its finance rules, its edge cases. Never for how: its structure, transport, state
handling, sync and code are not ported, not even a helper. The owner, 2026-11-03: "never blindly
taking old code (it was implemented using outdated AI models and the code is probably shit and full
of bugs)".

- A finance rule taken from `legacy` is a hypothesis. Write it down as a test from the rule
  itself, check it against the issue, then write new code that passes it.
- Nothing is committed to `legacy`. An issue about the old code is done in the rebuild, or not
  at all.
- Seed's [extraction inventory](https://github.com/spy4x/seed/blob/main/docs/pursekin-extraction-inventory.md)
  says which old ideas are still worth taking, and where they go.

## Where code goes

Decide in this order, and stop at the first that fits:

1. **No UI, any project could use it** (dates, money arithmetic, parsing, an integration) →
   `spy4x/ts-libs`. **A UI primitive** (a component, an icon, a token, a chart) →
   `spy4x/preact-components`. The global "Shared libs before local code" applies unchanged.
2. **Any SaaS product built on Seed would need it** (sign-in, groups and roles, billing, uploads
   and quotas, data import and export, scheduled jobs, languages, notifications, an admin module,
   deploy, backups) → Seed.
3. **Only a finance product needs it** → Pursekin. That is a household's accounts, transactions,
   transfers, categories, budgets, balances, base currency and rate history, how a bank
   statement's rows become transactions, bill reminders and the Telegram bot's finance commands.
   The parts under them are not: a currency table, an exchange-rate client, a statement parser
   and an LLM client go to ts-libs.

**Seed first, never a local stand-in.** A Pursekin change that needs Seed to change waits for it:
make the Seed change in Seed's own worktree, review and merge it there by Seed's rules, then take
it into Pursekin (below). Never write a local version in Pursekin and plan to move it later. The
same holds for something Pursekin already built that Seed would benefit from: move it to Seed, then
take it back. Seed gains code only when a Pursekin task in progress needs it now or the owner asked
for it, and the Seed PR's body names that Pursekin task.

**Every Pursekin issue names the home of each part.** Its "What I suggest" says which parts go to
ts-libs, preact-components, Seed or Pursekin, by the order above, and links the library or Seed
issue that must merge first. An implementer who finds an unnamed reusable part stops and reports
it to the lead instead of writing it locally. The owner asked for this on 2026-11-03: "ensuring
we are always implementing things in shared libraries and Seed if something that Pursekin needs is
actually reusable and and helpful for other potential projects".

Only the owner's own code moves from Pursekin into Seed or the libraries, because it becomes MIT
there. Code from an outside contributor stays in Pursekin.

## Seed's rules hold here

Read Seed's `AGENTS.md` and `AGENTS.seed.md` (`~/sync/code/seed/`, or on GitHub) before working
here. Their sections apply to Pursekin as written, with "Seed" read as "Pursekin" where they name
the product: "Three layers of UI", "Adding a feature", "The admin panel stays in sync", "The public
website stays in sync", "Product screenshots" (in `AGENTS.seed.md`), "Blog" (in both files) and
"Handoff". Under "Blog", Pursekin's posts are a product's: written in Pursekin's admin app, not as
Markdown files in the repository, and the monthly changelog is "What's new in Pursekin". Three
sections do not apply: "The live demo is not production", "Products built on Seed" (Seed's rule for
its own sync doc; "Taking Seed's changes" below is Pursekin's side) and "Pursekin". "The public
demo" applies to Pursekin's demo, which is its own deployment with its own database: `DEMO_MODE` is
never on in production.

A Pursekin aggregate (accounts, transactions, budgets and the rest) copies Seed's aggregate shape
file by file ([docs/aggregates.md](docs/aggregates.md)). Seed's example content (the notes
aggregate, the live demo, Seed's own marketing pages, posts and pictures) is replaced by
Pursekin's as Pursekin's own lands; [docs/start-a-product.md](docs/start-a-product.md) lists it.

## Taking Seed's changes

Pursekin takes Seed's later changes with the sync in Seed's
[docs/products.md](docs/products.md), "Take Seed's changes". `.seed/commit` holds the Seed commit
Pursekin last took, and `.seed/skip` the Seed paths Pursekin deleted or owns completely. Sync when a
Seed change made for Pursekin merges, and before starting work that relies on a recent Seed change.

## Licences

Pursekin is AGPL-3.0 (`LICENSE`). The code that came from Seed keeps its MIT notice in
`LICENSES/MIT-seed.txt`, which the MIT licence requires; never delete it.

## What Pursekin is building

[docs/pursekin/product.md](docs/pursekin/product.md) holds who Pursekin is for, what the first
version does, the price, and the owner's decisions in the owner's words. Read it before building a
feature; a feature it does not list needs the owner first.

## Production

Pursekin runs at pursekin.com (website), app.pursekin.com (app) and admin.pursekin.com (admin
panel), on the homelab's `portable` server (the owner's workstation) next to Seed, behind its rostok
Traefik and the Pangolin tunnel. Its env file is `infra/envs/.env.prod.age`. Since 2026-11-30
Woodpecker no longer deploys (`.woodpecker/deploy.yml` is paused): CI gets no SSH key to the
workstation. So the agent that merges deploys `main` by hand from a clean checkout of it: `deno task
deploy`, then `deno task deploy infra/envs/.env.demo`. A merge is not done until both deploys
finished without error and the push pipeline is green; a red deploy is fixed before the next merge.
Release tags and images start with the rest of [#88](https://github.com/spy4x/pursekin/issues/88).

The public demo runs at demo.pursekin.com on the same server as a project of its own,
`pursekin-demo`, with its own database and its own env file, `infra/envs/.env.demo.age`, which
shares no secret with production; it is deployed right after production
([docs/demo.md](docs/demo.md), "Pursekin's demo").

Backups run nightly from the homelab's backup runner
(`servers/portable/configs/backup/pursekin.backup.ts` in spy4x/homelab). Uptime checks with alerts
run on the cloud server's Gatus; metrics, logs and Grafana run in this project's `monitoring`
profile, with Grafana on `127.0.0.1:13001` on the server.

Sign-up is closed (`SIGN_UP=invite`) until live Stripe keys are in the env file, because without
billing every household would get everything for free.

## Money and finance data

- An amount is an integer in its currency's smallest unit, never a float. That unit differs per
  currency: a yen has none, a dinar has three. A currency's decimals come from ts-libs
  (`@spy4x/platform/universal/money`), never from a table or a constant in Pursekin. Today that is
  `currencyDecimals`, which reads the ISO 4217 table that ships in platform 1.125.0 and asks
  `Intl` only for a code the table lacks; a crypto currency passes its own `decimals`, at most 8.
- A transaction keeps its original amount and currency next to the converted one, so a later rate
  change never rewrites history.
- Once Pursekin runs in production, its database holds real people's financial data. Nothing in it
  is disposable: there is no demo carve-out here. Only the `pursekin-demo` project's database is
  wiped.
