#!/bin/sh
# AntiGem in your browser (AntiGem web): install, or update to the newest version. Installs the `antigem` command.
#
#   curl -fsSL https://raw.githubusercontent.com/antigem/antigem_vscode_extension/master/install-web.sh | sh
#
# Then run `antigem` in a project folder and open the link it prints. Newer versions download by themselves and
# start the next time it starts (antigem --auto-update off turns that off).
# Needs Node.js 20 or newer. Linux and macOS (x64 / arm64), Termux on Android (arm64); Windows: install-web.ps1.
# Settings: ANTIGEM_WEB_HOME (default ~/.antigem-web), ANTIGEM_WEB_BIN (default ~/.local/bin; Termux: $PREFIX/bin),
#           ANTIGEM_WEB_VERSION (a release tag such as v0.3.1; default: the latest release),
#           ANTIGEM_WEB_TARBALL (install this antigem-web-<os>-<arch>.tar.gz instead of downloading one).
set -eu

REPO="${ANTIGEM_WEB_REPO:-antigem/antigem_vscode_extension}"
APP_HOME="${ANTIGEM_WEB_HOME:-$HOME/.antigem-web}"
BIN_DIR="${ANTIGEM_WEB_BIN:-}"
WANT="${ANTIGEM_WEB_VERSION:-latest}"
FORCE=0
for a in "$@"; do
  case "$a" in
    --force) FORCE=1 ;;
  esac
done

say() { printf '%s\n' "$*"; }
fail() {
  printf 'antigem: %s\n' "$*" >&2
  exit 1
}

# ---- what this computer is
case "$(uname -s)" in
  Linux) OS=linux ;;
  Darwin) OS=darwin ;;
  *) fail "this installer is for Linux and macOS (found $(uname -s)). On Windows, in PowerShell: irm https://raw.githubusercontent.com/$REPO/master/install-web.ps1 | iex" ;;
esac
# Android: Termux only (its own Linux-like folder, $PREFIX); the AntiGem app is the full phone version. A phone is known
# by where the person is: every Android app's files (Termux's too) live under /data/data or /data/user. (`uname -o`
# says Android only with Termux's own uname first on the PATH; Android's says Toybox.)
on_android() {
  [ "$(uname -o 2>/dev/null || true)" = Android ] && return 0
  case "${PREFIX:-}|${HOME:-}|$(pwd)" in */data/data/* | */data/user/*) return 0 ;; esac
  return 1
}
TERMUX=0
if [ "$OS" = linux ] && on_android; then
  if [ -z "${PREFIX:-}" ] || [ ! -d "$PREFIX/bin" ]; then fail "on Android, run this in Termux (or use the AntiGem app)."; fi
  OS=android
  TERMUX=1
fi
case "$(uname -m)" in
  x86_64 | amd64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) fail "no build for this processor ($(uname -m))." ;;
esac
if [ "$TERMUX" = 1 ] && [ "$ARCH" != arm64 ]; then fail "in Termux, only 64-bit ARM phones are supported (found $(uname -m))."; fi
TARGET="$OS-$ARCH"
# where the antigem command goes (Termux: its bin folder, always on the PATH); scripts start with this shell
if [ -z "$BIN_DIR" ]; then
  if [ "$TERMUX" = 1 ]; then BIN_DIR="$PREFIX/bin"; else BIN_DIR="$HOME/.local/bin"; fi
fi
if [ "$TERMUX" = 1 ]; then SH="$PREFIX/bin/sh"; else SH=/bin/sh; fi

# ---- Node.js 20+
if [ "$TERMUX" = 1 ]; then NODE_HINT="pkg install nodejs"; else NODE_HINT="https://nodejs.org (or your package manager)"; fi
command -v node >/dev/null 2>&1 || fail "Node.js 20 or newer is needed: $NODE_HINT, then run this again."
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
[ "$NODE_MAJOR" -ge 20 ] 2>/dev/null || fail "Node.js 20 or newer is needed (found $(node -v 2>/dev/null)). Update it, then run this again."

# ---- download tool
if command -v curl >/dev/null 2>&1; then
  get() { curl -fsSL "$1"; }
  download() { curl -fL --progress-bar -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  get() { wget -qO- "$1"; }
  download() { wget -q --show-progress -O "$2" "$1"; }
else
  fail "curl or wget is needed."
fi

# ---- which version
INSTALLED=""
if [ -f "$APP_HOME/app/package.json" ]; then
  INSTALLED=$(node -p "require(process.argv[1]).version" "$APP_HOME/app/package.json" 2>/dev/null || true)
fi
TMP=$(mktemp -d 2>/dev/null || mktemp -d -t antigem-web)
trap 'rm -rf "$TMP"' EXIT INT TERM

# ANTIGEM_WEB_TARBALL: a package already on this computer (no download; offline installs, tests)
LOCAL="${ANTIGEM_WEB_TARBALL:-}"
if [ -n "$LOCAL" ]; then
  [ -f "$LOCAL" ] || fail "no such file: $LOCAL"
  cp "$LOCAL" "$TMP/app.tar.gz"
else
  if [ "$WANT" = latest ]; then
    TAG=$(get "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1 || true)
    [ -n "$TAG" ] || fail "no release found at https://github.com/$REPO/releases (or GitHub could not be reached)."
  else
    TAG="$WANT"
  fi
  if [ -n "$INSTALLED" ] && [ "$INSTALLED" = "${TAG#v}" ] && [ "$FORCE" = 0 ]; then
    say "AntiGem web $INSTALLED is already the newest version. (--force installs it again)"
    exit 0
  fi
  URL="https://github.com/$REPO/releases/download/$TAG/antigem-web-$TARGET.tar.gz"
  say "Downloading AntiGem web ${TAG#v} ($TARGET)"
  download "$URL" "$TMP/app.tar.gz" || fail "download failed: $URL"
  # the SHA-256 the release lists
  SUMS=$(get "https://github.com/$REPO/releases/download/$TAG/SHA256SUMS.txt" 2>/dev/null || true)
  WANT_SHA=$(printf '%s\n' "$SUMS" | awk -v f="antigem-web-$TARGET.tar.gz" '$2 == f || $2 == "*" f { print $1; exit }')
  if [ -n "$WANT_SHA" ]; then
    GOT_SHA=""
    if command -v sha256sum >/dev/null 2>&1; then GOT_SHA=$(sha256sum "$TMP/app.tar.gz" | awk '{ print $1 }')
    elif command -v shasum >/dev/null 2>&1; then GOT_SHA=$(shasum -a 256 "$TMP/app.tar.gz" | awk '{ print $1 }'); fi
    if [ -n "$GOT_SHA" ] && [ "$GOT_SHA" != "$WANT_SHA" ]; then fail "the download does not match its SHA-256; try again."; fi
  else
    say "(this release has no SHA256SUMS.txt: the download is not checked)"
  fi
fi
mkdir -p "$TMP/x"
tar -xzf "$TMP/app.tar.gz" -C "$TMP/x" || fail "the download is damaged; try again."
[ -f "$TMP/x/antigem-web-$TARGET/dist/web-server.js" ] || fail "this package is not AntiGem web for $TARGET."
NEW_VERSION=$(node -p "require(process.argv[1]).version" "$TMP/x/antigem-web-$TARGET/package.json" 2>/dev/null || echo "?")
if [ -n "$INSTALLED" ]; then say "Updating AntiGem web $INSTALLED -> $NEW_VERSION"; else say "Installing AntiGem web $NEW_VERSION"; fi

# ---- put it in place (the old version is replaced only once the new one is unpacked)
mkdir -p "$APP_HOME"
rm -rf "$APP_HOME/app.new" "$APP_HOME/app.old"
mv "$TMP/x/antigem-web-$TARGET" "$APP_HOME/app.new"
[ -d "$APP_HOME/app" ] && mv "$APP_HOME/app" "$APP_HOME/app.old"
mv "$APP_HOME/app.new" "$APP_HOME/app"
rm -rf "$APP_HOME/app.old"
chmod +x "$APP_HOME/app/bin/"* 2>/dev/null || true
# macOS: files from the internet are quarantined; the bridge program must be allowed to run
if [ "$OS" = darwin ]; then xattr -dr com.apple.quarantine "$APP_HOME/app" 2>/dev/null || true; fi

# a version AntiGem downloaded by itself earlier is older than (or the same as) this one: not switched to later
rm -rf "$APP_HOME/app.next" "$APP_HOME/update"

# ---- the antigem command (written to a new file, then renamed: a running copy keeps reading its old file)
mkdir -p "$BIN_DIR"
{
  printf '#!%s\n' "$SH"
  printf '# AntiGem in your browser: antigem --help | antigem update | antigem uninstall\n'
  printf 'APP_HOME="${ANTIGEM_WEB_HOME:-%s}"\n' "$APP_HOME"
  printf 'REPO="%s"\n' "$REPO"
  cat <<'EOF'
case "${1:-}" in
  update)
    shift
    URL="https://raw.githubusercontent.com/$REPO/master/install-web.sh"
    if command -v curl >/dev/null 2>&1; then exec sh -c 'curl -fsSL "$0" | sh -s -- "$@"' "$URL" "$@"
    else exec sh -c 'wget -qO- "$0" | sh -s -- "$@"' "$URL" "$@"; fi
    ;;
  uninstall)
    rm -rf "$APP_HOME/app" "$APP_HOME/app.next" "$APP_HOME/update"
    rm -f "$0"
    echo "AntiGem web removed. Its settings stay in $APP_HOME/state (delete that folder to remove them too)."
    exit 0
    ;;
esac
command -v node >/dev/null 2>&1 || { echo "antigem needs Node.js 20 or newer: https://nodejs.org" >&2; exit 1; }

# A newer version AntiGem downloaded by itself (app.next; .ready is written last, so it is complete): use it from now on.
switch_to_next() {
  [ -f "$APP_HOME/app.next/.ready" ] || return 0
  v=$(cat "$APP_HOME/app.next/.ready" 2>/dev/null)
  rm -rf "$APP_HOME/app.old"
  if [ -d "$APP_HOME/app" ] && ! mv "$APP_HOME/app" "$APP_HOME/app.old"; then return 0; fi
  if mv "$APP_HOME/app.next" "$APP_HOME/app"; then
    rm -f "$APP_HOME/app/.ready"
    rm -rf "$APP_HOME/app.old"
    chmod +x "$APP_HOME/app/bin/"* 2>/dev/null
    if [ "$(uname -s)" = Darwin ]; then xattr -dr com.apple.quarantine "$APP_HOME/app" 2>/dev/null; fi
    echo "AntiGem web was updated to $v."
  elif [ -d "$APP_HOME/app.old" ]; then
    mv "$APP_HOME/app.old" "$APP_HOME/app"
  fi
  return 0
}

# Ctrl+C reaches AntiGem itself, which stops cleanly; this script only waits for it
trap ':' INT
while :; do
  switch_to_next
  [ -f "$APP_HOME/app/dist/web-server.js" ] || { echo "AntiGem web is not installed in $APP_HOME/app: run antigem update" >&2; exit 1; }
  ANTIGEM_WEB_HOME="$APP_HOME" ANTIGEM_WEB_INSTALLED=1 node "$APP_HOME/app/dist/web-server.js" "$@"
  code=$?
  # 75 = "Restart now" in the page: switch to the downloaded version and start again
  [ "$code" -eq 75 ] || exit "$code"
done
EOF
} > "$BIN_DIR/antigem.new"
chmod +x "$BIN_DIR/antigem.new"
mv -f "$BIN_DIR/antigem.new" "$BIN_DIR/antigem"

# ---- where everything is, and the PATH (shell files are left alone: the person adds it where they want)
tild() { case "$1" in "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;; *) printf '%s' "$1" ;; esac; }
say ""
say "AntiGem web $NEW_VERSION is installed."
say "  Command:   $(tild "$BIN_DIR/antigem")"
say "  Program:   $(tild "$APP_HOME/app")"
say "  Settings:  $(tild "$APP_HOME/state")"
say ""
case ":$PATH:" in
  *":$BIN_DIR:"*)
    say "Start it in a project folder:  antigem"
    ;;
  *)
    case "$BIN_DIR" in "$HOME"/*) DIR_EXPR="\$HOME${BIN_DIR#"$HOME"}" ;; *) DIR_EXPR="$BIN_DIR" ;; esac
    say "$(tild "$BIN_DIR") is not on your PATH, so typing just 'antigem' does not work yet. Add it once:"
    case "$(basename "${SHELL:-sh}")" in
      zsh) say "  echo 'export PATH=\"$DIR_EXPR:\$PATH\"' >> ~/.zshrc" ;;
      bash)
        if [ "$OS" = darwin ]; then say "  echo 'export PATH=\"$DIR_EXPR:\$PATH\"' >> ~/.bash_profile"
        else say "  echo 'export PATH=\"$DIR_EXPR:\$PATH\"' >> ~/.bashrc"; fi
        ;;
      fish) say "  fish_add_path $DIR_EXPR" ;;
      *) say "  put  export PATH=\"$DIR_EXPR:\$PATH\"  in your shell's startup file (for example ~/.profile)" ;;
    esac
    say "then open a new terminal. Until then, start it with:  $(tild "$BIN_DIR/antigem")"
    ;;
esac
say "Newer versions download by themselves and start the next time you start it."
if [ -n "$INSTALLED" ]; then say "If it is running now, stop it (Ctrl+C) and start it again to use the new version."; fi
