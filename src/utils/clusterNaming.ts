import type { ClusterNameItem, GenerationConfig } from '../settings';

export interface ClusterNamerPayloadItem {
    id: number;
    size: number;
    summaries: string[];
}

export const DEFAULT_CLUSTER_NAMING_CHUNK_SIZE = 10;
export const MAX_SUMMARIES_PER_CLUSTER = 12;
export const MAX_SUMMARY_CHARS = 220;
export const CLUSTER_NAMING_MAX_OUTPUT_TOKENS = 4096;

export function isFallbackClusterName(name: string | undefined | null, id: number): boolean {
    const trimmed = (name || '').trim();
    if (!trimmed) return true;
    return trimmed === `Тематический Стол ${id + 1}`;
}

export function truncateSummary(text: string, maxChars: number = MAX_SUMMARY_CHARS): string {
    const normalized = (text || '').replace(/\s+/g, ' ').trim();
    if (normalized.length <= maxChars) return normalized;
    return `${normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function compactClusterPayload(
    payload: ClusterNamerPayloadItem[],
    maxSummaries: number = MAX_SUMMARIES_PER_CLUSTER,
    maxSummaryChars: number = MAX_SUMMARY_CHARS
): ClusterNamerPayloadItem[] {
    return payload
        .map((item) => {
            const seen = new Set<string>();
            const summaries: string[] = [];
            for (const raw of item.summaries || []) {
                const compact = truncateSummary(raw, maxSummaryChars);
                if (!compact || seen.has(compact)) continue;
                seen.add(compact);
                summaries.push(compact);
                if (summaries.length >= maxSummaries) break;
            }
            return {
                id: item.id,
                size: item.size,
                summaries,
            };
        })
        .filter((item) => item.summaries.length > 0);
}

export function chunkArray<T>(items: T[], chunkSize: number = DEFAULT_CLUSTER_NAMING_CHUNK_SIZE): T[][] {
    const size = Math.max(1, Math.floor(chunkSize));
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size));
    }
    return chunks;
}

export function buildClusterNamingConfig(baseConfig: GenerationConfig): GenerationConfig {
    const safeMaxTokens = Number.isFinite(baseConfig.maxOutputTokens) && baseConfig.maxOutputTokens > 0
        ? Math.min(baseConfig.maxOutputTokens, CLUSTER_NAMING_MAX_OUTPUT_TOKENS)
        : CLUSTER_NAMING_MAX_OUTPUT_TOKENS;
    const cfg: GenerationConfig = {
        temperature: baseConfig.temperature,
        topP: baseConfig.topP,
        maxOutputTokens: safeMaxTokens,
    };
    return cfg;
}

export function sanitizeClusterNamerPrompt(template: string): string {
    return template
        .replace(/с его ключевыми словами \('terms'\) и примерами резюме \('summaries'\)/gi, "с примерами резюме ('summaries')")
        .replace(/объединяющую ключевые слова и резюме/gi, 'объединяющую эти резюме');
}

export function extractClusterNamesJson(
    responseText: string,
    allowedIds: Set<number>
): ClusterNameItem[] {
    const cleaned = (responseText || '')
        .replace(/```(?:json)?/gi, '')
        .replace(/```/g, '')
        .trim();
    const jsonMatch = cleaned.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
        throw new Error('AI returned a non-array response.');
    }
    const parsed = JSON.parse(jsonMatch[0]);
    if (!Array.isArray(parsed)) {
        throw new Error('AI returned a non-array JSON payload.');
    }
    const seen = new Set<number>();
    const results: ClusterNameItem[] = [];
    for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const id = Number((entry as { id?: unknown }).id);
        const rawName = (entry as { name?: unknown }).name;
        if (!Number.isInteger(id) || !allowedIds.has(id) || seen.has(id)) continue;
        if (typeof rawName !== 'string') continue;
        const name = rawName.replace(/\s+/g, ' ').trim();
        if (!name) continue;
        seen.add(id);
        results.push({ id, name, topTerms: [] });
    }
    return results;
}

export function mergeClusterNames(
    existing: ClusterNameItem[],
    incoming: ClusterNameItem[],
    validIds?: number[]
): ClusterNameItem[] {
    const map = new Map<number, ClusterNameItem>();
    for (const item of existing) {
        map.set(item.id, item);
    }
    for (const item of incoming) {
        const cleanName = (item.name || '').trim();
        if (!cleanName) continue;
        const prev = map.get(item.id);
        if (isFallbackClusterName(cleanName, item.id) && prev && !isFallbackClusterName(prev.name, item.id)) {
            continue;
        }
        map.set(item.id, {
            id: item.id,
            name: cleanName,
            topTerms: prev?.topTerms ?? item.topTerms ?? [],
        });
    }
    if (validIds && validIds.length > 0) {
        return validIds.map((id) => map.get(id) || { id, name: `Тематический Стол ${id + 1}`, topTerms: [] });
    }
    return Array.from(map.values()).sort((a, b) => a.id - b.id);
}

export interface SummaryVectorCandidate {
    summary?: string | null;
    vector?: number[] | null;
}

export function computeCentroid(vectors: number[][]): number[] {
    if (!vectors || vectors.length === 0) return [];
    const dim = vectors[0]?.length ?? 0;
    if (dim === 0) return [];
    const sum = new Array<number>(dim).fill(0);
    let count = 0;
    for (const vec of vectors) {
        if (!vec || vec.length !== dim) continue;
        for (let i = 0; i < dim; i++) {
            const val = vec[i];
            sum[i] += Number.isFinite(val) ? val : 0;
        }
        count++;
    }
    if (count === 0) return [];
    return sum.map(v => v / count);
}

export function cosineSimilarity(a: number[], b: number[]): number {
    if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        const av = a[i];
        const bv = b[i];
        if (!Number.isFinite(av) || !Number.isFinite(bv)) return 0;
        dot += av * bv;
        normA += av * av;
        normB += bv * bv;
    }
    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function selectRepresentativeSummaries(
    items: SummaryVectorCandidate[],
    centroid: number[] | null,
    maxCount: number = MAX_SUMMARIES_PER_CLUSTER,
    maxSummaryChars: number = MAX_SUMMARY_CHARS
): string[] {
    const limit = Math.max(1, Math.floor(maxCount));
    const prepared = (items || [])
        .map((item, idx) => {
            const summary = truncateSummary(item.summary || '', maxSummaryChars);
            if (!summary) return null;
            const hasValidVec = !!(
                centroid &&
                centroid.length > 0 &&
                item.vector &&
                item.vector.length === centroid.length
            );
            const score = hasValidVec
                ? cosineSimilarity(item.vector as number[], centroid as number[])
                : -Infinity;
            return { summary, score, hasValidVec, idx };
        })
        .filter((x): x is { summary: string; score: number; hasValidVec: boolean; idx: number } => x !== null);

    if (prepared.length === 0) return [];

    const hasRanking = prepared.some(p => p.hasValidVec);
    if (hasRanking) {
        prepared.sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            return a.idx - b.idx;
        });
    }

    const seen = new Set<string>();
    const unique: typeof prepared = [];
    for (const p of prepared) {
        if (seen.has(p.summary)) continue;
        seen.add(p.summary);
        unique.push(p);
    }

    if (!hasRanking || unique.length <= limit) {
        return unique.slice(0, limit).map(u => u.summary);
    }

    const spreadCount = limit >= 6 ? 2 : 0;
    const coreCount = limit - spreadCount;
    const selected = unique.slice(0, coreCount);
    const tail = unique.slice(coreCount);

    if (spreadCount > 0 && tail.length > 0) {
        // Pick evenly spread samples from the first ~80% of the tail to add breadth without pure outliers
        const poolLen = Math.max(spreadCount, Math.ceil(tail.length * 0.8));
        const pool = tail.slice(0, Math.min(tail.length, poolLen));
        const pickedIndices = new Set<number>();
        for (let i = 0; i < spreadCount && i < pool.length; i++) {
            const pos = Math.min(
                pool.length - 1,
                Math.floor(((i + 0.5) * pool.length) / spreadCount)
            );
            let idx = pos;
            while (pickedIndices.has(idx) && idx + 1 < pool.length) idx++;
            while (pickedIndices.has(idx) && idx - 1 >= 0) idx--;
            if (!pickedIndices.has(idx)) {
                pickedIndices.add(idx);
                selected.push(pool[idx]);
            }
        }
        // Top up from remaining tail if needed
        for (let i = 0; i < tail.length && selected.length < limit; i++) {
            if (i < pool.length && pickedIndices.has(i)) continue;
            selected.push(tail[i]);
        }
    }

    return selected.map(s => s.summary);
}
