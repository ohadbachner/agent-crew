"""Build and check a Finder-ready disk image without opening Finder in CI."""

import argparse
import os
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory

import dmgbuild
from ds_store import DSStore

APP = "Agent Crew.app"
LOCATIONS = {APP: (150, 180), "Applications": (510, 180)}


def verify(image, mount):
    run(["hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen",
         "-mountpoint", mount, image], check=True)
    try:
        run(["codesign", "--verify", "--deep", "--strict", mount / APP], check=True)
        if os.readlink(mount / "Applications") != "/Applications":
            raise ValueError("Incorrect Applications shortcut")
        with DSStore.open(str(mount / ".DS_Store"), "r") as layout:
            for name, position in LOCATIONS.items():
                if tuple(layout[name]["Iloc"]) != position:
                    raise ValueError(f"Missing Finder position for {name}")
            if not layout["."]["icvp"].get("backgroundImageAlias"):
                raise ValueError("Missing Finder background")
    finally:
        run(["hdiutil", "detach", mount], check=True)


def package(app, image):
    if app.name != APP or not app.is_dir() or image.suffix != ".dmg" or image.exists():
        raise ValueError("Supply an Agent Crew.app bundle and a new .dmg path")
    run(["codesign", "--verify", "--deep", "--strict", app], check=True)
    with TemporaryDirectory() as folder:
        tmp = Path(folder)
        artwork = Path(__file__).resolve().parents[1] / "installer" / "background.svg"
        retina, standard = tmp / "install@2x.png", tmp / "install.png"
        run(["sips", "-s", "format", "png", artwork, "--out", retina], check=True)
        run(["sips", "-z", "360", "660", retina, "--out", standard], check=True)
        dmgbuild.build_dmg(str(image), "Agent Crew", settings={
            "format": "UDZO", "files": [str(app)],
            "symlinks": {"Applications": "/Applications"},
            "icon_locations": LOCATIONS, "icon_size": 108,
            "window_rect": ((140, 140), (660, 360)), "background": str(standard),
            "default_view": "icon-view", "show_toolbar": False, "show_sidebar": False,
        })
        verify(image, tmp / "verify")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("image", type=Path)
    args = parser.parse_args()
    package(args.app.resolve(), args.image.resolve())
