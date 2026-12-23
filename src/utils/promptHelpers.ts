export interface PromptVariableDoc {
    name: string;
    description: string;
}

export interface DeduplicatedTermItem {
    name: string;
    original_terms: string[];
}

export function resolvePromptModel(promptModel: string | undefined | null, fallbackModel: string): string {
    const custom = (promptModel || '').trim();
    return custom || fallbackModel;
}

export function buildMetaAnalysisConfig(
    baseConfig: { temperature?: number; topP?: number; maxOutputTokens?: number; thinking_level?: string },
    maxTokensCap: number = 32768
): { temperature?: number; topP?: number; maxOutputTokens: number } {
    const rawMax = Number(baseConfig?.maxOutputTokens);
    const safeMaxTokens = Number.isFinite(rawMax) && rawMax > 0
        ? Math.min(rawMax, maxTokensCap)
        : Math.min(16384, maxTokensCap);
    return {
        temperature: baseConfig?.temperature,
        topP: baseConfig?.topP,
        maxOutputTokens: safeMaxTokens,
    };
}

export function mergeDeduplicationChunks(chunks: DeduplicatedTermItem[][]): DeduplicatedTermItem[] {
    const byKey = new Map<string, DeduplicatedTermItem>();
    for (const chunk of chunks) {
        for (const item of chunk) {
            const cleanName = (item?.name || '').trim();
            if (!cleanName) continue;
            const key = cleanName.toLowerCase();
            const existing = byKey.get(key);
            if (!existing) {
                byKey.set(key, {
                    name: cleanName,
                    original_terms: Array.from(new Set(item.original_terms || [])),
                });
            } else {
                for (const orig of item.original_terms || []) {
                    if (!existing.original_terms.includes(orig)) {
                        existing.original_terms.push(orig);
                    }
                }
            }
        }
    }
    return Array.from(byKey.values());
}

export function shouldSkipSystemPath(filePath: string, excludeFolders: string[] = []): boolean {
    const normalized = (filePath || '').replace(/^\/+/, '');
    if (normalized === '_VCAI_Debug_Logs' || normalized.startsWith('_VCAI_Debug_Logs/')) {
        return true;
    }
    return excludeFolders.some((folder: string) => {
        const clean = (folder || '').trim().replace(/^\/+|\/+$/g, '');
        return Boolean(clean) && (normalized === clean || normalized.startsWith(clean + '/'));
    });
}

export function sanitizeSynthesizerPrompt(template: string): string {
    return (template || '')
        .replace(/^\s*\d+\.\s*В конце добавь секцию\s*["']?## Источники["']?[^\n]*\n?/gim, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function ensureCategorizerFileIdGuard(prompt: string): string {
    if (/\bfile_id\b/.test(prompt)) {
        return prompt;
    }
    return `${prompt}\n\nВАЖНО: Верни JSON-объект обязательно с полем "file_id": "f1" и полем "suggested_path".`;
}

export function getPromptVariablesHelp(promptId: string): PromptVariableDoc[] {
    switch (promptId) {
        case 'text_analyzer':
            return [
                { name: '{TEXT_CONTENT}', description: 'JSON-массив анализируемых заметок (с file_id, filename, content).' },
                { name: '{CONTENT_TYPES_DESC}', description: 'Словарь типов контента с описаниями.' },
                { name: '{STATUSES_DESC}', description: 'Словарь статусов с описаниями.' },
                { name: '{PROJECTS_DESC}', description: 'Словарь проектов с описаниями.' },
                { name: '{QUALITY_CRITERIA}', description: 'Критерии шкалы качества (1–10).' },
            ];
        case 'categorizer':
            return [
                { name: '{SUMMARY}', description: 'Краткое резюме заметки.' },
                { name: '{TAGS}', description: 'Теги заметки через запятую.' },
                { name: '{PROJECT}', description: 'Проект заметки (если задан).' },
                { name: '{REAL_FOLDER_STRUCTURE}', description: 'Дерево рубрикатора в формате YAML.' },
                { name: 'file_id', description: 'Поле ответа ("f1"), которое плагин добавит автоматически, если его нет в шаблоне.' },
            ];
        case 'note_synthesizer':
            return [
                { name: '{count}', description: 'Количество объединяемых заметок.' },
                { name: '{texts}', description: 'Тексты исходных заметок с их путями.' },
            ];
        case 'cluster_namer':
            return [
                { name: '{CLUSTERS_PAYLOAD}', description: 'YAML-массив пакетов кластеров (id, size, summaries).' },
            ];
        case 'meta_tag_merge':
            return [
                { name: '{TAGS_CHUNK}', description: 'Список тегов текущей пачки (по одному в строке).' },
            ];
        default:
            return [
                { name: '{TEXT_CONTENT}', description: 'Содержимое входных данных.' },
            ];
    }
}
