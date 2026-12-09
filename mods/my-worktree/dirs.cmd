@echo off
rem Lists the folders in %1, one per line: "+name" for a git repo, "-name" otherwise.
rem Hidden and system folders are skipped by "for /d".
chcp 65001 >nul
cd /d "%~1" || exit /b 1
for /d %%d in (*) do if exist "%%d\.git" (echo +%%d) else (echo -%%d)
