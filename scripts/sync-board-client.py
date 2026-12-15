"""Copy the board's reads (board-client.js) from mods/space-anchor/ into the other mods that read the board.

A mod can only import files from its own folder. Edit the space-anchor copy, then run this script.
`--check` only says whether a copy differs (exit 1).
"""
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
name = "board-client.js"
source = root / "mods" / "space-anchor" / name
targets = [root / "mods" / mod / name for mod in ("my-changes",)]

text = source.read_bytes()
newline = b"\r\n" if b"\r\n" in text else b"\n"
wanted = b"// Generated from mods/space-anchor/" + name.encode() + b" by scripts/sync-board-client.py: edit that file." + newline + text

if "--check" in sys.argv:
    stale = [str(t.relative_to(root)) for t in targets if not t.exists() or t.read_bytes() != wanted]
    print(f"stale: {', '.join(stale)}: run scripts/sync-board-client.py" if stale else "board client copies match")
    sys.exit(1 if stale else 0)

for target in targets:
    target.write_bytes(wanted)
    print(f"wrote {target.relative_to(root)}")
