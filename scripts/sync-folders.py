"""Copy the subspace folder browser (folders.js, dirs.cmd) into mods/my-worktree/.

A mod can only import files from its own folder, and both mods show the browser. Edit the
subspace copies, then run this script. `--check` only says whether the copies differ (exit 1).
"""
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
source = root / "mods" / "subspace"
target = root / "mods" / "my-worktree"


def wanted(name):
    text = (source / name).read_bytes()
    if not name.endswith(".js"):
        return text
    # Git may check the files out with CRLF: the banner ends its line the way the source does.
    newline = b"\r\n" if b"\r\n" in text else b"\n"
    return b"// Generated from mods/subspace/" + name.encode() + b" by scripts/sync-folders.py: edit that file." + newline + text


names = ["folders.js", "dirs.cmd"]
if "--check" in sys.argv:
    stale = [n for n in names if not (target / n).exists() or (target / n).read_bytes() != wanted(n)]
    print("folder browser copies match" if not stale else f"stale in mods/my-worktree: {', '.join(stale)}: run scripts/sync-folders.py")
    sys.exit(1 if stale else 0)

for n in names:
    (target / n).write_bytes(wanted(n))
    print(f"wrote {(target / n).relative_to(root)}")
