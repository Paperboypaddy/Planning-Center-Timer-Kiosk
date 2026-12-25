# Cloud-managed option: SaaS plan

Status: proposal, 23 Dec 2026, updated 25 Dec 2026. Nothing here is built.
It builds on [pairing and sign-in](ACCOUNTS.md) and
[network setup](NETWORK-SETUP.md), which work today without a cloud.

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
   Kiosk app (shared bundle + new connector) ──► TV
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

Offered after local setup, never required.

### Pairing

1. A local admin chooses **Connect to cloud** in the kiosk's
   **Settings**, or in the phone app for a TV.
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

Every kiosk is a native app that runs one shared bundle (`server/` and
`tv-host/`). The bundle holds the timer and its rules but opens no sockets; each
app owns its own network code. The connector splits the same way.

| Part | Where | Work |
| --- | --- | --- |
| Messages and rules | New `tv-host/cloud.js` | Build snapshots, check commands, hold link status. Off by default |
| Entry for commands | `tv-host/host.js` | A cloud entry beside `dispatch` and `dispatchLocal`. It takes the actor and role from the checked command and allows only listed routes |
| Socket | Each app: `linux/src/host/`, `apple/Host/`, `windows/ServiceTimer.Core/Host/`, `mobile/android/tv/` | One outbound WebSocket, with reconnect and pings |
| Link key | Each app's existing secret storage | Make a key pair and sign the challenge. Separate from the kiosk's certificate |
| Connect, status, unlink | Each kiosk's own **Settings**. On TVs, the phone app | Show the organization name before confirming |

- `server/timer.js` needs no new command path. Its `/api/timer` route already
  checks the revision and Emergency Hold, and the cloud entry calls that route.
- The LAN listener must never reach the cloud entry, and a cloud command must
  never count as local.
- Build it for Linux first. Add the other apps once the messages are stable.
- Test the shared part with `test/helpers/kiosk.js`, which runs the bundle with
  a fake platform.

## Planning Center

- One public OAuth app is registered. Planning Center requires OAuth, not
  personal tokens, for software used by many churches. The cloud will need its
  `https` callback added.
- Request the `services` scope, with PKCE.
- For the cloud connection, `PcoBroker` holds the tokens and is the only thing that
  refreshes them. Refresh idle connections on a schedule, or they lapse. The token
  rules are in [ACCOUNTS.md](ACCOUNTS.md#how-a-kiosk-gets-connected).
- Kiosks keep their own sign-in and never receive cloud tokens. An admin can
  switch a kiosk to the cloud connection. It then asks the cloud for plan data
  through a read-only list of allowed calls. It keeps its own sign-in, so
  unlinking never stops it from loading plans.
- Push upcoming plans to each kiosk so a cloud outage does not block loading.
- An API key from an older setup keeps working and is never uploaded.
- The connection acts as the person who authorized it. Warn when it breaks.
- Planning Center asks for a `User-Agent` with a contact URL or email. Kiosks
  already send one (`server/pco.js`). The cloud must send its own.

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

## Managed appliances

Status: proposal, 25 Dec 2026. This covers devices we sell with NixOS already
installed. Churches using their own hardware keep updating it themselves.

No VPN, no open ports and no remote shell. A shell would give one stolen support
login root access inside every church's network, and it cannot reach a device
that will not boot or has lost its network.

### Updates

1. CI builds the whole system and signs it with the build key.
2. The build goes to R2, which works as a Nix binary cache. Builds hold no
   secrets.
3. A person approves the release by signing a small manifest: release number,
   system path and hardware model. That release key never goes in CI or
   Cloudflare.
4. The device asks the Worker which release it should run, checks both
   signatures, and downloads ahead of time.
5. It installs only in a safe window.

- The Worker chooses who gets a release and when. It cannot create one.
- Devices refuse a release number lower than their own. Only a rollback on the
  device itself may go back.
- Roll out to our own units, then 5%, then everyone. Stop automatically if
  updated devices roll back or go quiet.
- Safe window: no timer running and no Planning Center service within 48 hours.
  With no schedule to read, use a weekly time the church can change.
- Devices never build or evaluate Nix code. They only fetch finished systems.

### Rollback

- After an update, check that the timer app answers, the screen is drawing and
  the network is no worse than before. If not, return to the previous system
  without asking the cloud.
- A failed boot must also return to the previous system. NixOS has this for
  UEFI machines (`boot.loader.systemd-boot.bootCounting`). A Raspberry Pi or
  other ARM board boots differently, so **prove it there before choosing the
  hardware**. Add a hardware watchdog for hangs.
- Copy the settings folder before each update. Each release must leave settings
  that the release before it can still read.
- Keep the last three systems on the disk.

### Support

The device reports over its existing `KioskHub` link: release, last update
result, uptime, disk, temperature and network state. Allow four commands and no
free-form ones. On the device, each is an entry in the app's fixed command list
(`linux/src/host/commands.rs`), never a shell:

| Command | Limit |
| --- | --- |
| Send diagnostics | Removes tokens, keys, passwords and people's names first |
| Restart the app | Refused while a timer runs |
| Reboot | Refused while a timer runs |
| Roll back | Refused while a timer runs. Previous system only |

- A church's owner or admin can send these. Our staff can only after the church
  grants access, which expires. Every command goes in the audit log.
- With no internet, the TV shows the problem in plain words and a QR code. The
  phone app collects the same diagnostics over the local network.
- Wi-Fi changes stay local, because a mistake cuts the device off. A phone next to
  the device can make them: see [network setup](NETWORK-SETUP.md).

If real cases need a shell, consider Cloudflare Tunnel with Access. It would be
off until someone approves it on the device, end after an hour and be logged.
Do not build it for launch.

### Failed devices

- Ship a replacement the same day. That does not help on a Sunday morning, so
  include a recovery USB drive, offer a spare, and document using the TV app as
  a stand-in.
- Pairing the replacement restores settings from R2. Backups leave out secrets,
  so the church signs in to Planning Center and pairs its phones again.
- Revoke the old device's link at once. Wipe it when it comes back.
- Use eMMC or SSD storage. microSD cards wear out.

### Before the first sale

- Pull the power during a download, an install and the first boot after an
  update. The device must recover each time.
- Ship a deliberately broken release to test units. They must roll back alone.
- Write down what to do if either signing key is lost or stolen, and test
  replacing it.
- Publish how long devices get updates.
- Include the licence and source offer. Get legal advice on whether devices that
  accept only our builds meet the AGPL's installation terms.

## Security checks before launch

- Tests proving one organization cannot read or command another's kiosk.
  Check ownership in the Worker before reaching a `KioskHub`.
- Single-use, expiring, rate-limited pairing codes.
- No remote screen viewing or tap relay in version 1. It can
  expose a signed-in Planning Center session.
- No remote software update, reboot or Wi-Fi changes in version 1. Devices we
  sell are the exception: see [Managed appliances](#managed-appliances).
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
| 6. Managed appliances | Signed updates, rollback, diagnostics, replacement | A broken release rolls back unaided on every hardware model sold |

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
| Updates on sold devices if the plan lapses | Continue for the published support period |
| Domain and product name | Undecided; needed before phase 1 |

## Sources

- [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Durable Objects WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Email Service](https://developers.cloudflare.com/email-service/)
- [Nix S3 binary cache](https://nix.dev/manual/nix/2.35/store/types/s3-binary-cache-store.html)
- [NixOS boot counting](https://mynixos.com/nixpkgs/option/boot.loader.systemd-boot.bootCounting.enable)
- [Better Auth installation](https://better-auth.com/docs/installation)
- [Planning Center authentication](https://developer.planning.center/docs/#/overview/authentication)
