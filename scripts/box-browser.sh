#!/bin/bash
# Puts the test browser on a cloud box, under $HOME (no root), and leaves what is already there.
# Usage: bash scripts/box-browser.sh blood|chromium      then tests start scripts/box-chrome.sh (CHROME_PATH)
#   Blood Browser with PixFray's fixes, and the two libraries it loads: ANGLE (WebGL, as in Chrome) and Wasmtime (WebAssembly)
#   Mesa's software Vulkan driver, for both browsers: it draws WebGL on the CPU faster than the SwiftShader in Chromium
set -euo pipefail
which="${1:?blood or chromium}"

# get <folder> <url> <sha256> <python: unpack the file f into the current folder>
get() {
  local to="$HOME/$1" tmp
  [ -d "$to" ] && return 0
  tmp=$(mktemp -d "$HOME/$1.XXXXXX")
  cd "$tmp"
  curl -fsSL --retry 3 --retry-all-errors -o download "$2"
  sha256sum -c - >/dev/null <<<"$3  download"
  python3 -I -c "$4" download
  rm download
  mv -T "$tmp" "$to" 2>/dev/null || rm -rf "$tmp" # another run was first
}

blood() {
  get blood-browser-2 https://github.com/nesszer/pixfray/releases/download/test-browser-2/blood-browser-linux-x64.tar.gz \
    45c8dde07f9106b9d5777e68fb5082da125cb37531c424b36eb31f9a198be692 '
import sys, tarfile
with tarfile.open(sys.argv[1]) as t:
    for m in t:
        if m.isfile():
            m.name = m.name.split("/")[-1]
            t.extract(m)'
}

# The libraries ship inside Electron; nothing else of it is kept.
angle() {
  get angle-41.0.0 https://github.com/electron/electron/releases/download/v41.0.0/electron-v41.0.0-linux-x64.zip \
    a28d5ab638fa065853c80d5f27ea9d7ec7f8621d9242200f747798c5ed3193d4 '
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
for n in z.namelist():
    if "/" not in n and (".so" in n or "icd" in n or n.startswith("LICENSE")):
        z.extract(n)'
}

wasmtime() {
  get wasmtime-52.0.1 https://github.com/bytecodealliance/wasmtime/releases/download/v52.0.1/wasmtime-v52.0.1-x86_64-linux-c-api.tar.xz \
    a700878350b2bd6ac51396504acb7c5ef89817dd8e72f9e8a7be5888396c65e2 '
import sys, tarfile
with tarfile.open(sys.argv[1]) as t:
    for m in t:
        m.name = m.name.split("/")[-1]
        if m.isfile() and m.name in ("libwasmtime.so", "LICENSE"):
            t.extract(m)'
}

# From Debian's own archive (apt checks its signatures), unpacked instead of installed.
mesa() {
  local to="$HOME/mesa-vulkan" tmp packages so
  [ -d "$to" ] && return 0
  tmp=$(mktemp -d "$HOME/mesa-vulkan.XXXXXX")
  mkdir -p "$tmp/apt/lists/partial" "$tmp/apt/cache/archives/partial" "$tmp/debs"
  local apt=(-o "Dir::State::lists=$tmp/apt/lists" -o "Dir::Cache=$tmp/apt/cache" -o Debug::NoLocking=1 -o Acquire::Retries=3)
  apt-get "${apt[@]}" update -qq
  packages=$(apt-cache "${apt[@]}" depends --recurse --no-recommends --no-suggests --no-conflicts --no-breaks --no-replaces \
    --no-enhances mesa-vulkan-drivers | grep '^[a-z]' | sort -u |
    grep -vE '^(libc6|libgcc-s1|gcc-.*|debconf.*|perl.*|dpkg|cdebconf|tar|libc-bin|base-.*)$')
  cd "$tmp/debs"
  # shellcheck disable=SC2086 # one word per package
  apt-get "${apt[@]}" download -qq $packages
  for deb in *.deb; do dpkg -x "$deb" "$tmp"; done
  cd "$HOME"
  rm -rf "$tmp/apt" "$tmp/debs"
  so=$(cd "$tmp" && find . -name libvulkan_lvp.so | head -1)
  [ -n "$so" ]
  printf '{"ICD":{"api_version":"1.3.0","library_path":"%s"},"file_format_version":"1.0.0"}' "$to/${so#./}" >"$tmp/icd.json"
  mv -T "$tmp" "$to" 2>/dev/null || rm -rf "$tmp"
}

# Debian's Chromium with Mesa's driver where it looks for SwiftShader's.
chromium() {
  local to="$HOME/chromium-mesa" tmp
  [ -d "$to" ] && return 0
  tmp=$(mktemp -d "$HOME/chromium-mesa.XXXXXX")
  cp -r /usr/lib/chromium/. "$tmp"
  cp "$HOME/mesa-vulkan/icd.json" "$tmp/vk_swiftshader_icd.json"
  mv -T "$tmp" "$to" 2>/dev/null || rm -rf "$tmp"
}

parts=(mesa)
[ "$which" = blood ] && parts+=(blood angle wasmtime)
pids=()
for part in "${parts[@]}"; do
  ("$part") &
  pids+=($!)
done
for i in "${!pids[@]}"; do
  wait "${pids[$i]}" || { printf 'box-browser: could not set up %s\n' "${parts[$i]}" >&2; exit 1; }
done
chromium
