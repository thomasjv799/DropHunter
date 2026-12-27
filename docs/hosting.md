# Hosting

[Back to the README](../README.md) · [Dashboard setup](dashboard.md) · [Tracker operations](operations.md)

One command deploys the dashboard to any of three places, from one settings file:

```sh
infra/deploy <aws|cloudflare|selfhosted> <plan|up|down|status>
```

`plan` creates nothing. `up` builds the image from a commit (HEAD by default), tags it with the commit SHA, and deploys it. `down` asks for confirmation and never touches the database. Each target keeps its own state, so two can run side by side.

This hosts the dashboard and, optionally, the Discord bot. Scheduled price checks stay in GitHub Actions.

[Vercel](#vercel) can host the dashboard too. It builds from GitHub by itself, so it does not use this command or its settings file.

## Choosing a target

| | selfhosted | cloudflare | aws |
|---|---|---|---|
| You need | A machine with Docker, plus ports 80/443 or a tunnel | Workers Paid plan and a domain on Cloudflare | AWS account and an ACM certificate |
| Local tools | Docker with Compose 2.30+ | Docker, Node 22 | Docker, AWS CLI v2, Terraform or OpenTofu 1.10+ |
| Rough monthly cost (USD) | Your electricity | 5–15 | About 40, or 55 with the bot |
| Discord bot | Yes | No, containers sleep when idle | Yes |
| Idle behaviour | Always on | Sleeps after 10 minutes; the next visit waits for a start | Always on |

Costs are **estimates** from typical list prices for light traffic, excluding tax. They were not checked against live price pages; check the provider's calculator first. The AWS figure is mostly the load balancer (~18), three public IPv4 addresses (~11), and one 0.25 vCPU/0.5 GB task (~9).

## Settings

```sh
cp infra/drophunter.env.example infra/drophunter.env
chmod 600 infra/drophunter.env
```

The file is ignored by Git and Docker. It is read as plain text, never executed, so `$`, `&`, `=` and spaces need no escaping; comments must be on their own line. Every action checks it first and lists what is missing or wrong by name, never by value. [Dashboard setup](dashboard.md#server-configuration) explains the application settings.

Set `ENABLE_BOT=true` on **one** host only. Two bots with the same token answer every message twice.

Images contain committed files only. Uncommitted changes produce a warning and are left out.

## First deployment

Apply the [database migration](dashboard.md#apply-the-additive-migration) first, and the [MCP ones](mcp.md#turn-it-on) if AI assistants should connect. For every target, also add `https://<DOMAIN>/` to the Supabase redirect URLs.

### Self-hosted

**Only for your own devices, through Tailscale.** A guided setup fills in the settings and takes you through every step, with Supabase as the database. On a server with Docker, Git, Python 3 and a connected Tailscale:

```sh
git clone https://github.com/thomasjv799/DropHunter.git
cd DropHunter
infra/selfhosted/setup.sh
```

It asks for each missing setting and tests it, starts the dashboard, gives it an HTTPS address in your Tailscale network, and walks you through Google sign-in and your own approval. Nothing is opened to the internet, so Claude on the web or phone [cannot connect to it](mcp.md#by-signing-in). An HTTPS address that another service uses is left alone. Stop whenever you like: the next run keeps what is saved. To update later, run `git pull`, then `infra/deploy selfhosted up`.

**On a public domain:**

1. Point `DOMAIN` at the machine and forward ports 80 and 443 to it. Caddy obtains and renews the certificate.
2. Run `infra/deploy selfhosted plan`, then `up`.

**Through another tunnel:** set `SELFHOSTED_MODE=tunnel`. Caddy is left out and the dashboard listens only on `127.0.0.1:LOCAL_PORT`. Point the tunnel at it; sign-in needs HTTPS.

**PostgreSQL on the same machine:** inside a container, `localhost` is the container. Use the `drophunter` schema and this host name:

```text
DATABASE_URL=postgresql://USER:PASSWORD@host.docker.internal:5432/DATABASE
DB_SCHEMA=drophunter
```

PostgreSQL must also accept the connection. After the first `up`, find the container subnet:

```sh
docker network inspect drophunter_default -f '{{(index .IPAM.Config 0).Subnet}}'
```

Add the Docker bridge address (usually `172.17.0.1`) to `listen_addresses`, allow that subnet for your user in `pg_hba.conf` with `scram-sha-256`, and open port 5432 to that subnet in the firewall. Do not expose 5432 to the internet.

Containers run without root (except Caddy, which keeps only the right to bind low ports), with read-only file systems. They restart after a crash or reboot. Settings are visible to anyone who can run `docker inspect` on the machine.

### AWS

1. In ACM, request a certificate for `DOMAIN` **in `AWS_REGION`** (default `ap-south-1`) and wait until it is issued. Put its ARN in `ACM_CERTIFICATE_ARN`.
2. Sign in with the AWS CLI. The command uses your current profile; no AWS keys go in the settings file.
3. Optional but recommended: copy `infra/aws/backend.hcl.example` to `backend.hcl` to keep Terraform state in a private, versioned S3 bucket that you create. Without it, state is a local file in `infra/aws/`, and losing that file means deleting resources by hand.
4. Run `infra/deploy aws plan`, then `up`. It shows the plan again and asks for confirmation.
5. Point `DOMAIN` at the load balancer name it prints (CNAME, or a Route 53 alias).

`up` first creates the image repositories and an empty secret, then pushes the image and writes the settings with the AWS CLI, and only then creates the services. Terraform and its state see setting names, not values. Only the load balancer accepts traffic from the internet. The database must be reachable from AWS; for Supabase, use the session pooler.

The bot stops completely before its replacement starts, so expect it to be offline for a minute or two during `up`. If a deployment fails at that point, the bot stays stopped until `up` succeeds.

### Cloudflare

1. `DOMAIN` must be in a zone on your Cloudflare account. Keep `ENABLE_BOT=false`.
2. Sign in with `npx wrangler login` in `infra/cloudflare`, or export `CLOUDFLARE_API_TOKEN`.
3. Run `infra/deploy cloudflare plan` (a Wrangler dry run), then `up`.

`up` **takes over the DNS record** for `DOMAIN`. In a terminal Wrangler asks before replacing an existing one; without a terminal it replaces it silently.

Wrangler prints a deprecation warning about container scheduling. The replacement needs an image reference at start-up that the current `@cloudflare/containers` release (0.3.7) cannot pass, so this stays on the older mode, which still deploys. Moving later means deleting and recreating the container application; it holds no data.

### Vercel

Hosts the dashboard and `/mcp`, not the bot: a function stops between requests. `vercel.json` holds the build, and `web/vercel.py` is the entry point. Functions run in Singapore (`sin1`), next to the Supabase database; change `regions` if yours is elsewhere.

1. Apply the migrations, as for every target.
2. In Vercel, import the GitHub repository. Leave the build settings alone.
3. Add these under **Settings → Environment Variables**, for **Production only**: `DATABASE_URL`, `DB_SCHEMA=public`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `WEB_SECRET_KEY`, `OWNER_ID` and `ITAD_API_KEY`. Mark `DATABASE_URL`, `WEB_SECRET_KEY` and `ITAD_API_KEY` as sensitive. Leave `SSO_MODE` out.
4. For `DATABASE_URL`, use Supabase's **Transaction pooler** address (port 6543) with `?sslmode=require`. Each function instance opens its own connections, and the session pooler runs out of them sooner.
5. Add the production address, such as `https://<project>.vercel.app/`, to the Supabase redirect URLs.
6. Redeploy: Vercel applies changed settings only to new deployments.

Every push to `main` then deploys. Pull requests get a preview without settings, so it can show the sample data but cannot sign anyone in or reach the database. Keep it that way. To roll back, choose an older deployment in Vercel and promote it.

The request limit counts per function instance, so it is looser than on one server.

## Switching targets

Bring the new host up and test it before removing the old one. The database does not move.

1. Copy the settings to a second file, such as `infra/new.env`, and `chmod 600` it. Give it a temporary `DOMAIN` such as `new.example.com`, and set `ENABLE_BOT=false`. For AWS, use a certificate that covers both names.
2. Add the temporary address to the Supabase redirect URLs.
3. Run `infra/deploy <new> plan --env-file infra/new.env`, then `up`. Open the temporary address, sign in, and check your watchlist.
4. Move the real name:
   - **To aws:** change the DNS record to the load balancer.
   - **To selfhosted:** change the DNS record, set the real `DOMAIN` in the new file, and run `up` again.
   - **To cloudflare:** set the real `DOMAIN` and run `up` again; it replaces the DNS record.
5. If the bot moves too: set `ENABLE_BOT=false` for the old host and run `up` there, and only then set `ENABLE_BOT=true` for the new host and run `up`.
6. Check sign-in on the real name. Keep the old host until DNS caches have expired, then run `infra/deploy <old> down` with the old settings file.
7. Remove the temporary address from Supabase. If the real address changed, update it there too.

## Changing secrets

Edit the settings file and run `up` again; it replaces the running containers. Then revoke the old credential at its provider, since AWS keeps the previous secret version. Replacing `WEB_SECRET_KEY` interrupts game searches and dummy SSO sessions in progress. [Connected AI apps](mcp.md#security) keep working, but must be added again before they can sign in anew.

## Rolling back

```sh
infra/deploy <target> up --ref <older-commit>
```

This deploys the application from that commit with today's settings and infrastructure files. AWS keeps the ten newest images; an older one is rebuilt. On Cloudflare, do not use `wrangler rollback`: it restores the Worker but not the container image. No rollback changes the database.

## Removing a target

`infra/deploy <target> down` leaves these behind:

- **selfhosted:** Caddy's certificates (Docker volumes) and the images.
- **aws:** the settings secret, recoverable for 7 days, and your state bucket and certificate.
- **cloudflare:** images in Cloudflare's registry.

## What has been checked

CI lints the command, tests it against stand-ins for the cloud tools, validates the Compose, Terraform, and Wrangler configuration, and type-checks the Worker, all without credentials. The self-hosted stack and the Cloudflare Worker with its container were also run locally with fake settings, and the guided setup was rehearsed with real Docker and Tailscale on a private test network, with stand-ins for Supabase, Google and IsThereAnyDeal. **Nothing has been deployed to a real AWS or Cloudflare account**, so treat the first `up` there as a trial and watch it.
