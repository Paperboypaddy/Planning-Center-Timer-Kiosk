#!/usr/bin/env bash
# Archives one Apple app, signs it for TestFlight and uploads it.
#   store-apple.sh <phone|tv|mac-kiosk|mac-remote> <build number> [--no-upload | --validate]
# --validate only asks Apple to check the package.
# Needs the Apple Distribution certificate in the keychain, for a Mac app also
# the Mac installer certificate, and the App Store profiles in $PROFILES. Uploading also needs APP_STORE_KEY_ID,
# APP_STORE_ISSUER_ID and AuthKey_<id>.p8 in $API_PRIVATE_KEYS_DIR.
set -euo pipefail
app="$1" number="$2" upload="${3:-}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

case "$app" in
  phone) prefix=com.paperboypaddy.servicetimer platform=iOS ;;
  tv) prefix=com.paperboypaddy.servicetimer.tv platform=tvOS ;;
  # The Mac apps share the App Store entries of the Apple TV and the iPhone app.
  mac-kiosk) prefix=com.paperboypaddy.servicetimer.tv platform=macOS ;;
  mac-remote) prefix=com.paperboypaddy.servicetimer platform=macOS ;;
  *) echo "Use phone, tv, mac-kiosk or mac-remote." >&2; exit 2 ;;
esac

# Every target finds its own profile by its bundle id. These settings win over
# the project's, which are for unsigned builds.
settings="$work/signing.xcconfig" options="$work/export.plist"
installed="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
mkdir -p "$installed"
plist() { /usr/libexec/PlistBuddy -c "$1" "$2"; }
plist 'Add :method string app-store-connect' "$options" > /dev/null
plist 'Add :signingStyle string manual' "$options"
plist 'Add :provisioningProfiles dict' "$options"
team=""
for file in "$PROFILES"/*provision*; do
  security cms -D -i "$file" > "$work/profile.plist" 2> /dev/null
  mac="$(plist 'Print :Platform' "$work/profile.plist" | grep -c OSX || true)"
  [[ "$mac" == "$([[ "$platform" == macOS ]] && echo 1 || echo 0)" ]] || continue
  [[ "$mac" == 1 ]] && key=com.apple.application-identifier || key=application-identifier
  identifier="$(plist "Print :Entitlements:$key" "$work/profile.plist")"
  bundle="${identifier#*.}" uuid="$(plist 'Print :UUID' "$work/profile.plist")"
  [[ "$bundle" == com.paperboypaddy.servicetimer* ]] || continue
  # Only the iPhone app has parts with their own profiles.
  [[ "$bundle" == "$prefix" || "$app" == phone && "$bundle" != *.tv ]] || continue
  team="${identifier%%.*}"
  [[ -e "$installed/$uuid.${file##*.}" ]] || cp "$file" "$installed/$uuid.${file##*.}"
  echo "PROFILE_${bundle//[^A-Za-z0-9]/_} = $uuid" >> "$settings"
  plist "Add :provisioningProfiles:$bundle string $uuid" "$options"
done
[[ -n "$team" ]] || { echo "No profile for $prefix in $PROFILES." >&2; exit 1; }
plist "Add :teamID string $team" "$options"
[[ "$platform" != macOS ]] || plist 'Add :installerSigningCertificate string 3rd Party Mac Developer Installer' "$options"
cat >> "$settings" <<XCCONFIG
CODE_SIGNING_ALLOWED = YES
CODE_SIGNING_REQUIRED = YES
CODE_SIGN_STYLE = Manual
CODE_SIGN_IDENTITY = Apple Distribution
DEVELOPMENT_TEAM = $team
PROVISIONING_PROFILE_SPECIFIER = \$(PROFILE_\$(PRODUCT_BUNDLE_IDENTIFIER:c99extidentifier))
CURRENT_PROJECT_VERSION = $number
XCCONFIG

if [[ "$app" == phone ]]; then
  cd "$root/mobile"
  flutter build ios --release --no-codesign --config-only --build-number "$number"
  project=(-workspace ios/Runner.xcworkspace -scheme Runner)
else
  cd "$root"
  case "$app" in
    tv) project=(-project tvos/ServiceTimerTV.xcodeproj -scheme ServiceTimerTV) ;;
    mac-kiosk) project=(-project macos/ServiceTimerMac.xcodeproj -scheme ServiceTimer) ;;
    mac-remote) project=(-project macos/ServiceTimerMac.xcodeproj -scheme ServiceTimerRemote) ;;
  esac
fi
XCODE_XCCONFIG_FILE="$settings" xcodebuild -quiet "${project[@]}" -configuration Release -destination "generic/platform=$platform" \
  -archivePath "$work/app.xcarchive" -derivedDataPath "$work/build" ENABLE_USER_SCRIPT_SANDBOXING=NO archive
xcodebuild -quiet -exportArchive -archivePath "$work/app.xcarchive" -exportOptionsPlist "$options" -exportPath "$work/out"
package="$(find "$work/out" -name '*.ipa' -o -name '*.pkg')"

# Apple refuses an upload whose parts have different build numbers.
if [[ "$platform" == macOS ]]; then
  pkgutil --check-signature "$package" > /dev/null
  pkgutil --expand-full "$package" "$work/ipa"
  bundle="$(find "$work/ipa" -name '*.app' -prune)"
  [[ "$(codesign -d --entitlements - --xml "$bundle" 2> /dev/null)" == *com.apple.security.app-sandbox* ]] || { echo "The app has no sandbox." >&2; exit 1; }
else
  ditto -x -k "$package" "$work/ipa"
  bundle="$(ls -d "$work"/ipa/Payload/*.app)"
fi
codesign --verify --deep --strict "$bundle"
while IFS= read -r info; do
  found="$(plist 'Print :CFBundleVersion' "$info")"
  [[ "$found" == "$number" ]] || { echo "$info has build number $found, not $number." >&2; exit 1; }
done < <(find "$bundle" \( -path '*.app/Info.plist' -o -path '*.appex/Info.plist' -o -path '*.app/Contents/Info.plist' \) -not -path '*.bundle/*' -not -path '*.framework/*')
echo "Signed $prefix $number."

[[ "$upload" != --no-upload ]] || exit 0
if [[ "$upload" == --validate ]]; then
  xcrun altool --validate-app "$package" --api-key "$APP_STORE_KEY_ID" --api-issuer "$APP_STORE_ISSUER_ID"
  exit
fi
xcrun altool --upload-package "$package" --api-key "$APP_STORE_KEY_ID" --api-issuer "$APP_STORE_ISSUER_ID"
