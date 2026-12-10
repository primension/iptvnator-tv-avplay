# Companion backend — IPTVnator `web-backend`

The TV app cannot talk to a Stalker portal by itself (it needs a MAG `Cookie` and
`User-Agent`, which a browser cannot attach to media/API requests) and it cannot
read subtitles out of an MKV. This backend solves both. It is the upstream
`apps/web-backend`, plus one extra router (`/subtitles`).

## Routes

| route | purpose |
|---|---|
| `POST /provider-targets` | register a portal URL, returns an opaque `targetId` |
| `GET /stalker` | portal calls with the MAG identity; `macAddress`/`token`/`serialNumber` travel as Cookie/Authorization, never in the query |
| `GET /xtream` | Xtream API calls |
| `GET /parse`, `GET /parse-xml` | playlist and EPG fetch/parse |
| `POST /connectivity-guard/reset` | clear the per-host circuit breaker |
| `GET /tv/connection`, `GET /tv/connection/check` | what the TV pings to detect a backend |
| `GET /tv/setup` (+ `.js`, `.css`) | the phone form |
| `POST /tv/pairing`, `GET/POST /tv/pairing/:id/tv`, `GET/POST /tv/pairing/:id/phone` | pairing sessions (5 min TTL, in memory) |
| `GET /subtitles?url=` | `ffprobe` header read → text subtitle track list |
| `POST /subtitles/prepare` | start extraction (the lazy path extracts on first request instead) |
| `GET /subtitles/ready?url=` | per-track readiness |
| `GET /subtitles/vtt/:key/:n.vtt` | extract to WebVTT on demand; `202` while working, `204` for a genuinely empty track |
| `GET /`, `/health`, `/config.js` | liveness and runtime config |

Not present in this deployment: `/library/v1/*` and `/api/*` belong to the
Docker/nginx layout (server storage). With `IPTVNATOR_STORAGE` unset they answer
`404`, which is why the TV's Backend URL is the bare host and port.

No video goes through the backend — the TV pulls the stream directly from the
provider.

## Install (Windows, from source)

```powershell
git clone https://github.com/4gray/iptvnator.git C:\iptvnator
cd C:\iptvnator
corepack enable
pnpm install --frozen-lockfile --ignore-scripts
git apply <this-bundle>\patch\iptvnator-avplay-subtitles.patch
pnpm nx build web-backend
```

`--ignore-scripts` skips `better-sqlite3`/Electron native builds; they are only
needed for server storage and the desktop app.

## Run

Edit `run-backend.cmd` (paths, LAN IP) and start it, or:

```powershell
cd C:\iptvnator
$env:PORT='3333'
$env:CLIENT_URL='http://192.168.1.10:3333'
$env:BACKEND_URL='/api'
$env:IPTVNATOR_PROXY_ALLOW_PRIVATE_NETWORKS='1'
$env:IPTVNATOR_FFMPEG='C:\ffmpeg\bin\ffmpeg.exe'
$env:IPTVNATOR_FFPROBE='C:\ffmpeg\bin\ffprobe.exe'
node dist\apps\web-backend\main.cjs
```

The bundled launcher runs the same thing in a `:loop` so it restarts itself:

```bat
@echo off
cd /d C:\iptvnator
set PATH=C:\ffmpeg\bin;%PATH%
set IPTVNATOR_FFMPEG=C:\ffmpeg\bin\ffmpeg.exe
set IPTVNATOR_FFPROBE=C:\ffmpeg\bin\ffprobe.exe
set PORT=3333
set CLIENT_URL=http://192.168.1.10:3333
set BACKEND_URL=/api
set IPTVNATOR_PROXY_ALLOW_PRIVATE_NETWORKS=1
:loop
"C:\Program Files\nodejs\node.exe" dist\apps\web-backend\main.cjs >> backend.log 2>&1
timeout /t 5 /nobreak >nul
goto loop
```

Autostart: copy the launcher into
`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\`.

## Firewall

Inbound TCP 3333 must be allowed for the network profile the TV is on. If the
Private/Public profiles are disabled on the machine, nothing is blocked and no
rule is required.

## Checks

```powershell
Invoke-RestMethod http://<LAN-IP>:3333/health
Invoke-RestMethod http://<LAN-IP>:3333/tv/connection
Invoke-RestMethod "http://<LAN-IP>:3333/subtitles?url=http%3A%2F%2Fhost%2Ffile.mkv"
Get-Content .\backend.log -Tail 30
```

Useful log lines:

```
[web-backend] server storage at …                     storage enabled
[web-backend] /stalker request to <host> failed: HTTP 503   provider is rate limiting
[subtitles] extraction failed <key>:<n> …             ffmpeg could not read/convert a track
```

## Notes

- Subtitle cache lives in `%TEMP%\iptvnator-subtitles`; delete it any time.
- `IPTVNATOR_ACCESS_TOKEN` only makes sense together with
  `IPTVNATOR_STORAGE=server`; on a stateless backend it locks the browser client out.
- Pairing sessions are in memory — restarting the backend cancels a phone setup
  that is in progress.
