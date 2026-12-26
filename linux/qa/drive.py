"""Drives the real Linux app the way a person does, with a synthetic church:
setup, sign-in on this computer, the timer and every settings page. Saves
pictures. Needs a display, D-Bus with accessibility, xdotool and ImageMagick.

  python3 linux/qa/drive.py <service-timer> <pictures folder>
"""
import os
import shutil
import subprocess
import sys
import tempfile
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402

app, pictures = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
os.makedirs(pictures, exist_ok=True)
data = tempfile.mkdtemp(prefix="service-timer-ui-")
new = tempfile.mkdtemp(prefix="service-timer-new-")
tools = tempfile.mkdtemp(prefix="service-timer-tools-")
cards = os.path.join(tools, "cards")
password = "synthetic-pass-1"
# Stand-ins for a TV and for a Wi-Fi card that has its own hotspot.
CEC = "cat > /dev/null; echo 'power status: standby'"
NMCLI = """case "$*" in
  *TYPE,STATE,CONNECTION,DEVICE*) echo wifi:disconnected::wlan0 ;;
  *IN-USE,SSID,SIGNAL,SECURITY*) echo ' :Example Hall:80:WPA2' ;;
  *"connection up"*) echo wlan0 10.42.0.1 > "$SERVICE_TIMER_QA_NETWORK" ;;
  *"connection delete"*) sed -i /wlan0/d "$SERVICE_TIMER_QA_NETWORK" ;;
esac"""


def nodes(root=None, depth=0):
    """Everything on screen, as (accessible, role, name)."""
    root = root or Atspi.get_desktop(0)
    for index in range(root.get_child_count() if depth < 60 else 0):
        try:
            child = root.get_child_at_index(index)
            if child is None:
                continue
            child.clear_cache()
            if depth > 0 and not child.get_state_set().contains(Atspi.StateType.SHOWING):
                continue
            yield child, child.get_role_name(), child.get_name() or ""
        except GLib.Error:
            continue
        yield from nodes(child, depth + 1)


def dump():
    for _, role, name in nodes():
        if name:
            print(f"  {role}: {name}")


def look(name, roles=(), seconds=25, exact=True):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        for node, role, label in nodes():
            if (label == name if exact else name in label) and (not roles or role in roles):
                return node
        time.sleep(0.25)
    print(f"Not found: {name}. On screen:")
    dump()
    picture("failure")
    raise SystemExit(1)


def click(node):
    """Clicks the middle of something in the active window."""
    window = subprocess.run(["xdotool", "getactivewindow", "getwindowgeometry", "--shell"], check=True, capture_output=True, text=True).stdout
    place = dict(line.split("=") for line in window.split())
    area = node.get_component_iface().get_extents(Atspi.CoordType.WINDOW)
    x, y = int(place["X"]) + area.x + area.width // 2, int(place["Y"]) + area.y + area.height // 2
    subprocess.run(["xdotool", "mousemove", str(x), str(y), "click", "1"], check=True)
    time.sleep(0.5)


def press(name, exact=True):
    click(look(name, BUTTONS, exact=exact))


def activate(name):
    """Activate the button even while a dialog or banner is moving into place."""
    button = look(name, BUTTONS)
    action = button.get_action_iface()
    if action and action.get_n_actions() and action.do_action(0):
        return
    click(button)


BUTTONS = ("button", "push button", "toggle button")


def keys(*names):
    subprocess.run(["xdotool", "key", "--clearmodifiers", *names], check=True)
    time.sleep(0.2)


def write(field, text):
    click(look(field, ("text", "entry", "password text")))
    subprocess.run(["xdotool", "type", "--delay", "15", text], check=True)
    time.sleep(0.2)


def picture(name):
    time.sleep(0.7)
    subprocess.run(["import", "-window", "root", os.path.join(pictures, name + ".png")], check=True)
    print("picture", name)


def start(*args, folder=data, **extra):
    env = {**os.environ, "LANGUAGE": "en", "SERVICE_TIMER_QA_DATA": folder, "SERVICE_TIMER_QA_SYNTHETIC_PCO": "1", "SERVICE_TIMER_PORTS": "18443", **extra}
    return subprocess.Popen([app, *args], env=env)


def stop(process):
    process.terminate()
    assert process.wait(15) == 0, "The app did not end cleanly"


def settings(action):
    subprocess.run(["xdotool", "search", "--name", "^Service Timer Settings$", action], check=True)
    time.sleep(1)


def network(*lines):
    """What the kiosk finds instead of this computer's network cards."""
    with open(cards, "w") as file:
        file.writelines(line + "\n" for line in lines)


def page(name):
    click(look(name, ("list item",)))
    time.sleep(0.8)


Atspi.init()
kiosk = start()
try:
    look("Set up Service Timer", exact=False)
    look("Sign In on This Computer", BUTTONS)
    picture("01-kiosk-setup")

    press("Sign In on This Computer")
    look("Create the administrator")
    write("Username", "admin")
    write("Password (at least 8 characters)", password)
    write("Confirm password", password)
    picture("02-administrator")
    press("Continue")
    look("Connect Planning Center")
    picture("03-planning-center")
    press("Sign In with Planning Center")
    look("Choose a service")
    look("Synthetic service", exact=False)
    picture("04-plans")
    click(look("Synthetic service", exact=False))
    look("Welcome", exact=False)
    picture("05-kiosk-loaded")

    keys("Escape")
    look("Settings", BUTTONS)
    picture("06-kiosk-buttons")
    # Encoding the picture can use up the six seconds the buttons stay visible.
    keys("Escape")
    press("Settings")
    look("Emergency Hold", BUTTONS)
    picture("07-timer")
    press("Start")
    look("Pause", BUTTONS)
    picture("08-timer-running")
    for number, (name, expect) in enumerate(
        [
            ("Services", "Add from Planning Center"),
            ("Planning Center", "Disconnect…"),
            ("Phones and displays", "Show Code on Screens"),
            ("Accounts", "New people"),
            ("This computer", "Version"),
        ],
        9,
    ):
        page(name)
        look(expect)
        picture(f"{number:02}-{name.lower().replace(' ', '-')}")

    # Save a cue without configuring a connection or sending anything.
    page("ProPresenter")
    look("No cues saved for this service.")
    press("Add cue…")
    macro = look("Macro ID", ("text", "entry"))
    macro.get_editable_text_iface().set_text_contents("Welcome")
    activate("Save")
    look("Item starts · Run macro · Welcome")
    picture("13a-propresenter")

    page("Services")
    press("Add from Planning Center")
    look("Choose a service")
    picture("14-add-service")
    click(look("Synthetic service", exact=False))
    look("Replace the current timer?", exact=False)
    picture("14b-confirm-replacement")
    keys("Escape")
    # Wait for the alert to close before dismissing the picker beneath it.
    time.sleep(0.6)
    keys("Escape")
    time.sleep(0.6)
    page("Timer")
    look("Pause", BUTTONS)
    page("Phones and displays")
    press("Add…")
    look("Create Code", BUTTONS)
    picture("15-add-display")
    keys("Escape")

    settings("windowminimize")
    time.sleep(7)
    picture("16-kiosk-running")
    settings("windowactivate")
    # Giving up control must leave Emergency Hold available.
    page("Accounts")
    press("Enable")
    look("Disable…", BUTTONS)
    page("Timer")
    activate("Take control")
    activate("Release control")
    look("Take control", BUTTONS)
    press("Emergency Hold")
    look("Release Hold…", BUTTONS)
    settings("windowminimize")
    look("Emergency hold", exact=False)
    picture("17-kiosk-hold")

    # The running app: only /api, only TLS, post-quantum when offered.
    subprocess.run(["node", os.path.join(os.path.dirname(__file__), "listener.js"), "18443"], check=True)
    stop(kiosk)

    # The same saved timer in a Spanish locale. The host draws the hold
    # message, GTK names the controls and the imported item keeps its title.
    kiosk = start(LANGUAGE="es_MX:en")
    look("Pausa de emergencia · Espera", exact=False)
    look("Welcome", exact=False)
    keys("Escape")
    press("Ajustes")
    look("Quitar pausa…", BUTTONS)
    look("Tomar el control", BUTTONS)
    picture("17-es-timer")
    page("ProPresenter")
    look("Al iniciar el elemento · Ejecutar macro · Welcome")
    page("Teléfonos y pantallas")
    look("Mostrar código en las pantallas", BUTTONS)
    stop(kiosk)

    # A restart keeps the sign-in, the service and the hold.
    # As a dedicated kiosk with a TV and an updater, using stand-ins for both.
    for name, script in (("cec-client", CEC), ("nmcli", NMCLI)):
        with open(os.path.join(tools, name), "w") as file:
            file.write("#!/bin/sh\n" + script + "\n")
        os.chmod(os.path.join(tools, name), 0o755)
    dedicated = {"SERVICE_TIMER_DEDICATED": "1", "SERVICE_TIMER_QA_NETWORK": cards, "PATH": tools + ":" + os.environ["PATH"]}
    network("eth0 192.0.2.4")
    kiosk = start(**dedicated)
    look("Emergency hold", exact=False)
    keys("Escape")
    press("Settings")
    page("This computer")
    look("The TV is off", exact=False)
    look("Restart at", exact=False)
    picture("18-dedicated-computer")

    # The rule survives a restart. Reclaim control before resuming playback.
    page("Timer")
    activate("Take control")
    look("Release control", BUTTONS)
    press("Release Hold…")
    activate("Release Hold")
    look("Emergency Hold", BUTTONS)
    press("Start")
    look("Pause", BUTTONS)
    # The network goes away while a service runs.
    settings("windowminimize")
    network("bluetooth")
    look("No network", exact=False, seconds=90)
    look("Code to scan", exact=False, seconds=90)
    time.sleep(6)
    picture("19-running-without-network")
    # Bluetooth stops too, so the kiosk opens its hotspot.
    network()
    time.sleep(10)
    picture("20-running-with-hotspot")
    network("eth0 192.0.2.4")
    look("Connected", exact=False)
    stop(kiosk)

    # A new kiosk with no network.
    network("bluetooth")
    kiosk = start(folder=new, **dedicated)
    look("Looking for a network", exact=False)
    look("Bluetooth must be on", exact=False, seconds=60)
    picture("21-new-kiosk-bluetooth")
    network()
    look("Scan the first code", exact=False)
    picture("22-new-kiosk-hotspot")
    press("Sign In on This Computer")
    look("Create the administrator")
    write("Username", "admin")
    write("Password (at least 8 characters)", password)
    write("Confirm password", password)
    press("Continue")
    press("Not Now")
    look("No network", exact=False)
    time.sleep(6)
    picture("23-no-network-hotspot")
    stop(kiosk)
    network("bluetooth")
    kiosk = start(folder=new, **dedicated)
    look("Bluetooth must be on", exact=False, seconds=60)
    time.sleep(6)
    picture("24-no-network-bluetooth")
    stop(kiosk)
    network()
    kiosk = start(folder=new, SERVICE_TIMER_SETUP="off", **dedicated)
    look("Connect an Ethernet cable", exact=False)
    picture("25-no-network-no-setup")
    stop(kiosk)
    # Every other computer has its own settings for this.
    kiosk = start(folder=new, SERVICE_TIMER_QA_NETWORK=cards)
    look("system settings", exact=False)
    picture("26-desktop-no-network")
    stop(kiosk)
    print("The app works.")
finally:
    kiosk.kill()
    for folder in (data, new, tools):
        shutil.rmtree(folder, ignore_errors=True)
