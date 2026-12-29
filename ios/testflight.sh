#!/bin/sh
# Builds Kite for TestFlight and the App Store: ios/testflight.sh <team ID> [build number]
# Info.plist tells Apple that no papers about encryption are needed (ITSAppUsesNonExemptEncryption). Kite uses standard
# algorithms, and those need papers only for the App Store in France. Check that for yourself before you offer the app there.
# Leaves Kite.ipa in ios/App/build/export. Upload it with Transporter, or with `xcrun altool --upload-app`.
set -e
cd "$(dirname "$0")/.."
team=${1:?Usage: ios/testflight.sh <team ID> [build number]}
build=${2:-$(date -u +%Y%m%d%H%M)}
out=ios/App/build
pnpm ios:sync
rm -rf "$out/Kite.xcarchive" "$out/export"
mkdir -p "$out"
# APP_STORE leaves out what Apple doesn't accept.
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -destination generic/platform=iOS -archivePath "$out/Kite.xcarchive" \
  -allowProvisioningUpdates DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic CURRENT_PROJECT_VERSION="$build" KITE_CONDITIONS=APP_STORE archive
cat > "$out/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>method</key><string>app-store-connect</string><key>teamID</key><string>$team</string><key>signingStyle</key><string>automatic</string><key>manageAppVersionAndBuildNumber</key><false/></dict></plist>
PLIST
xcodebuild -exportArchive -archivePath "$out/Kite.xcarchive" -exportPath "$out/export" -exportOptionsPlist "$out/export.plist" -allowProvisioningUpdates
ls "$out"/export/*.ipa
