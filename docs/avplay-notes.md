# Samsung AVPlay — the facts this patch relies on

All of this is from the Samsung Smart TV product API reference
(`AVPlay API`, since 2.3) and from behaviour observed on a 2020 Tizen 5.5 set.
It is the difference between "subtitles selected" and "subtitles on screen".

## Loading the API

```html
<script type="text/javascript" src="$WEBAPIS/webapis/webapis.js"></script>
```

`$WEBAPIS` is resolved by the TV only. The IPTVnator packager already injects this
tag while staging the wgt (`apps/tv/tizen-package.mjs`) — do **not** add a second
copy to `index.html`, two loads re-initialise the API objects.

```js
window.webapis.avplay        // AVPlayManager
```

## Privilege

```xml
<tizen:privilege name="http://tizen.org/privilege/avplay" />
```

Missing it makes `webapis.avplay` unusable; the packaging guard in this repo
asserts the exact privilege list, so it must be added there too.

## Call order that works

```js
avplay.open(url);
avplay.setListener(listener);           // AFTER open; before prepare
avplay.setDisplayRect(x, y, w, h);      // unsigned longs, screen pixels
avplay.prepareAsync(onSuccess, onError);
avplay.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX');  // after prepare
avplay.setSelectTrack('TEXT', index);   // see below
avplay.setSilentSubtitle(false);        // see below
avplay.play();
```

`setListener` before `open()` throws `PLAYER_ERROR_INVALID_STATE`.

## Drawing order — the plane is *below* the page

AVPlay renders video into a hardware plane **underneath the web page**. Any opaque
pixel in front of it hides the picture. Consequences:

- the HTML must be transparent over the video area — and that includes `:root`/
  `<html>`, where most themes put their background;
- player controls, overlays and any app-drawn subtitle text sit naturally on top;
- if the picture is black but audio plays and `getState()` says `PLAYING`, the
  cause is a painting layer, not the decoder.

## Subtitles

| call | meaning |
|---|---|
| `getTotalTrackInfo()` | `[{index, type, extra_info}]`, `type` is `VIDEO`/`AUDIO`/`TEXT` |
| `getCurrentStreamInfo()` | the streams currently playing |
| `setSelectTrack(type, index)` | `index` is the **AVPlayStreamInfo index** from `getTotalTrackInfo()`. A position among TEXT tracks may throw `PLAYER_ERROR_INVALID_PARAMETER` |
| `setSilentSubtitle(onoff)` | **`true` = subtitles hidden, `false` = shown.** The platform keeps them hidden until the app says otherwise. There is no `-1`/“off” index |
| `onsubtitlechange(duration, subtitles, type, attributes)` | the TV decodes the selected track and hands the text to the app — usable for drawing it yourself |
| `setSubtitlePosition(ms)` | **timing offset**, not a layout position (despite the name) |
| `setExternalSubtitlePath(path)` | absolute **local** file path; remote files must be downloaded first |

TEXT `extra_info` is JSON:

```json
{"track_num":"3","track_lang":"en","subtitle_type":"0","fourCC":"en"}
```

Parse `track_lang` for labels — vendor strings like `SW`, `SE`, `SWE` are country
tags, not ISO-639-1 (`sw` is Swahili in ISO, Swedish for these providers).

## States and errors

`getState()` → `NONE` / `IDLE` / `READY` / `PLAYING` / `PAUSED`.
`getVideoSize()` and `getDuration()` may be unset until playback starts (some
firmwares never report a size — harmless).

Error names worth recognising:

| error | usual cause |
|---|---|
| `PLAYER_ERROR_INVALID_STATE` | a call in the wrong state (listener before open, display method before prepare) |
| `PLAYER_ERROR_INVALID_PARAMETER` | track index out of range / wrong convention |
| `PLAYER_ERROR_CONNECTION_FAILED` | provider refused the URL (rate limiting looks exactly like this) |
| `PLAYER_ERROR_NOT_SUPPORTED_FILE` | container/codec the set cannot decode |

## Using it for live channels

The same engine plays live streams; three things need care:

- **No element events.** With no media in the `<video>` element, everything that
  listened to `playing`/`timeupdate` goes quiet. Emit those events yourself from the
  engine clock (`dispatchEvent(new Event('timeupdate'))` once a second) and let the
  app's "is playing" checks read the engine state instead of `video.paused`.
- **Screensaver.** `AppCommon.setScreenSaver` expects the app to say when playback
  runs; with the native engine the element is idle, so pass a real playback predicate
  or the TV dims during a channel.
- **Overlays.** AVPlay is below the page; the channel list / programme guide panels
  must stay visible while the rest of the page goes transparent.
- **Small windows.** Because the plane is below the page, a picture-in-picture
  style preview inside a normal screen cannot be shown by AVPlay. In this build that
  is solved by keeping **live channels** on the HTML5 element entirely; the engine is
  only used for movies and series, which always play fullscreen.

## What AVPlay does *not* give you

- subtitle styling or size (only the timing offset above),
- bitmap subtitle rendering guarantees (PGS/DVD/DVB depend on firmware),
- any subtitle event when `setSilentSubtitle(false)` is in effect on some versions,
- a DOM element to attach to — everything (progress, pause, seek, ended) must be
  driven through the API and mirrored into app state.
