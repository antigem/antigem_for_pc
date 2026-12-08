#!/bin/sh
# AntiGem in your browser (AntiGem web): install, or update to the newest version. Installs the `antigem` command.
#
#   curl --connect-timeout 4 -fsSL https://raw.githubusercontent.com/antigem/antigem_vscode_extension/master/install-web.sh | sh
#
# Then run `antigem` in a project folder and open the link it prints. Newer versions download by themselves and
# start the next time it starts (antigem --auto-update off turns that off).
# Needs Node.js 20 or newer. Linux and macOS (x64 / arm64); Windows: install-web.ps1.
# Settings: ANTIGEM_WEB_HOME (default ~/.antigem-web), ANTIGEM_WEB_BIN (default ~/.local/bin),
#           ANTIGEM_WEB_VERSION (a release tag such as v0.3.1; default: the latest release),
#           ANTIGEM_WEB_TARBALL (install this antigem-web-<os>-<arch>.tar.gz instead of downloading one).
set -eu

REPO="${ANTIGEM_WEB_REPO:-antigem/antigem_vscode_extension}"
APP_HOME="${ANTIGEM_WEB_HOME:-$HOME/.antigem-web}"
BIN_DIR="${ANTIGEM_WEB_BIN:-$HOME/.local/bin}"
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
if [ "$OS" = linux ] && [ "$(uname -o 2>/dev/null || true)" = Android ]; then
  fail "on Android, use the AntiGem app instead."
fi
case "$(uname -m)" in
  x86_64 | amd64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) fail "no build for this processor ($(uname -m))." ;;
esac
TARGET="$OS-$ARCH"

# ---- Node.js 20+
command -v node >/dev/null 2>&1 || fail "Node.js 20 or newer is needed: https://nodejs.org (or your package manager), then run this again."
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
[ "$NODE_MAJOR" -ge 20 ] 2>/dev/null || fail "Node.js 20 or newer is needed (found $(node -v 2>/dev/null)). Update it, then run this again."

# ---- download tool
if command -v curl >/dev/null 2>&1; then
  get() { curl --connect-timeout 4 -fsSL "$1"; }
  download() { curl --connect-timeout 4 -fL --progress-bar -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  get() { wget --connect-timeout=4 -qO- "$1"; }
  download() { wget --connect-timeout=4 -q --show-progress -O "$2" "$1"; }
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
  printf '#!/bin/sh\n'
  printf '# AntiGem in your browser (also: agm): antigem [folder] runs it in the background | antigem --fg | antigem --ps | antigem --stop | antigem --update | antigem uninstall\n'
  printf 'APP_HOME="${ANTIGEM_WEB_HOME:-%s}"\n' "$APP_HOME"
  printf 'REPO="%s"\n' "$REPO"
  # this file (agm is a link to it): the background copy starts it again by this name
  printf 'SELF="%s"\n' "$BIN_DIR/antigem"
  cat <<'EOF'

[ -f "$SELF" ] || SELF="$0"

# ---- copies running in the background (the default): each in its own session (closing the terminal does not stop it).
# $BG/<pid>.log is what that copy printed; <pid> is its process group, so a stop reaches AntiGem like Ctrl+C does.
BG="$APP_HOME/state/bg"
# links printed to a terminal (links 1: stdout, links 2: stderr) become terminal hyperlinks (OSC 8): clickable even when
# a long line wraps; elsewhere, and in terminals without OSC 8, the plain text
ESC=$(printf '\033')
BEL=$(printf '\007')
links() { if [ -t "$1" ]; then sed "s|http://[^ ]*|${ESC}]8;;&${BEL}&${ESC}]8;;${BEL}|g"; else cat; fi; }
bg_alive() {
  kill -0 "$1" 2>/dev/null || return 1
  a=$(ps -p "$1" -o args= 2>/dev/null) || return 0
  case "$a" in *antigem*) return 0 ;; esac
  return 1
}
# the running ones (a file whose copy has stopped is removed)
bg_list() {
  for f in "$BG"/*.log; do
    [ -f "$f" ] || continue
    p=${f##*/}; p=${p%.log}
    case "$p" in *[!0-9]*) continue ;; esac
    if bg_alive "$p"; then echo "$p"; else rm -f "$f"; fi
  done
}
bg_link() { sed -n 's/^ *Open: *//p' "$BG/$1.log" 2>/dev/null | tail -n 1; }
bg_port() { bg_link "$1" | sed -n 's|^[a-z]*://[^/]*:\([0-9]*\)/.*|\1|p'; }
bg_print() {
  for p in $1; do
    echo "  port $(bg_port "$p")  PID $p  $(sed -n 's/^ *Project: *//p' "$BG/$p.log" 2>/dev/null | tail -n 1)"
    echo "    $(bg_link "$p")"
  done
}
bg_stop() {
  echo "Stopping AntiGem on port $(bg_port "$1") (PID $1)…"
  kill -s INT -- "-$1" 2>/dev/null || kill -s INT "$1" 2>/dev/null
  i=0
  while bg_alive "$1" && [ "$i" -lt 15 ]; do sleep 1; i=$((i + 1)); done
  if bg_alive "$1"; then
    kill -s TERM -- "-$1" 2>/dev/null || kill -s TERM "$1" 2>/dev/null
    sleep 3
    bg_alive "$1" && { kill -s KILL -- "-$1" 2>/dev/null || kill -s KILL "$1" 2>/dev/null; }
  fi
  rm -f "$BG/$1.log"
  echo "Stopped."
}

case "${1:-}" in
  ps|--ps|-ps|status|--status)
    pids=$(bg_list)
    if [ -z "$pids" ]; then
      echo "No AntiGem is running in the background. (Start one with: antigem)"
    else
      echo "AntiGem running in the background:"
      bg_print "$pids" | links 1
      echo "Stop one: antigem --stop <port>   all: antigem --stop all"
    fi
    exit 0
    ;;
  stop|--stop)
    want="${2:-}"
    pids=$(bg_list)
    if [ -z "$pids" ]; then
      echo "No AntiGem is running in the background. (One started in a terminal stops with Ctrl+C there.)"
      exit 0
    fi
    if [ -z "$want" ]; then
      set -- $pids
      if [ "$#" -gt 1 ]; then
        echo "Several are running:"
        bg_print "$pids" | links 1
        echo "Stop one: antigem --stop <port>   all: antigem --stop all"
        exit 1
      fi
      want=all
    fi
    found=0
    for p in $pids; do
      if [ "$want" = all ] || [ "$want" = "$p" ] || [ "$want" = "$(bg_port "$p")" ]; then bg_stop "$p"; found=1; fi
    done
    if [ "$found" = 0 ]; then
      echo "No background AntiGem with port or PID $want. Running:"
      bg_print "$pids" | links 1
      exit 1
    fi
    exit 0
    ;;
  update|--update)
    shift
    URL="https://raw.githubusercontent.com/$REPO/master/install-web.sh"
    if command -v curl >/dev/null 2>&1; then exec sh -c 'curl --connect-timeout 4 -fsSL "$0" | sh -s -- "$@"' "$URL" "$@"
    else exec sh -c 'wget --connect-timeout=4 -qO- "$0" | sh -s -- "$@"' "$URL" "$@"; fi
    ;;
  uninstall)
    for p in $(bg_list); do bg_stop "$p"; done
    rm -rf "$APP_HOME/app" "$APP_HOME/app.next" "$APP_HOME/update"
    # agm too, when it is this command's link
    agm="$(dirname "$SELF")/agm"
    [ -L "$agm" ] && [ "$(readlink "$agm")" = antigem ] && rm -f "$agm"
    rm -f "$SELF"
    echo "AntiGem web removed. Its settings stay in $APP_HOME/state (delete that folder to remove them too)."
    exit 0
    ;;
esac
command -v node >/dev/null 2>&1 || { echo "antigem needs Node.js 20 or newer: https://nodejs.org" >&2; exit 1; }

# ---- in the background by default: this command starts again in its own session (with --fg), waits for its link and
# prints it. --fg / --foreground (or ANTIGEM_WEB_FOREGROUND=1) runs it in this terminal (Ctrl+C stops it).
fg=0
bgasked=0
quick=0
port="${ANTIGEM_WEB_PORT:-1270}"
want_port=0
for a do
  shift
  case "$a" in
    --fg|--foreground) fg=1 ;;
    --bg|--background) bgasked=1 ;;
    *)
      case "$a" in -h|--help|--version|--key|--new-key|--auto-update) quick=1 ;; esac
      if [ "$want_port" = 1 ]; then port="$a"; want_port=0; fi
      case "$a" in --port) want_port=1 ;; --port=*) port="${a#--port=}" ;; esac
      set -- "$@" "$a"
      ;;
  esac
done
[ "${ANTIGEM_WEB_FOREGROUND:-}" = 1 ] && fg=1
if [ "$bgasked" = 1 ] && [ "$fg" = 0 ] && [ "$quick" = 0 ]; then
  echo "(--bg is not needed any more: antigem starts in the background by itself. antigem --fg keeps it in this terminal.)"
fi
if [ "$fg" = 0 ] && [ "$quick" = 0 ]; then
  # one is running on that port already: its link (a second one could not listen there)
  for p in $(bg_list); do
    [ "$(bg_port "$p")" = "$port" ] || continue
    echo
    echo "  AntiGem is already running in the background (PID $p)"
    echo
    echo "  Open:     $(bg_link "$p")" | links 1
    echo "  Project:  $(sed -n 's/^ *Project: *//p' "$BG/$p.log" 2>/dev/null | tail -n 1)"
    if [ -f "$APP_HOME/app.next/.ready" ]; then
      echo
      echo "  A newer version ($(cat "$APP_HOME/app.next/.ready" 2>/dev/null)) is downloaded: press Restart now in the page"
      echo "  (or antigem --stop, then antigem)."
    fi
    echo
    echo "  Another project: switch in the page (the project picker), or start a second one: antigem <folder> --port 1280"
    echo "  antigem --stop   stop it"
    echo
    exit 0
  done
  mkdir -p "$BG"
  new="$BG/new-$$.log"
  : > "$new"
  pid=$(node -e '
    const { spawn } = require("child_process");
    const fs = require("fs");
    const [cmd, log, ...args] = process.argv.slice(1);
    const out = fs.openSync(log, "a");
    const p = spawn("/bin/sh", [cmd, "--fg", ...args], { detached: true, stdio: ["ignore", out, out] });
    p.on("error", () => process.exit(1));
    if (!p.pid) process.exit(1);
    console.log(p.pid);
    p.unref();
  ' -- "$SELF" "$new" "$@") && [ -n "$pid" ] || { rm -f "$new"; echo "Could not start AntiGem in the background." >&2; exit 1; }
  log="$BG/$pid.log"
  mv -f "$new" "$log"
  i=0
  seen=0
  while :; do
    grep -q 'Ctrl+C' "$log" 2>/dev/null && break
    if grep -q '^ *Open: ' "$log" 2>/dev/null; then [ "$seen" = 1 ] && break; seen=1; fi
    if ! bg_alive "$pid"; then links 2 <"$log" >&2; rm -f "$log"; exit 1; fi
    i=$((i + 1))
    if [ "$i" -ge 90 ]; then
      echo "AntiGem has not printed its link after 90 s; it keeps starting in the background (antigem --ps; output: $log)." >&2
      exit 1
    fi
    sleep 1
  done
  sed '/Ctrl+C/d' "$log" | cat -s | links 1
  echo "  Running in the background (PID $pid): closing this terminal does not stop it."
  echo "  antigem --ps     list the ones running"
  echo "  antigem --stop   stop it (antigem --stop $(bg_port "$pid") when several run)"
  echo "  antigem --fg     run it in a terminal instead (Ctrl+C stops it)"
  echo
  exit 0
fi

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
restarted=""
while :; do
  switch_to_next
  [ -f "$APP_HOME/app/dist/web-server.js" ] || { echo "AntiGem web is not installed in $APP_HOME/app: run antigem update" >&2; exit 1; }
  # (after "Restart now" the page comes back by itself: the browser is not opened again)
  ANTIGEM_WEB_HOME="$APP_HOME" ANTIGEM_WEB_INSTALLED=1 ANTIGEM_WEB_RESTARTED="$restarted" node "$APP_HOME/app/dist/web-server.js" "$@"
  code=$?
  restarted=1
  # 75 = "Restart now" in the page: switch to the downloaded version and start again
  [ "$code" -eq 75 ] || exit "$code"
done
EOF
} > "$BIN_DIR/antigem.new"
chmod +x "$BIN_DIR/antigem.new"
mv -f "$BIN_DIR/antigem.new" "$BIN_DIR/antigem"
# agm: the same command, shorter to type (a link; an agm that is something else is left alone)
AGM=""
if [ -L "$BIN_DIR/agm" ] && [ "$(readlink "$BIN_DIR/agm")" = antigem ]; then AGM=1
elif [ ! -e "$BIN_DIR/agm" ] && [ ! -L "$BIN_DIR/agm" ] && ! command -v agm >/dev/null 2>&1; then ln -s antigem "$BIN_DIR/agm" && AGM=1
fi

# ---- where everything is, and the PATH (shell files are left alone: the person adds it where they want)
tild() { case "$1" in "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;; *) printf '%s' "$1" ;; esac; }
say ""
say "AntiGem web $NEW_VERSION is installed."
if [ -n "$AGM" ]; then say "  Command:   $(tild "$BIN_DIR/antigem") (or agm)"; else say "  Command:   $(tild "$BIN_DIR/antigem") (agm is taken by another program here)"; fi
say "  Program:   $(tild "$APP_HOME/app")"
say "  Settings:  $(tild "$APP_HOME/state")"
say ""
case ":$PATH:" in
  *":$BIN_DIR:"*)
    say "Start it in a project folder:  antigem    (it runs in the background: antigem --ps lists, antigem --stop stops; antigem --fg keeps it in the terminal)"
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
if [ -n "$INSTALLED" ]; then say "If it is running now, stop it (antigem --stop, or Ctrl+C for one started with --fg) and start it again to use the new version."; fi
