# Cloud-managed option: SaaS plan

Status: proposal, 23 Dec 2026. Nothing here is built.
First-time kiosk setup is in [KIOSK-SETUP-PLAN.md](KIOSK-SETUP-PLAN.md).

## Goal

Churches can manage kiosks from the cloud. Local-only use stays fully supported.

- Local mode needs no account and loses no features.
- A cloud, internet or billing problem never stops a running timer.
- The kiosk owns timer state. The cloud only asks it to change.
- Unlinking returns the kiosk to plain local mode.

Cloudflare runs everything except billing (Stripe) and Planning Center.

## Architecture

```
Browser / mobile app
        │ HTTPS + WebSocket
        ▼
  Worker (API, Better Auth) ── static assets (dashboard)
        │
        ├── D1          accounts, orgs, kiosks, entitlements, audit
        ├── KioskHub    Durable Object, one per kiosk
        ├── PcoBroker   Durable Object, one per organization ──► Planning Center
        ├── R2          config backups, downloads
        └── Queues      email, Stripe events
        ▲
        │ outbound WebSocket (no open ports)
   Kiosk (existing server + new connector) ──► TV
        ▲
        └── LAN phones, exactly as today
```

| Need | Choice |
| --- | --- |
| API and dashboard | One Worker with static assets |
| Sign-in | Better Auth in the Worker, stored in D1. No Cloudflare Access or Zero Trust |
| Live link | Durable Objects with WebSocket hibernation |
| Data | One D1 database, every row scoped by `org_id` |
| Email | Cloudflare Email Service. Sending is in beta and needs Workers Paid |
| Bot protection | Turnstile on sign-up, sign-in and reset |
| Abuse limits | Workers rate limiting |
| Secrets | Workers secrets. Planning Center tokens also encrypted before storage |
| Logs and metrics | Workers Logs, Analytics Engine |

## Accounts and roles

- An organization is one church. A user can belong to several.
- Roles: owner (billing), admin, operator, viewer. The last three match the
  kiosk's existing roles in `server/auth.js`.
- Better Auth: email and password with verification, organization plugin,
  two-factor (required for owner and admin), passkeys, bearer tokens for the
  mobile app.
- Removing a member revokes sessions and closes their live connections.
- Kiosk local accounts stay separate. Cloud accounts are never copied to a kiosk.

## Kiosk link

### Pairing

1. A local admin chooses **Connect to cloud** in the kiosk panel.
2. The kiosk makes its own key pair and shows a short, single-use code.
3. A cloud admin enters the code in the dashboard.
4. The kiosk shows the organization name. The local admin confirms.

The kiosk signs a server challenge on each connection. Either side can revoke
the link. Losing the cloud record never locks anyone out locally.

### Messages

| Direction | Message |
| --- | --- |
| Kiosk to cloud | `hello` (version, capabilities), `snapshot`, `ack`, `event` |
| Cloud to kiosk | `command`, `plan.push`, `config.request`, `unlink` |

- A snapshot carries items, start times, deadline, revision and the kiosk's
  clock. Viewers count down locally. No per-second traffic.
- In scheduled mode the current item changes without a new revision, so viewers
  must work it out from the start times (or the kiosk sends on each boundary).
- A command carries an ID, the actor and role, the expected revision, and an
  expiry of a few seconds. The kiosk rejects stale or repeated ones.
- Commands for an offline kiosk fail at once. Never queue playback commands.
- The kiosk applies the same checks as `/api/timer`, including Emergency Hold.
- Reconnect with backoff and jitter. Use protocol pings so idle links hibernate.

### Changes in this repo

- `server/cloud.js`: connector, off by default.
- Move the command handling in `server/timer.js` into a function that both the
  HTTP route and the connector call.
- Panel page for connect, status and unlink.
- Move `ws` from dev dependencies to dependencies (Node 18 is still supported).

## Planning Center

- One public OAuth app is registered. Planning Center requires OAuth, not
  personal tokens, for software used by many churches. The cloud will need its
  `https` callback added.
- Request the `services` scope, with PKCE.
- For the cloud connection, `PcoBroker` holds the tokens and is the only thing that refreshes them.
  Access tokens last 2 hours. Refresh tokens lapse after 90 days, so refresh
  idle connections on a schedule.
- Kiosks sign in for themselves (see the setup plan) and never receive cloud
  tokens. On the cloud connection, they ask the cloud for plan data through
  a read-only list of allowed calls.
- Push upcoming plans to each kiosk so a cloud outage does not block loading.
- A locally entered key keeps working and is never uploaded.
- The connection acts as the person who authorized it. Warn when it breaks.
- Planning Center asks for a `User-Agent` with a contact URL or email. The
  kiosk currently sends only `planningcenter-timer-kiosk` (`server/pco.js`).
  Fix this regardless of the cloud work.

## Data model (D1)

| Table | Holds |
| --- | --- |
| Better Auth tables | users, sessions, organizations, members, invites |
| `kiosks` | org, name, public key, version, last seen, revoked |
| `pairing_codes` | hashed code, expiry, used |
| `pco_connections` | org, encrypted tokens, status |
| `subscriptions` | org, Stripe IDs, plan, kiosk limit, status |
| `audit_log` | org, actor, kiosk, action, time |
| `backups` | kiosk, R2 key, time |

Backups must strip password hashes, API keys and certificates before upload.

## Billing

- Stripe Checkout and Customer Portal. Webhooks go to the Worker, are verified,
  queued and processed once.
- Charge per organization by number of cloud-linked kiosks.
- A lapsed plan turns off cloud features after a grace period, never during a
  running service. Local use is unaffected.
- The mobile app signs in only; sell subscriptions on the web. Check current
  Apple and Google rules before release.

## Security checks before launch

- Tests proving one organization cannot read or command another's kiosk.
  Check ownership in the Worker before reaching a `KioskHub`.
- Single-use, expiring, rate-limited pairing codes.
- No remote screen viewing or tap relay (`/api/remote/*`) in version 1. It can
  expose a signed-in Planning Center session.
- No remote software update, reboot or Wi-Fi changes in version 1.
- Audit every cloud command. Publish a privacy policy and a delete-my-data path.

## Phases

| Phase | Build | Done when |
| --- | --- | --- |
| 0. Proof | Better Auth on D1 in a Worker; one kiosk socket through a Durable Object | A command round-trips and plugins work on Workers |
| 1. Accounts and pairing | Organizations, roles, invites, pairing, online status | A test church links and unlinks a kiosk; local tests still pass |
| 2. Remote control | Snapshots, commands, web controller | Stale, expired and held commands are refused; unplugging the internet changes nothing locally |
| 3. Planning Center | OAuth, broker, plan push | A new church loads a plan without pasting a key |
| 4. Billing | Stripe, limits, grace period | Test-mode subscribe, lapse and resume work |
| 5. Mobile and fleet | Cloud sign-in in the Flutter app (LAN preferred), alerts, backups | Same phone works on LAN and away |

Run a pilot with a few churches after phase 3, before charging.

## Cost

Workers Paid starts at $5 a month. With change-only messages and hibernating
sockets, a pilot should fit inside the included usage (estimate, not load
tested). Extra: domain, email above the allowance, and Stripe fees.

## Repositories and licence

- This repo is AGPL-3.0. The connector goes here and stays open.
- Put the cloud service in a new repository with its own message schema and no
  code copied from here.
- Confirm who holds copyright here, and get legal advice before selling.

## Defaults chosen (change if wrong)

| Question | Default |
| --- | --- |
| Pricing unit | Per linked kiosk |
| Data location | One region to start; D1 location is fixed at creation |
| Social sign-in | None in version 1 |
| Self-hosting the cloud service | Not offered |
| Domain and product name | Undecided; needed before phase 1 |

## Sources

- [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Durable Objects WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Email Service](https://developers.cloudflare.com/email-service/)
- [Better Auth installation](https://better-auth.com/docs/installation)
- [Planning Center authentication](https://developer.planning.center/docs/#/overview/authentication)
