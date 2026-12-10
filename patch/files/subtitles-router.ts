import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type Express, type RequestHandler } from 'express';

/**
 * Subtitle sidecar for the TV build.
 *
 * Tizen's web player renders `video.textTracks` only when the stream itself
 * carries a text track. MKV/TS files from Stalker or Xtream portals keep their
 * subtitles in embedded streams, which a web app cannot read. This router pulls
 * those streams out with ffprobe/ffmpeg and serves them as WebVTT, so the TV app
 * can attach them as ordinary <track> elements.
 *
 * Probe and prepare are separate so the TV never blocks playback: the probe is a
 * header read, prepare starts extraction in the background, and the app polls
 * `ready` before it adds the tracks.
 */

interface Track {
    readonly index: number;
    readonly language: string;
    readonly title: string;
    readonly url: string;
    readonly ready: boolean;
}

const FFMPEG = process.env['IPTVNATOR_FFMPEG'] ?? 'ffmpeg';
const FFPROBE = process.env['IPTVNATOR_FFPROBE'] ?? 'ffprobe';
/** Same identity the API uses for provider requests. */
const PROVIDER_UA =
    'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3';

/** Codecs ffmpeg can convert to WebVTT text; bitmap tracks are skipped. */
const TEXT_SUBTITLE_CODECS = new Set([
    'subrip',
    'srt',
    'ass',
    'ssa',
    'webvtt',
    'mov_text',
    'text',
    'subviewer',
    'subviewer1',
    'sami',
    'microdvd',
    'jacosub',
    'realtext',
    'mpl2',
    'pjs',
    'vplayer',
    'stl',
    'ttml',
]);

const cacheDir = join(tmpdir(), 'iptvnator-subtitles');
const probes = new Map<
    string,
    { tracks: Omit<Track, 'ready'>[]; at: number; url: string }
>();
const jobs = new Map<string, Promise<void>>();
const done = new Set<string>();

function keyOf(url: string) {
    return createHash('sha256').update(url).digest('hex').slice(0, 32);
}

function text(value: unknown, max = 80): string {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isHttpUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
        return false;
    }
}

function run(command: string, args: string[], timeoutMs = 30_000): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { windowsHide: true });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`${command} timed out`));
        }, timeoutMs);
        child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
        child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
        child.on('error', (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve(Buffer.concat(out).toString('utf8'));
            else
                reject(
                    new Error(
                        `${command} exited ${code}: ${Buffer.concat(err)
                            .toString('utf8')
                            .trim()
                            .slice(0, 200)}`
                    )
                );
        });
    });
}

async function probe(url: string) {
    const cached = probes.get(keyOf(url));
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.tracks;
    const raw = await run(
        FFPROBE,
        [
            '-v', 'error',
            '-print_format', 'json',
            '-show_streams',
            '-show_entries', 'stream=index,codec_type,codec_name:stream_tags=language,title',
            '-user_agent', PROVIDER_UA,
            url,
        ],
        45_000
    );
    const parsed = JSON.parse(raw) as {
        streams?: {
            index?: number;
            codec_type?: string;
            codec_name?: string;
            tags?: Record<string, string>;
        }[];
    };
    const key = keyOf(url);
    const tracks: Omit<Track, 'ready'>[] = [];
    let subtitleIndex = 0;
    for (const stream of parsed.streams ?? []) {
        // ffprobe says 'subtitle' for Matroska/MP4 streams, 'subtitles' for some demuxers
        if (stream.codec_type !== 'subtitle' && stream.codec_type !== 'subtitles') continue;
        // Bitmap subtitles (PGS, DVD, DVB) cannot be turned into WebVTT text
        if (!TEXT_SUBTITLE_CODECS.has(String(stream.codec_name ?? ''))) continue;
        const language = text(stream.tags?.['language'] ?? stream.tags?.['LANGUAGE']);
        const title = text(stream.tags?.['title'] ?? stream.tags?.['TITLE']) || language || `Track ${subtitleIndex + 1}`;
        tracks.push({
            index: subtitleIndex,
            language,
            title,
            url: `/subtitles/vtt/${key}/${subtitleIndex}.vtt`,
        });
        subtitleIndex += 1;
    }
    probes.set(key, { tracks, at: Date.now(), url });
    return tracks;
}

function fileFor(url: string, index: number) {
    return join(cacheDir, `${keyOf(url)}-${index}.vtt`);
}

/** A VTT without a timing line means the extraction is still running or empty. */
function hasCues(path: string): boolean {
    if (!existsSync(path)) return false;
    try {
        if (statSync(path).size <= 8) return false;
        return readFileSync(path, 'utf8').includes('-->');
    } catch {
        return false;
    }
}

function isRunning(url: string, index: number): boolean {
    return jobs.has(`${keyOf(url)}:${index}`);
}

async function extract(url: string, index: number) {
    const target = fileFor(url, index);
    if (existsSync(target) && statSync(target).size > 0) return;
    mkdirSync(cacheDir, { recursive: true });
    const args = (charset?: string) => [
        '-y', '-v', 'error',
        ...(charset ? ['-sub_charenc', charset] : []),
        '-user_agent', PROVIDER_UA,
        '-i', url,
        '-map', `0:s:${index}`,
        '-f', 'webvtt',
        target,
    ];
    await run(FFMPEG, args(), 15 * 60_000);
    try {
        const text = readFileSync(target, 'utf8');
        // A Latin-1 track decoded as UTF-8 shows up as "Ã", "Â" or "â€".
        if (/Ã|Â|â€/.test(text)) {
            console.warn('[subtitles] repairing charset for', keyOf(url), index);
            await run(FFMPEG, args('ISO-8859-1'), 15 * 60_000);
        }
    } catch {
        /* nothing to repair */
    }
}

function ensure(url: string, index: number) {
    const jobKey = `${keyOf(url)}:${index}`;
    const running = jobs.get(jobKey);
    if (running) return running;
    const job = extract(url, index)
        .catch((error) => {
            console.warn('[subtitles] extraction failed', jobKey, String(error).slice(0, 160));
        })
        .finally(() => {
            jobs.delete(jobKey);
            done.add(jobKey);
        });
    jobs.set(jobKey, job);
    return job;
}

export function mountSubtitles(app: Express, cors: RequestHandler) {
    app.options('/subtitles', cors);
    app.get('/subtitles', cors, async (req, res) => {
        const url = String(req.query['url'] ?? '');
        if (!isHttpUrl(url)) {
            res.status(400).json({ message: 'Pass an http(s) url' });
            return;
        }
        try {
            const tracks = await probe(url);
            res.json({
                tracks: tracks.map((track) => ({
                    ...track,
                    ready: hasCues(fileFor(url, track.index)),
                })),
            });
        } catch (error) {
            res.status(502).json({ message: 'Probe failed', detail: String(error).slice(0, 200) });
        }
    });

    app.options('/subtitles/prepare', cors);
    app.post('/subtitles/prepare', cors, express.json({ limit: '4kb' }), async (req, res) => {
        const url = String((req.body as { url?: string } | undefined)?.url ?? req.query['url'] ?? '');
        if (!isHttpUrl(url)) {
            res.status(400).json({ message: 'Pass an http(s) url' });
            return;
        }
        try {
            const tracks = await probe(url);
            // Sequential extraction: parallel ffmpeg reads make portals reset the connection.
            void tracks.reduce(
                (chain, track) => chain.then(() => ensure(url, track.index)),
                Promise.resolve()
            );
            res.json({ started: tracks.length });
        } catch (error) {
            res.status(502).json({ message: 'Probe failed', detail: String(error).slice(0, 200) });
        }
    });

    app.options('/subtitles/ready', cors);
    app.get('/subtitles/ready', cors, async (req, res) => {
        const url = String(req.query['url'] ?? '');
        if (!isHttpUrl(url)) {
            res.status(400).json({ message: 'Pass an http(s) url' });
            return;
        }
        try {
            const tracks = await probe(url);
            const withState = tracks.map((track) => ({
                ...track,
                ready: hasCues(fileFor(url, track.index)),
            }));
            res.json({
                tracks: withState,
                ready: withState.some((track) => track.ready),
            });
        } catch (error) {
            res.status(502).json({ message: 'Probe failed', detail: String(error).slice(0, 200) });
        }
    });

    app.get('/subtitles/vtt/:key/:file', cors, (req, res) => {
        const file = String(req.params.file ?? '');
        if (!/^\d+\.vtt$/.test(file)) {
            res.status(400).json({ message: 'Bad track' });
            return;
        }
        const url = [...probes.entries()].find(([key]) => key === req.params.key)?.[1];
        const index = Number(file.replace('.vtt', ''));
        if (!url) {
            res.status(404).json({ message: 'Unknown stream' });
            return;
        }
        const key = String(req.params.key);
        const target = join(cacheDir, `${key}-${index}.vtt`);
        const stream = probes.get(key)?.url;
        if (!hasCues(target)) {
            const finished = stream && done.has(`${keyOf(stream)}:${index}`);
            if (finished) {
                // Extraction finished with no cues: the track is empty in the file.
                res.status(204).end();
                return;
            }
            // Lazy extraction: only the track the viewer picked is pulled out.
            if (stream && !isRunning(stream, index)) void ensure(stream, index);
            res.status(202).json({ message: 'Extracting' });
            return;
        }
        res.type('text/vtt').sendFile(target);
    });
}
