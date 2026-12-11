/**
 * Tizen AVPlay engine for movies and series.
 *
 * The platform's HTML5 <video> pipeline cannot read the subtitle streams inside
 * an MKV, while the native player (the same one Smart STB uses) can: AVPlay
 * demuxes the container itself and exposes text tracks through
 * `getTotalTrackInfo()` / `setSelectTrack('TEXT', index)`.
 *
 * Live channels stay on <video>: AVPlay takes the whole surface, and the live
 * overlay expects a DOM element to listen to.
 */

import { tvLog } from './tv-log';

export interface AvPlayTrack {
    readonly index: number;
    readonly type: string;
    readonly language: string;
    readonly title: string;
}

export interface AvPlayClock {
    time: number;
    duration: number;
    paused: boolean;
    ended: boolean;
}

interface AvPlayApi {
    open(url: string): void;
    close(): void;
    stop?(): void;
    prepareAsync(success: () => void, failure: (error: unknown) => void): void;
    play(): void;
    pause(): void;
    seekTo(milliseconds: number): void;
    getCurrentTime(): number;
    getDuration(): number;
    getTotalTrackInfo(): { type?: string; index?: number; extra_info?: string }[];
    setSelectTrack(type: string, index: number): void;
    getCurrentTrack(type: string): number;
    setDisplayRect(x: number, y: number, width: number, height: number): void;
    setDisplayMethod?(method: string): void;
    setListener(listener: Record<string, (...args: never[]) => void>): void;
    setSilentSubtitle?(onoff: boolean): void;
    setExternalSubtitlePath?(path: string): void;
    getState?(): string;
    getSubState?(): string;
    getVideoSize?(): { width: number; height: number };
}

/** `webapis.avplay` on a Samsung TV, `undefined` anywhere else. */
export function avplayApi(): AvPlayApi | null {
    const scope = (typeof window === 'undefined' ? {} : window) as unknown as {
        webapis?: { avplay?: AvPlayApi };
        avplay?: AvPlayApi;
    };
    return scope.webapis?.avplay ?? scope.avplay ?? null;
}

export function avplayAvailable(): boolean {
    return !!avplayApi();
}

export interface AvPlayHandlers {
    onTime?: (clock: AvPlayClock) => void;
    onPlaying?: () => void;
    onEnded?: () => void;
    onError?: (message: string) => void;
}

export class AvPlayEngine {
    readonly clock: AvPlayClock = {
        time: 0,
        duration: 0,
        paused: true,
        ended: false,
    };
    tracks: AvPlayTrack[] = [];
    private api: AvPlayApi | null = null;
    private handlers: AvPlayHandlers = {};
    private opened = false;

    setHandlers(handlers: AvPlayHandlers) {
        this.handlers = handlers;
    }

    private publish() {
        this.handlers.onTime?.({ ...this.clock });
    }

    private read() {
        const api = this.api;
        if (!api) return;
        try {
            const time = api.getCurrentTime() / 1000;
            const duration = api.getDuration() / 1000;
            if (Number.isFinite(time)) this.clock.time = time;
            if (Number.isFinite(duration) && duration > 0)
                this.clock.duration = duration;
            // The documented states are NONE/IDLE/READY/PLAYING/PAUSED.
            const state = api.getState?.();
            if (state === 'PLAYING') this.clock.paused = false;
            else if (state === 'PAUSED' || state === 'IDLE' || state === 'NONE')
                this.clock.paused = true;
        } catch {
            /* the engine is between states */
        }
        // Several features still listen to the element (screensaver, live
        // overlay timers): feed them one tick per second from the engine clock.
        this.emit('timeupdate');
        this.publish();
    }

    /** A media event on the element, so element-based listeners stay accurate. */
    private emit(name: string) {
        const element = this.element;
        if (!element) return;
        try {
            element.dispatchEvent(new Event(name));
        } catch {
            /* the element is gone */
        }
    }

    /** Track list, refreshed after prepare and after each seek. */
    readTracks() {
        const api = this.api;
        if (!api) return [];
        try {
            const all = api.getTotalTrackInfo() ?? [];
            const tracks: AvPlayTrack[] = [];
            let textIndex = 0;
            for (const track of all) {
                if (String(track.type).toUpperCase() !== 'TEXT') continue;
                const info = String(track.extra_info ?? '');
                // Documented TEXT shape:
                // {"track_num":"3","track_lang":"en","subtitle_type":"0","fourCC":"en"}
                let language = '';
                let title = '';
                try {
                    const parsed = JSON.parse(info) as Record<string, string>;
                    language = String(
                        parsed['track_lang'] ?? parsed['language'] ?? ''
                    ).trim();
                    title = String(parsed['title'] ?? '').trim();
                } catch {
                    language = /language=([^|;]+)/i.exec(info)?.[1]?.trim() ?? '';
                    title = /title=([^|;]+)/i.exec(info)?.[1]?.trim() ?? '';
                }
                tracks.push({
                    index:
                        typeof track.index === 'number'
                            ? track.index
                            : textIndex,
                    type: 'TEXT',
                    language,
                    title: title || language || `Track ${textIndex + 1}`,
                });
                textIndex += 1;
            }
            this.tracks = tracks;
            return tracks;
        } catch {
            return [];
        }
    }

    /** `-1` turns subtitles off. */
    /**
     * Turns a subtitle track on (`listIndex` = position in {@link tracks}) or off
     * with -1.
     *
     * Two documented facts drive this:
     * - `setSelectTrack(type, index)` takes the AVPlayStreamInfo index reported by
     *   getTotalTrackInfo(), not the position among TEXT tracks.
     * - `setSilentSubtitle(onoff)` — `true` hides subtitles, `false` shows them.
     *   The platform keeps them hidden until the application says otherwise, which
     *   is why a selected track reported "current" but never appeared on screen.
     */
    selectSubtitle(listIndex: number) {
        const api = this.api;
        if (!api) return;
        if (listIndex < 0) {
            try {
                api.setSilentSubtitle?.(true);
                tvLog().info('player', 'subtitles off (silent subtitle on)');
            } catch (error) {
                tvLog().warn('player', 'subtitles off failed: ' + String(error));
            }
            return;
        }
        const track = this.tracks[listIndex];
        if (!track) return;
        try {
            api.setSilentSubtitle?.(false);
        } catch (error) {
            tvLog().warn('player', 'setSilentSubtitle failed: ' + String(error));
        }
        try {
            api.setSelectTrack('TEXT', track.index);
            const now = this.currentTextInfo();
            tvLog().info(
                'player',
                'subtitle on index=' +
                    track.index +
                    ' title=' +
                    track.title +
                    ' current=' +
                    (now || 'none')
            );
        } catch (error) {
            tvLog().warn('player', 'subtitle select failed: ' + String(error));
        }
    }

    /** The TEXT entry of getCurrentStreamInfo(), as a short string. */
    currentTextInfo(): string {
        const api = this.api as
            | (AvPlayApi & {
                  getCurrentStreamInfo?: () => {
                      type?: string;
                      index?: number;
                      extra_info?: string;
                  }[];
              })
            | null;
        if (!api?.getCurrentStreamInfo) return '';
        try {
            const streams = api.getCurrentStreamInfo() ?? [];
            const text = streams.find(
                (stream) => String(stream.type).toUpperCase() === 'TEXT'
            );
            return text
                ? 'index=' +
                      text.index +
                      ' ' +
                      String(text.extra_info ?? '').slice(0, 60)
                : 'no-text-stream';
        } catch {
            return 'unreadable';
        }
    }

    /** Track list the TV currently reports (documented: getTotalTrackInfo). */
    refreshTracks() {
        return this.readTracks();
    }

    setDisplayRect(element: HTMLElement | null) {
        const api = this.api;
        if (!api || !element) return;
        this.element = element as HTMLVideoElement;
        try {
            const rect = element.getBoundingClientRect();
            const px = (value: number) => Math.max(0, Math.round(value));
            api.setDisplayRect(
                px(rect.left),
                px(rect.top),
                px(rect.width),
                px(rect.height)
            );
        } catch {
            /* rect is refreshed on the next frame */
        }
    }

    async open(url: string, rect: HTMLElement | null, startAt: number) {
        const api = avplayApi();
        if (!api) throw new Error('webapis.avplay is not present');
        this.close();
        this.api = api;
        this.clock.time = 0;
        this.clock.duration = 0;
        this.clock.ended = false;
        this.clock.paused = false;

        // Samsung's own sample order: open -> setListener -> setDisplayRect ->
        // prepare -> play. Calling setListener before open is not supported.
        const step = (name: string, run: () => void) => {
            try {
                run();
            } catch (error) {
                const detail = String(
                    (error as { message?: string })?.message ?? error
                ).slice(0, 120);
                throw new Error(name + ': ' + detail);
            }
        };

        step('open', () => api.open(url));
        this.opened = true;
        step('setListener', () =>
            api.setListener({
                oncurrentplaytime: () => this.read(),
                onstreamcompleted: () => {
                    this.clock.ended = true;
                    this.clock.paused = true;
                    this.emit('ended');
                    this.publish();
                    this.handlers.onEnded?.();
                },
                // The TV decodes the subtitle track itself and hands the text to
                // the app: when the platform draws nothing, we draw this instead.
                onsubtitlechange: (
                    duration: string | number,
                    text: string
                ) => {
                    // Raw markup: "<br>", "<i>", "&lt;br&gt;" all arrive escaped.
                    this.cue =
                        typeof text === 'string'
                            ? text
                                  .replace(/&lt;br\s*\/?&gt;/gi, '\n')
                                  .replace(/<br\s*\/?>/gi, '\n')
                                  .replace(/<[^>]*>/g, '')
                                  .replace(/&lt;/gi, '<')
                                  .replace(/&gt;/gi, '>')
                                  .replace(/&amp;/gi, '&')
                                  .replace(/\s+\n/g, '\n')
                                  .trim()
                            : '';
                    this.cueUntil =
                        Date.now() + (Number(duration) > 0 ? Number(duration) : 4000);
                    if (!this.cueLogged && this.cue) {
                        this.cueLogged = true;
                        tvLog().info(
                            'player',
                            'subtitle cue "' + this.cue.slice(0, 40) + '"'
                        );
                    }
                    this.publish();
                },
                onbufferingstart: () => undefined,
                onbufferingprogress: () => undefined,
                onbufferingcomplete: () => this.read(),
                onerror: (error: unknown) => {
                    this.handlers.onError?.(
                        'AVPlay: ' +
                            String(
                                (error as { message?: string })?.message ??
                                    error ??
                                    'playback error'
                            )
                    );
                },
            })
        );
        step('setDisplayRect', () => this.setDisplayRect(rect));

        await new Promise<void>((resolve, reject) => {
            api.prepareAsync(
                () => resolve(),
                (error) => {
                    const info = error as
                        | { name?: string; code?: number; message?: string }
                        | undefined;
                    const detail = info
                        ? [info.name, info.code, info.message]
                              .filter((part) => part !== undefined)
                              .join(' ')
                              .slice(0, 160)
                        : 'prepare failed';
                    reject(new Error('prepareAsync: ' + (detail || 'failed')));
                }
            );
        });

        // Display method and the resume seek are only valid once prepared.
        step('setDisplayMethod', () =>
            api.setDisplayMethod?.('PLAYER_DISPLAY_MODE_LETTER_BOX')
        );
        if (startAt > 0) {
            step('seekTo', () => api.seekTo(Math.round(startAt * 1000)));
        }
        this.readTracks();
        // Subtitles stay hidden until the app allows them (docs: silent subtitle).
        step('setSilentSubtitle', () => api.setSilentSubtitle?.(false));
        step('play', () => api.play());
        // Do not rely on oncurrentplaytime alone: the progress clock must advance
        // for resume positions, history and the seek bar.
        clearInterval(this.ticker);
        this.ticker = setInterval(() => this.read(), 1000);
        this.clock.paused = false;
        this.emit('playing');
        this.read();
        this.handlers.onPlaying?.();
    }

    resume() {
        try {
            this.api?.play();
            this.clock.paused = false;
            this.publish();
        } catch {
            /* ignore */
        }
    }

    pause() {
        try {
            this.api?.pause();
            this.clock.paused = true;
            this.publish();
        } catch {
            /* ignore */
        }
    }

    toggle(): boolean {
        if (this.clock.paused) this.resume();
        else this.pause();
        return this.clock.paused;
    }

    seekTo(seconds: number) {
        try {
            this.api?.seekTo(Math.max(0, Math.round(seconds * 1000)));
            this.clock.time = Math.max(0, seconds);
            this.clock.ended = false;
            this.publish();
        } catch {
            /* ignore */
        }
    }

    get active() {
        return this.opened;
    }

    /** Text the TV reports for the active subtitle moment. */
    private ticker?: ReturnType<typeof setInterval>;
    private element: HTMLVideoElement | null = null;
    private cue = '';
    private cueUntil = 0;
    private cueLogged = false;

    get currentCue(): string {
        if (!this.cue) return '';
        if (Date.now() > this.cueUntil) return '';
        return this.cue;
    }

    /** One line of engine facts, for the TV log. */
    describe(): string {
        const api = this.api;
        if (!api) return 'engine=avplay inactive';
        const state = (() => {
            try {
                return api.getState?.() ?? 'unknown';
            } catch {
                return 'unreadable';
            }
        })();
        const size = (() => {
            try {
                const video = api.getVideoSize?.();
                return video ? video.width + 'x' + video.height : 'unknown';
            } catch {
                return 'unreadable';
            }
        })();
        const caps =
            ' silent=' +
            typeof api.setSilentSubtitle +
            ' select=' +
            typeof api.setSelectTrack +
            ' streamInfo=' +
            typeof (api as { getCurrentStreamInfo?: unknown })
                .getCurrentStreamInfo +
            ' external=' +
            typeof (api as { setExternalSubtitlePath?: unknown })
                .setExternalSubtitlePath;
        return (
            'engine=avplay state=' +
            state +
            ' video=' +
            size +
            ' tracks=' +
            this.tracks.length +
            caps
        );
    }

    close() {
        clearInterval(this.ticker);
        this.ticker = undefined;
        this.cue = '';
        this.cueUntil = 0;
        const api = this.api;
        this.api = null;
        if (!api || !this.opened) return;
        this.opened = false;
        try {
            api.stop?.();
        } catch {
            /* ignore */
        }
        try {
            api.close();
        } catch {
            /* ignore */
        }
        this.emit('emptied');
    }
}
