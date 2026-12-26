# Accounts and sign-in

A kiosk accepts two kinds of account.

| Account | Who can use it | What it can do |
| --- | --- | --- |
| Kiosk account | Anyone who knows its username and password | Its role: administrator, operator or viewer |
| Planning Center account | Anyone in the church that the kiosk belongs to | What [an administrator chose for them](#what-each-person-can-do) |

Setup always creates one kiosk administrator. It keeps working when Planning
Center or the internet does not. An administrator can add up to 100 more kiosk
accounts. Administrators cannot remove themselves or change their own role.

| Role | Can do |
| --- | --- |
| Viewer | See the timer, its history and the loaded plan |
| Operator | Also run the timer, load services from Planning Center and show the pairing code |
| Administrator | Everything, including accounts, displays, Planning Center and the kiosk's settings |

Viewers read the loaded items from `GET /api/timer`. Their service list contains
only the current service and is empty when idle. Checking Planning Center status,
previewing plans and checking for changes require an operator or administrator.

Only administrators can remove a saved service. Removing the loaded service
ends its run and keeps its history. Release an emergency hold first.

## Kiosk passwords and sessions

New passwords need at least eight characters and can use up to 72 bytes in UTF-8.
Every role can sign out on one device without signing out the others. Sessions
end after 24 hours or when the kiosk restarts.

Removing a kiosk account or changing its role or password ends its sessions.
When the first administrator changes their own password, the kiosk signs that
device back in. A Planning Center account with the same name stays separate.

## One controller at a time

By default, all operators and administrators share control. An administrator
can switch on **One controller at a time**. Use this with up-to-date remotes.
Older clients can watch but have no button to take control.

Choose **Take control** before loading a service or changing playback. The timer
shows the controller's account name. Two devices signed into the same account
are separate controllers. Choose **Release control** to hand over. An
administrator can release another device, then take control or let someone
else take it. Changing hands never stops the countdown.

- Every operator and administrator can start an emergency hold or turn off
  automatic cues. Releasing a hold, turning cues on, sending a test, going idle
  or removing the loaded service requires control as well as the normal role.
- Control lasts while that device reads the timer. The timeout includes
  time asleep and ignores changes to the system clock. After 30 seconds without a
  timer update the next device can take over. Ending the session or restarting
  the kiosk also clears the holder. The setting survives restarts.
- The kiosk returns `control` with `enabled`, `holder` (a name or null), `mine`
  and `revision` in the timer response. POST `/api/timer/control` with that
  revision and `action` set to `take`, `release`, `enable` or `disable` returns
  the updated control object. Refresh after a 409. The playback revision stays
  separate. A plan loading during a handoff must be loaded again.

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
  certificate and one random number from each. The phone sends a hash of its number
  first and the number only after it has the kiosk's, so a device between them
  cannot choose the symbols. An app from before this cannot pair with a newer
  kiosk. The person compares the symbols. They stay for 30
  seconds, for one phone at a time, and at most five times in two minutes.
- Pairing only identifies the kiosk. The phone must still sign in.
  A signed-in operator or administrator can show the QR code again from
  the phone or Mac remote without pairing again.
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
- **Disconnect** clears the church, forgets its people, cancels pending sign-ins
  and ends every Planning Center session. Kiosk accounts stay signed in.
- Disconnecting or signing the kiosk in again cancels pending plan selections,
  imports, previews and loads. The current timer keeps running. Open **Choose
  service** again to use the new connection.

A kiosk that was connected before this existed must be connected once more
before people can use their Planning Center accounts.

### What each person can do

**Accounts** in the settings of a kiosk or remote lists everyone who has signed in with
Planning Center. An administrator gives each of them a role from the table above, or
**No access**. **New people** says what somebody new can do before anyone has chosen.

- New people are operators unless this is changed. Nobody can be made an
  administrator that way. Connecting the kiosk makes that person an administrator
  immediately, even if already signed in. An individually assigned role takes
  precedence when reconnecting.
- With **No access** for new people, they try to sign in once, and then an
  administrator finds them in the list and lets them in.
- A change applies at once, also to people who are signed in. With **No access**
  they are signed out.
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
   within ten minutes. The kiosk identifies a Planning Center account by its
   person ID, even if the name changes. The kiosk trades the code for tokens itself.

- The Planning Center app is a public one, so there is no client secret. The code is
  useless without the kiosk's verifier.
- Access tokens last two hours. The kiosk refreshes them before that, one refresh at
  a time, and saves the new refresh token before it uses the access token.
- After 90 days without a refresh, someone must sign in again. A kiosk that is
  switched on refreshes by itself.
- If a plan preview or load finds that the connection has expired, idle
  screens prompt for sign-in. A loaded timer keeps running and its screen
  stops showing **Connected**. Sign in again to check for plan changes.
- **Disconnect** (`DELETE /api/pco/oauth`) revokes the tokens and deletes them.
- The kiosk accepts both a single token and an `app_id:secret` pair from
  older installations. Connecting clears an older API key saved in the kiosk configuration.
  For a key supplied by the Linux environment, [remove the setting](SETUP.md#installer-options)
  after checking the new connection.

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
