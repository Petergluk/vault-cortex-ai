// vault-cortex-ai/src/MetaAnalysisService.ts
// v1.0.3 @ 2025-11-16 07:25:00
/**
 * @file MetaAnalysisService.ts
 * @description Реализует логику AI-унификации: собирает сырые термины из хранилища, отправляет их в AI для очистки и унификации, а затем обновляет словари.
 * @module MetaAnalysisService
 * 
 * @changelog
 * - 1.0.3 (2025-11-16): [REFACTOR] Added `unifyAllTaxonomies` as a public entry point to run Phase II for all fields simultaneously.
 * - 1.0.2 (2025-11-16): [UX] После успешной унификации, добавлено уведомление с призывом к действию для перехода на вкладку "Таксономия".
 * - 1.0.1 (2025-11-16): [CHORE] Обновление версии.
 */

import { Logger } from './utils/logger';
import { App, Notice, TFile, stringifyYaml } from 'obsidian';
import { VaultCortexSettings, GeminiModel } from './settings';
import { VaultIndexer, IndexedFile, FileMetadata } from './indexer';
import { DataManager } from './DataManager';
import { DictionaryItem } from './defaults';
import { AIEnrichmentEngine } from './engine';
import { ProcessingDashboardView } from './dashboard';
import { getDeduplicationPrompts, getDescriptionPrompts } from './prompts/taxonomyGenesisPrompts';
import { buildMetaAnalysisConfig, mergeDeduplicationChunks, resolvePromptModel } from './utils/promptHelpers';

// Response contract from AI for a single taxonomy key (e.g., 'contentTypes')
interface AIUnificationResult {
    field: 'contentTypes' | 'statuses' | 'projects';
    items: {
        name: string;
        description: string;
    }[];
}

/**
 * @class MetaAnalysisService
 * @description Coordinates the complex multi-stage AI process for unifying and describing taxonomy terms (Genesis Phase II).
 */
export class MetaAnalysisService {
    private app: App;
    private settings: VaultCortexSettings;
    private indexer: VaultIndexer;
    private dataManager: DataManager;
    private engine: AIEnrichmentEngine;
    private openDashboard: () => Promise<ProcessingDashboardView | null>;
    private saveSettings: () => Promise<void>;

    constructor(app: App, settings: VaultCortexSettings, indexer: VaultIndexer, dataManager: DataManager, engine: AIEnrichmentEngine, openDashboard: () => Promise<ProcessingDashboardView | null>, saveSettings: () => Promise<void>) {
        this.app = app;
        this.settings = settings;
        this.indexer = indexer;
        this.dataManager = dataManager;
        this.engine = engine;
        this.openDashboard = openDashboard;
        this.saveSettings = saveSettings;
    }

    /**
     * Executes Phase 2.1 (Deduplication) for all fields.
     */
    async deduplicateAllTaxonomies(): Promise<void> {
        const dashboard = await this.openDashboard();
        if (dashboard) {
            dashboard.clear();
            dashboard.setTitle('Шаг 2.1: Массовое слияние дублей');
        }

        await this.deduplicateTerms('contentTypes', false);
        await this.deduplicateTerms('statuses', false);
        await this.deduplicateTerms('projects', false);

        if (dashboard && typeof dashboard.renderPendingReview === 'function') {
            dashboard.renderPendingReview();
        }
    }

    /**
     * Alias for Deduplicate All, because we want users to review before generating descriptions.
     */
    async unifyAllTaxonomies(): Promise<void> {
        await this.deduplicateAllTaxonomies();
    }

    /**
     * Phase 2.1: Collects raw terms, merges obvious duplicates, and calculates the summary file counts.
     * Does NOT generate descriptions. Puts the result into `pendingTaxonomyReview`.
     */
    async deduplicateTerms(targetField: 'contentTypes' | 'statuses' | 'projects', clearDashboard: boolean = true): Promise<void> {
        const dashboard = await this.openDashboard();
        if (!dashboard) { new Notice('Не удалось открыть дашборд.'); return; }

        if (clearDashboard) {
            dashboard.clear();
            dashboard.setTitle(`Шаг 2.1: Слияние дублей: ${this.translateField(targetField)}`);
        }

        dashboard.addLogMessage(`\n=== Начало Шага 2.1 для [${this.translateField(targetField)}] ===`);

        try {
            dashboard.addLogMessage('1. Сбор сырых терминов и статистики из хранилища...');
            const termCountsMap = await this.indexer.getTaxonomyTermCounts();
            const rawTermCounts = termCountsMap.get(targetField);

            if (!rawTermCounts || rawTermCounts.size === 0) {
                const msg = `Не найдено сырых терминов для поля "${this.translateField(targetField)}".`;
                dashboard.addLogMessage(msg);
                new Notice(msg, 10000);
                return;
            }

            dashboard.addLogMessage(`Найдено ${rawTermCounts.size} уникальных сырых терминов. Отправляю в AI для слияния...`);

            const modelToUse = this.settings.modelRoles.synthesis;
            const translatedField = this.translateField(targetField);

            const rawTermsList = Array.from(rawTermCounts.keys());
            const dedupConfig = buildMetaAnalysisConfig(this.settings.synthesisGenerationConfig, 32768);
            const runDedupCall = async (termsSubset: string[], label?: string): Promise<{ name: string, original_terms: string[] }[]> => {
                const { system_prompt, user_prompt_template } = getDeduplicationPrompts(translatedField, termsSubset, targetField);
                const { responseText } = await this.engine.callGeminiAPI(
                    user_prompt_template,
                    modelToUse,
                    [],
                    'meta_analysis_dedup',
                    dedupConfig,
                    90000,
                    {
                        maxRetries: label ? 3 : 4,
                        baseDelayMs: 4000,
                        systemInstruction: system_prompt,
                        onRetry: (attempt, maxRetries, delayMs, _err, isKeyError) => {
                            const suffix = label ? ` [${label}]` : '';
                            dashboard.addLogMessage(
                                isKeyError
                                    ? `⚠️ Лимит квоты (429)${suffix}. Смена ключа... (Попытка ${attempt}/${maxRetries})`
                                    : `⚠️ Ошибка API${suffix}. Ожидание ${(delayMs / 1000).toFixed(1)} сек... (Попытка ${attempt}/${maxRetries})`
                            );
                        }
                    }
                );
                let parsed: { field?: string, items?: { name: string, original_terms: string[] }[] } | null = null;
                try {
                    const match = responseText.match(/\{[\s\S]*\}/);
                    if (match && match[0]) { parsed = JSON.parse(match[0]); }
                } catch (e) { Logger.error("Failed to parse deduplication JSON", e); }
                if (!parsed || !parsed.items || parsed.items.length === 0) {
                    throw new Error('AI вернул пустой или некорректный результат слияния.');
                }
                return parsed.items;
            };

            let mergedItems: { name: string, original_terms: string[] }[] = [];
            try {
                mergedItems = await runDedupCall(rawTermsList);
            } catch (primaryError) {
                const primaryMsg = (primaryError as Error)?.message || String(primaryError);
                const shouldChunkFallback =
                    rawTermsList.length > 80 &&
                    /лимита токенов|failed to fetch|\b(500|502|503|504)\b|unavailable|overloaded|high demand|deadline|timeout|abort|пустой или некорректный результат/i.test(primaryMsg);
                if (!shouldChunkFallback) {
                    throw primaryError;
                }
                dashboard.addLogMessage(`⚠️ Большой список (${rawTermsList.length} терминов) не прошёл одним запросом. Повторяю частями по 80...`, true);
                const CHUNK_SIZE = 80;
                const chunkResults: { name: string, original_terms: string[] }[][] = [];
                const totalChunks = Math.ceil(rawTermsList.length / CHUNK_SIZE);
                for (let i = 0; i < rawTermsList.length; i += CHUNK_SIZE) {
                    const idx = Math.floor(i / CHUNK_SIZE) + 1;
                    const subset = rawTermsList.slice(i, i + CHUNK_SIZE);
                    dashboard.addLogMessage(`  → Часть ${idx}/${totalChunks} (${subset.length} терминов)...`);
                    chunkResults.push(await runDedupCall(subset, `${idx}/${totalChunks}`));
                }
                mergedItems = mergeDeduplicationChunks(chunkResults);
            }

            dashboard.addLogMessage('3. Обработка ответа AI...');

            // Map original counts to new merged terms
            const pendingItems: import('./settings').PendingTaxonomyItem[] = mergedItems.map(item => {
                let sum = 0;
                item.original_terms.forEach(t => sum += (rawTermCounts.get(t) || 0));
                // Add any leftovers strictly named as the new term
                if (!item.original_terms.includes(item.name)) sum += (rawTermCounts.get(item.name) || 0);
                return { name: item.name, count: sum };
            }).filter(item => item.count > 0);

            if (!this.settings.pendingTaxonomyReview) {
                this.settings.pendingTaxonomyReview = { contentTypes: [], statuses: [], projects: [] };
            }
            this.settings.pendingTaxonomyReview[targetField] = pendingItems;

            // Set stage to 'scouted' so they don't jump straight to finish, they must review
            this.settings.genesisStage = 'scouted';
            await this.saveSettings();

            dashboard.addLogMessage(`✅ Слияние завершено. Получено ${pendingItems.length} терминов. ОЖИДАЕТСЯ ВАША ПРОВЕРКА НИЖЕ.`);

            if (typeof dashboard.renderPendingReview === 'function') {
                dashboard.renderPendingReview(targetField);
            }

            new Notice(`Шаг 2.1 завершен.\nПроверьте список терминов в Дашборде ниже и запустите Шаг 2.2.`, 10000);

        } catch (error) {
            const errorMessage = (error as Error).message || String(error);
            dashboard.addLogMessage(`❌ Ошибка: ${errorMessage}`, true);
            Logger.error('Meta Analysis Deduplication Error:', error);
        }
    }

    /**
     * Phase 2.2: Generates descriptions for the USER-APPROVED pending terms using actual file context.
     * Overwrites the final dictionary.
     */
    async generateDescriptions(targetField: 'contentTypes' | 'statuses' | 'projects', clearDashboard: boolean = true): Promise<void> {
        const dashboard = await this.openDashboard();
        if (!dashboard) { new Notice('Не удалось открыть дашборд.'); return; }

        if (clearDashboard) {
            dashboard.clear();
            dashboard.setTitle(`Шаг 2.2: Создание описаний: ${this.translateField(targetField)}`);
        }

        dashboard.addLogMessage(`\n=== Начало Шага 2.2 для [${this.translateField(targetField)}] ===`);

        try {
            const pendingReview = this.settings.pendingTaxonomyReview?.[targetField];
            if (!pendingReview || pendingReview.length === 0) {
                const msg = `Сначала обработайте сырые термины (Шаг 2.1) и проверьте их в таблице.`;
                dashboard.addLogMessage(msg); new Notice(msg); return;
            }

            // 1. Identify which terms are ACTUALLY NEW and need descriptions
            const existingDictionary = this.settings[targetField] || [];
            const existingNames = new Set(existingDictionary.map(item => item.name.toLowerCase()));

            const termsNeedingDescription = pendingReview.filter(item => !existingNames.has(item.name.toLowerCase()));

            if (termsNeedingDescription.length === 0) {
                // All approved terms already exist! No need to call AI for descriptions.
                this.settings.pendingTaxonomyReview[targetField] = [];
                this.settings.genesisStage = 'unified';
                await this.saveSettings();
                dashboard.addLogMessage(`✅ Все утвержденные термины уже есть в словаре. Генерация не требуется.`);
                new Notice(`Шаг 2.2 (${this.translateField(targetField)}) завершен (Без изменений).`, 5000);
                if (clearDashboard && typeof dashboard.renderPendingReview === 'function') {
                    dashboard.renderPendingReview();
                }
                return;
            }

            dashboard.addLogMessage(`1. Подготовка ${termsNeedingDescription.length} новых терминов к описанию...`);

            // Grab some random text chunks from the vault (WITHOUT YAML) to give AI a sense of what the vault is about
            const files = await this.indexer.getAllIndexedFiles();
            const texts = files.map(f => this.indexer.stripYamlFrontmatter(f.content || '')).filter(c => c && c.length > 50);
            const randomContextCount = Math.min(10, texts.length);
            const shuffled = texts.sort(() => 0.5 - Math.random());
            const vaultContext = shuffled.slice(0, randomContextCount).join("\n\n---\n\n");

            if (!vaultContext) {
                dashboard.addLogMessage(`⚠️ Внимание: не найдено текстового контента для контекста. AI будет работать только по названиям.`);
            }

            dashboard.addLogMessage('2. Отправка терминов в AI для генерации описаний...');
            const modelToUse = this.settings.modelRoles.synthesis;
            const translatedField = this.translateField(targetField);

            const { system_prompt, user_prompt_template } = getDescriptionPrompts(translatedField, termsNeedingDescription.map(t => t.name), vaultContext, targetField);

            const descConfig = buildMetaAnalysisConfig(this.settings.synthesisGenerationConfig, 16384);
            const { responseText } = await this.engine.callGeminiAPI(
                user_prompt_template,
                modelToUse,
                [],
                'meta_analysis_desc',
                descConfig,
                60000,
                {
                    maxRetries: 5,
                    baseDelayMs: 5000,
                    systemInstruction: system_prompt,
                    onRetry: (attempt, maxRetries, delayMs, _err, isKeyError) => {
                        dashboard.addLogMessage(
                            isKeyError
                                ? `⚠️ Лимит квоты (429). Смена ключа... (Попытка ${attempt}/${maxRetries})`
                                : `⚠️ Ошибка API. Ожидание ${(delayMs / 1000).toFixed(1)} сек... (Попытка ${attempt}/${maxRetries})`
                        );
                    }
                }
            );

            dashboard.addLogMessage('3. Сохранение итогового словаря...');
            let parsedResult: { field: string, items: { name: string, description: string }[] } | null = null;
            try {
                const match = responseText.match(/\{[\s\S]*\}/);
                if (match && match[0]) { parsedResult = JSON.parse(match[0]); }
            } catch (e) { Logger.error("Failed to parse Descriptions JSON", e); }

            if (!parsedResult || !parsedResult.items || parsedResult.items.length === 0) {
                throw new Error('AI вернул пустой или некорректный ответ с описаниями.');
            }

            // Merge with existing settings dictionary
            const newDictionaryItems: import('./defaults').DictionaryItem[] = parsedResult.items.map(item => ({
                name: item.name,
                description: item.description,
            }));

            // Push only the newly described terms. Overwrite if name matches exactly just in case, otherwise push.
            newDictionaryItems.forEach(newItem => {
                const existingIndex = existingDictionary.findIndex(ex => ex.name.toLowerCase() === newItem.name.toLowerCase());
                if (existingIndex >= 0) {
                    existingDictionary[existingIndex].description = newItem.description;
                } else {
                    existingDictionary.push(newItem);
                }
            });

            this.settings[targetField] = existingDictionary;

            // Clear the review list since we approved it and generated descriptions
            this.settings.pendingTaxonomyReview![targetField] = [];

            // Now unlock Step 3
            this.settings.genesisStage = 'unified';
            await this.saveSettings();

            dashboard.addLogMessage(`✅ Унификация завершена. Записано ${newDictionaryItems.length} терминов с описаниями.`);
            new Notice(`Шаг 2.2 завершен!\nПерейдите к "Финальной Классификации" (Шаг 3).`, 10000);

        } catch (error) {
            const errorMessage = (error as Error).message || String(error);
            dashboard.addLogMessage(`❌ Ошибка генерации описаний: ${errorMessage}`, true);
            Logger.error('Meta Analysis Desc Error:', error);
        }
    }

    // We removed buildUnificationPrompt and parseAIResponse because they are now inline in the two phases

    /**
     * Phase 2.3 (Part 1): Gathers all unique tags, sends them to AI in chunks,
     * and suggests merges (synonyms/duplicates).
     * @param autoApply If true, merges will be automatically applied to the vault without manual review.
     */
    async startTagMerging(autoApply: boolean = false): Promise<void> {
        const dashboard = await this.openDashboard();
        if (!dashboard) { new Notice('Не удалось открыть дашборд.'); return; }

        dashboard.clear();
        dashboard.setTitle(`Шаг 2.3: Склейка тегов`);
        dashboard.addLogMessage(`\n=== Начало Шага 2.3: Поиск дубликатов в тегах ===`);

        try {
            dashboard.addLogMessage('1. Сбор всех уникальных тегов из индекса...');
            const files = await this.indexer.getAllIndexedFiles();

            // --- Фаза 0: Сбор тегов С СОХРАНЕНИЕМ оригинального регистра ---
            // Ключ: оригинальный тег как в файле, Значение: количество файлов
            const rawTagCounts = new Map<string, number>();
            files.forEach(f => {
                f.metadata?.tags?.forEach(t => {
                    const tag = t.trim();
                    if (tag) {
                        rawTagCounts.set(tag, (rawTagCounts.get(tag) || 0) + 1);
                    }
                });
            });

            // --- Фаза 1: МЕХАНИЧЕСКАЯ нормализация (приведение к нижнему регистру и склейка дублей) ---
            // Группируем: lowercase_key → [{ original: "Азовское_море", count: 5 }, { original: "азовское_море", count: 12 }]
            const caseGroups = new Map<string, { original: string; count: number }[]>();
            for (const [tag, count] of rawTagCounts) {
                const lowerKey = tag.toLowerCase();
                if (!caseGroups.has(lowerKey)) {
                    caseGroups.set(lowerKey, []);
                }
                caseGroups.get(lowerKey)!.push({ original: tag, count });
            }

            const mechanicalMerges: import('./settings').PendingTagMergeItem[] = [];
            const uniqueTagsForAI: string[] = []; // Только уникальные теги в нижнем регистре

            for (const [lowerKey, variants] of caseGroups) {
                const needsMerge = variants.length > 1 || variants[0].original !== lowerKey;
                if (needsMerge) {
                    const allVariants = variants.map(v => v.original);
                    if (!allVariants.includes(lowerKey)) allVariants.push(lowerKey); // Для корректного поиска
                    mechanicalMerges.push({ targetTag: lowerKey, sourceTags: allVariants });
                }
                uniqueTagsForAI.push(lowerKey);
            }

            dashboard.addLogMessage(`Найдено ${rawTagCounts.size} тегов (до нормализации).`);

            if (mechanicalMerges.length > 0) {
                dashboard.addLogMessage(`\n=== Фаза 1/2: Механическая нормализация регистра ===`);
                dashboard.addLogMessage(`🔧 Автоматически приводим ${mechanicalMerges.length} групп тегов к нижнему регистру...`);
                try {
                    await this.applyTagMerges(mechanicalMerges);
                    dashboard.addLogMessage(`✅ Фаза 1 завершена.`);
                } catch (mechError) {
                    dashboard.addLogMessage(`⚠️ Ошибка при мех. склейке (продолжаем AI-анализ): ${mechError}`);
                }
            } else {
                dashboard.addLogMessage(`✅ Все теги уже в нижнем регистре, механическая нормализация не нужна.`);
            }

            dashboard.addLogMessage(`\n=== Фаза 2/2: AI-анализ синонимов ===`);

            // Пауза, чтобы индексатор успел обновить метаданные
            await new Promise(r => setTimeout(r, 2000));

            dashboard.addLogMessage(`Осталось ${uniqueTagsForAI.length} уникальных тегов для AI-анализа синонимов.`);

            // Сортировка по алфавиту ОБЯЗАТЕЛЬНА, чтобы опечатки и однокоренные слова
            // гарантированно попадали в один и тот же чанк (пачку) для AI.
            const allTags = uniqueTagsForAI.sort((a, b) => a.localeCompare(b));

            if (allTags.length === 0) {
                dashboard.addLogMessage('⚠️ Теги не найдены в хранилище.');
                return;
            }

            dashboard.addLogMessage(`Анализ синонимов... (Используется AI)`);

            const modelToUse = this.settings.modelRoles.synthesis;
            const CHUNK_SIZE = this.settings.tagMergeChunkSize || 500;
            const merges: import('./settings').PendingTagMergeItem[] = [];

            dashboard.updateProgress(0, allTags.length);
            if (dashboard.setProcessing) dashboard.setProcessing(true);

            for (let i = 0; i < allTags.length; i += CHUNK_SIZE) {
                const chunk = allTags.slice(i, i + CHUNK_SIZE);
                dashboard.addLogMessage(`Обработка пачки тегов ${i + 1} - ${Math.min(i + CHUNK_SIZE, allTags.length)}...`);

                const promptDef = this.settings.prompts.find(p => p.id === 'meta_tag_merge');
                const systemPrompt = promptDef ? promptDef.system_prompt : 'Ты — эксперт по таксономии и организации баз знаний. Твоя задача — сгруппировать список тегов. Верни ТОЛЬКО валидный JSON-массив.';
                const userPromptTemplate = promptDef ? promptDef.user_prompt_template : 'Сгруппируй следующие теги:\n{TAGS_CHUNK}';
                const userPrompt = userPromptTemplate.replace('{TAGS_CHUNK}', chunk.join('\n'));

                const tagModel = resolvePromptModel(promptDef?.model, modelToUse);
                try {
                    const result = await this.engine.callGeminiAPI(
                        userPrompt,
                        tagModel,
                        [],
                        'meta_tag_merge',
                        this.settings.synthesisGenerationConfig,
                        60000,
                        {
                            maxRetries: 3,
                            baseDelayMs: 5000,
                            systemInstruction: systemPrompt,
                            onRetry: (attempt, maxRetries, delayMs, _err, isKeyError) => {
                                dashboard.addLogMessage(
                                    isKeyError
                                        ? `⚠️ Лимит квоты, смена ключа... (${attempt}/${maxRetries})`
                                        : `⚠️ Повтор запроса через ${(delayMs / 1000).toFixed(1)} сек... (${attempt}/${maxRetries})`
                                );
                            }
                        }
                    );

                    const match = result.responseText.match(/\[[\s\S]*\]/);
                    if (match && match[0]) {
                        const parsed: import('./settings').PendingTagMergeItem[] = JSON.parse(match[0]);
                        merges.push(...parsed.filter(p => p.sourceTags && p.sourceTags.length > 1));
                    } else {
                        throw new Error("AI вернул ответ без JSON массива. Возможно слишком много тегов.");
                    }
                } catch (error) {
                    dashboard.addLogMessage(`❌ Ошибка AI при обработке пачки: ${error}`);
                }
                dashboard.updateProgress(Math.min(i + CHUNK_SIZE, allTags.length), allTags.length);
            }

            // Cleanup overlaps
            // Since AI processes in chunks, "tagA" might be grouped with "tagB" in chunk 1, 
            // and "tagB" with "tagC" in chunk 2. We need to merge intersecting groups.
            const allMerges = [...merges];
            let consolidated: { targetTag: string, sourceTags: Set<string> }[] = [];

            for (const m of allMerges) {
                const incomingSet = new Set(m.sourceTags);
                incomingSet.add(m.targetTag);

                // Find all existing groups that intersect with this new group
                const intersectingIndexes: number[] = [];
                for (let j = 0; j < consolidated.length; j++) {
                    const existingGroup = consolidated[j];
                    let intersects = false;
                    for (const tag of incomingSet) {
                        if (existingGroup.sourceTags.has(tag)) {
                            intersects = true;
                            break;
                        }
                    }
                    if (intersects) {
                        intersectingIndexes.push(j);
                    }
                }

                if (intersectingIndexes.length === 0) {
                    // No intersection, add as new group
                    consolidated.push({
                        targetTag: m.targetTag,
                        sourceTags: incomingSet
                    });
                } else {
                    // Merge all intersecting groups with the new group
                    const mergedSet = new Set(incomingSet);
                    let bestTarget = m.targetTag;

                    // Sort descending to remove from end without affecting earlier indexes
                    intersectingIndexes.sort((a, b) => b - a);

                    for (const idx of intersectingIndexes) {
                        const existing = consolidated.splice(idx, 1)[0];
                        existing.sourceTags.forEach(t => mergedSet.add(t));

                        // Heuristic: pick the shortest / most 'root' looking target tag
                        // Alternatively, just keep the existing one if it's shorter
                        if (existing.targetTag.length < bestTarget.length && existing.targetTag.length > 2) {
                            bestTarget = existing.targetTag;
                        }
                    }

                    consolidated.push({
                        targetTag: bestTarget,
                        sourceTags: mergedSet
                    });
                }
            }

            this.settings.pendingTagReview = consolidated.map(g => ({
                targetTag: g.targetTag,
                sourceTags: Array.from(g.sourceTags)
            }));

            await this.saveSettings();

            if (autoApply) {
                dashboard.addLogMessage(`\n🚀 Режим "Автопилот": автоматически применяем найденные ${this.settings.pendingTagReview.length} групп слияния...`);
                await this.applyTagMerges(this.settings.pendingTagReview);

                // Очищаем очередь, так как все применено
                this.settings.pendingTagReview = [];
                await this.saveSettings();

                dashboard.addLogMessage(`✅ Автоматическое слияние успешно завершено!`);
                new Notice(`Автопилот: Склеено ${allMerges.length} синонимов. Обновление завершено.`, 10000);
            } else {
                dashboard.addLogMessage(`✅ Анализ завершен! Найдено ${this.settings.pendingTagReview.length} групп для слияния (${mechanicalMerges.length} мех. + ${merges.length} AI).`);
                if (typeof dashboard.renderTagPendingReview === 'function') {
                    dashboard.renderTagPendingReview();
                }
                new Notice(`Анализ тегов завершен. Проверьте результаты в Дашборде.`, 10000);
            }

        } catch (error) {
            dashboard.addLogMessage(`❌ Ошибка склейки тегов: ${error}`, true);
        } finally {
            if (typeof dashboard.setProcessing === 'function') {
                dashboard.setProcessing(false);
            }
        }
    }

    /**
     * Phase 2.3 (Part 2): Applies tag merges to physical markdown files.
     * Can optionally accept an array of merges to apply directly (used for background auto-merges),
     * otherwise defaults to applying the user-approved pendingTagReview queue.
     */
    async applyTagMerges(optionalMerges?: import('./settings').PendingTagMergeItem[]): Promise<void> {
        const dashboard = await this.openDashboard();
        if (!dashboard) { new Notice('Не удалось открыть дашборд.'); return; }

        const isBackgroundAutoMerge = Array.isArray(optionalMerges);
        const pending = isBackgroundAutoMerge ? optionalMerges : this.settings.pendingTagReview;

        if (!pending || pending.length === 0) {
            dashboard.addLogMessage(isBackgroundAutoMerge ? 'Нет тегов для авто-нормализации.' : 'Нет тегов для слияния.');
            return;
        }

        // Если это авто-обновление в фоне, не очищаем дашборд, только добавляем логи
        if (!isBackgroundAutoMerge) {
            dashboard.clear();
            dashboard.setTitle(`Обновление файлов (Склейка тегов)`);
        } else {
            dashboard.addLogMessage(`\n--- Фоновая нормализация тегов ---`);
        }

        dashboard.addLogMessage(`Применяю склейку ${pending.length} групп тегов к файлам...`);

        // Build a flat map of oldTag -> newTag
        // ВАЖНО: ключ хранится В ОРИГИНАЛЬНОМ РЕГИСТРЕ (например "Азовское_море"),
        // а значение — целевой тег (например "азовское_море").
        // Это критично для case-only слияний, иначе ключ == значение и swapMap остаётся пустым.
        const swapMap = new Map<string, string>();
        pending.forEach(group => {
            const cleanTarget = group.targetTag.replace(/^#/, '').trim().replace(/\s+/g, '_');
            group.sourceTags.forEach(src => {
                const cleanSrc = src.replace(/^#/, '').trim();
                // Сравниваем ТОЧЬ-В-ТОЧЬ (с учётом регистра):
                // "Азовское_море" !== "азовское_море" → true → попадает в swapMap
                if (cleanSrc && cleanSrc !== cleanTarget) {
                    swapMap.set(cleanSrc, cleanTarget);
                }
            });
        });

        dashboard.addLogMessage(`  swapMap содержит ${swapMap.size} замен.`);

        const files = this.app.vault.getMarkdownFiles();
        let modifiedCount = 0;

        dashboard.updateProgress(0, files.length);

        // Построим дополнительный lookup: lowercase → target, для быстрого поиска в frontmatter
        const swapMapLower = new Map<string, string>();
        for (const [src, target] of swapMap) {
            swapMapLower.set(src.toLowerCase(), target);
        }

        // Один общий RegExp (длинные теги первыми), чтобы не перекомпилировать сотни регулярных выражений на каждый файл
        const sortedOldTags = Array.from(swapMap.keys())
            .sort((a, b) => b.length - a.length)
            .map(tag => tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        const combinedTagRegex = sortedOldTags.length > 0
            ? new RegExp(`(^|\\s)#(${sortedOldTags.join('|')})(?=[^\\p{L}\\p{N}_\\/-]|$)`, 'gu')
            : null;

        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            let changed = false;
            let finalTagsArray: string[] | null = null;

            await this.app.fileManager.processFrontMatter(file, (fm: any) => {
                if (fm.tags) {
                    let tagsArray: string[] = [];
                    if (typeof fm.tags === 'string') tagsArray = fm.tags.split(',').map((t: string) => t.trim());
                    else if (Array.isArray(fm.tags)) tagsArray = fm.tags;

                    const newTags = new Set<string>();
                    tagsArray.forEach(t => {
                        const cleanT = t.replace(/^#/, '').trim();
                        // 1. Прямой поиск по оригинальному регистру (для case-only)
                        if (cleanT && swapMap.has(cleanT)) {
                            newTags.add(swapMap.get(cleanT)!);
                        }
                        // 2. Поиск по lowercase (для AI-слияний, где src мог быть в другом регистре)
                        else if (cleanT && swapMapLower.has(cleanT.toLowerCase())) {
                            newTags.add(swapMapLower.get(cleanT.toLowerCase())!);
                        }
                        else if (cleanT) {
                            newTags.add(cleanT.replace(/\s+/g, '_'));
                        }
                    });

                    const newTagsArray = Array.from(newTags);

                    // Строгое сравнение с учетом регистра:
                    // Если длины разные ИЛИ хотя бы один элемент не совпадает точь-в-точь (с учетом регистра)
                    let arraysDiffer = tagsArray.length !== newTagsArray.length;
                    if (!arraysDiffer) {
                        for (let j = 0; j < tagsArray.length; j++) {
                            if (tagsArray[j] !== newTagsArray[j]) {
                                arraysDiffer = true;
                                break;
                            }
                        }
                    }

                    if (arraysDiffer) {
                        fm.tags = newTagsArray;
                        finalTagsArray = newTagsArray;
                        changed = true;
                    }
                }
            });

            // 2. Обработка тегов в самом тексте заметки (в "теле" файла)
            let content = await this.app.vault.read(file);
            let originalContent = content;

            if (combinedTagRegex) {
                // Пропускаем fenced code blocks (``` и ~~~), заменяем только в обычном тексте
                const segments = content.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g);
                for (let s = 0; s < segments.length; s += 2) {
                    segments[s] = segments[s].replace(combinedTagRegex, (match, prefix, oldTag) => {
                        const replacement = swapMap.get(oldTag);
                        return replacement ? `${prefix}#${replacement}` : match;
                    });
                }
                content = segments.join('');
            }

            if (content !== originalContent) {
                await this.app.vault.modify(file, content);
                changed = true;
            }

            if (changed) {
                modifiedCount++;
                try {
                    await this.indexer.updateFileIndexAfterAI(file, null, finalTagsArray ? { tags: finalTagsArray } : {});
                } catch (e) {
                    Logger.error(`Ошибка обновления индекса после склейки тегов для ${file.path}`, e);
                }
            }
            if (i % 20 === 0) dashboard.updateProgress(i, files.length);
        }

        if (modifiedCount > 0) {
            await this.indexer.saveIndex();
        }
        dashboard.updateProgress(files.length, files.length);
        dashboard.addLogMessage(`✅ Физическое обновление файлов завершено. Изменено файлов: ${modifiedCount}.`);

        if (!isBackgroundAutoMerge) {
            // Очищаем очередь на проверку только если это была ручная активация юзером
            this.settings.pendingTagReview = [];
            await this.saveSettings();
            new Notice(`Теги слиты. Обновлено ${modifiedCount} файлов.`);
        }
    }

    private translateField(field: 'contentTypes' | 'statuses' | 'projects'): string {
        switch (field) {
            case 'contentTypes': return 'Типы контента';
            case 'statuses': return 'Статусы';
            case 'projects': return 'Проекты';
            default: return '';
        }
    }

    private fieldToMetadataKey(field: 'contentTypes' | 'statuses' | 'projects'): keyof FileMetadata {
        switch (field) {
            case 'contentTypes': return 'content_type';
            case 'statuses': return 'status';
            case 'projects': return 'project';
        }
    }
}
