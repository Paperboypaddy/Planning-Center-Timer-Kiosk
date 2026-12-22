#!/usr/bin/env python3
"""Seed a disposable local Android emulator with synthetic Java preview data."""
import argparse
import base64
import hashlib
from pathlib import Path
import re
import ssl
import subprocess
import xml.etree.ElementTree as ET


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("device", help="Android emulator ID (emulator-NNNN)")
    args = parser.parse_args()
    if not re.fullmatch(r"emulator-\d+", args.device):
        parser.error("Use a disposable Android emulator, without real kiosk data.")

    package = "com.paperboypaddy.servicetimer"
    adb = ["adb", "-s", args.device]
    cert = Path(__file__).resolve().parents[1] / "test/fixtures/kiosk1-cert.pem"
    der = ssl.PEM_cert_to_DER_cert(cert.read_text())
    identity = base64.b64encode(hashlib.sha256(der).digest()).decode("ascii")
    root = ET.Element("map")
    for key, value in [
        (f"paired:{identity}", "Synthetic legacy kiosk"),
        (f"url:{identity}", "https://127.0.0.1:18443"),
        (identity, "kiosk_session=synthetic_legacy_session"),
    ]:
        ET.SubElement(root, "string", {"name": key}).text = value
    data = ET.tostring(root, encoding="utf-8", xml_declaration=True)

    subprocess.run([*adb, "shell", "am", "force-stop", package], check=True)
    subprocess.run([*adb, "shell", "run-as", package, "mkdir", "-p", "shared_prefs"], check=True)
    # Never overwrite an existing nonempty session preference file.
    subprocess.run([
        *adb, "shell",
        f"run-as {package} sh -c 'test ! -s shared_prefs/session.xml && cat > shared_prefs/session.xml'",
    ], input=data, check=True)
    print("Synthetic Java pairing staged. Run the integration test with VERIFY_LEGACY_MIGRATION=true.")


if __name__ == "__main__":
    main()
