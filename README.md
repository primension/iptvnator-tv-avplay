# IPTVnator TV — AVPlay playback + subtitle support

A patch set and deployment guide for the **IPTVnator TV** (Samsung Tizen) app that adds:

- **Native playback engine (AVPlay) for movies and series** — the TV demuxes the file itself, so embedded subtitle streams, audio tracks and MKV containers work the way they do in Smart STB. Live channels keep the HTML5 player.
- **A working subtitle system** on a platform that draws nothing by itself: track list, language memory, text scaling, and an app-drawn overlay fallback.
- **A subtitle converter backend** (ffprobe/ffmpeg → WebVTT) for streams whose text tracks the TV cannot render.
- Plus the fixes needed to make that engine usable: progress/history, resume positions, live category ordering, and the handshake between the app and the companion backend.

Everything here was built and tested against:

| | |
|---|---|
| TV | Samsung `UE75TU7075UXXC`, Tizen 5.5 (`tv-samsung` profile) |
| App | `IPTVnator v26` — app id `IPTVnator6.TV`, built from [4gray/iptvnator](https://github.com/4gray/iptvnator) tag **v0.26.0** |
| Backend | the repo's `apps/web-backend`, self-hosted on Windows, `http://<PC-LAN-IP>:3333` |
| Source | Stalker/MAC portal (`mag.*`) + Xtream, VOD mostly MKV with 15–26 embedded subtitle tracks |

---

## Contents

```
README.md                     this file — overview, install, verification
CHANGES.md                    every change, in the order it was made, with the reason
docs/
  tv-app.md                   building, signing and installing the Tizen package
  backend.md                  running the companion backend (Windows service style)
  avplay-notes.md             the Samsung AVPlay knowledge this patch relies on
  troubleshooting.md          symptoms → causes we actually hit
  v26-port.md                 same features ported to upstream 0.26.0 as a second app (“IPTVnator v26”)
patch/
  iptvnator-v26-port.patch            git patch against 4gray/iptvnator v0.26.0 — the shipped build
  legacy/                             the earlier 0.1.25 patch (live also on AVPlay), archived
  files/                      the new modules as standalone files (reference)
backend/
  run-backend.cmd             launcher: env vars + restart loop (Windows)
  env.example                 every variable the backend accepts
scripts/
  install.ps1                 one-command install (prereqs, patch, backend, certificates, TV app)
  apply-patch.ps1             apply the patch to a fresh clone
  build-and-install-tv.ps1    package the app, sign it, install it over sdb
  restore-previous-app.cmd    reinstall the wgt you saved before patching
```

---

## Before you start — developer mode on the TV

1. **Home → Apps**, then press **`1 2 3 4 5`** on the remote.
2. Set **Developer mode = On**.
3. Enter **your computer's IP address** (the PC that will push the package and run
   the backend).
4. **Restart the TV** — dev mode is only active after the reboot.

Check it from the PC:

```powershell
Invoke-RestMethod http://<TV-IP>:8001/api/v2/     # device.developerMode should be 1
sdb connect <TV-IP>:26101                         # <TV-IP>:26101   device   <model>
```

---

# 0. One-command install (Windows)

`scripts/install.ps1` performs the whole chain: prerequisites, source, patch,
backend build + autostart + firewall, Tizen signing profile, app package, install
and launch, then prints the settings to enter on the TV.

```powershell
# everything (backend + TV app); the TV must be in developer mode
.\scripts\install.ps1 -TvIp 192.168.1.50

# only the companion backend, no TV involved
.\scripts\install.ps1 -Mode backend

# check what it would do, change nothing
.\scripts\install.ps1 -TvIp 192.168.1.50 -DryRun
```

No Tizen Studio on this PC yet? Add `-InstallTizenStudio` and the script downloads
the official CLI variant and starts its installer for you:

```powershell
.\scripts\install.ps1 -TvIp 192.168.1.50 -InstallTizenStudio
```

Finish that installer with **Package Manager → TV Extensions-5.5** (that is what
provides the `tv-5.5` target the app is built for). If the SDK already lives
somewhere unusual, point at it instead:

```powershell
.\scripts\install.ps1 -TvIp 192.168.1.50 -TizenStudioPath "D:\tizen-studio"
```

Useful parameters:

| parameter | default | meaning |
|---|---|---|
| `-Mode` | `all` | `all`, `backend`, `tv` |
| `-TvIp` | — | TV LAN IP (required for `all`/`tv`) |
| `-RepoPath` | `C:\iptvnator` | clone target / existing checkout |
| `-BackendPort` | `3333` | backend port |
| `-BackendHost` | auto-detected LAN IP | address advertised to the TV |
| `-ProfileName` | `PublicDev` | Tizen security profile name |
| `-AuthorPfx` / `-AuthorPassword` | — | reuse an existing author certificate instead of generating one |
| `-TizenStudioPath` | auto-detected | Tizen Studio root when it is not in a default location |
| `-InstallTizenStudio` | off | download and start the Tizen Studio CLI installer if the SDK is missing |
| `-DistributorPfx` / `-DistributorPassword` | SDK default | use your own distributor certificate |
| `-SkipPrereqInstall` | off | never call winget |
| `-DryRun` | off | print steps only |

## What is automated, what you install once

Running `install.ps1` on a Windows machine works, with one caveat: Tizen Studio is
not something the script can assume. Everything else is downloaded or generated.

| piece | handled by the installer |
|---|---|
| git, Node, pnpm/corepack, ffmpeg | installed with winget when missing |
| IPTVnator source + patch | cloned and patched |
| backend build, launcher, autostart, firewall | created |
| author certificate (`.p12`) | **generated** locally in `%USERPROFILE%\tizencert-public` |
| signing profile | registered as `PublicDev` |
| TV package + install | built, signed, pushed over sdb |
| **Tizen Studio** (`tizen`, `sdb`, distributor `.p12`) | **installed once by you** — or started for you with `-InstallTizenStudio` |
| **TV extension** in Tizen Studio (`TV Extensions-5.5`) | one click in Package Manager, once |

Tizen Studio is the Tizen/Samsung SDK: a ~300 MB download from `download.tizen.org`
with its own licence and an interactive installer, so it stays a manual step by
default. Two ways to satisfy it:

```powershell
# let the installer download the CLI-only variant (web-cli 6.1, ~295 MB) and start it
.\scripts\install.ps1 -TvIp 192.168.1.50 -InstallTizenStudio

# or install it yourself, then point the script at it
.\scripts\install.ps1 -TvIp 192.168.1.50 -TizenStudioPath "D:\tizen-studio"
```

In both cases finish with **Package Manager → TV Extensions-5.5**, otherwise the
`tv-5.5` project template the app is built for is missing. The script detects the
SDK in `C:\tizen-studio`, `D:\tizen-studio`, `%LOCALAPPDATA%\Tizen`,
`%USERPROFILE%\tizen-studio` or anywhere on `PATH` (`-TizenStudioPath` overrides).

### Is the distributor `.p12` bundled?

No, and it should not be: `tizen_public_signer.p12` (plus its CA, and the partner
variant) is part of the Tizen Studio SDK, covered by its licence, and it changes
between SDK releases. The installer **locates** it inside the SDK:

```
<SDK>\tools\tizen-core\certificates\distributor\tizen_public_signer.p12              (password: tizenpkcs12passfordsigner)
<SDK>\tools\certificate-generator\certificates\distributor\public_signer.p12         (password: tizen)
<SDK>\tools\certificate-generator\certificates\distributor\sdk-public\tizen-distributor-signer.p12
```

and if none exists it stops with that list. If you own a different distributor
certificate (for example a Samsung partner signer), pass it instead:

```powershell
.\scripts\install.ps1 -TvIp 192.168.1.50 -DistributorPfx C:\certs\my-distributor.p12 -DistributorPassword <pw>
```

## About the certificates (the question everyone asks)

- **Distributor certificate** — must be the **Tizen public distributor** that ships
  with Tizen Studio. It is *not* unique: every developer uses the same one, and the
  TV trusts it. A Samsung VD/partner certificate produces
  `install failed[118, -12] … Invalid format of certificate in signature`.
- **Author certificate** — does **not** need to be unique for a TV to accept a
  sideloaded package; the distributor is what gets verified. It identifies the
  signer, so it is still *your* key: publishing a `.p12` plus its password would let
  anyone sign packages as you. That is why the installer **generates a local author
  key** (kept in `%USERPROFILE%\tizencert-public`) and only reuses an existing one
  when you pass `-AuthorPfx`.

The installer picks the distributor from the known Tizen Studio locations and
verifies the profile with `tizen security-profiles list` before building.

---

# 0.1 First run — connect the backend, then add sources

The installer prepares the machinery; the TV app still starts empty. Two things
are configured by hand, once: the backend address, and at least one source.

## A. Add the backend URL in the TV app

1. Open **IPTVnator TV** → **Settings** (left rail) → **Home server & diagnostics**.
2. **Backend URL** field: `http://<PC-IP>:3333` — the PC's LAN address, no `/api`,
   no trailing slash.
3. Leave **Backend token** empty (this backend runs without
   `IPTVNATOR_ACCESS_TOKEN`).
4. Save / connect. The panel reports the home server as connected; behind it the app
   called:

   ```
   GET http://<PC-IP>:3333/tv/connection
   → {"service":"iptvnator","protocol":1,"pairing":true,"auth":"none"}
   ```

5. Sanity check from any device on the network:
   `http://<PC-IP>:3333/health` → `{"status":"ok","service":"iptvnator-web-backend"}`.

Why it is needed: a Stalker/MAC portal requires a MAG cookie and User-Agent, which a
TV web app cannot send — the TV routes its catalog requests through this URL. Xtream
and M3U also work through it; Live and VOD video are still pulled directly from the
provider, never relayed by the PC.

If the TV cannot connect: the launcher must be running (`run-backend.cmd`, it also
starts with Windows), the TV must be on the same network, and inbound TCP 3333 must
be allowed for that network profile.

## B. Add a source from your phone (no remote typing)

1. On the TV: **Sources → Add source → Set up from phone** (the same button sits in
   the top-right corner of the app).
2. The TV shows a **QR code** and a URL of this shape:

   ```
   http://<PC-IP>:3333/tv/setup#<session>.<token>
   ```

3. Scan the QR with the phone camera, or type the URL into the phone browser. The
   phone must be on the **same Wi-Fi** as the TV and the PC.
4. Fill in the form for the source type:

   | type | fields |
   |---|---|
   | **Stalker / MAC portal** | name, portal URL (`http://host:port/c/`), MAC address |
   | **Xtream Codes** | name, host URL, username, password |
   | **M3U playlist** | name, playlist URL |

5. Submit. The TV picks it up within a second or two and shows the new source; open
   it to browse Live / Movies / Series.
6. The code is single-use and lives for **5 minutes**. For another source, close the
   panel and create a new code (reusing an old link answers
   409 This link has already been used.).

Notes:

- The QR/URL contains the **backend address**, so the Backend URL must be the PC's
  LAN IP. If the code contains `127.0.0.1` or `localhost`, the phone cannot open it —
  fix step A first.
- Pairing sessions live in the backend's memory: restarting the backend cancels a
  code that is still open.
- Nothing is stored on the PC. The source, its history and your subtitle preferences
  stay on the TV (IndexedDB); the backend only relays portal requests and converts
  subtitles on demand.

# 1. What the two parts do

```
┌──────────────────────────────┐        ┌───────────────────────────────────────┐
│  Samsung TV (Tizen web app)  │        │  Your PC / NAS: IPTVnator web-backend  │
│                              │        │   http://<LAN-IP>:3333                │
│  UI (preact)                 │  HTTP  │                                       │
│  ├─ catalog / EPG ───────────┼───────►│ /stalker  MAG cookie + UA + token     │
│  ├─ phone pairing ───────────┼───────►│ /xtream, /parse, /parse-xml           │
│  ├─ subtitle extraction ─────┼───────►│ /subtitles (ffprobe/ffmpeg → WebVTT)  │
│  └─ /tv/connection ──────────┼───────►│ /tv/*  pairing + setup page           │
│                              │        └───────────────────────────────────────┘
│  AVPlay (native engine)      │
│  └─ plays the movie directly from the provider (no relay, no transcode)      │
└──────────────────────────────┘
```

- **Video never passes through the backend.** AVPlay opens the provider URL directly.
- The backend exists because a browser cannot send a MAG `Cookie`/`User-Agent` with the portal requests, and because Tizen cannot read subtitles out of an MKV.
- All user state (sources, favourites, history, resume positions, subtitle preferences) lives **on the TV** in IndexedDB — nothing is stored on the PC.

---

# 2. Backend — install

The backend is the stock `apps/web-backend` from the IPTVnator repo, plus one router (`/subtitles`). No database is required: server storage stays disabled.

## 2.1 Prerequisites

| need | why |
|---|---|
| Node.js 22.23+ or 24.22+ | the repo's `engines` field; newer versions work but print a warning |
| pnpm (corepack) | `corepack enable` |
| ffmpeg + ffprobe 6+ | only for the subtitle converter route |
| LAN reachability | the TV must reach the PC on TCP 3333 |

## 2.2 Build

```powershell
git clone https://github.com/4gray/iptvnator.git C:\iptvnator
cd C:\iptvnator
corepack enable
pnpm install --frozen-lockfile --ignore-scripts   # native electron deps are not needed
# apply this bundle's patch (see scripts/apply-patch.ps1)
git apply .\patch\iptvnator-avplay-subtitles.patch
pnpm nx build web-backend
```

Output: `dist/apps/web-backend/main.cjs` (plus the `tv-setup` assets it serves for phone pairing).

## 2.3 Run

Use `backend/run-backend.cmd` (edit the paths), or start it directly:

```powershell
cd C:\iptvnator
$env:PORT='3333'
$env:CLIENT_URL='http://<LAN-IP>:3333'
$env:BACKEND_URL='/api'
$env:IPTVNATOR_PROXY_ALLOW_PRIVATE_NETWORKS='1'
$env:IPTVNATOR_FFMPEG='C:\ffmpeg\bin\ffmpeg.exe'
$env:IPTVNATOR_FFPROBE='C:\ffmpeg\bin\ffprobe.exe'
node dist\apps\web-backend\main.cjs
```

Autostart: put a shortcut/copy of `run-backend.cmd` in

```
%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\
```

The launcher loops, so it restarts itself if it ever exits.

## 2.4 Environment variables

| variable | default | meaning |
|---|---|---|
| `PORT` | `3000` | listen port (this guide uses 3333) |
| `CLIENT_URL` | — | allowed browser origin, used for CORS |
| `BACKEND_URL` | `/api` | prefix advertised in `/config.js` for the web client |
| `IPTVNATOR_PROXY_ALLOW_PRIVATE_NETWORKS` | off | allow proxying to LAN addresses (needed when the portal is on your own network) |
| `IPTVNATOR_STORAGE` | off | `server` enables playlist/server storage (not needed for TV pairing or Stalker) |
| `IPTVNATOR_ACCESS_TOKEN` | — | require a bearer token on non-public routes (only valid together with `IPTVNATOR_STORAGE=server`) |
| `IPTVNATOR_FFMPEG`, `IPTVNATOR_FFPROBE` | `ffmpeg`, `ffprobe` from `PATH` | binaries used by `/subtitles` |
| `IPTVNATOR_MAX_DOCUMENT_MB` | `64` | largest accepted playlist document |

## 2.5 Verify

```powershell
Invoke-RestMethod http://<LAN-IP>:3333/health
# {"status":"ok","service":"iptvnator-web-backend"}

Invoke-RestMethod http://<LAN-IP>:3333/tv/connection
# {"service":"iptvnator","protocol":1,"pairing":true,"auth":"none"}

# subtitle converter, against any http(s) video file with text subtitles:
Invoke-RestMethod "http://<LAN-IP>:3333/subtitles?url=http%3A%2F%2Fhost%2Ffile.mkv"
```

If the TV cannot connect: Windows Defender Firewall must allow inbound TCP 3333 for the profile of that network (Private/Domain). On this installation the Private and Public profiles were disabled entirely, which is why no rule was needed.

---

# 3. TV app — install

Full detail in `docs/tv-app.md`; the short version:

```powershell
# Tizen Studio CLI on PATH:  C:\tizen-studio\tools and \tools\ide\bin
# one security profile with a Tizen *public distributor* certificate:
tizen security-profiles add -n PublicDev -a author.p12 -p tizen1234 `
    -d "C:\tizen-studio\tools\tizen-core\certificates\distributor\tizen_public_signer.p12" `
    -dp tizenpkcs12passfordsigner -A

cd C:\iptvnator
$env:TIZEN_SIGNING_PROFILE='PublicDev'
pnpm nx run tv:package-tizen            # → dist/tv-tizen-package/IPTVnator6.TV_0.1.25.wgt

sdb connect <TV-IP>:26101
tizen install -s <TV-IP>:26101 -n IPTVnator6.TV_0.1.25.wgt -- dist/tv-tizen-package
tizen run   -s <TV-IP>:26101 -p IPTVnator6.TV
```

> **Certificate note.** A Samsung *VD/partner* certificate produced `install failed[118, -12] … Invalid format of certificate in signature`. Signing with the **Tizen public distributor** that ships inside Tizen Studio installs fine on retail sets in developer mode. Keep that profile active; the Certificate Manager silently switching profiles is the usual cause of a regression here.

App-side configuration:

1. **Settings → Backend URL** = `http://<LAN-IP>:3333` (no `/api`, no trailing slash).
2. **Add source** → Stalker portal (URL + MAC), or use **“Add from your phone”** and fill the form on your phone: `http://<LAN-IP>:3333/tv/setup#<session>` is generated for you.
3. **Settings → Playback → Preferred subtitle language** — pick your language once; every film then preselects it.

---

# 4. Verified behaviour

Measured on the shipped `IPTVnator v26` build (`IPTVnator6.TV`, upstream 0.26.0 + `patch/iptvnator-v26-port.patch`).

| feature | where | state |
|---|---|---|
| Live TV | HTML5 `<video>` (unchanged from upstream) | fullscreen and the channel-browser preview both use the element; the native engine is not used for channels |
| Movies & series | **AVPlay** (native) | engine takes over in fullscreen; page goes transparent so the native plane shows; plays MKV/TS that the HTML5 pipeline refused |
| Subtitle track list | TV `getTotalTrackInfo()` | labels like `Swedish`, `English`, `Forced (German)` |
| Subtitle rendering | AVPlay `setSilentSubtitle(false)` + `setSelectTrack` | drawn by the TV |
| Subtitle rendering fallback | app overlay from extracted WebVTT / `onsubtitlechange` cues | works when the firmware draws nothing |
| Subtitle picker | list panel, remote friendly | replaces the old “cycle with every press” |
| Preferred language | persisted, matched per title | `SW`/`SE`/`SWE`/`sv` all match “Swedish” |
| Text scale | `A−` / `A+`, 0.6×–2.2× | applied to drawn text, remembered |
| History / Continue watching / resume | saved every 5 s from the engine clock | survives leaving the player |
| Live categories | SE block first, then NO/DK/FI, then provider order | `All channels` stays pinned |

---

# 5. Known limits (honest list)

- **Bitmap subtitles (PGS/DVD/DVB)** cannot be turned into text. The converter reports them as empty (`204`), and AVPlay’s own rendering of them is firmware dependent. For those titles the only options are an external subtitle file or nothing.
- **Native subtitle size is not controllable** — AVPlay has no styling API (`setSubtitlePosition` is a *timing* offset, not a layout one). Use `Render: Overlay` if you need scaling.
- **`getVideoSize()`** returns nothing on some firmwares (logged as `video=unknown`); harmless.
- Provider portals rate-limit hard (HTTP 503 / empty bodies). Aggressive testing — many handshakes, parallel extractions — will lock the IP out for a while. The app itself now issues one probe per playback and extracts only the track you pick.
- The **phone pairing session is in-memory** (5 minute TTL); restarting the backend drops pending sessions.

---

# 6. Repository layout for GitHub

This folder is meant to be published as-is:

```powershell
cd iptvnator-tv-avplay
git init
git add .
git commit -m "IPTVnator TV: AVPlay playback engine, subtitle system, companion backend"
git remote add origin https://github.com/<you>/iptvnator-tv-avplay.git
git push -u origin main
```

Nothing in here contains credentials, MAC addresses, portal URLs or tokens — keep it that way in commits and issues (the upstream issue template asks for exactly that).

Upstream context: the missing TV subtitle support is tracked as [4gray/iptvnator#2242](https://github.com/4gray/iptvnator/issues/2242).
