#!/bin/sh
# Installs the Cocina Forever sync client on macOS and starts it at login (launchd).
#   sh install-macos.sh "/Applications/World of Warcraft/_forever_/WTF"
# The sync token is asked once (or taken from COCINA_SYNC_TOKEN) and kept in
# ~/.cocina-forever/config.json. Uninstall: sh install-macos.sh --uninstall
set -eu
LABEL="dev.marmibas.cocina-sync"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
APP="$HOME/.cocina-forever/app"
if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Desinstalado (la configuración sigue en ~/.cocina-forever)."
  exit 0
fi
WTF="${1:-/Applications/World of Warcraft/_forever_/WTF}"
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Instala Node.js 18 o superior: https://nodejs.org"; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$APP" "$HOME/Library/LaunchAgents"
chmod 700 "$HOME/.cocina-forever"
cp "$HERE/lib.mjs" "$HERE/cocina-sync.mjs" "$APP/"
"$NODE" "$APP/cocina-sync.mjs" setup --wtf "$WTF"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$APP/cocina-sync.mjs</string>
    <string>watch</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$HOME/.cocina-forever/sync.log</string>
  <key>StandardErrorPath</key><string>$HOME/.cocina-forever/sync.log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Listo: se sincroniza solo. Registro: ~/.cocina-forever/sync.log"
