#!/usr/bin/env python3
"""Render a fixed-canvas HTML poster with headless Chromium.

The HTML is authored at a CSS canvas size (default 1600x1600). Chromium is
launched at device scale 2, the extra viewport padding is cropped away, and the
result is optionally resampled to the requested output size.

Usage:
  python3 scripts/render_poster.py input.html out.png
  python3 scripts/render_poster.py input.html out.png --width 1600 --height 900
  python3 scripts/render_poster.py input.html out.png --out-width 3200 --out-height 3200

Requirements:
  - Chromium / Chrome / Edge, on PATH or in the default install location
    (or set CHROMIUM_BIN to the executable)
  - Pillow (`python3 -m pip install pillow`)
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def _known_browser_paths() -> list[Path]:
    paths: list[Path] = []
    if os.name == "nt":
        for root in (
            os.environ.get("ProgramFiles(x86)"),
            os.environ.get("ProgramFiles"),
            os.environ.get("LOCALAPPDATA"),
        ):
            if not root:
                continue
            paths.extend([
                Path(root) / "Microsoft/Edge/Application/msedge.exe",
                Path(root) / "Google/Chrome/Application/chrome.exe",
            ])
    elif sys.platform == "darwin":
        paths.extend([
            Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
            Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
            Path("/Applications/Chromium.app/Contents/MacOS/Chromium"),
        ])
    return paths


def find_chrome(explicit: str | None) -> str:
    if explicit:
        candidate = Path(explicit).expanduser()
        if candidate.is_file():
            return str(candidate)
        raise SystemExit(f"Chromium/Chrome/Edge not found at: {candidate}")

    env = os.environ.get("CHROMIUM_BIN")
    if env:
        candidate = Path(env).expanduser()
        if candidate.is_file():
            return str(candidate)

    for name in (
        "chromium",
        "chromium-browser",
        "google-chrome",
        "google-chrome-stable",
        "msedge",
        "microsoft-edge",
        "chrome",
    ):
        found = shutil.which(name)
        if found:
            return found

    for candidate in _known_browser_paths():
        if candidate.is_file():
            return str(candidate)

    raise SystemExit(
        "Chromium/Chrome/Edge not found. Install one, put it on PATH, "
        "or set CHROMIUM_BIN to the executable path."
    )


def wait_for_screenshot(screenshot: Path, timeout: float = 20.0) -> bool:
    # On Windows the Chromium launcher can return before the renderer child
    # has finished writing the PNG. Wait for a non-empty, stable file instead
    # of checking once right after the process exits.
    deadline = time.monotonic() + timeout
    last_size = -1
    while time.monotonic() < deadline:
        if screenshot.exists():
            size = screenshot.stat().st_size
            if size > 0 and size == last_size:
                return True
            last_size = size
        time.sleep(0.25)
    return screenshot.exists() and screenshot.stat().st_size > 0


def run_chrome(chrome: str, html_uri: str, screenshot: Path, width: int, height: int, scale: int) -> None:
    # Headless Chrome reserves some window chrome in some builds. A small pad
    # keeps the entire fixed canvas inside the viewport; the pad is cropped.
    viewport_height = height + 96
    profile_dir = screenshot.parent / "chromium-profile"
    base = [
        chrome,
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-mode",
        "--disable-extensions",
        "--disable-component-update",
        f"--user-data-dir={profile_dir}",
        "--hide-scrollbars",
        "--disable-lcd-text",
        "--force-color-profile=srgb",
        f"--force-device-scale-factor={scale}",
        f"--window-size={width},{viewport_height}",
        "--virtual-time-budget=2500",
        f"--screenshot={screenshot}",
        html_uri,
    ]
    if sys.platform.startswith("linux"):
        base.insert(1, "--no-sandbox")

    result = subprocess.run(base, capture_output=True, text=True)
    if wait_for_screenshot(screenshot):
        return
    # Older Chromium builds may not know --headless=new.
    fallback = [x for x in base if x != "--headless=new"]
    fallback.insert(1, "--headless")
    result = subprocess.run(fallback, capture_output=True, text=True)
    if wait_for_screenshot(screenshot):
        return
    detail = (result.stderr or result.stdout or "").strip()
    raise SystemExit(f"Chromium screenshot failed.\n{detail}")


def render(
    html: Path,
    out: Path,
    width: int,
    height: int,
    render_scale: int,
    out_width: int | None,
    out_height: int | None,
    chrome_path: str | None,
) -> None:
    try:
        from PIL import Image
    except ImportError as exc:
        raise SystemExit("Pillow is required: python3 -m pip install pillow") from exc

    chrome = find_chrome(chrome_path)
    html = html.resolve()
    if not html.is_file():
        raise SystemExit(f"HTML not found: {html}")
    out = out.resolve()
    out.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="poster-render-", ignore_cleanup_errors=True) as tmp:
        raw = Path(tmp) / "raw.png"
        run_chrome(chrome, html.as_uri(), raw, width, height, render_scale)
        image = Image.open(raw).convert("RGB")

        target_w = width * render_scale
        target_h = height * render_scale
        if image.width < target_w or image.height < target_h:
            raise SystemExit(
                f"Screenshot is smaller than expected: {image.size}, need {target_w}x{target_h}"
            )
        image = image.crop((0, 0, target_w, target_h))

        final_w = out_width or width
        final_h = out_height or height
        if (final_w, final_h) != image.size:
            image = image.resize((final_w, final_h), Image.Resampling.LANCZOS)

        image.save(out, "PNG", optimize=True)
        print(f"{out}  {image.width}x{image.height}  ({out.stat().st_size / 1024 / 1024:.2f} MiB)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Render a fixed-canvas HTML poster to PNG.")
    parser.add_argument("html", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--width", type=int, default=1600, help="CSS canvas width (default 1600)")
    parser.add_argument("--height", type=int, default=1600, help="CSS canvas height (default 1600)")
    parser.add_argument("--render-scale", type=int, default=2, help="Chromium device scale (default 2)")
    parser.add_argument("--out-width", type=int, default=None, help="Final PNG width (default: canvas width)")
    parser.add_argument("--out-height", type=int, default=None, help="Final PNG height (default: canvas height)")
    parser.add_argument("--chrome", type=str, default=None, help="Path to Chromium/Chrome executable")
    args = parser.parse_args()

    render(
        args.html,
        args.out,
        args.width,
        args.height,
        max(1, args.render_scale),
        args.out_width,
        args.out_height,
        args.chrome,
    )


if __name__ == "__main__":
    main()
