@echo off
rem ===========================================================================
rem  ZoneHot - drag and drop decryptor
rem  Drag encrypted .txt files from the data\ folder onto this file.
rem  Key: FERNET_KEY environment variable, or key.txt next to this script.
rem ===========================================================================
chcp 65001 >nul
setlocal EnableExtensions
pushd "%~dp0"
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"

if "%~1"=="" goto usage

set "PY="
py -3 --version >nul 2>nul
if not errorlevel 1 set "PY=py -3"
if not defined PY (
  python --version >nul 2>nul
  if not errorlevel 1 set "PY=python"
)
if not defined PY goto nopython

%PY% "%~dp0decrypt.py" --open %*
set "CODE=%ERRORLEVEL%"
echo.
if "%CODE%"=="0" (
  echo Done. Press any key to close.
) else (
  echo Failed. Exit code %CODE%. Press any key to close.
)
pause >nul
popd
exit /b %CODE%

:usage
echo.
echo Drag encrypted .txt files from the data\ folder onto this file.
echo Several files at once are supported.
echo.
echo Key sources:
echo   1. key.txt in this folder (first line = FERNET_KEY)
echo   2. environment variable FERNET_KEY
echo.
pause
popd
exit /b 2

:nopython
echo.
echo [ERROR] Python 3 not found.
echo         Install Python 3.10+ and tick "Add python.exe to PATH".
echo.
pause
popd
exit /b 2
