/**
 * @file utils/titleHelpers.ts
 * @description Pure helpers for batch AI title generation using only note metadata
 * (summary, tags, content_type, project) without sending full note bodies.
 */

export interface TitleBatchInput {
    file_id: string;
    current_title: string;
    summary?: string;
    tags?: string[];
    content_type?: string;
    project?: string;
}

export interface TitleBatchItem {
    file_id: string;
    suggested_title: string;
}

export function chunkArray<T>(items: T[], chunkSize: number = 20): T[][] {
    const safeSize = Math.max(1, Math.floor(chunkSize) || 20);
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += safeSize) {
        chunks.push(items.slice(i, i + safeSize));
    }
    return chunks;
}

export function buildMetadataTitlePrompt(batch: TitleBatchInput[]): string {
    const payload = JSON.stringify(
        batch.map(item => ({
            file_id: item.file_id,
            current_title: item.current_title,
            summary: item.summary || '',
            tags: item.tags || [],
            content_type: item.content_type || '',
            project: item.project || '',
        })),
        null,
        2
    );

    return [
        'Ты — редактор личного архива заметок в Obsidian.',
        'На основе ТОЛЬКО метаданных (summary, tags, content_type, project, current_title) придумай для каждой заметки короткий, ясный и содержательный заголовок на русском языке (3–7 слов).',
        'Требования:',
        '- Без кавычек, эмодзи, точек в конце и запрещённых для имени файла символов (\\ / : * ? " < > |).',
        '- Заголовок должен передавать суть заметки, а не быть обрывком первой фразы.',
        '- Для каждого входного объекта верни точное поле "file_id" и поле "suggested_title".',
        '- Верни СТРОГО JSON-массив объектов вида [{"file_id": "f1", "suggested_title": "..."}].',
        '',
        'МЕТАДАННЫЕ ЗАМЕТОК:',
        payload,
    ].join('\n');
}

function cleanSuggestedTitle(raw: string): string {
    return raw
        .replace(/^[\s"'«»\`]+|[\s"'«»\`.,;:!?]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function parseTitleBatchResponse(rawText: string, allowedIds: Set<string>): TitleBatchItem[] {
    if (!rawText || !rawText.trim()) return [];
    const stripped = rawText
        .trim()
        .replace(/^\\`\\`\\`(?:json)?\s*/i, '')
        .replace(/\s*\\`\\`\\`$/, '')
        .trim();

    let parsed: unknown = null;
    try {
        parsed = JSON.parse(stripped);
    } catch {
        const start = stripped.indexOf('[');
        const end = stripped.lastIndexOf(']');
        if (start >= 0 && end > start) {
            try {
                parsed = JSON.parse(stripped.slice(start, end + 1));
            } catch {
                return [];
            }
        } else {
            return [];
        }
    }

    const list = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object'
            ? (Array.isArray((parsed as Record<string, unknown>).items)
                ? (parsed as Record<string, unknown>).items as unknown[]
                : Array.isArray((parsed as Record<string, unknown>).results)
                    ? (parsed as Record<string, unknown>).results as unknown[]
                    : [])
            : []);

    const out: TitleBatchItem[] = [];
    const seen = new Set<string>();
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const fileId = typeof rec.file_id === 'string' ? rec.file_id.trim() : '';
        const rawTitle = typeof rec.suggested_title === 'string' ? rec.suggested_title : '';
        const title = cleanSuggestedTitle(rawTitle);
        if (!fileId || !allowedIds.has(fileId) || seen.has(fileId) || !title) continue;
        seen.add(fileId);
        out.push({ file_id: fileId, suggested_title: title });
    }
    return out;
}

export function resolveUniqueTitlePath(
    oldPath: string,
    rawTitle: string,
    existingLower: Set<string>,
    cleanStemFn: (stem: string) => string
): string | null {
    const cleanedStem = cleanStemFn(rawTitle).slice(0, 90).trim();
    if (!cleanedStem || cleanedStem === 'note') return null;

    const lastSlash = oldPath.lastIndexOf('/');
    const dir = lastSlash >= 0 ? oldPath.slice(0, lastSlash + 1) : '';
    const oldFileName = lastSlash >= 0 ? oldPath.slice(lastSlash + 1) : oldPath;
    const oldStem = oldFileName.toLowerCase().endsWith('.md') ? oldFileName.slice(0, -3) : oldFileName;
    if (cleanedStem === oldStem) return null;

    const oldKey = oldPath.normalize('NFC').toLowerCase();
    let candidatePath = `${dir}${cleanedStem}.md`;
    let candidateKey = candidatePath.normalize('NFC').toLowerCase();
    if (candidateKey !== oldKey && existingLower.has(candidateKey)) {
        let suffix = 2;
        while (existingLower.has(`${dir}${cleanedStem} (${suffix}).md`.normalize('NFC').toLowerCase())) {
            suffix++;
        }
        candidatePath = `${dir}${cleanedStem} (${suffix}).md`;
    }
    return candidatePath;
}
