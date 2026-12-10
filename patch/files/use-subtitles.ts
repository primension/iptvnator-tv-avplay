import { useEffect, useState } from 'preact/hooks';
import { tvLog } from '@iptvnator/tv/data-access';

/**
 * Turns embedded subtitle streams into <track> elements.
 *
 * The TV runtime cannot read subtitles that live inside an MKV/TS stream, so the
 * home server extracts them (ffprobe/ffmpeg) and serves WebVTT. Playback is never
 * blocked: the probe is a header read, extraction runs in the background, and the
 * tracks are attached once the server reports them ready.
 */
export interface SidecarTrack {
    readonly index: number;
    readonly language: string;
    readonly title: string;
    readonly src: string;
}

const POLL_MS = 3000;
const MAX_POLLS = 60; // ~3 minutes for a large movie on a slow portal

function base(backend: string) {
    return backend.replace(/\/+$/, '');
}

export function useSubtitleSidecar(
    backend: string,
    url: string,
    enabled: boolean
): SidecarTrack[] {
    const [tracks, setTracks] = useState<SidecarTrack[]>([]);

    useEffect(() => {
        setTracks([]);
        if (!enabled || !backend || !url) return;
        const origin = base(backend);
        if (!/^https?:\/\//i.test(url)) return;
        if (!/^https?:\/\//i.test(origin)) return;

        let cancelled = false;
        const controller = new AbortController();
        const json = (path: string, init?: RequestInit) =>
            fetch(origin + path, { ...init, signal: controller.signal }).then(
                (response) =>
                    response.ok ? response.json() : Promise.reject(response.status)
            );

        void (async () => {
            try {
                const probe = await json(
                    `/subtitles?url=${encodeURIComponent(url)}`
                );
                const available: { index: number; language: string; title: string; url: string }[] =
                    Array.isArray(probe?.tracks) ? probe.tracks : [];
                if (!available.length || cancelled) return;
                if (!cancelled) {
                    tvLog().info(
                        'player',
                        'extracted subtitle tracks: ' + available.length
                    );
                }
                setTracks(
                    available.map((track) => ({
                        index: track.index,
                        language: track.language ?? '',
                        title: track.title ?? `Track ${track.index + 1}`,
                        src: origin + track.url,
                    }))
                );
            } catch {
                // No text subtitle streams in this file, or the server is away.
                if (!cancelled) {
                    tvLog().info('player', 'extracted subtitle tracks: 0');
                }
            }
        })();

        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [backend, url, enabled]);

    return tracks;
}
