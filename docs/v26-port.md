# Porting the modifications to IPTVnator 0.26.0 (`IPTVnator v26`)

`patch/iptvnator-v26-port.patch` applies the same feature set to upstream
**v0.26.0**, installed as a **second app** next to the patched 0.1.25 build, so both
can be compared on one TV.

## What is in the port

| # | feature | files |
|---|---|---|
| 1 | **AVPlay for movies and series only** — live stays on the HTML5 element | `libs/tv/data-access/src/avplay-engine.ts` (new), `player.ts` |
| 2 | **Subtitle system** — TV track list with language names, `setSilentSubtitle` / `setSelectTrack`, `onsubtitlechange` capture, WebVTT overlay fallback, picker list, `A−`/`A+` text scale (persisted) | `player.ts`, `avplay-engine.ts`, `libs/tv/feature/src/subtitle-overlay.tsx` (new), `use-subtitles.ts` (new), `native-player-view.tsx`, `theme.css` |
| 3 | **Preferred subtitle language** in Settings › Playback, matched per title (`SW`/`SE`/`SWE`/`sv` → Swedish) | `settings-preferences.tsx`, `subtitle-overlay.tsx`, `native-player-view.tsx` |
| 4 | **History / Continue watching / resume** — progress saved from the engine clock every 5 s, saved *before* the engine closes, no overwrite with 0:00 | `player.ts`, `native-player-view.tsx`, `platform.ts`, `user-data.ts` |
| 5 | **Live category order** — SE, then NO / DK / FI, then provider order ("All channels" stays first) | `libs/tv/util/src/index.ts`, `use-live-browse.ts` |
| — | controls auto-hide driven by real input (they never faded under the engine) | `player-controls.ts`, `app.tsx` |
| — | `avplay` privilege + packaging guard | `apps/tv/tizen/config.xml`, `tizen-package.mjs` |

## What is deliberately **not** ported

Everything that changed **Live TV**:

- live playback on AVPlay (live keeps the HTML5 element),
- the engine migration between the channel-browser preview and fullscreen
  (`reparent`), the extra `play()` presentation argument,
- the `.live-overlay` visibility exemption in the fullscreen rule.

## Identity of the second app

Tizen enforces two rules the packager checks, and both drive the naming:

| rule | value used |
|---|---|
| package name = exactly 10 alphanumerics (`^[A-Za-z0-9]{10}$`) | `IPTVnator6` |
| app id = `<package>.<app>` | `IPTVnator6.TV` |
| display name | `IPTVnator v26` |

```xml
<!-- apps/tv/tizen/config.xml -->
<tizen:application id="IPTVnator6.TV" package="IPTVnator6" required_version="5.5" />
<name>IPTVnator v26</name>
```

The id is deliberately outside the upstream one (`IPTVnatorT.TV`), so this build can
be installed next to a stock package, or alone — it never replaces another app's
data.

## Apply it

```powershell
git clone --depth 1 --branch v0.26.0 https://github.com/4gray/iptvnator.git C:\iptvnator-026
cd C:\iptvnator-026
git apply --3way <bundle>\patch\iptvnator-v26-port.patch    # applies cleanly, no conflicts
pnpm install --frozen-lockfile --ignore-scripts
$env:TIZEN_SIGNING_PROFILE = 'PublicDev'
pnpm nx run tv:package-tizen                                  # → IPTVnator6.TV_0.1.25.wgt
tizen install -s <TV-IP>:26101 -n IPTVnator6.TV_0.1.25.wgt -- dist/tv-tizen-package
tizen run   -s <TV-IP>:26101 -p IPTVnator6.TV
```

Removing the test build later: `tizen uninstall -s <TV-IP>:26101 -p IPTVnator6.TV`.

## Backend

Same companion backend works for both builds. `IPTVnator v26` needs it only for
Stalker portals, phone setup and the shared library; Xtream and M3U connect
directly. Settings → Home server → Backend URL: `http://<PC-IP>:3333`.

## Verified on the TV

- installed and launching as `IPTVnator6.TV` (the earlier `IPTVnatorT.TV` build has
  been removed from the TV),
- `pnpm nx run tv:typecheck` and `pnpm nx test tv` pass on the ported tree,
- packaged config carries `internet`, `avplay`, `tv.inputdevice` and the v26 name.
