"""Copy mods/my-changes/hunks.js to mods/my-diff/hunks.js.

A mod can only import files from its own folder, and both mods need the hunk code. Edit the
my-changes copy, then run this script. `--check` only says whether the copies differ (exit 1).
"""
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
source = root / "mods" / "my-changes" / "hunks.js"
copy = root / "mods" / "my-diff" / "hunks.js"
text = source.read_bytes()
# Git may check the files out with CRLF: the banner ends its line the way the source does.
newline = b"\r\n" if b"\r\n" in text else b"\n"
banner = b"// Generated from mods/my-changes/hunks.js by scripts/sync-hunks.py: edit that file." + newline
wanted = banner + text

if "--check" in sys.argv:
    same = copy.exists() and copy.read_bytes() == wanted
    print("hunks.js copies match" if same else "mods/my-diff/hunks.js is stale: run scripts/sync-hunks.py")
    sys.exit(0 if same else 1)

copy.write_bytes(wanted)
print(f"wrote {copy.relative_to(root)}")
