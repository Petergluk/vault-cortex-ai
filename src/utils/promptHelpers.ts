export interface PromptVariableDoc {
    name: string;
    description: string;
}

export function resolvePromptModel(promptModel: string | undefined | null, fallbackModel: string): string {
    const custom = (promptModel || '').trim();
    return custom || fallbackModel;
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
