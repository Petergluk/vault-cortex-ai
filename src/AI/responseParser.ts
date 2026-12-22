// vault-cortex-ai/src/AI/responseParser.ts
/**
 * @file responseParser.ts
 * @description Pure, fault-tolerant Gemini JSON batch response parser with balanced brace extraction and Zod validation.
 */
import { z, ZodError } from 'zod';
import { stripEmojisAndBrokenChars } from '../utils/filenameCleaner';

const TagsSchema = z.union([
    z.string().transform(s => s.split(',').map(tag => tag.trim()).filter(t => t.length > 0)),
    z.array(z.string()).optional(),
]).optional();

export const AIProcessingResultSchema = z.object({
    file_id: z.string().nullish(),
    filename: z.string().nullish(),
    suggested_path: z.string().nullish(),
    tags: TagsSchema,
    content_type: z.string().nullish(),
    status: z.string().nullish(),
    project: z.string().nullish(),
    quality_score: z.union([z.number().int().min(1).max(10), z.string()]).nullish().transform(val => {
        if (typeof val === 'string') return parseInt(val, 10) || undefined;
        return val ?? undefined;
    }),
    summary: z.string().nullish(),
    suggested_title: z.string().nullish(),
    sense_id: z.string().nullish(),
}).passthrough().refine(
    (data) => Boolean((data.file_id && data.file_id.trim()) || (data.filename && data.filename.trim())),
    { message: 'Either file_id or filename is required' }
);

/**
 * Normalizes a file path or basename for resilient matching when LLMs mutate digits (like "00"),
 * Unicode dashes, quotes, or whitespace in echoed Russian filenames.
 */
export function normalizePathForMatch(value: string, stripDigits: boolean = false): string {
    let normalized = stripEmojisAndBrokenChars(value)
        .toLowerCase()
        .replace(/\.md$/i, '')
        .replace(/[\u2010-\u2015]/g, '-')
        .replace(/['"`«»]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (stripDigits) {
        normalized = normalized.replace(/\d+/g, '').replace(/\s+/g, ' ').trim();
    }
    return normalized;
}

export type AIProcessingResult = z.infer<typeof AIProcessingResultSchema>;

/**
 * Extracts top-level JSON objects from noisy/partial text using string-aware balanced brace scanning.
 */
export function extractBalancedJsonObjects(text: string): string[] {
    const results: string[] = [];
    let depth = 0;
    let startIdx = -1;
    let inString = false;
    let escape = false;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (escape) {
            escape = false;
            continue;
        }
        if (ch === '\\' && inString) {
            escape = true;
            continue;
        }
        if (ch === '"') {
            inString = !inString;
            continue;
        }
        if (inString) continue;

        if (ch === '{') {
            if (depth === 0) startIdx = i;
            depth++;
        } else if (ch === '}') {
            if (depth > 0) {
                depth--;
                if (depth === 0 && startIdx !== -1) {
                    results.push(text.slice(startIdx, i + 1));
                    startIdx = -1;
                }
            }
        }
    }
    return results;
}

/**
 * Unwraps array responses when models wrap results in { results: [...] }, { items: [...] }, etc.
 */
export function unwrapBatchArray(parsed: unknown): unknown[] {
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        for (const key of ['results', 'items', 'data', 'files', 'notes']) {
            if (Array.isArray(obj[key])) {
                return obj[key] as unknown[];
            }
        }
        return [parsed];
    }
    return [parsed];
}

export function parseBatchResponse(responseJson: string): AIProcessingResult[] {
    const fencedMatch = responseJson.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    const cleanJsonText = (fencedMatch ? fencedMatch[1] : responseJson).trim();

    let parsed: unknown;
    try {
        parsed = JSON.parse(cleanJsonText);
    } catch (e) {
        const recoverableResults: AIProcessingResult[] = [];
        const objectCandidates = extractBalancedJsonObjects(cleanJsonText);
        if (objectCandidates.length === 0) {
            throw new Error('AI returned non-JSON response that could not be recovered.');
        }
        for (const candidate of objectCandidates) {
            try {
                const candidateParsed = JSON.parse(candidate);
                const items = unwrapBatchArray(candidateParsed);
                for (const item of items) {
                    const checked = AIProcessingResultSchema.safeParse(item);
                    if (checked.success) {
                        recoverableResults.push(checked.data);
                    }
                }
            } catch {
                // ignore malformed candidate
            }
        }
        if (recoverableResults.length > 0) return recoverableResults;
        throw new Error(`Failed to parse batch response: ${(e as Error).message}. Raw: ${responseJson.substring(0, 200)}`);
    }

    try {
        const arrayToValidate = unwrapBatchArray(parsed);
        return z.array(AIProcessingResultSchema).parse(arrayToValidate);
    } catch (error) {
        const errorMessage = error instanceof ZodError
            ? `Validation error: ${error.issues.map(i => i.message).join('; ')}`
            : (error as Error).message;
        throw new Error(`Invalid batch response structure: ${errorMessage}`);
    }
}
