import { useEffect, useMemo, useRef, useState } from 'preact/hooks';

/** One timed subtitle cue. */
export interface Cue {
    readonly start: number;
    readonly end: number;
    readonly text: string;
}


const LANGUAGE_NAMES: Record<string, string> = {
    en: 'English', de: 'German', es: 'Spanish', fr: 'French', it: 'Italian',
    da: 'Danish', sv: 'Swedish', no: 'Norwegian', nb: 'Norwegian', fi: 'Finnish',
    is: 'Icelandic', nl: 'Dutch', pl: 'Polish', pt: 'Portuguese', ru: 'Russian',
    ar: 'Arabic', tr: 'Turkish', cs: 'Czech', sk: 'Slovak', hu: 'Hungarian',
    ro: 'Romanian', bg: 'Bulgarian', hr: 'Croatian', sr: 'Serbian', sl: 'Slovenian',
    uk: 'Ukrainian', el: 'Greek', he: 'Hebrew', hi: 'Hindi', ja: 'Japanese',
    ko: 'Korean', zh: 'Chinese', th: 'Thai', vi: 'Vietnamese', id: 'Indonesian',
    ms: 'Malay', et: 'Estonian', lv: 'Latvian', lt: 'Lithuanian', fa: 'Persian',
    ur: 'Urdu', bn: 'Bengali', ta: 'Tamil', te: 'Telugu', ml: 'Malayalam',
    sw: 'Swedish', af: 'Afrikaans', sq: 'Albanian', mk: 'Macedonian',
    bs: 'Bosnian', be: 'Belarusian', ka: 'Georgian', hy: 'Armenian',
};

/** ISO 639-2/B codes ffmpeg writes, mapped to their 639-1 form. */
const THREE_LETTER: Record<string, string> = {
    eng: 'en', ger: 'de', deu: 'de', spa: 'es', fre: 'fr', fra: 'fr', ita: 'it',
    dan: 'da', swe: 'sv', nor: 'no', nob: 'no', nno: 'no', fin: 'fi',
    ice: 'is', isl: 'is', dut: 'nl', nld: 'nl', pol: 'pl', por: 'pt',
    rus: 'ru', ara: 'ar', tur: 'tr', cze: 'cs', ces: 'cs', slo: 'sk',
    slk: 'sk', hun: 'hu', rum: 'ro', ron: 'ro', bul: 'bg', hrv: 'hr',
    srp: 'sr', slv: 'sl', ukr: 'uk', gre: 'el', ell: 'el', heb: 'he',
    hin: 'hi', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', tha: 'th',
    vie: 'vi', ind: 'id', may: 'ms', msa: 'ms', est: 'et', lav: 'lv',
    lit: 'lt', per: 'fa', fas: 'fa', urd: 'ur', ben: 'bn', tam: 'ta',
    tel: 'te', mal: 'ml', swa: 'sv', afr: 'af', sqi: 'sq', mkd: 'mk',
    bos: 'bs', bel: 'be', kat: 'ka', geo: 'ka', hye: 'hy', arm: 'hy',
};

/** "en-GB", "eng", "swe", "EN" -> "English"/"Swedish"; unknown codes as-is. */
export function languageName(code: string): string {
    const value = (code ?? '').trim().toLowerCase();
    if (!value) return '';
    const short = value.split(/[-_;]/)[0];
    const mapped = THREE_LETTER[short] ?? (short.length === 2 ? short : '');
    return LANGUAGE_NAMES[short] ?? LANGUAGE_NAMES[mapped] ?? '';
}

/** Stable key for matching a track across titles: "swe"/"sv-SE" -> "sv". */
const ALIASES: Record<string, string> = {
    // providers tag Nordic tracks by country as often as by language
    sw: 'sv',
    se: 'sv',
    swe: 'sv',
    sv: 'sv',
    dk: 'da',
    da: 'da',
    dan: 'da',
    no: 'no',
    nb: 'no',
    nn: 'no',
    nor: 'no',
    fi: 'fi',
    fin: 'fi',
    is: 'is',
    ice: 'is',
};

export function languageKey(code: string): string {
    const value = (code ?? '').trim().toLowerCase();
    if (!value) return '';
    const short = value.split(/[-_;]/)[0];
    return ALIASES[short] ?? THREE_LETTER[short] ?? short;
}

const PREFERRED_KEY = 'iptvnator.tv.subtitleLanguage';

/** The subtitle language the viewer picked last, as a {@link languageKey}. */
export function readPreferredSubtitle(): string {
    try {
        return localStorage.getItem(PREFERRED_KEY) ?? '';
    } catch {
        return '';
    }
}

export function storePreferredSubtitle(key: string) {
    try {
        if (key) localStorage.setItem(PREFERRED_KEY, key);
        else localStorage.removeItem(PREFERRED_KEY);
    } catch {
        /* storage unavailable */
    }
}

/** A readable track label: the file's title, else the language, else Track N. */
export function trackLabel(
    title: string,
    language: string,
    position: number
): string {
    const named = languageName(language);
    const trimmed = (title ?? '').trim();
    const looksDefault = !trimmed || /^track\s*\d+$/i.test(trimmed);
    if (!looksDefault && named && !trimmed.toLowerCase().includes(named.toLowerCase()))
        return trimmed + ' (' + named + ')';
    if (!looksDefault) return trimmed;
    if (named) return named;
    if (trimmed) return trimmed;
    return 'Track ' + (position + 1);
}

/** WebVTT/SRT text -> plain multi-line text (br tags become real breaks). */
export function normalizeCueText(raw: string): string {
    const decoded = raw
        // escaped markup first, so "&lt;br&gt;" is treated as a line break too
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#0?39;|&apos;/gi, "'")
        .replace(/&amp;/gi, '&');
    return decoded
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/\{\\[^}]*\}/g, '')
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter((line) => line.length > 0)
        .join('\n')
        .trim();
}

function timestamp(value: string): number {
    const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(value.trim());
    if (!match) return Number.NaN;
    const hours = match[1] ? Number(match[1]) : 0;
    const minutes = Number(match[2]);
    const seconds = Number(match[3]);
    const millis = Number(match[4].padEnd(3, '0'));
    return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

/**
 * Parses WebVTT (and the SRT blocks that look the same once the header is gone).
 * Only the cue timing and text matter here: styling tags are stripped so the
 * overlay renders plain text.
 */
export function parseCues(payload: string): Cue[] {
    const cues: Cue[] = [];
    const normalised = payload.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
    const blocks = normalised.split(/\n{2,}/);
    for (const block of blocks) {
        const lines = block.split('\n').filter((line) => line.trim().length > 0);
        if (!lines.length) continue;
        let index = 0;
        if (!lines[0].includes('-->') && lines.length > 1) index = 1;
        const timing = lines[index];
        if (!timing || !timing.includes('-->')) continue;
        const [from, to] = timing.split('-->');
        const start = timestamp(from);
        // WebVTT may append cue settings ("position:50%") after the end time
        const end = timestamp((to ?? '').trim().split(/\s+/)[0]);
        if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
        const text = normalizeCueText(lines.slice(index + 1).join('\n'));
        if (text) cues.push({ start, end, text });
    }
    return cues.sort((a, b) => a.start - b.start);
}

export function cueAt(cues: readonly Cue[], time: number): Cue | undefined {
    let low = 0;
    let high = cues.length - 1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        const cue = cues[middle];
        if (time < cue.start) high = middle - 1;
        else if (time > cue.end) low = middle + 1;
        else return cue;
    }
    return undefined;
}

/** Loads a VTT file once and returns its cues. */
export function useCues(src: string): Cue[] {
    const [cues, setCues] = useState<Cue[]>([]);
    useEffect(() => {
        setCues([]);
        if (!src) return;
        let cancelled = false;
        const controller = new AbortController();
        void (async () => {
            for (let attempt = 0; attempt < 90 && !cancelled; attempt += 1) {
                try {
                    const response = await fetch(src, {
                        signal: controller.signal,
                    });
                    if (response.status === 204) return;
                    if (response.status === 202) {
                        // the server is still extracting this track
                        await new Promise((resolve) => setTimeout(resolve, 2000));
                        continue;
                    }
                    if (!response.ok) return;
                    const text = await response.text();
                    const parsed = parseCues(text);
                    if (!parsed.length) {
                        // a VTT that arrived before extraction finished
                        await new Promise((resolve) => setTimeout(resolve, 2000));
                        continue;
                    }
                    if (!cancelled) setCues(parsed);
                    return;
                } catch {
                    return;
                }
            }
        })();
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [src]);
    return cues;
}

/**
 * The cue that belongs to the element's current position. Tizen fires
 * `timeupdate` about four times a second, which is enough for subtitles; a
 * paused frame still shows the cue it landed on.
 */
export function useActiveCue(
    video: { current: HTMLVideoElement | null },
    cues: readonly Cue[]
): Cue | undefined {
    const [time, setTime] = useState(0);
    const last = useRef(0);
    useEffect(() => {
        const element = video.current;
        if (!element) return;
        const update = () => {
            if (element.currentTime !== last.current) {
                last.current = element.currentTime;
                setTime(element.currentTime);
            }
        };
        update();
        element.addEventListener('timeupdate', update);
        element.addEventListener('seeked', update);
        element.addEventListener('play', update);
        const timer = setInterval(update, 250);
        return () => {
            element.removeEventListener('timeupdate', update);
            element.removeEventListener('seeked', update);
            element.removeEventListener('play', update);
            clearInterval(timer);
        };
    }, [video, video.current]);
    return useMemo(() => cueAt(cues, time), [cues, time]);
}

/** Cues drawn by the app: Samsung's HTML5 pipeline ignores <track> elements. */
export const SUBTITLE_SCALE_MIN = 0.6;
export const SUBTITLE_SCALE_MAX = 2.2;
const SCALE_KEY = 'iptvnator.tv.subtitleScale';

/** Remembered text scale for the drawn subtitles. */
export function readSubtitleScale(): number {
    try {
        const stored = Number(localStorage.getItem(SCALE_KEY));
        if (Number.isFinite(stored) && stored > 0)
            return Math.min(SUBTITLE_SCALE_MAX, Math.max(SUBTITLE_SCALE_MIN, stored));
    } catch {
        /* storage unavailable */
    }
    return 1;
}

export function storeSubtitleScale(scale: number) {
    try {
        localStorage.setItem(SCALE_KEY, String(scale));
    } catch {
        /* storage unavailable */
    }
}

export function SubtitleOverlay({
    text,
    raised,
    scale,
}: {
    text: string;
    raised: boolean;
    scale: number;
}) {
    if (!text) return null;
    return (
        <div
            class={`subtitle-overlay${raised ? ' raised' : ''}`}
            style={{ fontSize: `${Math.round(34 * scale)}px` }}
            aria-live="off"
        >
            {text.split('\n').map((line, index) => (
                <span key={index}>{line}</span>
            ))}
        </div>
    );
}
