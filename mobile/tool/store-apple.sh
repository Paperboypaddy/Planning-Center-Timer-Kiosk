#!/usr/bin/env bash
# Archives one Apple app, signs it for TestFlight and uploads it.
#   store-apple.sh <phone|tv> <build number> [--no-upload]
# Needs the Apple Distribution certificate in the keychain, and the App Store
# profiles in $PROFILES. Uploading also needs APP_STORE_KEY_ID,
# APP_STORE_ISSUER_ID and AuthKey_<id>.p8 in $API_PRIVATE_KEYS_DIR.
set -euo pipefail
app="$1" number="$2" upload="${3:-}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

case "$app" in
  phone) prefix=com.paperboypaddy.servicetimer platform=iOS ;;
  tv) prefix=com.paperboypaddy.servicetimer.tv platform=tvOS ;;
  *) echo "Use phone or tv." >&2; exit 2 ;;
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
for file in "$PROFILES"/*.mobileprovision; do
  security cms -D -i "$file" > "$work/profile.plist" 2> /dev/null
  identifier="$(plist 'Print :Entitlements:application-identifier' "$work/profile.plist")"
  bundle="${identifier#*.}" uuid="$(plist 'Print :UUID' "$work/profile.plist")"
  [[ "$bundle" == com.paperboypaddy.servicetimer* ]] || continue
  if [[ "$app" == tv ]]; then [[ "$bundle" == "$prefix" ]] || continue; else [[ "$bundle" != *.tv ]] || continue; fi
  team="${identifier%%.*}"
  [[ -e "$installed/$uuid.mobileprovision" ]] || cp "$file" "$installed/$uuid.mobileprovision"
  echo "PROFILE_${bundle//[^A-Za-z0-9]/_} = $uuid" >> "$settings"
  plist "Add :provisioningProfiles:$bundle string $uuid" "$options"
done
[[ -n "$team" ]] || { echo "No profile for $prefix in $PROFILES." >&2; exit 1; }
plist "Add :teamID string $team" "$options"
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
  project=(-project tvos/ServiceTimerTV.xcodeproj -scheme ServiceTimerTV)
fi
XCODE_XCCONFIG_FILE="$settings" xcodebuild -quiet "${project[@]}" -configuration Release -destination "generic/platform=$platform" \
  -archivePath "$work/app.xcarchive" -derivedDataPath "$work/build" ENABLE_USER_SCRIPT_SANDBOXING=NO archive
xcodebuild -quiet -exportArchive -archivePath "$work/app.xcarchive" -exportOptionsPlist "$options" -exportPath "$work/out"
ipa="$(ls "$work"/out/*.ipa)"

# Apple refuses an upload whose parts have different build numbers.
ditto -x -k "$ipa" "$work/ipa"
codesign --verify --deep --strict "$work"/ipa/Payload/*.app
while IFS= read -r info; do
  found="$(plist 'Print :CFBundleVersion' "$info")"
  [[ "$found" == "$number" ]] || { echo "$info has build number $found, not $number." >&2; exit 1; }
done < <(find "$work/ipa/Payload" \( -path '*.app/Info.plist' -o -path '*.appex/Info.plist' \) -not -path '*.bundle/*' -not -path '*.framework/*')
echo "Signed $prefix $number."

[[ "$upload" != --no-upload ]] || exit 0
xcrun altool --upload-package "$ipa" --api-key "$APP_STORE_KEY_ID" --api-issuer "$APP_STORE_ISSUER_ID"
