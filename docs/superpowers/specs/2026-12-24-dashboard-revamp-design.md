# Dashboard revamp, SSO seam, and switchable hosting

## Problem Statement

The dashboard works but feels like a prototype: one dark theme, browser `prompt()`/`confirm()` boxes, a chart detached from the list it describes, and a layout that is squeezed rather than designed on a phone. Sign-in is hard-wired to Google. Hosting is "build this image and find somewhere to put it". Watches can only be managed by messaging the bot, and nothing in the UI reveals that scheduled price checks have stopped.

## Solution

A rebuilt interface with light and dark themes and direct, interruptible interactions; a second sign-in route with a working dummy SSO provider behind an interface a real identity provider can replace; one command that deploys the same container to AWS, Cloudflare, or a home server; and a small set of features that close known gaps.

## User Stories

1. As a member, I want the first line of the overview to tell me what is worth buying, so that I don't have to interpret statistics.
2. As a member, I want the price history next to the game I selected, so that the list and the chart read as one thing.
3. As a member, I want to see how far each price is from my target at a glance, so that I can scan the list.
4. As a member, I want light, dark, and system themes, so that the page suits where I am.
5. As a phone user, I want a game's detail in a sheet I can drag away, so that it behaves like the rest of my phone.
6. As a member, I want to edit a target in place with validation, so that I never see a browser prompt.
7. As a member, I want removal to be confirmed because it deletes history, so that I don't lose data by a slip.
8. As a keyboard user, I want a command palette for pages, games, and actions, so that I can work without a mouse.
9. As a screen-reader user, I want labelled controls, announced results, and a table equivalent of the chart, so that nothing is visual-only.
10. As a motion-sensitive user, I want movement replaced by fades, so that the page is comfortable.
11. As a member, I want to inspect any point on the chart, so that I can see the exact price, store, and time.
12. As a member, I want the recorded low and average for the chosen range, so that I can judge a price.
13. As a company user, I want "Continue with SSO", so that I can sign in with a work identity.
14. As the owner, I want dummy SSO to be off by default and unable to reach stored data, so that a test feature is never a way in.
15. As a developer, I want the SSO start/callback contract to match a real redirect flow, so that a real provider replaces only the server side.
16. As a member, I want to change a watch target or stop tracking a watch on the web, so that I don't need the bot.
17. As a member, I want watch alerts in the activity feed, so that it is complete.
18. As a member, I want to see when checks last ran and whether they failed, so that I know if prices are trustworthy.
19. As a member, I want to export my watchlist as CSV, so that my data is portable.
20. As the owner, I want to pick AWS, Cloudflare, or self-hosted with one argument, so that moving is not a rewrite.
21. As the owner, I want each target's state to be separate, so that I can bring up the new host before removing the old one.
22. As the owner, I want secrets kept out of images, the repository, and infrastructure state.
23. As the owner, I want a preview before anything is created, so that there are no surprise bills.

## Implementation Decisions

**Interface.** Vite stays. The vanilla script becomes React + TypeScript with Tailwind and shadcn-style components. Overlays use the native dialog element rather than Radix, because Radix scroll locking injects style tags that the strict Content-Security-Policy blocks; the policy is not loosened. System fonts. Pink remains the brand accent, green means "at target" and nothing else. Overview is master–detail on desktop; on phones the detail is a draggable sheet and navigation moves to a bottom bar. Keyboard-opened surfaces do not animate.

**Sign-in contract.**
- `GET /api/config` → `{google: {url, key} | null, sso: {mode: "dummy"} | null}`; 503 when neither is available.
- `POST /api/sso/start {email, state}` → `{redirect_url}`. The dummy redirects straight back with a signed code valid for 60 seconds.
- `POST /api/sso/callback {code, state}` → `{access_token, expires_in}` (one hour).
- `GET /api/me` gains `sandbox`.

**Dummy SSO is contained.** It exists only when `SSO_MODE=dummy` and a signing secret of at least 32 characters is set. Its tokens are accepted by `/api/me` only; every other endpoint returns 403 before the database is consulted. The browser then runs the existing in-memory sample workspace. It proves the flow, not an identity.

**API additions.** `PATCH`/`DELETE /api/watches/:id` (a watch target is required and above zero); `GET /api/status` → `{games, watches}`, each `{status, finished_at} | null`, with no cross-user counts or error text; `GET /api/export` as CSV with spreadsheet formulas neutralised; activity items gain `kind: "game" | "watch"`.

**No schema change.** The deployed sweep and database are untouched, so merging needs no migration.

**Hosting.** One command, `infra/deploy <aws|cloudflare|selfhosted> <plan|up|down|status>`, and one environment-file contract. AWS: Terraform for ECS Fargate behind an HTTPS load balancer, secrets in Secrets Manager. Cloudflare: Workers + Containers through Wrangler, secrets as Worker secrets. Self-hosted: Compose with Caddy for HTTPS. The bot can run on AWS and self-hosted; Cloudflare Containers sleep when idle, so it is web-only.

## Approaches considered

- *Restyle the vanilla app*: smallest change, but dialogs, palette, sheet, and themes would be hand-managed DOM. Rejected.
- *One Terraform root with a `target` variable*: neat, but switching would destroy the old host in the same apply that creates the new one, and needs every provider's credentials. Rejected for separate targets behind one command.
- *Dummy SSO mapped to an approved account*: more "real", but an authentication bypass if ever left on. Rejected.

## Testing Decisions

Test at the existing seams only: the HTTP API with a stub repository, the repository against disposable PostgreSQL in both schemas, and the built app in a browser. Tests assert what a caller sees. Required: dummy tokens never touch the repository; cross-user watch edits fail; expired, forged, and state-mismatched SSO codes fail. Infrastructure is validated statically in CI (Terraform validate, Wrangler dry run, Compose config); no cloud resources are created.

## Out of Scope

A real SAML/OIDC provider; actually deploying to any cloud; PS5 tracking (#13); percentage bounds (#8); adding watches from the web (the source blocks datacenter addresses); anything needing a migration.

## Further Notes

GitHub disabled the scheduled price workflows for repository inactivity in early December 2026. Re-enabling them resumes real alerts and is left to the owner; the new check-status display makes such a gap visible.
