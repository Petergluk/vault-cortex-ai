// vault-cortex-ai/src/AI/strategies.ts
// v1.0.1 @ 2025-11-17 22:00:00
/**
 * @file strategies.ts
 * @description Implements the Strategy design pattern for different AI processing tasks. Each strategy knows how to build the payload and prompt for its specific purpose.
 * @module AI/strategies
 *
 * @changelog
 * - 1.0.1 (2025-11-17): [FIX/ARCHITECTURE] Refactored CategorizerStrategy.buildPayload to enforce single-file processing, aligning with the expected single-item batch from the engine.
 * - 1.0.0 (2025-11-16): [REFACTOR] Initial creation. Extracted TextAnalyzer and Categorizer logic from engine.ts into dedicated strategy classes to improve modularity and extensibility.
 */

import { stringifyYaml } from 'obsidian';
import { PromptItem } from '../defaults';
import { DataManager } from '../DataManager';
import { VaultCortexSettings } from '../settings';
import { VaultIndexer } from '../indexer';
import { ensureCategorizerFileIdGuard } from '../utils/promptHelpers';

/**
 * @interface FileWithContent
 * @description A simple structure to hold a file and its content for processing.
 */
export interface FileWithContent {
    file: { path: string };
    content: string;
    metadata?: any;
}

/**
 * @interface AIProcessingStrategy
 * @description Defines the contract for an AI processing strategy. It must be able to build a payload and a complete prompt.
 */
export interface AIProcessingStrategy {
    promptTemplate: PromptItem;
    buildPayload(batch: FileWithContent[]): any[];
    buildPrompt(payload: any[]): string;
}

/**
 * @class TextAnalyzerStrategy
 * @description Strategy for the 'text_analyzer' prompt, responsible for full content analysis.
 */
export class TextAnalyzerStrategy implements AIProcessingStrategy {
    public promptTemplate: PromptItem;

    constructor(private dataManager: DataManager, private settings: VaultCortexSettings) {
        const template = this.dataManager.getPromptById('text_analyzer');
        if (!template) throw new Error("Prompt 'text_analyzer' not found!");
        this.promptTemplate = template;
    }

    public buildPayload(batch: FileWithContent[]): any[] {
        // TextAnalyzer attaches a short file_id so matching never breaks if the model alters Russian paths
        return batch.map((item, idx) => ({
            file_id: `f${idx + 1}`,
            filename: item.file.path,
            content: item.content
        }));
    }

    public buildPrompt(payload: any[]): string {
        const payloadJson = JSON.stringify(payload, null, 2);
        let prompt = this.promptTemplate.user_prompt_template;

        const useDicts = this.settings.useTaxonomyInAnalysis;
        const contentTypesDesc = useDicts ? this.dataManager.getFormattedContentTypes() : 'Не использовать. Сгенерируй самостоятельно.';
        const statusesDesc = useDicts ? this.dataManager.getFormattedStatuses() : 'Не использовать. Сгенерируй самостоятельно.';
        const projectsDesc = useDicts ? this.dataManager.getFormattedProjects() : 'Не использовать. Сгенерируй самостоятельно.';
        const qualityInstruction = this.dataManager.getQualityScaleCriteria();

        // Check the template BEFORE substituting payloadJson (which already contains "file_id").
        const templateMentionsFileId = prompt.includes('file_id');
        prompt = prompt.replace(/{TEXT_CONTENT}/g, () => payloadJson);
        prompt = prompt.replace(/{CONTENT_TYPES_DESC}/g, () => contentTypesDesc);
        prompt = prompt.replace(/{STATUSES_DESC}/g, () => statusesDesc);
        prompt = prompt.replace(/{PROJECTS_DESC}/g, () => projectsDesc);
        prompt = prompt.replace(/{QUALITY_CRITERIA}/g, () => qualityInstruction);
        if (!templateMentionsFileId) {
            prompt += '\n\nВАЖНО: Для каждого объекта ОБЯЗАТЕЛЬНО верни точное поле "file_id" (например "f1", "f2") из входного массива, не изменяя его.';
        }
        if (this.settings.generateAiTitles) {
            prompt += '\n\nДОПОЛНИТЕЛЬНО: Для каждого объекта добавь поле "suggested_title" — короткий осмысленный заголовок заметки (3–8 слов, на языке текста, без эмодзи, без кавычек, без символов \\/:*?"<>| и без служебных фраз вроде «добавил новое фото» или «N лет назад»).';
        }

        return prompt;
    }
}

/**
 * @class CategorizerStrategy
 * @description Strategy for the 'categorizer' prompt, which suggests a folder path for a file.
 */
export class CategorizerStrategy implements AIProcessingStrategy {
    public promptTemplate: PromptItem;

    constructor(private dataManager: DataManager, private settings: VaultCortexSettings, private indexer: VaultIndexer) {
        const template = this.dataManager.getPromptById('categorizer');
        if (!template) throw new Error("Prompt 'categorizer' not found!");
        this.promptTemplate = template;
    }

    /**
     * @description Builds the payload. Since engine.ts enforces batch size 1 for this strategy,
     * we expect only one item in the batch.
     */
    public buildPayload(batch: FileWithContent[]): any[] {
        const item = batch[0]; // Rely on engine to send a single-item batch
        if (!item) return [];

        return [{
            file_id: 'f1',
            filename: item.file.path,
            summary: item.metadata?.summary || '',
            tags: this.indexer.normalizeTags(item.metadata?.tags) || [],
            project: item.metadata?.project || ''
        }];
    }

    public buildPrompt(payload: any[]): string {
        let prompt = this.promptTemplate.user_prompt_template;
        const folderStructure = this.settings.rubricator ? stringifyYaml(this.settings.rubricator) : 'Структура папок не задана.';

        // Explicitly extract the single payload item
        const [singlePayload] = payload;
        if (!singlePayload) return prompt.replace(/{SUMMARY}|{TAGS}|{PROJECT}|{TEXT_CONTENT}/g, 'Нет');

        prompt = prompt.replace(/{SUMMARY}/g, singlePayload.summary || 'Нет');
        prompt = prompt.replace(/{TAGS}/g, (singlePayload.tags || []).join(', ') || 'Нет');
        prompt = prompt.replace(/{PROJECT}/g, singlePayload.project || 'Нет');
        prompt = prompt.replace(/{TEXT_CONTENT}/g, "Полный текст не предоставляется для этой задачи.");
        prompt = prompt.replace(/{REAL_FOLDER_STRUCTURE}/g, folderStructure);

        return ensureCategorizerFileIdGuard(prompt);
    }
}
