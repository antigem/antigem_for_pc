#!/usr/bin/env bash
# Build the Go bridge for every supported 64-bit platform.
# Requires: Go toolchain (CGO disabled, so cross-compilation works on any host).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p bin

# The bridge is the AntiGem app's own (agy_ide_bridge, next to this folder in the app repo): one source for the phone,
# servers and VS Code. ANTIGEM_BRIDGE_SRC points elsewhere when needed.
SRC="${ANTIGEM_BRIDGE_SRC:-$ROOT/../agy_ide_bridge}"
if [ ! -f "$SRC/main.go" ]; then
  echo "bridge source not found at $SRC (set ANTIGEM_BRIDGE_SRC)" >&2
  exit 1
fi
SRC="$(cd "$SRC" && pwd)"
# the bridge reports the app's version, like the app's own build (agy_ide_bridge/pkg/buildinfo)
if [ -f "$SRC/../version.json" ]; then
  cmp -s "$SRC/../version.json" "$SRC/pkg/buildinfo/version.json" || cp "$SRC/../version.json" "$SRC/pkg/buildinfo/version.json"
fi
echo "==> bridge source: $SRC"

# GOOS GOARCH -> VS Code target name
targets=(
  "linux   amd64  linux-x64"
  "linux   arm64  linux-arm64"
  "darwin  amd64  darwin-x64"
  "darwin  arm64  darwin-arm64"
  "windows amd64  win32-x64"
  # Termux on Android phones (antigem-web only; the VSIX never ships it), built like the app's own phone bridge
  "android arm64  android-arm64"
)

for entry in "${targets[@]}"; do
  read -r goos goarch target <<< "$entry"
  out="bin/antigem-bridge-${target}"
  if [ "$goos" = "windows" ]; then out="${out}.exe"; fi
  echo "==> building ${out} (${goos}/${goarch})"
  (cd "$SRC" && CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" \
    go build -trimpath -ldflags="-s -w" -o "$ROOT/${out}" .)
done

echo "==> all 64-bit bridge binaries built in bin/"
ls -lh bin/antigem-bridge-*