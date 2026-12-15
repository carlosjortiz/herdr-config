"""Copy the inbox's core (inbox.js) and poller (poll.js) from mods/inbox/ into mods/my-brand/, which runs the poller.

A mod can only import files from its own folder. Edit the inbox copies, then run this script.
`--check` only says whether a copy differs (exit 1).
"""
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
names = ["inbox.js", "poll.js"]
target_dir = root / "mods" / "my-brand"


def wanted(name):
    text = (root / "mods" / "inbox" / name).read_bytes()
    newline = b"\r\n" if b"\r\n" in text else b"\n"
    return b"// Generated from mods/inbox/" + name.encode() + b" by scripts/sync-inbox.py: edit that file." + newline + text


if "--check" in sys.argv:
    stale = [f"mods/my-brand/{n}" for n in names if not (target_dir / n).exists() or (target_dir / n).read_bytes() != wanted(n)]
    print(f"stale: {', '.join(stale)}: run scripts/sync-inbox.py" if stale else "inbox copies match")
    sys.exit(1 if stale else 0)

for name in names:
    (target_dir / name).write_bytes(wanted(name))
    print(f"wrote mods/my-brand/{name}")
