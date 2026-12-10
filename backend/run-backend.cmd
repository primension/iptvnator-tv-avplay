@echo off
rem ---------------------------------------------------------------------------
rem IPTVnator companion backend launcher (Windows)
rem   edit the four values below: repo path, ffmpeg path, LAN IP, port
rem   the :loop restarts the server if it ever exits
rem ---------------------------------------------------------------------------
set REPO=C:\iptvnator
set FFMPEG_BIN=C:\ffmpeg\bin
set LAN_IP=192.168.1.10
set PORT=3333

cd /d %REPO%
set PATH=%FFMPEG_BIN%;%PATH%
set IPTVNATOR_FFMPEG=%FFMPEG_BIN%\ffmpeg.exe
set IPTVNATOR_FFPROBE=%FFMPEG_BIN%\ffprobe.exe
set PORT=%PORT%
set CLIENT_URL=http://%LAN_IP%:%PORT%
set BACKEND_URL=/api
set IPTVNATOR_PROXY_ALLOW_PRIVATE_NETWORKS=1

:loop
"C:\Program Files\nodejs\node.exe" dist\apps\web-backend\main.cjs >> backend.log 2>&1
timeout /t 5 /nobreak >nul
goto loop