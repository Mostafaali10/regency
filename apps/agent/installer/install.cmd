@echo off
rem Double-click installer for the Regency agent.
rem
rem This exists so the install does not start with "run this PowerShell script", which is a
rem sentence most people are right to be suspicious of. It runs the script next to it with the
rem execution policy bypassed for this one call, and keeps the window open so the result can be read.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
echo.
pause
