@echo off
rem ---------------------------------------------------------------------------
rem Reinstall the IPTVnator TV package you saved before patching.
rem   set TV_IP and BACKUP below, then double-click this file.
rem ---------------------------------------------------------------------------
set TV_IP=192.168.1.50
set BACKUP=%USERPROFILE%\IPTVnator-backup
set TIZEN=C:\tizen-studio\tools\ide\bin\tizen.bat

if not exist "%BACKUP%\IPTVnator6.TV_0.1.25.working.wgt" (
  echo No backup package in %BACKUP%
  pause
  exit /b 1
)

"%TIZEN%" install -s %TV_IP%:26101 -n IPTVnator6.TV_0.1.25.working.wgt -- "%BACKUP%"
if errorlevel 1 (
  echo Restore failed - is the TV on and sdb connected?
  pause
  exit /b 1
)

"%TIZEN%" run -s %TV_IP%:26101 -p IPTVnator6.TV
echo Restored.
pause