// The Files panel's actions on disk. On this Windows computer they use PowerShell and the system
// clipboard, so Explorer and other apps paste the files copied here and the other way round.
// Elsewhere they use sh, and copied files go through shared state, for Paste on that machine.
import { exec, window, shared, setShared } from "herdr";

const COPIED = "my-files.copied";
export const localWindows = (on) => !on && window()?.platform === "windows";

// Each pasted item gets a free name: "a - copy.txt", then "a - copy (2).txt". Get-Clipboard returns
// several files as one list, which ForEach-Object takes apart.
const PASTE_PS = `
$items = @(Get-Clipboard -Format FileDropList | ForEach-Object { $_ } | Where-Object { $_ })
if (-not $items.Count) { [Console]::Error.Write('The clipboard holds no files.'); exit 2 }
$sep = [IO.Path]::DirectorySeparatorChar
$inside = [IO.Path]::GetFullPath($a).TrimEnd($sep) + $sep
foreach ($item in $items) {
  $src = $item.FullName
  $name = Split-Path -Leaf $src
  $dir = Test-Path -LiteralPath $src -PathType Container
  if ($dir -and $inside.StartsWith($src.TrimEnd($sep) + $sep, [StringComparison]::OrdinalIgnoreCase)) { [Console]::Error.Write("Cannot paste the folder $name inside itself."); exit 3 }
  $base = $name
  $ext = ''
  if (-not $dir -and [IO.Path]::GetFileNameWithoutExtension($name)) { $base = [IO.Path]::GetFileNameWithoutExtension($name); $ext = [IO.Path]::GetExtension($name) }
  $target = Join-Path $a $name
  $i = 1
  while (Test-Path -LiteralPath $target) { $target = Join-Path $a ($base + ' - copy' + $(if ($i -gt 1) { " ($i)" }) + $ext); $i++ }
  Copy-Item -LiteralPath $src -Destination $target -Recurse -Force
}`;
const PASTE_SH = 'dest=$1; shift; for src; do name=${src##*/}; case "$dest/" in "$src"/*) echo "Cannot paste the folder $name inside itself." >&2; exit 3;; esac; base=$name; ext=; if [ ! -d "$src" ]; then case $name in ?*.*) base=${name%.*}; ext=.${name##*.};; esac; fi; t=$dest/$name; i=1; while [ -e "$t" ] || [ -L "$t" ]; do if [ $i = 1 ]; then t="$dest/$base - copy$ext"; else t="$dest/$base - copy ($i)$ext"; fi; i=$((i+1)); done; cp -R -- "$src" "$t" || exit 1; done';
// A rename refuses a name that is taken.
const RENAME_PS = "if ((Test-Path -LiteralPath $b) -and $a -ne $b) { [Console]::Error.Write('That name is taken.'); exit 2 }; Move-Item -LiteralPath $a -Destination $b";
const RENAME_SH = 'if [ -e "$2" ] || [ -L "$2" ]; then echo "That name is taken." >&2; exit 2; fi; mv -- "$1" "$2"';

// Runs `script` with its arguments as $a and $b. An array becomes a PowerShell array.
async function powershell(script, a, b) {
  // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
  const quote = (s) => `'${s.replace(/['‘’‚‛]/g, "$&$&")}'`;
  const arg = (v) => Array.isArray(v) ? v.map(quote).join(",") : quote(v ?? "");
  const r = await exec("powershell", ["-NoProfile", "-Command", `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; & { param($a, $b) ${script} } ${arg(a)} ${arg(b)}`], { timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split(/\r?\n/)[0] || "PowerShell failed");
}

async function sh(script, args, on) {
  const r = await exec("sh", ["-c", script, "files", ...args], { on, timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split(/\r?\n/)[0] || "sh failed");
}

export async function copyFiles(files, on) {
  if (localWindows(on)) return powershell("Set-Clipboard -LiteralPath $a", files);
  setShared(COPIED, { on, paths: files });
}

export async function pasteFiles(folder, on) {
  if (localWindows(on)) return powershell(PASTE_PS, folder);
  const copied = shared(COPIED);
  if (!copied?.paths?.length || copied.on !== on) throw new Error("No files were copied on this machine.");
  return sh(PASTE_SH, [folder, ...copied.paths], on);
}

export const rename = (from, to, on) => localWindows(on) ? powershell(RENAME_PS, from, to) : sh(RENAME_SH, [from, to], on);

// These two open Explorer or an app on this Windows computer.
export const reveal = (file) => powershell(`Start-Process explorer.exe -ArgumentList ('/select,"' + $a + '"')`, file);
export const openWithSystem = (file) => powershell("Invoke-Item -LiteralPath $a", file);
