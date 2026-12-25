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
password = "synthetic-pass-1"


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


def start(*args, **extra):
    env = {**os.environ, "SERVICE_TIMER_QA_DATA": data, "SERVICE_TIMER_QA_SYNTHETIC_PCO": "1", "SERVICE_TIMER_PORTS": "18443", **extra}
    return subprocess.Popen([app, *args], env=env)


def stop(process):
    process.terminate()
    assert process.wait(15) == 0, "The app did not end cleanly"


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
            ("Accounts", "Add an Account…"),
            ("This computer", "Version"),
        ],
        9,
    ):
        page(name)
        look(expect)
        picture(f"{number:02}-{name.lower().replace(' ', '-')}")

    page("Services")
    press("Add from Planning Center")
    look("Choose a service")
    picture("14-add-service")
    keys("Escape")
    page("Phones and displays")
    press("Add…")
    look("Create Code", BUTTONS)
    picture("15-add-display")
    keys("Escape")

    subprocess.run(["xdotool", "search", "--name", "^Service Timer$", "windowactivate"], check=True)
    time.sleep(7)
    look("Countdown", exact=False)
    picture("16-kiosk-running")
    subprocess.run(["xdotool", "search", "--name", "^Service Timer Settings$", "windowactivate"], check=True)
    page("Timer")
    press("Emergency Hold")
    look("Release Hold…", BUTTONS)
    subprocess.run(["xdotool", "search", "--name", "^Service Timer$", "windowactivate"], check=True)
    look("Emergency hold", exact=False)
    picture("17-kiosk-hold")

    # The running app: only /api, only TLS, post-quantum when offered.
    subprocess.run(["node", os.path.join(os.path.dirname(__file__), "listener.js"), "18443"], check=True)
    stop(kiosk)

    # A restart keeps the sign-in, the service and the hold.
    # As a dedicated kiosk with a TV and an updater, using stand-ins for both.
    tools = tempfile.mkdtemp(prefix="service-timer-tools-")
    with open(os.path.join(tools, "cec-client"), "w") as file:
        file.write("#!/bin/sh\ncat > /dev/null\necho 'power status: standby'\n")
    os.chmod(os.path.join(tools, "cec-client"), 0o755)
    kiosk = start(SERVICE_TIMER_DEDICATED="1", PATH=tools + ":" + os.environ["PATH"])
    look("Emergency hold", exact=False)
    keys("Escape")
    press("Settings")
    page("This computer")
    look("The TV is off", exact=False)
    look("Restart at", exact=False)
    picture("18-dedicated-computer")
    stop(kiosk)
    print("The app works.")
finally:
    kiosk.kill()
    shutil.rmtree(data, ignore_errors=True)
