"""Copy mods/my-changes/remote.js into the other mods that show a branch against its remote.

A mod can only import files from its own folder, and the git graph (my-graph), the tab bar (my-tabs)
and the Spaces sidebar (my-spaces) need the branch's remote code too. Edit the my-changes copy, then
run this script. `--check` only says whether a copy differs (exit 1).
"""
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
source = root / "mods" / "my-changes" / "remote.js"
copies = [root / "mods" / mod / "remote.js" for mod in ("my-graph", "my-tabs", "my-spaces")]
text = source.read_bytes()
# Git may check the files out with CRLF: the banner ends its line the way the source does.
newline = b"\r\n" if b"\r\n" in text else b"\n"
banner = b"// Generated from mods/my-changes/remote.js by scripts/sync-remote.py: edit that file." + newline
wanted = banner + text

if "--check" in sys.argv:
    stale = [str(c.relative_to(root)) for c in copies if not c.exists() or c.read_bytes() != wanted]
    print(f"stale: {', '.join(stale)}: run scripts/sync-remote.py" if stale else "remote.js copies match")
    sys.exit(1 if stale else 0)

for copy in copies:
    copy.write_bytes(wanted)
    print(f"wrote {copy.relative_to(root)}")
