"""Screenshot herdr with a given side panel shown, then put back the panel the person had.

    python scripts/shot.py <panel|-> <out.png> [--right WIDTH] [--wait SECONDS]

<panel> is a child of the layout's panel-body stack (tasks, files, changes); "-" keeps the window as
it is. The person's panel per space is what my-tabs records in data/my-tabs/store.json: an absent
entry means the panel is closed. --right keeps only the rightmost WIDTH pixels.
"""
import argparse
import json
import subprocess
import time
from pathlib import Path

HOME = Path(__file__).resolve().parent.parent


def herdr(*args):
    return subprocess.run(["herdr-app", *args], capture_output=True, text=True, encoding="utf-8", check=True).stdout


def chosen_panel(space):
    store = json.loads((HOME / "data/my-tabs/store.json").read_text(encoding="utf-8"))
    panels = store.get("panels")
    panels = json.loads(panels) if isinstance(panels, str) else panels or {}
    return panels.get(space)


def show(panel):
    if panel:
        herdr("do", "layout.select", json.dumps({"stack": "panel-body", "child": panel}))
        herdr("do", "layout.show", json.dumps({"id": "panel"}))
    else:
        herdr("do", "layout.hide", json.dumps({"id": "panel"}))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("panel")
    parser.add_argument("out")
    parser.add_argument("--right", type=int)
    parser.add_argument("--wait", type=float, default=2)
    args = parser.parse_args()

    space = json.loads(herdr("status"))["space"]
    before = chosen_panel(space)
    switch = args.panel != "-" and args.panel != before
    try:
        if switch:
            show(args.panel)
            time.sleep(args.wait)
        herdr("shot", args.out)
    finally:
        if switch:
            show(before)

    if args.right:
        from PIL import Image
        image = Image.open(args.out)
        image.crop((image.width - args.right, 0, image.width, image.height)).save(args.out)
    print(f"{args.out} (panel put back: {before or 'closed'})")


if __name__ == "__main__":
    main()
