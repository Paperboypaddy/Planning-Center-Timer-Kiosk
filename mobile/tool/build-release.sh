#!/usr/bin/env bash
# Compile production artifacts only. Signing and distribution are separate steps.
set -euo pipefail
cd "$(dirname "$0")/.."
target=${1:-all}
case "$target" in
  all|android|apple) ;;
  *) echo "Usage: $0 [all|android|apple]" >&2; exit 2 ;;
esac
if [[ "$target" == apple && "$(uname)" != Darwin ]]; then
  echo "Apple builds require macOS and Xcode." >&2
  exit 1
fi
(cd .. && npm ci --include=dev)
flutter pub get --enforce-lockfile
if [[ "$target" != apple ]]; then
  # Flutter creates the Gradle wrapper and regenerates the release plugin list.
  flutter build appbundle --release
  (cd android && ./gradlew :tv:bundleRelease :wear:bundleRelease)
fi
if [[ "$target" != android && "$(uname)" == Darwin ]]; then
  flutter build ios --release --no-codesign
  (cd .. && xcodebuild -project tvos/ServiceTimerTV.xcodeproj -scheme ServiceTimerTV \
    -configuration Release -destination 'generic/platform=tvOS' \
    -archivePath "$PWD/mobile/build/ServiceTimerTV.xcarchive" CODE_SIGNING_ALLOWED=NO archive)
fi
