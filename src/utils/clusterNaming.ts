import type { ClusterNameItem, GenerationConfig } from '../settings';

export interface ClusterNamerPayloadItem {
    id: number;
    size: number;
    summaries: string[];
}

export const DEFAULT_CLUSTER_NAMING_CHUNK_SIZE = 10;
export const MAX_SUMMARIES_PER_CLUSTER = 6;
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
