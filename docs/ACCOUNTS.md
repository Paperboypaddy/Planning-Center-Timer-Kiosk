# Accounts and sign-in

A kiosk accepts two kinds of account.

| Account | Who can use it | What it can do |
| --- | --- | --- |
| Kiosk account | Anyone who knows its username and password | Its role: administrator, operator or viewer |
| Planning Center account | Anyone in the church that the kiosk belongs to | Operator. The person who connected the kiosk is an administrator |

Setup always creates one kiosk administrator. It keeps working when Planning
Center or the internet does not.

## The kiosk's church

The first time an administrator connects a kiosk to Planning Center, the kiosk
stores that church's id. From then on:

- People from another church cannot sign in, even with a pairing code.
- Connecting again with an account from another church is refused.
- **Disconnect** clears the church and ends every Planning Center session.

A kiosk that was connected before this existed must be connected once more
before people can use their Planning Center accounts.

## First launch of a remote

The phone, Mac and Windows remotes ask once:

- **Sign in with Planning Center.** The app shows who is signed in and their
  church. Connecting to a kiosk then uses that account.
- **Continue local only.** Each kiosk asks for a kiosk username and password.

The choice can be changed later in the app's settings. A kiosk that is not
connected to Planning Center asks for a kiosk account in either case, and the
sign-in screen always offers one.

## How a Planning Center sign-in works

The app never receives a Planning Center token from a kiosk, and never gives
one to a kiosk. It only carries the one-time code from the browser.

1. `POST /api/auth/planning-center/start` with `{}` returns
   `{ url, binding, expiresAt }`. Error code `not_connected` (409) means: use a
   kiosk account.
2. The app checks the address (below) and that `state` equals
   `base64url(SHA-256(binding + "." + id))`. `id` is the certificate id the app
   pinned for this kiosk: standard base64 with padding, as in the pairing link.
   If it differs, stop. Another device is passing on some other kiosk's sign-in.
3. The app listens on `127.0.0.1:3001` and opens the address in the browser.
4. `POST /api/auth/planning-center/finish` with `{ code, state }` sets the
   session cookie and returns `{ account: { username, role, planningCenter } }`.
   Error code `other_church` (403) means the account is from another church.

The kiosk trades the code for an ID token, checks the church, and discards the
sign-in at once. It asks only for `openid`, which gives the person's name, email
and church, and nothing from the church's data. The email is not kept.

`GET /api/auth/status` has `planningCenter: true` when this can be used.

### Addresses an app may open

`https://api.planningcenteronline.com/oauth/authorize` with exactly these
parameters: `client_id`, `redirect_uri`, `response_type=code`, `scope`, `state`,
`nonce`, `code_challenge` and `code_challenge_method=S256`. `state`, `nonce` and
`code_challenge` are 43 base64url characters.

| Purpose | `scope` |
| --- | --- |
| Connect the kiosk (`/api/pco/oauth/start`) | `openid services` |
| Sign in to a kiosk or to the app | `openid` |

### Signing in to the app itself

The app makes its own `state`, `nonce` and PKCE verifier, trades the code at
`/oauth/token` and reads the ID token. `iss`, `aud`, `nonce` and `exp` must
match. It keeps `sub`, `name`, `organization_id` and `organization_name`, then
revokes the token. This is only for display: the kiosk always checks for itself.

## Later

- Choose who can view and who can control, per Planning Center person.
  `memberFinish` in `server/kiosk-setup.js` is the one place that decides a role.
- An optional setting that lets only one person control the timer at a time.
