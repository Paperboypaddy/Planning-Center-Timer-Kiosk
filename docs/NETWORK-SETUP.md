# Getting a kiosk onto a network

How a phone gives a Linux kiosk its Wi-Fi, at the first setup and whenever the
network goes away. TVs, Macs and Windows computers use their own system settings
for this. Their screens only say that there is no network.

This file is the contract between the kiosk (`linux/`, `tv-host/linux/`,
`server/`) and the phone app (`mobile/`).

## When a kiosk offers setup

Only a computer that is just a kiosk (`SERVICE_TIMER_DEDICATED=1`) does this. A
desktop has its own network settings.

- **Offline** means that no Wi-Fi or Ethernet connection is up, apart from the
  kiosk's own hotspot. After 30 seconds offline at start, or 60 seconds later on,
  the kiosk offers setup. It does so whether or not it has accounts.
- **Bluetooth comes first.** If Bluetooth is missing or does not start, the
  kiosk opens its own Wi-Fi hotspot.
- Setup ends by itself once a network is up again. In Bluetooth mode the system
  keeps looking for its known networks. In hotspot mode the radio is busy, so the
  kiosk closes the hotspot for a short time every few minutes and looks for
  them. A connected phone puts this off, for at most 15 minutes. A router that starts slower than the kiosk
  must never leave it in setup.
- A new kiosk with Bluetooth also offers it while it is online and has no
  administrator, so that a phone on another network can set it up.
- `SERVICE_TIMER_SETUP` in `/etc/default/service-timer` is `auto` (the default),
  `bluetooth`, `hotspot` or `off`.

A running service keeps running. The timer stays on the screen, with a small
code and "No network" below it. Without a service the code is large.

## The code on the screen

`servicetimer://pair?…` as in [ACCOUNTS.md](ACCOUNTS.md#pairing), with these changes:

| Field | Meaning |
| --- | --- |
| `address` | May be missing when `bluetooth=1` is present |
| `bluetooth=1` | The kiosk answers over Bluetooth |
| `networkToken` | 43 characters. Lets its holder choose the kiosk's network, and nothing else |
| `setupToken` | As before, until there is an administrator |

A new network token appears every three minutes and works for ten. It works only
while the kiosk offers setup, and for reading the result just after. It never
goes to a TV that follows the kiosk, to a log or to a file.

Someone who can read the screen can therefore move an offline kiosk to another
network. They get no account, no service data and no Planning Center access.

## Bluetooth

A Bluetooth LE peripheral with no system pairing. It carries bytes only. The
phone runs its normal TLS connection inside it and pins the kiosk's certificate,
so the radio link needs no trust, and every request, limit and rule stays the same.

- Service `7b1e0001-5c1d-4e0b-9d0e-6b5f2f3a7c10`, in the advertisement.
- Name `Service Timer XXXX`, in the scan response. `XXXX` is the first two bytes
  of the certificate's SHA-256 in upper-case hex. The phone finds a scanned kiosk
  by this name; the pinned certificate decides.
- `7b1e0002-…` (write with response): phone to kiosk.
- `7b1e0003-…` (notify): kiosk to phone.
- The first byte of each value is its kind: `1` open a new connection, `2` data,
  `3` closed. The rest is data, only for kind `2`. Values fit the negotiated MTU
  and are never longer than 512 bytes, the most that Bluetooth allows.
- One phone at a time, and one connection at a time. Opening a new one ends the
  one before. The phone ignores what arrives before its write of kind `1` is
  confirmed: that still belongs to the last connection.
- A phone that sends nothing for 60 seconds is disconnected. An empty value of
  kind `2` keeps the connection while someone types.

The kiosk gives these requests `via: "bluetooth"`. Every other request has
`via: "network"`. The transport sets this; a header cannot.

The phone opens a listener on its own `127.0.0.1`, passes the bytes on and uses
its normal client with that address. This address is never saved.

## Hotspot

With a screen: WPA with a random name and password. The first code on the screen
joins it, the second is the kiosk code. Without a screen: an open network called
`Service Timer XXXX`, because there is no place to show a password. The
connection to the kiosk is encrypted and pinned in both cases. The kiosk is at
`https://10.42.0.1:8443` there, NetworkManager's own address for a shared network.

The kiosk looks for networks before it opens the hotspot and keeps that list.
If the hotspot loses its address for 30 seconds while the kiosk is offline,
the kiosk retries setup, even when it has no saved networks. In automatic
mode it checks for Bluetooth again first. With Ethernet connected, Wi-Fi
settings can take up to a minute to reflect an adapter change.

If the kiosk cannot close its hotspot to join a network, the same codes stay
on screen and the phone can try again. After a restart the kiosk first closes
any leftover setup hotspot, retrying if NetworkManager is busy. Only an
outside connection counts as online, even if it has the same address as the
hotspot.

If NetworkManager times out while reporting the Wi-Fi adapter, the kiosk
keeps the hotspot through one missed check. A second failure in a row or
confirmation that the adapter is gone ends setup on that adapter.

## Requests

Allowed with an administrator session, with a valid `X-Network-Token` header, or
for a nearby phone (see below).

`GET /api/network`

```json
{ "online": false, "mode": "bluetooth", "ssid": null, "error": null,
  "networks": [{ "ssid": "Church", "signal": 80, "secured": true }],
  "addresses": [] }
```

`mode` is `bluetooth`, `hotspot` or `null`. `error` says why the last attempt to
join failed. `addresses` are the kiosk's `https://` addresses.

`POST /api/network/join` with `{ "ssid": "Church", "password": "…" }`

- The kiosk accepts a Wi-Fi name of up to 32 UTF-8 bytes and a password of
  up to 128 UTF-8 bytes. Neither can start with a hyphen or contain control
  characters. Invalid details return `400` and leave the hotspot up.
- Over Bluetooth it waits for the result: `200` with the same body as above, or
  `502` with `error`. The phone then uses `addresses`. If it cannot reach them it
  stays on Bluetooth, for Planning Center sign-in too.
- On the hotspot it answers `202 {"accepted": true}` and closes the hotspot. If
  the network does not work, the same hotspot returns and `error` says why.
  The phone can reconnect to that Wi-Fi even if Bluetooth has since started.

The password goes to NetworkManager. The kiosk never logs, returns or saves it.
A failed join leaves known networks alone. After a successful join, the kiosk
removes older profiles for that Wi-Fi name only when NetworkManager can read
back the replacement and confirm that the network names match.

`GET /api/auth/status` adds `"networkSetup": true` while setup is offered, and
`"nearbySetup": true` when the next section applies.

## A kiosk without a screen

There is nothing to scan. **Set up a kiosk without a screen** in the app looks
for the Bluetooth service, or uses the hotspot's own address.

- **Without an administrator:** a nearby phone may choose the network and create
  the administrator with no code, for 15 minutes after each start of the kiosk.
  Nearby means over Bluetooth or on the kiosk's own hotspot, never over the
  building's network. The app shows the kiosk's name and asks first. Turning the
  kiosk off and on opens the 15 minutes again. On the hotspot, the phone creates
  the administrator before it sends the network, because the hotspot closes then.
- **With an administrator:** the phone signs in with a kiosk administrator's
  username and password first. Planning Center accounts need the internet, so
  they cannot help here. The app sends a password only to a kiosk whose
  certificate this phone already knows. Otherwise: use an Ethernet cable or connect a screen.

A kiosk has a screen when a display was connected at its start or since. Then it
always asks for the code.
