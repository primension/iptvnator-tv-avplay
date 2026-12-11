# Changes

> **Shipped configuration:** `IPTVnator v26` = upstream **0.26.0** +
> `patch/iptvnator-v26-port.patch`. It uses AVPlay for **movies and series only**;
> live channels stay on the HTML5 element.
>
> Section 7 below describes an earlier variant (0.1.25) where live also ran on
> AVPlay — including the 7.7 preview/fullscreen migration. That variant is archived
> under `patch/legacy/` and is **not** part of the shipped build.

Everything below was developed and tested on a Samsung Tizen 5.5 TV against a
Stalker/MAC portal, with the companion backend running on Windows.
Ordered the way it happened, because later items exist because of earlier ones.

---

## 1. Playback engine

| # | change | files | why |
|---|---|---|---|
| 1.1 | `AvPlayEngine` — a wrapper for `webapis.avplay` | `libs/tv/data-access/src/avplay-engine.ts` | the HTML5 `<video>` pipeline cannot read embedded MKV subtitles, the native engine can |
| 1.2 | Movies/series routed to AVPlay, Live left on `<video>` | `libs/tv/data-access/src/player.ts` | AVPlay takes the whole surface; the live overlay needs a DOM element |
| 1.3 | `http://tizen.org/privilege/avplay` | `apps/tv/tizen/config.xml` | required by the product API |
| 1.4 | packaging guard accepts the new privilege | `apps/tv/tizen-package.mjs` | the packager asserts the exact privilege list |
| 1.5 | transparent page while the engine plays | `apps/tv/src/theme.css` | AVPlay draws on a plane **below** the web page; the theme paints `:root` |
| 1.6 | display rect re-synced on fullscreen/resize | `libs/tv/feature/src/native-player-view.tsx` | `setDisplayRect` is in screen pixels |
| 1.7 | documented call order `open → setListener → setDisplayRect → prepareAsync → play` | engine | `setListener` before `open` gives `PLAYER_ERROR_INVALID_STATE` |
| 1.8 | paused state from `getState()` instead of a local flag | engine | `NONE/IDLE/READY/PLAYING/PAUSED` is authoritative |

## 2. Subtitles

| # | change | files | why |
|---|---|---|---|
| 2.1 | `setSilentSubtitle(false)` when a track is chosen | engine | the platform keeps subtitles hidden until the app allows them (docs: `true` hides, `false` shows) |
| 2.2 | `setSelectTrack('TEXT', track.index)` with the **AVPlayStreamInfo index** | engine | the API takes the stream index, not the position; a wrong value throws `PLAYER_ERROR_INVALID_PARAMETER` |
| 2.3 | turning subtitles off via `setSilentSubtitle(true)` | engine | there is no `-1` index in this API |
| 2.4 | `onsubtitlechange` cue capture | engine | the TV decodes the track and hands the text to the app; when the platform draws nothing, the app draws that text |
| 2.5 | WebVTT/SRT cue parser + DOM overlay | `libs/tv/feature/src/subtitle-overlay.tsx` | deterministic rendering that cannot be defeated by firmware quirks |
| 2.6 | `<br>`, `&lt;br&gt;`, `</p><p>` → real line breaks; tags stripped; entities decoded | overlay | cues arrive as escaped markup |
| 2.7 | `A−` / `A+` text scale 0.6×–2.2×, persisted | overlay + view | TV-sized text needs to be adjustable |
| 2.8 | language names from `track_lang` (documented JSON) with ISO-639-2 map | engine + overlay | labels read `Swedish` instead of `Track 26`; `SW`/`SE`/`SWE` are Swedish, not Swahili |
| 2.9 | preferred language setting + per-title matching | settings, overlay, view | a chosen language is applied to every film that has it |
| 2.10 | subtitle picker panel | view + `theme.css` | replacing “cycle on every press” with a list |
| 2.11 | per-title reset of the selected index | view | a stale index from a 26-track film must not hit a 16-track film |

## 3. Subtitle converter (backend)

| # | change | files | why |
|---|---|---|---|
| 3.1 | `/subtitles` (probe), `/subtitles/prepare`, `/subtitles/ready`, `/subtitles/vtt/:key/:n.vtt` | `apps/web-backend/src/app/subtitles/subtitles-router.ts` | extract embedded text subtitles to WebVTT for the app overlay |
| 3.2 | only text codecs (`subrip`, `ass`, `webvtt`, `mov_text`, …) | router | PGS/DVD/DVB are bitmaps and cannot become text |
| 3.3 | sequential extraction | router | parallel ffmpeg reads make portals drop the connection |
| 3.4 | readiness by **content** (`-->` must exist), `202` while extracting, `204` when the track is really empty | router | a file that exists but is still 7 bytes (“WEBVTT”) made the app parse zero cues and give up |
| 3.5 | lazy per-track extraction | router | probing is cheap; converting a track only when it is chosen |
| 3.6 | charset repair (`-sub_charenc ISO-8859-1` when `Ã`/`Â` appear) | router | Latin-1 subtitle tracks decoded as UTF-8 |

## 4. Progress, history, resume

| # | change | files | why |
|---|---|---|---|
| 4.1 | 1 s engine clock ticker | engine | `oncurrentplaytime` alone is not guaranteed; progress must advance |
| 4.2 | 5 s engine progress timer | player | the `<video>` element fires nothing while AVPlay plays |
| 4.3 | `saveEngineProgress()` bypassing the element guards (`confirmed`, `seeking`) | player | those guards describe the HTML5 element, not AVPlay |
| 4.4 | **save before closing the engine** in `stop()` | player | closing first made the final save read the idle element and write `0/0`, which removed the title from Continue watching |
| 4.5 | `checkpoint()` called from the view's render tick | player + view | second safety net, throttled to 5 s |
| 4.6 | log line `engine progress N/M s` and save failures | player | observability — this is what proved the above |

## 5. Browsing / UI

| # | change | files | why |
|---|---|---|---|
| 5.1 | live categories sorted SE → NO → DK → FI, then provider order | `libs/tv/util/src/index.ts`, `use-live-browse.ts` | requested; “All channels” stays pinned first |
| 5.2 | engine-aware paused state for the controls hook | `libs/tv/feature/src/app.tsx` | `element.paused` is always `true` under AVPlay, so the controls never faded |
| 5.3 | hide-on-timer driven by real input only | `player-controls.ts` | focus restores were re-arming the 5 s timer forever |

## 6. Session/artefacts

- `scripts/restore-previous-app.cmd` — reinstalls the wgt you saved before patching.
- `patch/iptvnator-v26-port.patch` — the shipped change set (upstream 0.26.0).
  The earlier 0.1.25 variant lives in `patch/legacy/`.
- `patch/files/*` — the new modules as standalone files (readable reference).

## 7. Live TV on the native engine — archived variant (not shipped)

| # | change | files | why |
|---|---|---|---|
| 7.1 | Live channels also play through AVPlay (the HTML5 element is only a fallback when the engine is missing) | `player.ts` | one playback pipeline for every source; the native engine handles more codecs/containers than Tizen's `<video>` |
| 7.2 | live never resumes and never records progress | `player.ts` | a channel has no meaningful position; keeping it out of `history`/`positions` stops channels from showing up as "continue watching" |
| 7.3 | the live overlay stays visible while the native plane plays | `apps/tv/src/theme.css` | AVPlay draws below the page, and the overlay is a sibling of the player container |
| 7.4 | the engine emits `playing` / `ended` / `emptied` / `timeupdate` on the element | `avplay-engine.ts` | the screensaver, the live confirm timer and other listeners were element-based |
| 7.5 | screensaver asks the player instead of the element | `platform.ts`, `user-data.ts` | with the native engine the element is idle, so `video.paused` is always true and the TV would have dimmed during playback |
| 7.6 | `NativePlayer.isPlayingNow` | `player.ts` | single source of truth for "is something playing" across both engines |
| 7.7 | the channel-browser **preview** stays on the HTML5 element, fullscreen uses AVPlay, and the item is migrated between them | `player.ts` (`reparent`), `use-tv.ts`, view | a small window over the browse UI cannot show a plane that draws *below* the page - migrating keeps both surfaces working |

