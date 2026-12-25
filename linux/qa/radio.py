"""Gives the real kiosk a network over real radio software: BlueZ with two
virtual Bluetooth controllers, and NetworkManager with virtual Wi-Fi cards from
mac80211_hwsim. This script is the phone and the building's router. It follows
docs/NETWORK-SETUP.md and shares no code with the kiosk.

  sudo /usr/bin/python3 linux/qa/radio.py <service-timer>

It changes the network settings of the computer, so run it on a CI runner only.
"""
import hashlib
import http.client
import io
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time

import dbus
import dbus.mainloop.glib
from gi.repository import GLib

APP = os.path.abspath(sys.argv[1])
WORK = tempfile.mkdtemp(prefix="service-timer-radio-")
os.chmod(WORK, 0o755)
SERVICE, WRITE, NOTIFY = (f"7b1e000{n}-5c1d-4e0b-9d0e-6b5f2f3a7c10" for n in (1, 2, 3))
OWNER = {"username": "owner", "password": "synthetic-password"}
HALL, SECRET, CHANGED = "Example Hall", "synthetic-venue-pass", "synthetic-new-venue-pass"
started = time.monotonic()
children = []


def say(text):
    print(f"[{time.monotonic() - started:6.1f}] {text}", flush=True)


def sh(*command, check=True, **options):
    done = subprocess.run(command, capture_output=True, text=True, **options)
    if check and done.returncode:
        raise SystemExit(f"{' '.join(command)}\n{done.stdout}{done.stderr}")
    return done.stdout


def spawn(name, *command, **options):
    log = open(os.path.join(WORK, name + ".log"), "a")
    child = subprocess.Popen(command, stdout=log, stderr=log, **options)
    children.append(child)
    return child


def end(child):
    child.terminate()
    try:
        child.wait(15)
    except subprocess.TimeoutExpired:
        child.kill()
        raise SystemExit("A program did not end cleanly.")


def until(what, test, seconds, every=1.0):
    say(f"waiting for {what}")
    limit = time.monotonic() + seconds
    while time.monotonic() < limit:
        result = test()
        if result:
            say(f"  {what}: yes")
            return result
        time.sleep(every)
    raise SystemExit(f"Not in {seconds} seconds: {what}")


# --- The kiosk ----------------------------------------------------------------
def kiosk(folder, setup):
    """As the installer sets it up: its own user, with only the polkit rules."""
    os.makedirs(folder, exist_ok=True)
    shutil.chown(folder, "kiosk", "kiosk")
    env = {"PATH": "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": folder, "SERVICE_TIMER_DATA": folder,
           "SERVICE_TIMER_DEDICATED": "1", "SERVICE_TIMER_SETUP": setup, "SERVICE_TIMER_QA_WITHOUT": wired()}
    return spawn("kiosk", "setpriv", "--reuid=kiosk", "--regid=kiosk", "--init-groups", APP, "--headless", env=env)


def wired():
    return json.loads(sh("ip", "-j", "route", "show", "default"))[0]["dev"]


def kiosk_wifi():
    for line in sh("nmcli", "-t", "-f", "DEVICE,STATE,CONNECTION", "device").splitlines():
        if line.startswith("wlan0:"):
            return line.split(":")[1:]
    return ["", ""]


def joined():
    return kiosk_wifi()[0] == "connected" and f"SSID: {HALL}\n" in sh("iw", "dev", "wlan0", "link")


def known():
    """The passwords that NetworkManager has for the building's network, by profile."""
    found = {}
    for line in sh("nmcli", "-t", "-f", "UUID,TYPE", "connection").splitlines():
        uuid, kind = line.split(":")
        if kind == "802-11-wireless" and sh("nmcli", "-g", "802-11-wireless.ssid", "connection", "show", "uuid", uuid).strip() == HALL:
            found[uuid] = sh("nmcli", "-s", "-g", "802-11-wireless-security.psk", "connection", "show", "uuid", uuid).strip()
    return found


def fingerprint(folder):
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(open(os.path.join(folder, "tls/kiosk-cert.pem")).read())).hexdigest()


# --- The router and the phone's Wi-Fi, each in a network of its own ------------
class Router:
    def __init__(self):
        self.password(SECRET)
        sh("ip", "netns", "exec", "hall", "ip", "address", "add", "198.51.100.1/24", "dev", "wlan1")
        self.child = None

    def password(self, secret):
        self.secret = secret
        with open(os.path.join(WORK, "hostapd.conf"), "w") as file:
            file.write(f"interface=wlan1\nssid={HALL}\nhw_mode=g\nchannel=6\nwpa=2\nwpa_key_mgmt=WPA-PSK\n"
                       f"rsn_pairwise=CCMP\nwpa_passphrase={secret}\n")

    def on(self):
        say("the router starts")
        self.child = spawn("router", "ip", "netns", "exec", "hall", "hostapd", os.path.join(WORK, "hostapd.conf"))
        if not hasattr(self, "dhcp"):
            time.sleep(1)
            self.dhcp = spawn("dhcp", "ip", "netns", "exec", "hall", "dnsmasq", "--keep-in-foreground", "--port=0", "--conf-file=/dev/null",
                              "--interface=wlan1", "--bind-interfaces", "--dhcp-range=198.51.100.50,198.51.100.90,1h",
                              f"--dhcp-leasefile={WORK}/leases")

    def off(self):
        say("the router stops")
        end(self.child)


def hotspots():
    found = sh("ip", "netns", "exec", "phone", "iw", "dev", "wlan2", "scan", check=False)
    return re.findall(r"^\s*SSID: (.+)$", found, re.M)


def hotspot(ssid, password=None):
    """Joins the kiosk's Wi-Fi the way a phone does, with DHCP."""
    phone = ("ip", "netns", "exec", "phone")
    config = os.path.join(WORK, "phone.conf")
    with open(config, "w") as file:
        key = f'psk="{password}"\nproto=RSN\n' if password else "key_mgmt=NONE\n"
        file.write(f'network={{\nssid="{ssid}"\nscan_ssid=1\n{key}}}\n')
    supplicant = spawn("phone-wifi", *phone, "wpa_supplicant", "-iwlan2", "-c" + config)
    until("the phone on the hotspot", lambda: "Connected to" in sh(*phone, "iw", "dev", "wlan2", "link"), 40)
    sh(*phone, "ip", "address", "flush", "dev", "wlan2")
    script = os.path.join(WORK, "lease")
    with open(script, "w") as file:
        file.write('#!/bin/sh\n[ "$1" = bound ] && ip address replace "$ip/$mask" dev "$interface"\nexit 0\n')
    os.chmod(script, 0o755)
    sh(*phone, "busybox", "udhcpc", "-i", "wlan2", "-n", "-q", "-t", "10", "-s", script)
    say("the phone has " + sh(*phone, "ip", "-br", "address", "show", "wlan2").strip())
    return supplicant


def ask_from(space, address, pin):
    """The phone's normal client: TLS to an address, with the pinned certificate."""
    def ask(method, path, body=None, cookie=None):
        code = ("import http.client,json,ssl,hashlib,sys\n"
                "m,a,p,b,c,pin=json.load(sys.stdin)\n"
                "x=ssl._create_unverified_context();h=http.client.HTTPSConnection(a,8443,timeout=40,context=x);h.connect()\n"
                "assert hashlib.sha256(h.sock.getpeercert(True)).hexdigest()==pin\n"
                "H={'Content-Type':'application/json'}\n"
                "if c: H['Cookie']=c\n"
                "h.request(m,p,None if b is None else json.dumps(b),H);r=h.getresponse()\n"
                "print(json.dumps([r.status,json.loads(r.read()),r.getheader('Set-Cookie')]))")
        out = sh("ip", "netns", "exec", space, "/usr/bin/python3", "-Ic", code,
                 input=json.dumps([method, address, "/api/" + path, body, cookie, pin]))
        status, data, cookies = json.loads(out)
        say(f"  {method} {path}: {status}")
        return status, data, cookies and cookies.split(";")[0]
    return ask


# --- The phone's Bluetooth ----------------------------------------------------
class Phone:
    """A central on the second controller. The kiosk uses the first."""

    def __init__(self):
        dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
        self.bus = dbus.SystemBus()
        self.adapter = self.get("/org/bluez/hci1", "org.bluez.Adapter1")
        self.settings("/org/bluez/hci1").Set("org.bluez.Adapter1", "Powered", True)
        self.values, self.device = [], None

    def get(self, path, interface):
        return dbus.Interface(self.bus.get_object("org.bluez", path), interface)

    def settings(self, path):
        return self.get(path, "org.freedesktop.DBus.Properties")

    def objects(self, interface):
        everything = self.get("/", "org.freedesktop.DBus.ObjectManager").GetManagedObjects()
        return {str(path): found[interface] for path, found in everything.items() if interface in found}

    def pump(self, seconds):
        limit = time.monotonic() + seconds
        while GLib.MainContext.default().iteration(False):
            pass
        while not self.values and time.monotonic() < limit:
            GLib.MainContext.default().iteration(False)
            time.sleep(0.002)

    def advertised(self):
        adapters = self.objects("org.bluez.LEAdvertisingManager1")
        return int(adapters["/org/bluez/hci0"]["ActiveInstances"]) > 0

    def connect(self):
        self.adapter.SetDiscoveryFilter({"UUIDs": [SERVICE], "Transport": "le"})
        self.adapter.StartDiscovery()

        def seen():
            for path, device in self.objects("org.bluez.Device1").items():
                if path.startswith("/org/bluez/hci1/") and SERVICE in device.get("UUIDs", []) and "Name" in device:
                    return path, str(device["Name"])
        path, name = until("the kiosk's advertisement", seen, 30)
        self.adapter.StopDiscovery()
        self.device = self.get(path, "org.bluez.Device1")
        self.device.Connect(timeout=30)
        until("its services", lambda: self.settings(path).Get("org.bluez.Device1", "ServicesResolved"), 30)
        ends = {str(end["UUID"]): (at, end) for at, end in self.objects("org.bluez.GattCharacteristic1").items() if at.startswith(path)}
        self.out = self.get(ends[WRITE][0], "org.bluez.GattCharacteristic1")
        # No value is longer than 512 bytes, whatever the MTU.
        self.size = min(int(ends[WRITE][1].get("MTU", 23)) - 3, 512)
        say(f"  {name}, values of {self.size} bytes, paired: {bool(self.settings(path).Get('org.bluez.Device1', 'Paired'))}")

        def changed(interface, properties, _):
            if "Value" in properties:
                self.values.append(bytes(properties["Value"]))
        self.settings(ends[NOTIFY][0]).connect_to_signal("PropertiesChanged", changed)
        self.get(ends[NOTIFY][0], "org.bluez.GattCharacteristic1").StartNotify()
        return name

    def leave(self):
        self.device.Disconnect()
        # BlueZ would remember a name that the kiosk may no longer use.
        self.adapter.RemoveDevice(self.device.object_path)

    def send(self, value):
        self.out.WriteValue(dbus.ByteArray(value), {"type": "request"}, timeout=30)

    def ask(self, method, path, body=None, cookie=None, pin=None):
        begun = time.monotonic()
        self.send(b"\x01")
        self.pump(0)
        self.values.clear()
        context = ssl.create_default_context()
        context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
        incoming, outgoing = ssl.MemoryBIO(), ssl.MemoryBIO()
        tls = context.wrap_bio(incoming, outgoing)

        def flush():
            data = outgoing.read()
            for at in range(0, len(data), self.size - 1):
                self.send(b"\x02" + data[at:at + self.size - 1])

        def wait():
            flush()
            self.pump(60)
            assert self.values, "The kiosk did not answer."
            while self.values:
                value = self.values.pop(0)
                if value[0] == 2:
                    incoming.write(value[1:])
                else:
                    assert value == b"\x03", value
                    incoming.write_eof()

        while True:
            try:
                tls.do_handshake()
                break
            except ssl.SSLWantReadError:
                wait()
        seen = hashlib.sha256(tls.getpeercert(True)).hexdigest()
        assert pin in (None, seen), "This is another kiosk."
        text = json.dumps(body) if body is not None else ""
        head = f"{method} /api/{path} HTTP/1.1\r\nHost: 127.0.0.1\r\nVia: network\r\nContent-Type: application/json\r\nContent-Length: {len(text)}\r\n"
        tls.write((head + (f"Cookie: {cookie}\r\n" if cookie else "") + "\r\n" + text).encode())
        reply = b""
        while True:
            try:
                part = tls.read(65536)
                if not part:
                    break
                reply += part
            except ssl.SSLWantReadError:
                wait()
            except (ssl.SSLZeroReturnError, ssl.SSLEOFError):
                break

        class Closed:
            def makefile(self, *_):
                return io.BytesIO(reply)
        response = http.client.HTTPResponse(Closed())
        response.begin()
        data = json.loads(response.read())
        cookies = response.getheader("Set-Cookie")
        say(f"  {method} {path}: {response.status} in {time.monotonic() - begun:.1f} s over Bluetooth, {tls.version()}")
        return response.status, data, cookies and cookies.split(";")[0], seen


def over_bluetooth(router):
    say("=== Bluetooth, a new kiosk without a screen")
    folder = os.path.join(WORK, "one")
    phone = Phone()
    router.on()
    app = kiosk(folder, "auto")
    until("Bluetooth setup", phone.advertised, 60)
    name = phone.connect()
    status, data, _, pin = phone.ask("GET", "auth/status")
    assert status == 200 and data["networkSetup"] and data["nearbySetup"] and data["setupRequired"], data
    assert pin == fingerprint(folder) and name == "Service Timer " + pin[:4].upper(), name

    status, data, _, _ = phone.ask("GET", "network", pin=pin)
    assert (status, data["online"], data["mode"]) == (200, False, "bluetooth"), data
    assert [found for found in data["networks"] if found["ssid"] == HALL and found["secured"]], data
    assert phone.ask("GET", "state", pin=pin)[0] == 401
    status, _, cookie, _ = phone.ask("POST", "auth/setup", OWNER, pin=pin)
    assert status == 200 and cookie
    assert phone.ask("GET", "network", pin=pin)[0] == 401, "A kiosk with an administrator needs the account."
    status, data, _, _ = phone.ask("POST", "network/join", {"ssid": HALL, "password": "wrong-synthetic"}, cookie, pin)
    assert status == 502 and data["error"] and "wrong-synthetic" not in json.dumps(data), data
    say("  " + data["error"])
    assert not known(), "The wrong password is still saved."
    status, data, _, _ = phone.ask("POST", "network/join", {"ssid": HALL, "password": SECRET}, cookie, pin)
    assert status == 200 and data["online"] and data["ssid"] == HALL, data
    address = data["addresses"][0].split("/")[2].split(":")[0]
    assert address.startswith("198.51.100."), data
    # The phone, now on the same network.
    lan = ask_from("hall", address, pin)
    assert lan("GET", "network", cookie=cookie)[1]["online"]
    assert lan("GET", "network")[0] == 401
    phone.leave()
    until("the end of setup", lambda: not phone.advertised(), 30)
    assert "networkSetup" not in lan("GET", "auth/status")[1]

    say("=== The network goes away, and comes back later")
    router.off()
    began = time.monotonic()
    until("Bluetooth setup", phone.advertised, 120)
    assert time.monotonic() - began > 45, "Too soon: a router may only restart."
    phone.connect()
    data = phone.ask("GET", "auth/status", pin=pin)[1]
    assert data["networkSetup"] and "nearbySetup" not in data, data
    assert phone.ask("POST", "network/join", {"ssid": HALL, "password": SECRET}, pin=pin)[0] == 401
    phone.leave()
    # Long enough for the four tries after which NetworkManager normally stops.
    time.sleep(150)
    router.on()
    until("the known network", joined, 300)
    until("the end of setup", lambda: not phone.advertised(), 30)

    say("=== A wrong password for the network it knows")
    before = known()
    assert list(before.values()) == [SECRET]
    router.off()
    until("Bluetooth setup", phone.advertised, 120)
    phone.connect()
    cookie = phone.ask("POST", "auth/login", OWNER, pin=pin)[2]
    router.on()
    time.sleep(3)
    status, data, _, _ = phone.ask("POST", "network/join", {"ssid": HALL, "password": "wrong-synthetic"}, cookie, pin)
    say("  " + str(data.get("error")))
    phone.leave()
    after = known()
    say(f"  profiles for it: {len(after)}, the same ones: {set(after) == set(before)}, with the old password: {after == before}")
    assert status == 502, data
    until("the known network", joined, 300)
    assert known() == before
    until("the end of setup", lambda: not phone.advertised(), 30)

    say("=== The network it knows has a new password")
    router.off()
    router.password(CHANGED)
    router.on()
    until("Bluetooth setup", phone.advertised, 180)
    phone.connect()
    cookie = phone.ask("POST", "auth/login", OWNER, pin=pin)[2]
    status, data, _, _ = phone.ask("POST", "network/join", {"ssid": HALL, "password": CHANGED}, cookie, pin)
    assert status == 200 and data["online"] and data["ssid"] == HALL, data
    phone.leave()
    assert list(known().values()) == [CHANGED], "Only the new password stays."
    end(app)
    router.off()


def over_hotspot(router):
    say("=== A hotspot, and a router that starts later than the kiosk")
    folder = os.path.join(WORK, "two")
    app = kiosk(folder, "hotspot")
    ssid = until("the hotspot", lambda: next((name for name in hotspots() if name.startswith("Service Timer ")), None), 90, 2)
    pin = fingerprint(folder)
    assert ssid == "Service Timer " + pin[:4].upper(), ssid
    wifi = hotspot(ssid)
    phone = ask_from("phone", "10.42.0.1", pin)
    data = phone("GET", "auth/status")[1]
    assert data["networkSetup"] and data["nearbySetup"], data
    status, _, cookie = phone("POST", "auth/setup", OWNER)
    assert status == 200
    assert phone("GET", "network", cookie=cookie)[1]["mode"] == "hotspot"
    end(wifi)
    router.on()
    began = time.monotonic()
    until("the known network", joined, 420)
    say(f"  found after {time.monotonic() - began:.0f} s")
    # No longer than the kiosk needs to notice.
    until("the end of the hotspot", lambda: "FirstRun" not in sh("nmcli", "-t", "-f", "NAME", "connection"), 30)

    say("=== Another network over the hotspot")
    for uuid in known():
        sh("nmcli", "connection", "delete", "uuid", uuid)
    router.off()
    until("the hotspot", lambda: ssid in hotspots(), 150, 2)
    wifi = hotspot(ssid)
    status, _, cookie = phone("POST", "auth/login", OWNER)
    assert status == 200
    router.on()
    assert phone("POST", "network/join", {"ssid": HALL, "password": "wrong-synthetic"}, cookie)[0:2] == (202, {"accepted": True})
    until("the hotspot closed", lambda: "FirstRun" not in sh("nmcli", "-t", "-f", "NAME", "connection"), 30, 0.3)
    end(wifi)
    until("the hotspot again", lambda: ssid in hotspots(), 90, 2)
    wifi = hotspot(ssid)
    data = phone("GET", "network", cookie=cookie)[1]
    assert data["error"] and not data["online"], data
    say("  " + data["error"])
    assert phone("POST", "network/join", {"ssid": HALL, "password": router.secret}, cookie)[0] == 202
    until("the new network", joined, 90)
    end(wifi)
    address = sh("nmcli", "-g", "IP4.ADDRESS", "device", "show", "wlan0").strip().split("/")[0]
    data = ask_from("hall", address, pin)("GET", "network", cookie=cookie)[1]
    assert data["online"] and data["ssid"] == HALL and data["mode"] is None, data
    end(app)
    router.off()


def with_a_password():
    """The hotspot of a kiosk with a screen, from the same nmcli arguments."""
    say("=== A hotspot with a password")
    source = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../src/host/commands.rs")).read()
    words = re.findall(r'"([^"]+)"', source[source.index('let mut list = vec!["connection", "add"'):].split("Plan {")[0])
    at = words.index("con-name") + 1
    words[at:at] = ["ServiceTimer-Test"]
    words.insert(words.index("ifname") + 1, "wlan0")
    words.insert(words.index("ssid") + 1, "ServiceTimer-Test")
    as_kiosk = ("setpriv", "--reuid=kiosk", "--regid=kiosk", "--init-groups")
    sh(*as_kiosk, "nmcli", *words, "synthetic-hotspot-pass")
    sh(*as_kiosk, "nmcli", "--wait", "25", "connection", "up", "id", "ServiceTimer-Test")
    wifi = hotspot("ServiceTimer-Test", "synthetic-hotspot-pass")
    assert "10.42.0." in sh("ip", "netns", "exec", "phone", "ip", "-br", "address", "show", "wlan2")
    end(wifi)
    sh(*as_kiosk, "nmcli", "connection", "delete", "id", "ServiceTimer-Test")


def main():
    for name, card in (("hall", "wlan1"), ("phone", "wlan2")):
        sh("ip", "netns", "add", name)
        number = open(f"/sys/class/net/{card}/phy80211/index").read().strip()
        sh("iw", "phy", f"phy{number}", "set", "netns", "name", name)
        sh("ip", "netns", "exec", name, "ip", "link", "set", card, "up")
        sh("ip", "netns", "exec", name, "ip", "link", "set", "lo", "up")
    sh("nmcli", "radio", "wifi", "on")
    until("NetworkManager to run the Wi-Fi", lambda: kiosk_wifi()[0] == "disconnected", 60)
    router = Router()
    over_bluetooth(router)
    over_hotspot(router)
    with_a_password()
    say("A phone gave the kiosk its network over Bluetooth and over the hotspot.")


try:
    main()
finally:
    for child in children:
        child.terminate()
    for name in ("kiosk", "router", "phone-wifi"):
        path = os.path.join(WORK, name + ".log")
        if os.path.exists(path):
            text = open(path).read()
            assert name != "kiosk" or not any(secret in text for secret in (SECRET, CHANGED)), "The kiosk logged a password."
            print(f"--- {name}\n{text[-4000:]}")
