# ReferralPass

Two Next.js 16 + TypeScript apps — Northstar (referring, :4001) and Meridian
(receiving, :4002) — plus a shared `packages/protocol` library, a pnpm workspace,
and a small console launcher (:4000). pnpm 11+, Node 20+.

```
pnpm install
pnpm dev          # or: node scripts/start-all.js — all three services
pnpm test         # e2e protocol test against the running apps (node test.js)
pnpm -r typecheck # TypeScript check, all packages
pnpm -r lint      # ESLint, both apps
pnpm -r build     # production builds
```

Copy `.env.example` to `.env` (workspace root; each app symlinks it) and fill in
values. `.env` already contains permanent Ed25519 signing keys and demo staff
logins — gitignored, never commit.

## Demo logins

| Site | User | Password | Role |
|---|---|---|---|
| Northstar :4001 | `charge.nurse` | `northstar-demo-1` | referrer |
| Northstar :4001 | `admin` | `admin-demo-1` | admin |
| Meridian :4002 | `dr.smith` | `meridian-demo-1` | clinician |
| Meridian :4002 | `admin` | `admin-demo-1` | admin |

## Architecture

- `packages/protocol` — Ed25519 signing/verification of `/a2a` messages, hash-chained
  audit log, JSON state store, scrypt password hashing and HMAC session cookies.
- `northstar/`, `meridian/` — Next.js App Router apps. API route handlers replace the
  old `server.js`; domain rules live in `src/lib/core.ts`; the agent singleton
  (`src/lib/agent.ts`) persists to `data/state.json`.
- The retry worker is a `setInterval` started as a side effect of `src/lib/core.ts`,
  so it runs inside the route-handler process and shares agent state. For an
  always-on deployment, move it to a real background worker.
- Sessions are `HttpOnly` cookies (`rp_<site>_session`); `/api/*` requires sign-in.
  `/a2a` and `/.well-known/agent.json` are unauthenticated — trust comes from the
  signature, not a login.
- `console/` — launcher/status page only; the old path-prefix proxy was removed
  (Next.js apps can't be mounted under a subpath).

## Network app and Postgres

The `network/` app (:4003) onboards many hospitals. Its organisation registry,
structure drafts/versions, bed status and invitations live in Postgres when
`DATABASE_URL` is set (`network/.env`), and fall back to JSON files under
`network/data/` otherwise. Per-hospital transfer state (the signed `/a2a`
ledger, audit chain and replay nonces) is mirrored into the `agent_states`,
`transfers`, `audit`, `transfer_events`, `transfer_participants`, `nonces`
and `message_inbox` tables when `DATABASE_URL` is set; `state.json` under
`data/orgs/<orgId>/` remains the fallback and the one-time migration source.

Local Postgres via Docker:

```
docker compose up -d db     # postgres:17 on localhost:5436 (5432/5433/5434/5435
                            # are taken by other local databases on this machine)
```

`db/schema.sql` is applied automatically on first boot. Connection string:
`postgres://referralpass:referralpass@localhost:5436/referralpass`.

## Google Calendar (network app)

Each hospital can connect one Google account for clinician schedules and
coordination events — Calendar never changes or proves bed capacity.

Env (`network/.env`):

- `NETWORK_PUBLIC_URL` — the public base URL; the OAuth redirect URI is
  `<NETWORK_PUBLIC_URL>/api/calendar/callback` and must match the Google
  Console entry exactly (`http://localhost:4003` for local dev).
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` — OAuth web client with the
  Calendar API enabled and the test account listed under OAuth consent
  screen → Test users.
- `TOKEN_KEY` — 32 random bytes, base64 (`openssl rand -base64 32`); seals
  refresh tokens at rest (AES-256-GCM). Server-side only, never commit.

Testing status: `pnpm test:calendar` runs the whole OAuth flow against a
mock Google server (`test-calendar.js` spawns a `next start` instance on
:4014 with `GOOGLE_TOKEN_URL`/`GOOGLE_CALENDAR_API` pointed at the stub).
A live check with a real Google test account is still required: connect at
`/h/<orgId>/calendar`, pick calendars, run FreeBusy and create a
coordination event.

Known limitation: an External OAuth app in "Testing" status gets refresh
tokens that expire after 7 days — hospitals may need to reconnect weekly
during testing. Publishing the app (or using an Internal/Workspace app)
removes this. No billing account is required for the Calendar API Standard
tier.

## The agentic web layer

Each hospital is an open agentic website: a public agent network that runs in the
visitor's browser on the visitor's own LLM key (BYOK), answering from the site's
real data and calling the site's own `/api` routes with the visitor's session.

- Northstar: http://127.0.0.1:4001/ — network `northstar_network`
  (`northstar_assistant` + `transfer_officer`), partner call to Meridian.
- Meridian: http://localhost:4002/ — network `meridian_network`
  (`meridian_assistant` + `clinician_review`).

Keep the two different host names: on one host the runtime's BYOK key cookie
reaches the other site. Agentic files live in each app's `public/` and are served
with `Access-Control-Allow-Origin: *` and `no-store` via `next.config.ts` headers;
`runtime/sandbox-worker.js` gets the spec's CSP.

In each page, expand **⚙ AI model settings** and add your own provider key (or use
Connect with Otari / OpenRouter). The chat sends your messages and the page data it
reads to that provider — synthetic SIM- patients only, never real data.

What the assistants can do:
- Northstar: read transfer state, ask Meridian's network what it needs (after a
  consent card), and — each behind a confirmation dialog — send a transfer request
  and record a departure. Filling details and reporting ETAs run without a dialog.
- Meridian: read transfers, capacity and its public service directory, record
  capacity, and prepare clinician decisions (accept/reject/ask/revoke/arrive/
  handover) for a named clinician to confirm. It cannot decide by itself.

Both assistants require the visitor to be signed in; actions run with the session
cookie, which is never written into a published file.

### Linked sites

Northstar's assistant can call Meridian's network at
`http://localhost:4002/meridian_network`. The visitor sees a consent card first; the
partner network then runs in the same browser on the visitor's key. Meridian's
bridge shares only `get_receiver_info` (services, bed types, required request
fields) with Northstar's origin — no transfer records, capacity or decisions cross
over.

These localhost URLs work only on this machine; before hosting, replace them with
https URLs in `tools`, `link_labels`, `allowed_peers` (agent-manifest.json) and
`callerOrigins` (bridge/bridge-actions.js), then rebuild the network with the
agentic-web skill's `build_network.mjs`.

### Agentic files (per hospital, under `public/`)

`runtime/` (the challenge's browser runtime, copied unchanged), `site.js` (mount +
confirmation dialogs), `site-actions.js` (page actions calling `/api/*`),
`<network>.hocon` → `<network>.network.json` (built), `agent-manifest.json`,
`links.json`, `agent-mcp.json`, `.well-known/nsdeploy*.json`, `bridge/`,
`assistant.css`, `tests/`.

Check a partner the way other sites will:
`node <skill>/scripts/check_partner.mjs http://localhost:4002/meridian_network --origin http://127.0.0.1:4001`.

## How it connects

    Browser -> each hospital's Next.js app directly (:4001 / :4002)
    Northstar agent  <-- signed /a2a messages -->  Meridian agent
    Browser assistants --(visitor's LLM key)--> each hospital's website_* tools

The `/a2a` handlers are the code in `src/lib/core.ts` (`handleA2A` on Meridian).
They talk directly, never through the browser assistants.

## Settings (.env, gitignored)

- `NORTHSTAR_PRIVATE_KEY` / `MERIDIAN_PRIVATE_KEY`: base64 Ed25519 signing keys
  (without them a `key.pem` is generated once under `data/`)
- `NORTHSTAR_AUTH_USERS` / `MERIDIAN_AUTH_USERS`: JSON `[{username, role,
  passwordHash}]` where passwordHash is `salt:hash` (scrypt). Roles: referrer,
  clinician, admin. Note: `:` not `$` — Next.js expands `$VAR` when loading `.env`.
- `NORTHSTAR_SESSION_SECRET` / `MERIDIAN_SESSION_SECRET`
- `NORTHSTAR_PUBLIC_URL` / `MERIDIAN_PUBLIC_URL`, `PEER_URL` (override),
  `DATA_DIR`, `POLL_MS`, `ACCEPT_MS`

PUBLIC_URL and the other side's PEER_URL must match exactly (no trailing slash).

## Not included yet

A real database (JSON state files per hospital), an always-on retry worker
(setInterval for now), HTTPS deployment. Synthetic SIM- data only.
