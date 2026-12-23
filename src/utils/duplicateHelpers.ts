/**
 * @file utils/duplicateHelpers.ts
 * @description Pure helpers for ranking duplicate notes, building collision-safe synthesis paths,
 * and computing matched-pair similarity averages.
 */

export interface DuplicateCandidate {
    path: string;
    size: number;
    content?: string;
    metadata?: {
        quality_score?: number;
        summary?: string;
    };
}

const FRONTMATTER_RE = /^---\s*[\s\S]*?---\s*/;

function getBodyLength(file: DuplicateCandidate): number {
    if (typeof file.content === 'string') {
        return file.content.replace(FRONTMATTER_RE, '').trim().length;
    }
    return file.size || 0;
}

/**
 * Picks the strongest note in a duplicate group:
 * 1. Highest numeric quality_score
 * 2. Longest body text (without YAML frontmatter) or file size
 * 3. Lexicographically first path (deterministic tie-break)
 */
export function pickBestDuplicateFile<T extends DuplicateCandidate>(files: T[]): T | null {
    if (!files || files.length === 0) return null;
    return [...files].sort((a, b) => {
        const qa = typeof a.metadata?.quality_score === 'number' && Number.isFinite(a.metadata.quality_score)
            ? a.metadata.quality_score
            : -1;
        const qb = typeof b.metadata?.quality_score === 'number' && Number.isFinite(b.metadata.quality_score)
            ? b.metadata.quality_score
            : -1;
        if (qa !== qb) return qb - qa;

        const lenA = getBodyLength(a);
        const lenB = getBodyLength(b);
        if (lenA !== lenB) return lenB - lenA;

        return a.path.localeCompare(b.path);
    })[0];
}

/**
 * Builds a collision-free synthesis note path inside parentPath (treating '' and '/' as vault root).
 */
export function buildUniqueSynthesisPath(
    parentPath: string | undefined | null,
    basename: string,
    dateStr: string,
    exists: (path: string) => boolean
): string {
    const cleanBase = (basename || 'note')
        .replace(/[^a-zA-Zа-яА-ЯёЁ0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 24) || 'note';
    const normalizedDir = !parentPath || parentPath === '/' ? '' : parentPath.replace(/^\/+|\/+$/g, '') + '/';
    let candidate = `${normalizedDir}Синтез_${cleanBase}_${dateStr}.md`;
    let suffix = 2;
    while (exists(candidate)) {
        candidate = `${normalizedDir}Синтез_${cleanBase}_${dateStr} (${suffix}).md`;
        suffix++;
    }
    return candidate;
}

/**
 * Computes average similarity using only actually matched pairs (ignores missing/below-threshold pairs).
 */
export function computeAverageMatchedSimilarity(
    paths: string[],
    similarities: Map<string, number>
): number {
    let total = 0;
    let count = 0;
    for (let i = 0; i < paths.length; i++) {
        for (let j = i + 1; j < paths.length; j++) {
            const sim = similarities.get(`${paths[i]}|${paths[j]}`) ?? similarities.get(`${paths[j]}|${paths[i]}`);
            if (sim !== undefined) {
                total += sim;
                count++;
            }
        }
    }
    return count > 0 ? total / count : 0;
}
