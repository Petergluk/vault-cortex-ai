export type LowValuePreset = 'all' | 'mojibake' | 'media_stub';

export interface LowValueFilterCriteria {
    maxSize: number | null;
    qualities?: number[];
    maxQuality?: number | null;
    lowValuePreset: LowValuePreset;
}

export interface FilterableNote {
    size: number;
    bodyLength?: number;
    content?: string;
    path?: string;
    metadata?: {
        quality_score?: number;
        summary?: string;
    };
}

export const MEDIA_STUB_MAX_CHARS = 350;

const FRONTMATTER_RE = /^---\s*[\s\S]*?---\s*/;
const MOJIBAKE_LATIN1_RE = /(?:\u00D0[\u0080-\u00BF]|\u00D1[\u0080-\u008F\u0091-\u009F\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013-\u203A\u2122]){2,}/;
const MOJIBAKE_WEST_RE = /\u00C3[\u0080-\u00BF](?:[\s\S]{0,40}\u00C3[\u0080-\u00BF])/;
const MOJIBAKE_CP1251_RE = /(?:\u0420[\u0402-\u040F\u0451-\u045F\u2018-\u203A\u00A0-\u00BF\u0490\u0491]|\u0421[\u0402-\u040F\u0451-\u045F\u2018-\u203A\u00A0-\u00BF\u0490\u0491]){2,}/;
const MEDIA_STUB_KEYWORD_RE = /(?:видео|фото|вложени[ея]|медиафайл|недоступн|удален[оа]?|\breels?\b|\bshorts?\b|\byoutube\b|youtu\.be|\btiktok\b|\bvideo\b|\bphoto\b|\bimage\b|\battachment\b|\bunavailable\b|\bdeleted\b)/i;
const MEDIA_EMBED_ONLY_RE = /^(?:\s*(?:!\[\[[^\]]+\]\]|!\[[^\]]*\]\([^)]+\)))+\s*$/;

export function stripFrontmatter(content: string): string {
    return (content || '').replace(FRONTMATTER_RE, '').trim();
}

export const PREVIEW_TRUNCATION_LIMIT = 1000;

export function getBodyCharCount(content?: string | null): number {
    return stripFrontmatter(content || '').length;
}

/**
 * Returns full body character length excluding YAML frontmatter:
 * - Uses indexed bodyLength when present (exact even for 30,000+ char notes).
 * - Otherwise uses stripped preview content if it is below the 1,000-char preview cap.
 * - Falls back to file.size for older cached long notes before re-indexing.
 */
export function getEffectiveBodyLength(file: FilterableNote): number {
    if (typeof file.bodyLength === 'number' && Number.isFinite(file.bodyLength) && file.bodyLength >= 0) {
        return file.bodyLength;
    }
    if (typeof file.content === 'string') {
        const previewLen = getBodyCharCount(file.content);
        if (previewLen < PREVIEW_TRUNCATION_LIMIT - 5) {
            return previewLen;
        }
    }
    return file.size || 0;
}

export function formatCharCount(value: number): string {
    return Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

export function hasMojibake(text: string): boolean {
    if (!text) return false;
    if (text.includes('\uFFFD')) return true;
    return MOJIBAKE_LATIN1_RE.test(text) || MOJIBAKE_WEST_RE.test(text) || MOJIBAKE_CP1251_RE.test(text);
}

export function isMediaStub(text: string, size: number): boolean {
    const cleaned = stripFrontmatter(text);
    if (!cleaned) return false;
    if (MEDIA_EMBED_ONLY_RE.test(cleaned)) return true;
    if (cleaned.length > MEDIA_STUB_MAX_CHARS && size > 900) return false;
    return cleaned.length <= MEDIA_STUB_MAX_CHARS && MEDIA_STUB_KEYWORD_RE.test(cleaned);
}

export function toggleMultiFilter(selected: string[], value: string): string[] {
    if (!value) return [];
    if (selected.includes(value)) {
        return selected.filter(v => v !== value);
    }
    return [...selected, value];
}

export function matchesMultiFilter(selected: string[], actual?: string | null): boolean {
    if (!selected || selected.length === 0) return true;
    if (!actual) return false;
    return selected.includes(actual);
}

export function toggleQualityFilter(selected: number[], score: number): number[] {
    if (!Number.isFinite(score)) return [...selected];
    if (selected.includes(score)) {
        return selected.filter(v => v !== score);
    }
    return [...selected, score].sort((a, b) => a - b);
}

export function formatQualitySelectionLabel(selected: number[]): string {
    if (!selected || selected.length === 0) return 'Фильтр по качеству';
    const sorted = [...new Set(selected)].sort((a, b) => a - b);
    if (sorted.length === 1) return `Качество: ${sorted[0]}`;
    const isContiguous = sorted.every((v, i) => i === 0 || v === sorted[i - 1] + 1);
    if (isContiguous && sorted.length >= 3) {
        return `Качество: ${sorted[0]}–${sorted[sorted.length - 1]}`;
    }
    return `Качество: ${sorted.join(', ')}`;
}

export function matchesLowValueFilters(file: FilterableNote, criteria: LowValueFilterCriteria): boolean {
    const qualityScore = file.metadata?.quality_score;

    if (criteria.maxSize !== null && Number.isFinite(criteria.maxSize)) {
        if (getEffectiveBodyLength(file) > criteria.maxSize) return false;
    }

    if (criteria.qualities && criteria.qualities.length > 0) {
        if (typeof qualityScore !== 'number' || !Number.isFinite(qualityScore)) {
            return false;
        }
        if (!criteria.qualities.includes(qualityScore)) {
            return false;
        }
    } else if (typeof criteria.maxQuality === 'number' && Number.isFinite(criteria.maxQuality)) {
        if (typeof qualityScore !== 'number' || !Number.isFinite(qualityScore) || qualityScore > criteria.maxQuality) {
            return false;
        }
    }

    if (criteria.lowValuePreset === 'mojibake') {
        const combined = `${file.path || ''}\n${file.metadata?.summary || ''}\n${file.content || ''}`;
        if (!hasMojibake(combined)) return false;
    } else if (criteria.lowValuePreset === 'media_stub') {
        const text = `${file.metadata?.summary || ''}\n${stripFrontmatter(file.content || '')}`.trim();
        if (!isMediaStub(file.content || text, file.size) && !isMediaStub(file.metadata?.summary || '', file.size)) {
            return false;
        }
    }

    return true;
}
