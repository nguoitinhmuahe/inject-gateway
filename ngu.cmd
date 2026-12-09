@echo off
if "%PORT%"=="" set "PORT=20131"
if "%UPSTREAM%"=="" set "UPSTREAM=http://127.0.0.1:20130"
if "%INJECT_POSITION%"=="" set "INJECT_POSITION=prepend"
echo [gateway] PORT=%PORT% UPSTREAM=%UPSTREAM% POSITION=%INJECT_POSITION%
cd /d "%~dp0"
node server.js
