"""Offline audit of the December QR beta and Apple review artifacts. No uploads."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import re
import zipfile

PACKAGE = 'com.paperboypaddy.servicetimer'


def verify(path, expected):
    with path.open('rb') as artifact:
        sha = hashlib.sha256()
        for block in iter(lambda: artifact.read(1024 * 1024), b''):
            sha.update(block)
    if sha.hexdigest() != expected:
        raise ValueError(f'{path.name}: digest differs from recorded submission')
    with zipfile.ZipFile(path) as bundle:
        if bundle.testzip():
            raise ValueError(f'{path.name}: archive integrity failed')


def android(folder, report, filename, suffix, track, version):
    data = json.loads((folder / report).read_text())
    rows = [row for row in data.get('results', [data]) if row['track'] == track]
    if data['packageName'] != PACKAGE + suffix or len(rows) != 1:
        raise ValueError(f'{filename}: unexpected package or testing track')
    row = rows[0]
    if row['versionCode'] != version or row.get('trackStatus', row.get('status')) != 'completed':
        raise ValueError(f'{filename}: release differs from expected beta')
    verify(folder / filename, row['sha256'])
    print('PASS', filename, track, version)


def apple(folder, filename, label, suffixes, version, build):
    report = (folder / 'REVIEW-SUBMISSION.md').read_text()
    digest = re.search(r'Signed ' + label + r' IPA SHA-256 `([a-f0-9]{64})`', report)
    if not digest:
        raise ValueError(f'{filename}: missing recorded digest')
    verify(folder / filename, digest[1])
    with zipfile.ZipFile(folder / filename) as ipa:
        components = [plistlib.loads(ipa.read(name)) for name in ipa.namelist()
                      if re.search(r'\.(app|appex)/Info\.plist$', name)]
    found = sorted((p['CFBundleIdentifier'], p['CFBundleShortVersionString'], p['CFBundleVersion'])
                   for p in components)
    if found != sorted((PACKAGE + suffix, version, build) for suffix in suffixes):
        raise ValueError(f'{filename}: incompatible Apple components')
    print('PASS', label, version, build, len(found), 'components')


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('artifact_root', type=Path)
    root = args.parse_args().artifact_root
    qr = root / 'ServiceTimer-QR-Beta'
    review = root / 'ServiceTimer-Review-Beta'
    android(qr, 'PLAY-READBACK.json', 'ServiceTimer-0.7.1-8-phone.aab', '', 'internal', '8')
    android(qr, 'PLAY-READBACK.json', 'ServiceTimer-0.7.1-100008-wear.aab', '', 'wear:internal', '100008')
    android(qr, 'ANDROID-TV-PLAY-READBACK.json', 'ServiceTimerTV-0.1.0-1.aab', '.tv', 'internal', '1')
    apple(review, 'phone-signed/servicetimer.ipa', 'iPhone', ['', '.widget', '.watchkitapp'], '0.7.2', '9')
    apple(review, 'tv-signed-final/ServiceTimerTV.ipa', 'Apple TV', ['.tv'], '0.1.1', '2')
