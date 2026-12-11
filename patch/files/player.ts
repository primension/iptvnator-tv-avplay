import { Media, Playback, Progress } from '@iptvnator/tv/util';
import { tvLog } from './tv-log';
import { AvPlayEngine, avplayAvailable } from './avplay-engine';

/** The stream's file type from its path, never the address itself. */
function mediaType(url: string) {
    try {
        return (
            /\.([a-z0-9]{2,5})$/i
                .exec(new URL(url).pathname)?.[1]
                .toLowerCase() ?? 'no file type'
        );
    } catch {
        return 'unreadable address';
    }
}
/** Owns the only native video element. History begins at `playing`, never at intent. */
export class NativePlayer {
    item?: Media;
    lastPlayback?: { sourceId: string; url: string };
    clearDiagnostic() {
        this.lastPlayback = undefined;
    }
    get hasConfirmedPlayback() {
        return this.confirmed && !this.video.paused && !this.video.ended;
    }
    get restoringPosition() {
        return !!this.restore && !this.restore.failed;
    }
    private confirmed = false;
    private completed = false;
    /** When the current item was opened, until it plays. */
    private opened = 0;
    private revision = 0;
    private timer?: ReturnType<typeof setInterval>;
    private restore?: {
        target: number;
        deadline: number;
        lastAttempt: number;
        attempted: boolean;
        failed: boolean;
    };
    private restoreTimer?: ReturnType<typeof setInterval>;
    private generation = 0;
    private engine = new AvPlayEngine();
    private engineTimer?: ReturnType<typeof setInterval>;

    /** Whether anything is playing right now, on either engine. */
    get isPlayingNow(): boolean {
        if (this.engine.active)
            return !this.engine.clock.paused && !this.engine.clock.ended;
        return !this.video.paused && !this.video.ended && !this.video.error;
    }

    /** The native engine while a movie or episode runs on AVPlay. */
    get avplay() {
        return this.engine.active ? this.engine : null;
    }

    /** Keeps the native surface on the element's rectangle. */
    syncDisplay(element: HTMLElement | null) {
        if (this.engine.active) this.engine.setDisplayRect(element);
    }
    private handlers: Record<string, () => void>;
    constructor(
        readonly video: HTMLVideoElement,
        private save: (progress: Progress) => Promise<void>,
        private failure: (message: string) => void,
        private changed: () => void,
        private saveFailure: (
            message: string,
            retry: () => Promise<void>,
            progress: Progress
        ) => void = failure,
        private onPlaying: (item: Media) => void = () => undefined
    ) {
        this.handlers = {
            playing: () => {
                const source = this.video.getAttribute('src')
                    ? this.video.src
                    : this.video.querySelector('source')?.src;
                if (
                    !this.item ||
                    !source ||
                    this.video.currentSrc !== source ||
                    this.video.readyState < 2 ||
                    this.video.paused ||
                    this.video.ended
                )
                    return;
                this.confirmed = true;
                if (this.opened) {
                    tvLog().info(
                        'player',
                        `Playing after ${((Date.now() - this.opened) / 1000).toFixed(1)} s`
                    );
                    this.opened = 0;
                }
                this.onPlaying(this.item);
                this.tryRestore(true);
                this.persist();
                this.changed();
            },
            loadedmetadata: () => this.tryRestore(),
            durationchange: () => this.tryRestore(),
            canplay: () => this.tryRestore(),
            progress: () => this.tryRestore(),
            seeked: () => {
                this.tryRestore(true);
                this.persist();
                this.changed();
            },
            pause: () => {
                this.persist();
                this.changed();
            },
            ended: () => {
                if (this.confirmed && this.item?.kind !== 'live') {
                    this.completed = true;
                    this.cancelRestore();
                }
                this.persist();
                this.changed();
            },
            error: () => {
                if (!this.item) return;
                const media = this.video.error;
                tvLog().error(
                    'player',
                    `Playback error${media ? ` ${media.code}` : ''}${
                        media?.message ? `: ${media.message}` : ''
                    }`
                );
                this.failure(
                    'This stream could not be played. Check codec, network and provider media headers. The API backend does not relay video.'
                );
            },
            timeupdate: () => {
                this.tryRestore(true);
                this.changed();
            },
        };
        Object.keys(this.handlers).forEach((name) =>
            video.addEventListener(name, this.handlers[name])
        );
        document.addEventListener('visibilitychange', this.visibility);
        window.addEventListener('pagehide', this.visibility);
        this.timer = setInterval(() => this.persist(), 10000);
    }
    private visibility = () => {
        this.persist();
        if (document.hidden) this.video.pause();
    };
    async play(
        item: Media,
        playback: Playback,
        resume: number,
        revision = 0,
        presentation: 'fullscreen' | 'preview' = 'fullscreen'
    ) {
        this.stop();
        const generation = ++this.generation;
        this.item = item;
        this.completed = false;
        this.revision = revision;
        this.lastPlayback = { sourceId: item.sourceId, url: playback.url };
        this.opened = Date.now();
        tvLog().info(
            'player',
            `Opening ${item.kind} (${mediaType(playback.url)})`
        );
        if (item.kind !== 'live' && Number.isFinite(resume) && resume > 0)
            this.startRestore(resume);
        this.confirmed = false;
        // Movies and series go through the TV's native player: it demuxes the
        // container itself, so embedded subtitle tracks work (AVPlay).
        // Live preview inside the channel browser keeps the element: the native
        // plane sits below the page and would be covered by the overlay.
        if (avplayAvailable() && (item.kind !== 'live' || presentation === 'fullscreen')) {
            this.attachEngine(item);
            try {
                // Live channels never resume: they start at the live edge.
                await this.engine.open(
                    playback.url,
                    this.video,
                    item.kind !== 'live' && Number.isFinite(resume) && resume > 0
                        ? resume
                        : 0
                );
                this.cancelRestore();
                tvLog().info('player', this.engine.describe());
                // Save progress on a fixed cadence: the <video> element fires
                // nothing while AVPlay plays, so history/resume depended on it.
                clearInterval(this.engineTimer);
                this.engineTimer = setInterval(() => this.saveEngineProgress(), 5000);
                this.saveEngineProgress();
                this.changed();
                return;
            } catch (error) {
                const reason = String(
                    (error as { message?: string })?.message ?? error
                ).slice(0, 140);
                tvLog().warn(
                    'player',
                    `AVPlay did not start, using <video>: ${reason}`
                );
                this.failure(
                    'Native player could not start (' + reason + '). Playing with the built-in player.'
                );
                this.engine.close();
            }
        }
        this.setSource(playback.url);
        this.video.load();
        try {
            await this.video.play();
        } catch (error) {
            const reason =
                error instanceof DOMException ? error.name : 'MediaError';
            if (this.generation === generation) {
                tvLog().warn('player', `Playback did not start (${reason})`);
                this.failure(
                    `Playback did not start (${reason}). Press Play to retry. This stream may need unsupported media headers or codecs.`
                );
            }
        }
        this.changed();
    }
    private setSource(url: string) {
        let hls = false;
        try {
            hls = /\.m3u8$/i.test(new URL(url).pathname);
        } catch {
            // Keep the native URL handling for sources without a known format.
        }
        if (!hls) {
            this.video.src = url;
            return;
        }
        // webOS 5 needs explicit HLS transport selection. Keep the standard
        // <source> path on Tizen too; native Samsung playback needs device acceptance.
        const source = this.video.ownerDocument.createElement('source');
        source.src = url;
        source.type = 'application/vnd.apple.mpegurl';
        source.addEventListener('error', () => {
            // A rejected <source> need not emit an error on <video>.
            if (source.parentNode === this.video) this.handlers.error();
        });
        this.video.appendChild(source);
    }
    private lastEngineSave = 0;

    /** Called from the player view while it renders; throttled to 5 s. */
    checkpoint() {
        if (!this.engine.active) return;
        const now = Date.now();
        if (now - this.lastEngineSave < 5000) return;
        this.lastEngineSave = now;
        this.saveEngineProgress();
    }

    /** Wires the native engine to this player's bookkeeping. */
    private attachEngine(item: Media) {
        this.engine.setHandlers({
            onTime: () => this.changed(),
            onPlaying: () => {
                this.confirmed = true;
                this.onPlaying(item);
                this.persist();
                this.changed();
            },
            onEnded: () => {
                this.completed = true;
                this.cancelRestore();
                this.persist();
                this.changed();
            },
            onError: (message: string) =>
                this.failure('Playback failed: ' + message),
        });
    }

    /**
     * Moves the running item between the two engines when the layout changes.
     *
     * AVPlay draws on a plane below the page, so a *small* window over the
     * channel browser cannot show it - there the element is used. Fullscreen
     * goes back to the native engine, which is the whole point of this patch.
     */
    async reparent(fullscreen: boolean) {
        const item = this.item;
        const url = this.lastPlayback?.url;
        if (!item || !url) return;
        const wantEngine =
            avplayAvailable() && (fullscreen || item.kind !== 'live');
        const usingEngine = this.engine.active;
        if (wantEngine === usingEngine) {
            this.syncDisplay(this.video);
            return;
        }

        const at = usingEngine
            ? this.engine.clock.time
            : Number.isFinite(this.video.currentTime)
              ? this.video.currentTime
              : 0;
        const resumeAt = item.kind === 'live' ? 0 : at;

        if (usingEngine) {
            // fullscreen -> preview: back to the element
            tvLog().info('player', 'engine -> element (preview)');
            this.engine.close();
            this.setSource(url);
            this.video.load();
            try {
                this.video.currentTime = resumeAt;
            } catch {
                /* live has no position */
            }
            this.video
                .play()
                .catch(() => this.failure('Preview could not start.'));
            this.changed();
            return;
        }

        // preview -> fullscreen: native engine
        tvLog().info('player', 'element -> engine (fullscreen)');
        try {
            this.video.pause();
            this.video.removeAttribute('src');
            this.video
                .querySelectorAll('source')
                .forEach((source) => source.remove());
            this.video.load();
            this.attachEngine(item);
            await this.engine.open(url, this.video, resumeAt);
            this.confirmed = true;
            this.changed();
        } catch (error) {
            const reason = String(
                (error as { message?: string })?.message ?? error
            ).slice(0, 120);
            tvLog().warn('player', 'engine switch failed: ' + reason);
            // stay on the element rather than leaving the user with nothing
            this.setSource(url);
            this.video.load();
            this.video
                .play()
                .catch(() => this.failure('Playback could not continue.'));
            this.changed();
        }
    }

    /**
     * Progress for the native engine. `persist()` guards on the <video>
     * element (confirmed/seeking), which never reflects AVPlay playback, so the
     * engine path saves straight from its own clock.
     */
    private saveEngineProgress() {
        const item = this.item;
        if (!item || !this.engine.active || item.kind === 'live') return;
        const seconds = this.engine.clock.time;
        const duration = this.engine.clock.duration;
        const progress: Progress = {
            item,
            seconds,
            duration,
            updated: Date.now(),
            revision: this.revision,
            ...(this.completed ? { watched: true } : {}),
        };
        this.lastEngineSave = Date.now();
        tvLog().info(
            'player',
            'engine progress ' +
                Math.round(seconds) +
                '/' +
                Math.round(duration) +
                ' s'
        );
        this.save(progress).catch((error) => {
            tvLog().warn('player', 'progress save failed: ' + String(error));
            this.saveFailure(
                'Viewing progress could not be saved. Free TV storage and retry.',
                () => this.save(progress),
                progress
            );
        });
    }

    persist() {
        const item = this.item;
        if (!item || !this.confirmed || this.restore || this.video.seeking)
            return;
        const seconds = this.engine.active
            ? this.engine.clock.time
            : Number.isFinite(this.video.currentTime)
              ? this.video.currentTime
              : 0;
        const duration = this.engine.active
            ? this.engine.clock.duration
            : Number.isFinite(this.video.duration)
              ? this.video.duration
              : 0;
        const progress: Progress = {
            item,
            seconds,
            duration,
            updated: Date.now(),
            revision: this.revision,
            ...(this.completed ? { watched: true } : {}),
        };
        tvLog().info(
            'player',
            'progress ' +
                Math.round(seconds) +
                '/' +
                Math.round(duration) +
                ' s engine=' +
                (this.engine.active ? 'avplay' : 'video')
        );
        this.save(progress).catch(() =>
            this.saveFailure(
                'Viewing progress could not be saved. Free TV storage and retry.',
                () => this.save(progress),
                progress
            )
        );
    }
    stop() {
        clearInterval(this.engineTimer);
        this.engineTimer = undefined;
        // Save while the engine still owns the clock: closing it first made
        // persist() read the idle <video> element and write 0 seconds over the
        // real position, which is what kept titles out of Continue watching.
        const wasEngine = this.engine.active;
        if (wasEngine) this.saveEngineProgress();
        this.engine.close();
        if (!wasEngine) this.persist();
        this.cancelRestore();
        this.item = undefined;
        this.confirmed = false;
        this.generation++;
        this.video.pause();
        this.video.removeAttribute('src');
        this.video
            .querySelectorAll('source')
            .forEach((source) => source.remove());
        this.video.load();
    }
    resume() {
        if (this.engine.active) {
            this.engine.resume();
            return;
        }
        if (this.restore?.failed) this.startRestore(this.restore.target);
        this.video
            .play()
            .catch(() => this.failure('Playback could not resume.'));
    }
    pause() {
        if (this.engine.active) {
            this.engine.pause();
            return;
        }
        this.video.pause();
    }
    toggle() {
        if (this.engine.active) {
            this.engine.toggle();
            return;
        }
        if (this.video.paused) this.resume();
        else this.pause();
    }
    seek(delta: number) {
        this.seekTo(
            (this.engine.active ? this.engine.clock.time : this.video.currentTime) +
                delta
        );
    }
    seekTo(seconds: number) {
        if (
            !this.item ||
            this.item.kind === 'live' ||
            !Number.isFinite(seconds)
        )
            return;
        if (this.engine.active) {
            this.engine.seekTo(seconds);
            this.changed();
            return;
        }
        const target = Math.max(
            0,
            Number.isFinite(this.video.duration) && this.video.duration > 0
                ? Math.min(this.video.duration, seconds)
                : seconds
        );
        if (target > 0) {
            this.startRestore(target);
            this.tryRestore();
        } else {
            try {
                this.video.currentTime = 0;
                this.completed = false;
                this.cancelRestore();
            } catch {
                this.failure(
                    'This stream is not ready to seek. Try again after playback starts.'
                );
            }
        }
        this.changed();
    }
    private cancelRestore() {
        clearInterval(this.restoreTimer);
        this.restoreTimer = undefined;
        this.restore = undefined;
    }
    private startRestore(target: number) {
        this.cancelRestore();
        this.restore = {
            target,
            deadline: Date.now() + 30000,
            lastAttempt: -Infinity,
            attempted: false,
            failed: false,
        };
        this.restoreTimer = setInterval(() => this.tryRestore(), 250);
    }
    private tryRestore(confirm = false) {
        const pending = this.restore;
        const v = this.video;
        if (!pending || pending.failed || !this.item) return;
        // A setter may be accepted before the native pipeline actually seeks.
        // Keep the old saved progress until a media event confirms the result.
        const target =
            Number.isFinite(v.duration) && v.duration > 0
                ? Math.min(pending.target, Math.max(0, v.duration - 1))
                : pending.target;
        if (
            confirm &&
            pending.attempted &&
            !v.seeking &&
            v.readyState >= 2 &&
            Math.abs(v.currentTime - target) <= Math.min(2, target / 4)
        ) {
            this.completed = false;
            this.cancelRestore();
            return;
        }
        if (Date.now() >= pending.deadline) {
            pending.failed = true;
            clearInterval(this.restoreTimer);
            v.pause();
            this.failure(
                'Could not restore the saved position. It is preserved. Retry playback or choose a position on the timeline.'
            );
            this.changed();
            return;
        }
        // webOS may report metadata long before it accepts a VOD seek.
        if (
            !this.confirmed ||
            v.readyState < 2 ||
            v.seeking ||
            Date.now() - pending.lastAttempt < 750
        )
            return;
        let seekable = false;
        for (let i = 0; i < v.seekable.length; i++)
            if (v.seekable.start(i) <= target && v.seekable.end(i) >= target)
                seekable = true;
        if (
            !seekable &&
            (v.seekable.length ||
                v.readyState < 3 ||
                !Number.isFinite(v.duration) ||
                v.duration <= 0)
        )
            return;
        pending.lastAttempt = Date.now();
        try {
            v.currentTime = target;
            pending.attempted = true;
        } catch {
            // Readiness events and the bounded timer retry rejected early seeks.
        }
    }
    dispose() {
        this.stop();
        clearInterval(this.timer);
        Object.keys(this.handlers).forEach((name) =>
            this.video.removeEventListener(name, this.handlers[name])
        );
        document.removeEventListener('visibilitychange', this.visibility);
        window.removeEventListener('pagehide', this.visibility);
    }
}
