export const getDeduplicationPrompts = (translatedField: string, rawTerms: string[], targetField: string) => {
    const system_prompt = `Ты — AI-Библиотекарь, эксперт по таксономии. Твоя задача — слить очевидные дубликаты (разный регистр, опечатки, синонимы) в единые, чистые термины НА РУССКОМ ЯЗЫКЕ. Не придумывай описания. Строго соблюдай JSON формат вывода.`;

    const user_prompt_template = `Проанализируй следующие сырые термины для категории "${translatedField}":
${rawTerms.map(t => `- ${t}`).join('\n')}

Твоя задача:
1. Слей все похожие термины (например, 'статья', 'article', 'Статья') в один **чистый** термин НА РУССКОМ ЯЗЫКЕ (например, 'Статья').
2. Отбрось откровенный мусор и опечатки (термины, которые не несут смысла).
3. Верни ТОЛЬКО ОДИН JSON-объект со структурой: \`{ "field": "${targetField}", "items": [{ "name": "Новый чистый термин", "original_terms": ["старый_термин1", "старый_термин2"] }] }\`.
ВАЖНО: original_terms должен содержать точное написание старых терминов, из которых был слит новый.`;

    return { system_prompt, user_prompt_template };
};

export const getDescriptionPrompts = (translatedField: string, terms: string[], vaultContext: string, targetField: string) => {
    const system_prompt = `Ты — AI-Библиотекарь, эксперт по таксономии. Тебе предоставлен список НОВЫХ утвержденных пользователем терминов для словаря "${translatedField}". Твоя задача — сгенерировать краткие, понятные описания для каждого термина (1–2 предложения простыми словами, чтобы было ясно, какие заметки сюда относить).
Чтобы ты понимал специфику базы знаний, ниже приведены несколько фрагментов ТЕКСТА из реальных заметок пользователя:

<CONTEXT START>
${vaultContext || "(нет контента)"}
<CONTEXT END>

ВАЖНОЕ ПРАВИЛО: Все описания должны быть СТРОГО НА РУССКОМ ЯЗЫКЕ.`;

    const user_prompt_template = `Напиши описания для этих новых терминов (${translatedField}):
${terms.map(t => `- ${t}`).join('\n')}

Формат Вывода — ТОЛЬКО JSON: \`{ "field": "${targetField}", "items": [{ "name": "...", "description": "..." }] }\``;

    return { system_prompt, user_prompt_template };
};

