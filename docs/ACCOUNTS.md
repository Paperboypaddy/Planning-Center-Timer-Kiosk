# Accounts and sign-in

A kiosk accepts two kinds of account.

| Account | Who can use it | What it can do |
| --- | --- | --- |
| Kiosk account | Anyone who knows its username and password | Its role: administrator, operator or viewer |
| Planning Center account | Anyone in the church that the kiosk belongs to | What [an administrator chose for them](#what-each-person-can-do) |

Setup always creates one kiosk administrator. It keeps working when Planning
Center or the internet does not.

| Role | Can do |
| --- | --- |
| Viewer | See the timer, its history and the loaded plan |
| Operator | Also run the timer, load services from Planning Center and show the pairing code |
| Administrator | Everything, including accounts, displays, Planning Center and the kiosk's settings |

## Pairing

The code on a kiosk screen is a link that only the Service Timer app reads:

`servicetimer://pair?address=…&id=…&setupToken=…`

| Field | Meaning |
| --- | --- |
| `address` | An `https://` address of the kiosk. Up to five |
| `id` | SHA-256 of the kiosk's certificate, in standard base64 with padding |
| `setupToken` | Only until there is an administrator. 43 characters, replaced after three minutes |

A Linux kiosk without a network adds [two more](NETWORK-SETUP.md#the-code-on-the-screen).

- **First phone.** It checks the certificate against `id`. `POST /api/auth/setup`
  needs the token, so only someone who can see the screen can create the
  administrator. The kiosk's own window needs no token. Nor does a phone right
  beside [a new kiosk without a screen](NETWORK-SETUP.md#a-kiosk-without-a-screen).
- **Every other phone.** The phone and the kiosk each work out five symbols from the
  certificate and a random number. The person compares them. They stay for 30
  seconds, for one phone at a time, and at most five times in two minutes.
- Pairing only identifies the kiosk. The phone must still sign in.
- A kiosk with a new certificate must be paired again. Two kiosks must never share
  a certificate.

Kiosks also announce `_servicetimer._tcp` on the network, so apps find them without a
code. Guest Wi-Fi and separate VLANs often block this. An address can be typed in
instead.

## The kiosk's church

The first time an administrator connects a kiosk to Planning Center, the kiosk
stores that church's id. From then on:

- People from another church cannot sign in, even with a pairing code.
- Connecting again with an account from another church is refused.
- **Disconnect** clears the church, forgets its people and ends every Planning Center session.

A kiosk that was connected before this existed must be connected once more
before people can use their Planning Center accounts.

### What each person can do

**Accounts** in the settings of a kiosk or remote lists everyone who has signed in with
Planning Center. An administrator gives each of them a role from the table above, or
**No access**. **New people** says what somebody new can do before anyone has chosen.

- New people are operators unless this is changed. Nobody can be made an
  administrator that way. The person who connected the kiosk is one.
- With **No access** for new people, they try to sign in once, and then an
  administrator finds them in the list and lets them in.
- A change applies at once, also to people who are signed in. With **No access**
  they are signed out.
- Administrators cannot change their own access, so they cannot lock themselves out.
- The kiosk keeps the name and Planning Center id of up to 500 people, and nothing
  else about them.

| Route | Body |
| --- | --- |
| `GET /api/operators` | Adds `people` (`{ id, name, role, self? }`) and `newPeople`, once the kiosk belongs to a church |
| `POST /api/operators/people` | `{ id, role }`: `admin`, `operator`, `viewer` or `none` |
| `POST /api/operators/new-people` | `{ role }`: `operator`, `viewer` or `none` |

Both changes return the new `people` and `newPeople`. `personRole` in
`server/kiosk-setup.js` is the one place that decides a role.

### How a kiosk gets connected

An administrator does this from a phone or remote, or on the kiosk itself.

1. `POST /api/pco/oauth/start` returns `{ url, expiresAt }`. The kiosk keeps the PKCE
   verifier.
2. The app listens on its own `127.0.0.1:3001` and opens the address in the system
   browser.
3. `POST /api/pco/oauth/finish` with `{ code, state }`, from the same account and
   within ten minutes. The kiosk trades the code for tokens itself.

- The Planning Center app is a public one, so there is no client secret. The code is
  useless without the kiosk's verifier.
- Access tokens last two hours. The kiosk refreshes them before that, one refresh at
  a time, and saves the new refresh token before it uses the access token.
- After 90 days without a refresh, someone must sign in again. A kiosk that is
  switched on refreshes by itself.
- **Disconnect** (`DELETE /api/pco/oauth`) revokes the tokens and deletes them.
- An API key from an older setup works until someone signs in.

## First launch of a remote

The phone, Mac and Windows remotes ask once:

- **Sign in with Planning Center.** The app shows who is signed in and their
  church. Connecting to a kiosk then uses that account.
- **Continue local only.** Each kiosk asks for a kiosk username and password.

The choice can be changed later in the app's settings. A kiosk that is not
connected to Planning Center asks for a kiosk account in either case, and the
sign-in screen always offers one.

## Signing in to a kiosk with Planning Center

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
   Error code `other_church` (403) means the account is from another church, and
   `no_access` (403) that an administrator gave this person no access.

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

- An optional setting that lets only one person control the timer at a time.
