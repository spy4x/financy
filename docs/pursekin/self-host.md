# Self-host Pursekin

> Also on the website: [pursekin.com/docs/self-host](https://pursekin.com/docs/self-host).

Run Pursekin for your household on a server you rent or own, from a fresh server to everyone signed
in. Self-hosting is free under the AGPL-3.0 licence; you pay only for the server.

A fresh install took 15 minutes on a Hetzner cx23 server (2 shared CPUs, 4 GB), from ordering the
server to a signed-in household. The first deploy, which builds the images on the server, took 3 of
them.

**You need:**

- An Ubuntu server you can reach over SSH as root, and a domain whose DNS you control.
- Your own computer with [Deno](https://deno.com), rsync and git. The deploy runs from there and
  builds the images on the server.

The examples use `deploy@192.0.2.10` for the server and `money.example.com` for Pursekin's address.

Seed, the starter Pursekin is built on, explains every step in more depth in
[Deploy to a server](../deploy.md). This guide is the short path for a household.

## 1. Prepare the server

Follow [Deploy to a server](../deploy.md#the-server), "The server" and "The firewall": a `deploy`
user with uid 1000, SSH keys only, Docker with Compose, rsync, unzip and Deno, and only ports 22,
80 and 443 open. Two things that page does not say:

- Keep the root session open until the firewall is on. The second step of "The server" turns root
  logins off, the `deploy` user has no `sudo`, and installing Docker and turning on the firewall
  need root.
- Install Deno with `curl -fsSL https://deno.land/install.sh | sh -s -- -y`. Without `-y`, an
  installer that cannot ask leaves Deno off the `PATH`, and `deno task` in step 5 is not found.

## 2. Point a host name at it

Create an `A` record, and an `AAAA` record for IPv6, for `money.example.com` pointing at the
server. You need no other host: the household's app, its API and its files all answer there. Check
it before you go on:

```sh
dig +short money.example.com
```

## 3. Get Pursekin

On your computer, clone the repository and check out the newest release:

```sh
git clone https://github.com/spy4x/pursekin.git && cd pursekin
git tag --sort=-v:refname
git switch --detach v0.1.0
```

Use the first tag the second command prints in place of `v0.1.0`.

## 4. Write the env file

1. Copy the example. The copy stays on your computer; git ignores it:

   ```sh
   cp infra/envs/.env.example infra/envs/.env.prod
   ```

2. Set these values:

   | Variable                | Value                                          |
   | ----------------------- | ---------------------------------------------- |
   | `ENV`                   | `prod`                                         |
   | `PROJECT`               | `pursekin`                                      |
   | `DOMAIN`                | `money.example.com`                            |
   | `ADMIN_DOMAIN`          | Empty, unless you want the admin panel.        |
   | `TRAEFIK_ACME_EMAIL`    | Your address, for certificate notices.         |
   | `SSH_TO_SERVER`         | `deploy@192.0.2.10`                            |
   | `PATH_ON_SERVER`        | `pursekin`, a folder in the deploy user's home. |
   | `PROXY_HTTPS_HOST_PORT` | `443`                                          |
   | `PROXY_HTTP_HOST_PORT`  | `80`                                           |
   | `COMPOSE_PROFILES`      | `files`                                        |
   | `TIMEZONE`              | Your IANA time zone, such as `Europe/Berlin`.  |
   | `SPA_CPU_LIMIT`         | `1`. The example's `4` fails on 2 CPUs.        |
   | `SMTP_*`                | All five: your mail provider's SMTP account.   |

3. Give every secret a value of its own, as the secrets table in
   [The env file](../deploy.md#the-env-file) says. The deploy refuses a secret left as in the
   example, and names it.
4. Mail is required: Pursekin emails a code to everyone who signs up, signs in by emailed code or
   resets a password. Without the five `SMTP_*` values that code never arrives, so nobody can make
   an account. The mail server must speak TLS: implicit TLS on port 465, or STARTTLS on any other
   port, with a certificate valid for `SMTP_HOST`.
5. Keep a copy of `infra/envs/.env.prod` in your password manager. It holds the only copy of the
   secrets and the key of the file store, and no backup saves it.

What a household leaves out:

- **Billing.** Leave `BILLING_PROVIDER` empty. Billing is then off and every household on your
  server has every feature, with no limits.
- **The website.** Leave `mpa` out of `COMPOSE_PROFILES` and `MPA_DOMAIN` empty. The website is
  pursekin.com's marketing site; your household does not need it.
- **The admin panel** is optional. To have it, add `admin` to `COMPOSE_PROFILES`, set
  `ADMIN_DOMAIN` to a second host with its own DNS record, and after the deploy make yourself its
  administrator as [Give operators access](../operator-access.md#the-first-operator) says.
- **Monitoring** is optional too: add `monitoring` to `COMPOSE_PROFILES` for Grafana, metrics and
  logs on the server.

Exchange rates work with no setting: [Exchange rates](exchange-rates.md) says where they come from
and what a key adds.

## 5. Deploy

1. Create Pursekin's folder on the server:

   ```sh
   ssh deploy@192.0.2.10 mkdir -p pursekin
   ```

2. Deploy from your computer, in the repository:

   ```sh
   deno task deploy
   ```

3. Start the proxy that answers HTTPS, once per server:

   ```sh
   ssh deploy@192.0.2.10
   cd pursekin && deno task proxy:start
   ```

4. Check that Pursekin answers. It must print `"status":"ok"` and `200`:

   ```sh
   curl -sS -w '\n%{http_code}\n' https://money.example.com/api/health
   ```

For up to a minute after a deploy it can answer `404 page not found`, until the new API passes its
health check; try again. When it still does not, [Check it](../deploy.md#check-it) and
[HTTPS certificates](../certificates.md) say what to look at.

## 6. Sign up, and bring in your household

Anyone who reaches `money.example.com` can make an account until you close sign-up. So do this
right after the deploy:

1. Open `https://money.example.com`, sign up, and create a group for your household.
2. In the group's **Members** tab, choose **Invite** for each member, create the invitation and
   send them its link. They open it, sign up, enter the code from their mail and accept the
   invitation.
3. Once everyone has an account, close sign-up. Set this in `infra/envs/.env.prod`, where the
   example has an empty `SIGN_UP=`, and deploy again:

   ```sh
   SIGN_UP=invite
   ```

   ```sh
   deno task deploy
   ```

People with an account keep signing in as before.

For now, `SIGN_UP=invite` closes sign-up to everyone, an invitation included, because the sign-up
screens cannot carry one yet ([seed#913](https://github.com/spy4x/seed/issues/913)). To add a
member later, empty `SIGN_UP=`, deploy, let them sign up from your invitation, then set it back
to `invite` and deploy again.

## 7. Turn on backups

Your household's records live only on this server until you do: [Backups](backups.md).

## Next

- [Backups](backups.md)
- [Upgrade Pursekin](upgrade.md)
