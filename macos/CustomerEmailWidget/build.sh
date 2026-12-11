#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${1:-$HOME/Library/Application Support/CustomerEmailAgent}"
BIN_DIR="$OUT_DIR/bin"
APP_DIR="$OUT_DIR/CustomerEmailWidget.app"
MACOS_DIR="$APP_DIR/Contents/MacOS"

mkdir -p "$BIN_DIR" "$MACOS_DIR"

sources=("$ROOT"/Sources/*.swift)
/usr/bin/swiftc -O -parse-as-library \
  -target arm64-apple-macos13.0 \
  -sdk "$(xcrun --show-sdk-path)" \
  -framework AppKit -framework SwiftUI -framework Foundation \
  -o "$BIN_DIR/CustomerEmailWidget" \
  "${sources[@]}"

cp "$BIN_DIR/CustomerEmailWidget" "$MACOS_DIR/CustomerEmailWidget"
cat > "$APP_DIR/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>CustomerEmailWidget</string>
  <key>CFBundleIdentifier</key>
  <string>com.miguoliang.customeremail.widget</string>
  <key>CFBundleName</key>
  <string>CustomerEmailWidget</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST
