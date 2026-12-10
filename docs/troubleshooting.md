# Troubleshooting — every failure this project actually hit

## Install / packaging

| symptom | cause | fix |
|---|---|---|
| `install failed[118, -12] … Invalid format of certificate in signature.:<-2>` | Samsung VD/partner certificate | sign with the Tizen **public distributor** profile (`docs/tv-app.md` §2) |
| packaging fails with `AssertionError … assert.deepEqual` on privileges | `apps/tv/tizen-package.mjs` asserts the exact privilege list | add `http://tizen.org/privilege/avplay` there |
| packaging fails with `expected to not match /\bglobalThis\b|Object.fromEntries|.flatMap|…/` | the bundle guard rejects newer syntax for old engines | avoid `globalThis` (use `window`), `flatMap`, `Object.fromEntries`, `replaceAll`, `Promise.allSettled` |
| `sdb connect <TV-IP>:26101` times out | developer mode off, wrong PC IP in the dialog, or the TV was not restarted | Home → Apps → `1 2 3 4 5` → Developer mode On → enter the PC IP → restart the TV (`docs/tv-app.md` §0) |
| `sdb shell` prints nothing | retail firmware has `intershell_support:disabled` | use the in-app Diagnostics log; DUID comes from `http://<TV-IP>:8001/api/v2/` |

## Video

| symptom | cause | fix |
|---|---|---|
| black screen, audio playing, log says `state=PLAYING` | an opaque layer above the AVPlay plane — usually `:root`/`<html>` background | `html.avplay-active { background: transparent }` plus hiding the browse UI |
| `AVPlay did not start: AVPlay is not available` | `$WEBAPIS/webapis/webapis.js` missing | the packager injects it; do not remove, do not duplicate |
| `AVPlay did not start: … INVALID_STATE` | `setListener` before `open` | documented order: open → listener → rect → prepare |
| `AVPlay did not start: … PLAYER_ERROR_CONNECTION_FAILED` | the provider refused the URL (rate limiting looks identical) | wait, or test the portal from a shell first |
| movies fall back to the HTML5 player and stutter | engine error → automatic fallback | read the failure banner: it names the API call that failed |

## Subtitles

| symptom | cause | fix |
|---|---|---|
| track list appears, nothing is drawn | subtitles are hidden until the app allows them | `setSilentSubtitle(false)` |
| list shows `Track 26`, labels useless | `extra_info` was parsed with a regex instead of the documented JSON | parse `track_lang` |
| selecting a track throws `PLAYER_ERROR_INVALID_PARAMETER` | passed the position among TEXT tracks | pass the `AVPlayStreamInfo.index` |
| candidate languages include “Swahili” for Nordic films | `SW` is a provider country tag | map `sw`/`se`/`swe`/`swa` → Swedish |
| app-drawn text shows a literal `<br>` | cue arrived as escaped markup and tags were stripped before entity decoding | decode → convert `<br>` → strip |
| Overlay mode shows nothing while extraction runs | native decoder was suppressed at the same time | keep the TV decoder on the same index, prefer the extracted cue when it lands |
| “no subtitles” for a film that has them | the VTT was served the moment the file existed (7-byte `WEBVTT`) | readiness by content (`-->` required), `202` while extracting, `204` when empty |
| text with `HallÃ³` instead of `Halló` | Latin-1 track decoded as UTF-8 | re-extract with `-sub_charenc ISO-8859-1` |
| a language is remembered but a different film starts without it | the auto-select marked the title as handled before the TV reported its tracks | match per title, retry until a track matches, reset the index per title |

## Progress / history / Continue watching

| symptom | cause | fix |
|---|---|---|
| nothing appears in History, no “Resume from …” | progress was saved from the `<video>` element, which is idle under AVPlay | save from the engine clock (`saveEngineProgress`) |
| title appears with `0:00` and then disappears from Continue watching | `stop()` closed the engine **before** saving, so the final write used the element (`0/0`) | save first, close second |
| controls never fade | the controls hook read `element.paused`, permanently `true` under AVPlay | pass the engine clock's paused state |
| controls fade and immediately return | `onFocus` handlers re-armed the hide timer | only real key/pointer input re-arms it |

## Backend

| symptom | cause | fix |
|---|---|---|
| `GET /stalker` → `400 Bad Request` | no provider target registered for that URL | the app registers it first via `POST /provider-targets` |
| `/api/tv/connection` → 404 | `/api` prefix belongs to the nginx/Docker layout | use the bare `http://<LAN-IP>:3333` |
| `/library/v1/instance` → 404 | server storage disabled (`IPTVNATOR_STORAGE` unset) | expected on a stateless backend |
| portal returns 503 / empty bodies | provider per-IP rate limiting (aggressive testing triggers it) | wait 20–30 minutes; the app now issues one probe per playback |
| subtitle probe 502 `spawn ffprobe ENOENT` | ffmpeg not on the backend's `PATH` | set `IPTVNATOR_FFMPEG`/`IPTVNATOR_FFPROBE` or launch through `run-backend.cmd` |
| phone pairing page unreachable | backend URL on the TV is `localhost` | set Backend URL to the PC's LAN IP |
| pairing session vanished | the store is in memory (5 min TTL) | do not restart the backend mid-pairing |

## Diagnostics you can trust

In the TV app: **Settings → Diagnostics → Activity log** (retail firmware blocks
`sdb dlog`). Lines produced by this patch:

```
Opening movie (php)                    playback intent
engine=avplay state=PLAYING tracks=26  engine engaged, subtitle tracks seen
subtitle on index=2 … current=index=2  track switch accepted by the TV
subtitles off (silent subtitle on)     subtitles hidden on request
extracted subtitle tracks: 26          backend probe result
engine progress 137/7018 s             progress saved (history / resume)
progress save failed: …                storage refused the write
```
