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

import { App, Notice, TFile, stringifyYaml } from 'obsidian';
import { VaultCortexSettings, GeminiModel } from './settings';
import { VaultIndexer, IndexedFile, FileMetadata } from './indexer';
import { DataManager } from './DataManager';
import { DictionaryItem } from './defaults';
import { AIEnrichmentEngine } from './engine';
import { ProcessingDashboardView } from './dashboard';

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

    constructor(app: App, settings: VaultCortexSettings, indexer: VaultIndexer, dataManager: DataManager, engine: AIEnrichmentEngine, openDashboard: () => Promise<ProcessingDashboardView | null>) {
        this.app = app;
        this.settings = settings;
        this.indexer = indexer;
        this.dataManager = dataManager;
        this.engine = engine;
        this.openDashboard = openDashboard;
    }
    
    /**
     * Executes the full Genesis Phase II (Unification) for all three core taxonomy fields.
     */
    async unifyAllTaxonomies(): Promise<void> {
        await this.unifyAndDescribeTaxonomy('contentTypes');
        await this.unifyAndDescribeTaxonomy('statuses');
        await this.unifyAndDescribeTaxonomy('projects');
    }

    /**
     * Executes the single-field Genesis Phase II: Collects raw terms, sends them to AI for unification and description,
     * and updates the plugin's settings.
     * @param targetField The field to process ('contentTypes', 'statuses', or 'projects').
     */
    async unifyAndDescribeTaxonomy(targetField: 'contentTypes' | 'statuses' | 'projects'): Promise<void> {
        const dashboard = await this.openDashboard();
        if (!dashboard) {
            new Notice('Не удалось открыть дашборд.');
            return;
        }

        dashboard.clear();
        dashboard.setTitle(`AI-Унификация: ${this.translateField(targetField)}`);
        
        try {
            // 1. COLLECT RAW DATA (Term Counts)
            dashboard.addLogMessage('1. Сбор сырых терминов и статистики из хранилища...');
            const termCountsMap = await this.indexer.getTaxonomyTermCounts();
            const rawTermCounts = termCountsMap.get(targetField);
            
            if (!rawTermCounts || rawTermCounts.size === 0) {
                const msg = `Не найдено сырых терминов для поля "${this.translateField(targetField)}". Запустите AI-Разведку (Фаза I) первым.`;
                dashboard.addLogMessage(msg);
                new Notice(msg, 10000);
                return;
            }

            // Prepare payload for AI: { term: "...", count: 120, representative_text: "..." }
            const files = await this.indexer.getAllIndexedFiles();
            const payload: { term: string; count: number; representative_text: string; }[] = [];
            
            dashboard.addLogMessage(`Найдено ${rawTermCounts.size} уникальных сырых терминов. Выбираю репрезентативные тексты...`);

            // Find one file content that uses the term to give AI context
            rawTermCounts.forEach((count, term) => {
                const file = files.find(f => {
                    const metadata = f.metadata;
                    if (!metadata) return false;
                    const fieldKey = this.fieldToMetadataKey(targetField);
                    return metadata[fieldKey as keyof FileMetadata] === term;
                });
                
                payload.push({
                    term,
                    count,
                    representative_text: file?.content?.slice(0, 500) || `(Нет контента для этого термина: ${term})`
                });
            });

            // 2. CALL AI FOR UNIFICATION AND DESCRIPTION
            dashboard.addLogMessage('2. Отправка сырых терминов в AI для унификации и создания описаний (Фаза II)...');
            const modelToUse = this.settings.modelRoles.synthesis; // Use PRO for complex reasoning
            
            const prompt = this.buildUnificationPrompt(targetField, payload);
            
            const { responseText } = await this.engine.callGeminiAPI(
                prompt, 
                modelToUse, 
                [], 
                'meta_analysis', 
                this.settings.synthesisGenerationConfig
            );

            // 3. PARSE AND UPDATE SETTINGS
            dashboard.addLogMessage('3. Обработка ответа AI и обновление словарей...');
            const result = this.parseAIResponse(responseText);

            if (!result || result.items.length === 0) {
                throw new Error('AI вернул пустой или некорректный результат унификации.');
            }

            // Update the target dictionary in settings
            const newDictionary: DictionaryItem[] = result.items.map(item => ({
                name: item.name,
                description: item.description,
            }));
            
            (this.settings as any)[targetField] = newDictionary;
            await this.settings.saveSettings();
            
            // Set stage to 'unified' to unlock the next step in Genesis Workbench
            this.settings.genesisStage = 'unified';
            await this.settings.saveSettings();

            dashboard.addLogMessage(`✅ Унификация завершена. Создано ${newDictionary.length} унифицированных терминов.`);
            
            // CRITICAL UX IMPROVEMENT
            new Notice(`Унификация "${this.translateField(targetField)}" завершена.
            
            Шаг 2 (Унификация) выполнен.
            
            🔴 Перейдите во вкладку "Таксономия" для проверки и запуска Финальной Классификации (Шаг 3)!`, 10000);

        } catch (error) {
            const errorMessage = (error as Error).message || String(error);
            dashboard.addLogMessage(`❌ Критическая ошибка унификации: ${errorMessage}`, true);
            new Notice(`Ошибка унификации: ${errorMessage}`, 15000);
            console.error('Meta Analysis Error:', error);
        }
    }

    private buildUnificationPrompt(targetField: 'contentTypes' | 'statuses' | 'projects', payload: any[]): string {
        const translatedField = this.translateField(targetField);
        const system_prompt = `Ты — AI-Библиотекарь, эксперт по таксономии. Твоя задача — проанализировать список сырых, неунифицированных терминов, сгенерированных AI (вместе с количеством файлов, где они встречаются, и примером текста) и создать на их основе ${translatedField} - единый, чистый и оптимальный словарь. Ты должен убрать дубликаты, слить похожие и дать каждому новому, унифицированному термину четкое, полезное описание (JSDoc-подобное).`;
        
        const user_prompt_template = `Проанализируй следующие сырые термины для категории "${translatedField}".

Твоя задача:
1.  **Унифицировать:** Слей все похожие термины (например, 'статья' и 'Статья') в один **новый, чистый** термин (например, 'Статья').
2.  **Отфильтровать:** Удали термины с очень низким числом вхождений (например, count < 5), если они являются очевидными опечатками или не несут смысловой нагрузки.
3.  **Создать Описание:** Для каждого нового, унифицированного термина напиши **новое, четкое описание**, которое отражает его суть, опираясь на предоставленные примеры текста.
4.  **Формат Вывода:** Верни ТОЛЬКО ОДИН JSON-объект со структурой: \`{ "field": "${targetField}", "items": [{ "name": "...", "description": "..." }] }\`.

СЫРЫЕ ТЕРМИНЫ:
${stringifyYaml(payload)}`;

        return `${system_prompt}\n\n${user_prompt_template}`;
    }

    private parseAIResponse(responseText: string): AIUnificationResult | null {
        try {
            // Attempt to parse the first JSON object found
            const match = responseText.match(/\{[\s\S]*\}/);
            if (match && match[0]) {
                const parsed = JSON.parse(match[0]);
                if (parsed.field && parsed.items && Array.isArray(parsed.items)) {
                    return parsed as AIUnificationResult;
                }
            }
        } catch (e) {
            console.error("Failed to parse AI unification response.", e);
        }
        return null;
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
