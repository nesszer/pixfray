#!/bin/bash
# The browser the tests start on a cloud box (CHROME_PATH), once scripts/box-browser.sh has set it up. TEST_BROWSER picks
# blood (default) or chromium. Both draw WebGL with Mesa's software driver.
export LD_LIBRARY_PATH="$HOME/mesa-vulkan/usr/lib/x86_64-linux-gnu"
case "${TEST_BROWSER:-blood}" in
  blood)
    # Flags for Chrome's own windows and graphics, which Blood does not have. It gets every other flag, and refuses to
    # start with one it does not know.
    args=()
    for arg in "$@"; do
      case "$arg" in
        --headless=* | --no-startup-window | --no-first-run | --no-default-browser-check | --hide-scrollbars) ;;
        --enable-gpu | --ignore-gpu-blocklist | --use-angle=* | --disable-gpu-* | --disable-accelerated-2d-canvas) ;;
        --blink-settings=primaryHoverType=2,*) ;; # a mouse, which Blood always reports
        --disable-backgrounding-occluded-windows | --disable-renderer-backgrounding | --disable-background-timer-throttling) ;;
        *) args+=("$arg") ;;
      esac
    done
    export VK_ICD_FILENAMES="$HOME/mesa-vulkan/icd.json" BLOOD_ANGLE_DIR="$HOME/angle-41.0.0" BLOOD_WASMTIME_DIR="$HOME/wasmtime-52.0.1"
    exec "$HOME/blood-browser-2/blood-browser" serve --cdp "${args[@]}"
    ;;
  chromium)
    # as /usr/bin/chromium: Debian's own flags come first
    CHROMIUM_FLAGS=""
    for file in /etc/chromium.d/*; do
      case "$file" in */README) ;; *) . "$file" ;; esac
    done
    # shellcheck disable=SC2086 # one word per flag
    exec "$HOME/chromium-mesa/chromium" $CHROMIUM_FLAGS --no-sandbox --disable-gpu-sandbox "$@"
    ;;
  *)
    printf 'TEST_BROWSER must be blood or chromium, got %s\n' "$TEST_BROWSER" >&2
    exit 2
    ;;
esac
