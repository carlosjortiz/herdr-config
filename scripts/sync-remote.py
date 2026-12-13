"""Copy mods/my-changes/remote.js to mods/my-graph/remote.js.

A mod can only import files from its own folder, and both mods need the branch's remote code. Edit the
my-changes copy, then run this script. `--check` only says whether the copies differ (exit 1).
"""
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
source = root / "mods" / "my-changes" / "remote.js"
copy = root / "mods" / "my-graph" / "remote.js"
text = source.read_bytes()
# Git may check the files out with CRLF: the banner ends its line the way the source does.
newline = b"\r\n" if b"\r\n" in text else b"\n"
banner = b"// Generated from mods/my-changes/remote.js by scripts/sync-remote.py: edit that file." + newline
wanted = banner + text

if "--check" in sys.argv:
    same = copy.exists() and copy.read_bytes() == wanted
    print("remote.js copies match" if same else "mods/my-graph/remote.js is stale: run scripts/sync-remote.py")
    sys.exit(0 if same else 1)

copy.write_bytes(wanted)
print(f"wrote {copy.relative_to(root)}")
