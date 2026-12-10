# TV app — build, sign, install

Target: Samsung Tizen TV in developer mode, app id `IPTVnatorT.TV`, package
`IPTVnatorT`, Tizen `tv-samsung` profile (5.5 works).

## 1. Toolchain

```powershell
# Tizen Studio CLI (Studio alone is not enough; the CLI is what signs/pushes)
#   C:\tizen-studio\tools\tizen.bat
#   C:\tizen-studio\tools\sdb.exe
$env:PATH = "C:\tizen-studio\tools;C:\tizen-studio\tools\ide\bin;" + $env:PATH
tizen version
sdb version
```

Node 22.23+/24.22+ and pnpm via corepack:

```powershell
corepack enable
```

## 2. Certificates

Two certificates are needed: an **author** certificate to sign the application,
and a **distributor** certificate the TV trusts.

A Samsung *VD/partner* profile produced this on a retail set:

```
install failed[118, -12], reason: Check certificate error :
:Invalid format of certificate in signature.:<-2>
```

Signing with the **Tizen public distributor bundled in Tizen Studio** installs
fine in developer mode. Create one profile and keep it active:

```powershell
# author certificate (any password, 8+ chars)
tizen certificate -a iptvnator -p tizen1234 -c SE -n "IPTVnator" -f author

# profile that pairs it with the public distributor
tizen security-profiles add -n PublicDev `
  -a "$env:USERPROFILE\tizencert-public\author.p12" -p tizen1234 `
  -d "C:\tizen-studio\tools\tizen-core\certificates\distributor\tizen_public_signer.p12" `
  -dp tizenpkcs12passfordsigner -A

tizen security-profiles list
```

`tizen security-profiles list` must show `PublicDev` as active before packaging.
If `Certificate Manager` was opened in between it may have switched the active
profile back to a Samsung one — check again if installs start failing.

## 3. Build and package

```powershell
cd C:\iptvnator
pnpm install --frozen-lockfile --ignore-scripts
$env:TIZEN_SIGNING_PROFILE = 'PublicDev'
pnpm nx run tv:package-tizen
# → dist/tv-tizen-package/IPTVnatorT.TV_0.1.25.wgt
```

`tv:package-tizen` builds with vite, runs the bundle verification
(`apps/tv/verify-build.mjs`, including the privilege list) and signs the staged
wgt with the profile named in `TIZEN_SIGNING_PROFILE`.

The verified bundle inside the wgt should contain exactly one product-API tag:

```html
<script src="$WEBAPIS/webapis/webapis.js"></script>
<script defer src="./assets/index-<hash>.js"></script>
```

plus `config.xml` with the three privileges `internet`, `avplay`,
`tv.inputdevice`.

## 4. Install on the TV

```powershell
# TV must be in developer mode with this PC as developer IP
sdb connect <TV-IP>:26101
tizen install -s <TV-IP>:26101 -n IPTVnatorT.TV_0.1.25.wgt -- dist/tv-tizen-package
tizen run   -s <TV-IP>:26101 -p IPTVnatorT.TV
```

`tizen uninstall -s <TV-IP>:26101 -p IPTVnatorT.TV` removes it again.

Retail firmware often disables the shell (`intershell_support:disabled`), so
`sdb shell` and `sdb dlog` return nothing — the in-app **Settings → Diagnostics →
Activity log** is the log you actually get.

## 5. First-run configuration

1. **Settings → Backend URL**: `http://<PC-LAN-IP>:3333` (no `/api`, no trailing slash).
   The TV app appends its own route (`/stalker`, `/tv/…`).
2. **Add source**: Stalker portal (URL + MAC), Xtream credentials, or M3U.
3. **Add from your phone**: the app creates a pairing session and shows
   `http://<PC-LAN-IP>:3333/tv/setup#<id>.<token>` — open it on a phone that is on
   the same network and fill in the source there.
4. **Settings → Playback → Preferred subtitle language**.
5. Optional: `Render: Overlay` / `A−` / `A+` in the player control row.

## 6. Rollback

Keep the previous `.wgt` before installing a new build:

```powershell
Copy-Item dist\tv-tizen-package\IPTVnatorT.TV_0.1.25.wgt `
          "$env:USERPROFILE\IPTVnator-backup\IPTVnatorT.TV_0.1.25.working.wgt"
```

`scripts/restore-previous-app.cmd` reinstalls that file in one double-click.
Source rollback: `git checkout -- libs/tv apps/tv` in the clone (the full change
set is also stored as a patch in `patch/`).

### Do the certificates have to be unique?

- **Distributor:** no. Use the Tizen public distributor bundled with Tizen Studio —
  it is shared by every developer and the TV accepts it. Partner/VD certificates
  fail with `[118, -12]`.
- **Author:** not for sideloading either, but it is a private key with your name on
  it. Generate your own (the installer does) instead of publishing one.

`scripts/install.ps1` automates both and prints the resulting profile.
