#!/usr/bin/env python3
"""Verify local links, source inventory, and release version consistency."""
from __future__ import annotations

import argparse
from html.parser import HTMLParser
import json
from pathlib import Path, PurePosixPath
import re
import struct
from urllib.parse import unquote, urlsplit
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[1]
DOCS = (
    "README.md", "desktop/README.md", "mobile/README.md", "sync-server/README.md", "tests/js/fixtures/README.md",
)
ANDROID = "{http://schemas.android.com/apk/res/android}"
RELEASES = "https://github.com/ShuITonG577/hihi/releases"


class DocumentLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self.ids = set()
        self.scripts = []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        for name in ("href", "src"):
            if attributes.get(name):
                self.links.append(attributes[name])
        if attributes.get("id"):
            self.ids.add(attributes["id"])
        if tag == "script" and attributes.get("src"):
            self.scripts.append(attributes)


def path_for(source, link):
    url = urlsplit(link)
    if url.scheme or url.netloc:
        return None, None
    parent = (ROOT / source).parent
    dest = (parent / unquote(url.path)).resolve() if url.path else (ROOT / source).resolve()
    if not dest.is_relative_to(ROOT):
        raise ValueError(f"{source}: link escapes repository: {link}")
    if dest.is_dir():
        dest = dest / "index.html"
    return dest, unquote(url.fragment)


def png_size(path):
    with path.open("rb") as image:
        header = image.read(24)
    if header[:8] != b"\x89PNG\r\n\x1a\n" or header[12:16] != b"IHDR":
        raise ValueError(f"Invalid PNG: {path.relative_to(ROOT)}")
    return "x".join(map(str, struct.unpack(">II", header[16:24])))


def check_links():
    html = DocumentLinks()
    html.feed((ROOT / "index.html").read_text(encoding="utf-8"))
    links = [("index.html", link) for link in html.links]
    readme_images = set()
    for document in DOCS:
        markup = (ROOT / document).read_text(encoding="utf-8")
        if "【待补充" in markup:
            raise ValueError(f"Unresolved release link in {document}")
        if document in DOCS[:3] and RELEASES not in markup:
            raise ValueError(f"Missing release link in {document}")
        for image, link in re.findall(r"(!?)\[[^\]\n]+\]\(([^)\n]+)\)", markup):
            target = link.strip().strip("<>")
            links.append((document, target))
            if image:
                dest, _ = path_for(document, target)
                if dest:
                    readme_images.add(dest)

    manifest = json.loads((ROOT / "manifest.webmanifest").read_text(encoding="utf-8"))
    for field in ("scope", "start_url", "id"):
        links.append(("manifest.webmanifest", manifest[field]))
    manifest_images = set()
    for image in manifest["icons"] + manifest["screenshots"] + [
        icon for shortcut in manifest["shortcuts"] for icon in shortcut["icons"]
    ]:
        links.append(("manifest.webmanifest", image["src"]))
        dest, _ = path_for("manifest.webmanifest", image["src"])
        if dest and dest.suffix == ".png":
            actual = png_size(dest)
            if actual != image["sizes"]:
                raise ValueError(f"Manifest declares {image['sizes']}, actual {actual}: {image['src']}")
        if dest:
            manifest_images.add(dest)
    for shortcut in manifest["shortcuts"]:
        links.append(("manifest.webmanifest", shortcut["url"]))

    worker = (ROOT / "sw.js").read_text(encoding="utf-8")
    worker_urls = set(re.findall(r"'(\./[^']*)'", worker))
    links += [("sw.js", link) for link in sorted(worker_urls)]
    for script in html.scripts:
        if "defer" not in script or script.get("type") == "module":
            raise ValueError(f"App must load as deferred classic scripts: {script}")
        if "./" + script["src"] not in worker_urls:
            raise ValueError(f"Offline shell is missing script {script['src']}")
    modules = {p.relative_to(ROOT).as_posix() for p in (ROOT / "assets/js").glob("*.js")}
    if modules != {script["src"] for script in html.scripts if script["src"].startswith("assets/js/")}:
        raise ValueError("Frontend module inventory and entry scripts differ.")

    # Check that images linked in docs exist and that old/unreferenced shots stay out of the tree.
    screenshots = set((ROOT / "docs").glob("*.png"))
    if screenshots - (readme_images | manifest_images):
        raise ValueError("Unreferenced preview image in docs/")
    if (ROOT / "assets/app.js").exists():
        raise ValueError("Obsolete monolithic app.js is still present.")
    css = (ROOT / "assets/app.css").read_text(encoding="utf-8")
    links += [("assets/app.css", link.strip("'\"")) for link in re.findall(r"url\(([^)]+)\)", css)]
    checked = 0
    errors = []
    for source, link in links:
        path, anchor = path_for(source, link)
        if path is None:
            continue
        checked += 1
        if not path.is_file() or (path == ROOT / "index.html" and anchor and anchor not in html.ids):
            errors.append(f"{source}: {link}")
    if errors:
        raise ValueError("Broken local links:\n" + "\n".join(errors))
    return checked


def check_version(write):
    version = json.loads((ROOT / "version.json").read_text(encoding="utf-8"))
    app = version["appVersion"]
    if not isinstance(app, str) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", app):
        raise ValueError("Invalid appVersion.")
    if type(version["androidVersionCode"]) is not int or not 1 <= version["androidVersionCode"] <= 2_100_000_000:
        raise ValueError("Invalid androidVersionCode.")
    if version["desktopVersion"] != app + ".0" or any(int(n) >= 65535 for n in app.split(".")):
        raise ValueError("Invalid desktopVersion.")
    js_path = ROOT / "assets/js/version.js"
    expected = "'use strict';\n(globalThis.Dayflow = globalThis.Dayflow || {}).version = '" + app + "';\n"
    if write:
        js_path.write_text(expected, encoding="utf-8")
    if js_path.read_text(encoding="utf-8") != expected:
        raise ValueError("Run python tools/verify.py --write-version after changing version.json.")
    manifest = ET.parse(ROOT / "mobile/android/AndroidManifest.xml").getroot()
    if any(ANDROID + attribute in manifest.attrib for attribute in ("versionName", "versionCode")):
        raise ValueError("Android manifest should be versioned by the build script.")
    for script, flags in {
        "mobile/build-apk.ps1": ("Get-DayflowVersion", "$Version.androidVersionCode", "$Version.appVersion", "Write-DayflowVersionScript"),
        "desktop/build-desktop.ps1": ("Get-DayflowVersion", "$Version.desktopVersion", "$Version.appVersion", "Write-DayflowVersionScript"),
        "sw.js": ("self.Dayflow.version",),
        "sync-server/server.py": ('"version.json"', '"version": APP_VERSION'),
    }.items():
        text = (ROOT / script).read_text(encoding="utf-8")
        if not all(flag in text for flag in flags):
            raise ValueError(f"{script} bypasses the version source")
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write-version", action="store_true", help="refresh the checked-in browser version script")
    args = parser.parse_args()
    version = check_version(args.write_version)
    checked = check_links()
    print(f"PASS: {checked} local links, manifest dimensions, offline shell inventory and version {version}")


if __name__ == "__main__":
    main()
