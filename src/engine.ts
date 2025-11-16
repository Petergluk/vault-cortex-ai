// vault-cortex-ai/src/engine.ts
// v13.7.1 @ 2025-11-16 07:45:00

/**
 * @file engine.ts
 * @description Ядро AI-обработки. Взаимодействует с Gemini API через официальный SDK для анализа и обогащения заметок.
 * @module engine
 * 
 * @description Резюме изменений:
 * 1.  [FIX] Исправлен баг в `filterFiles` для промпта `categorizer` (не учитывался `singleFileOverride`).
 * 2.  [FIX] Исправлена логика фильтрации в `filterFiles` для промпта 'categorizer'. Теперь одиночный файл будет обработан, даже если у него уже есть `suggested_path`.
 * 3.  [CLEANUP] Удостоверенность, что `runProcessing` и `updateDashboardStats` корректно используют новую структуру дашборда.
 */

import { App, TFile, Notice, stringifyYaml, FrontMatterCache } from 'obsidian';
import { GoogleGenAI, GenerateContentResponse, GenerationConfig } from '@google/genai';
import { VaultIndexer, FileMetadata } from './indexer';
import { VaultCortexSettings, GeminiModel, PromptItem } from './settings';
import { DataManager } from './DataManager';
import { ProcessingDashboardView, DashboardStats } from './dashboard';

interface AIProcessingResult {
    filename: string;
    suggested_path?: string;
    tags?: string[] | string;
    content_type?: string;
    status?: string;
    project?: string;
    quality_score?: number;
    summary?: string;
    sense_id?: string;
}

interface FileWithContent {
    file: TFile;
    content: string;
    metadata?: FrontMatterCache;
}

export class AIEnrichmentEngine {
	private app: App;
	private settings: VaultCortexSettings;
    private dataManager: DataManager;
	private indexer: VaultIndexer;
	private abortController: AbortController | null = null;
    private openDashboard: () => Promise<ProcessingDashboardView | null>;
	
	constructor(app: App, settings: VaultCortexSettings, dataManager: DataManager, indexer: VaultIndexer, openDashboard: () => Promise<ProcessingDashboardView | null>) {
		this.app = app;
		this.settings = settings;
        this.dataManager = dataManager;
		this.indexer = indexer;
        this.openDashboard = openDashboard;
	}

    async analyzeFiles(files: TFile[]): Promise<void> {
        const promptTemplate = this.dataManager.getPromptById('text_analyzer');
        if (!promptTemplate) {
            new Notice('Ошибка: промпт "Text Analyzer" (id: text_analyzer) не найден в настройках.', 15000);
            return;
        }
        await this.runProcessing("Таксономический анализ", files, promptTemplate);
	}

    async categorizeFiles(files: TFile[]): Promise<void> {
        const promptTemplate = this.dataManager.getPromptById('categorizer');
        if (!promptTemplate) {
            new Notice('Ошибка: промпт "Categorizator" (id: categorizer) не найден в настройках.', 15000);
            return;
        }
        await this.runProcessing("Категоризация файлов", files, promptTemplate);
    }

	private async runProcessing(operationName: string, files: TFile[], promptTemplate: PromptItem): Promise<void> {
        this.abortController = new AbortController();
        const dashboard = await this.openDashboard();
        if (!dashboard) {
            new Notice('Не удалось открыть дашборд для отображения прогресса.');
            return;
        }
        
        dashboard.clear();
        dashboard.setTitle(`${operationName}`);
        
        let processedCount = 0;
        let skippedCount = 0;

        try {
            const isSingleFileOverride = files.length === 1 && promptTemplate.id !== 'note_synthesizer';
            const filesToProcess = this.filterFiles(files, promptTemplate.id, isSingleFileOverride);

            const totalFiles = files.length;
            skippedCount = totalFiles - filesToProcess.length;

			if (filesToProcess.length === 0) { 
                const msg = skippedCount > 0
                    ? `Все ${totalFiles} файлов были пропущены (уже обработаны или слишком малы).`
                    : "Нет файлов для обработки, соответствующих критериям.";
                dashboard.addLogMessage(msg);
                new Notice(msg, 7000); 
                return; 
            }
            
            const modelToUse = this.settings.modelRoles.enrichment;
            dashboard.addLogMessage(`Начинаю операцию для ${filesToProcess.length} файлов. Пропущено: ${skippedCount}. Модель: ${modelToUse}`);
            
            dashboard.updateProgress(0, filesToProcess.length);
            this.updateDashboardStats(dashboard, totalFiles, processedCount, skippedCount);
            
            const batches = await this.createBatchesAndProcess(filesToProcess, promptTemplate);
            
            // --- BATCH PROCESSING LOOP ---
            const configForRole = promptTemplate.id === 'note_synthesizer' 
                ? this.settings.synthesisGenerationConfig 
                : this.settings.enrichmentGenerationConfig;

            for (let i = 0; i < batches.length; i++) {
                const batch = batches[i];
                if (this.abortController?.signal.aborted) { 
                    dashboard.addLogMessage('Обработка прервана пользователем.', true);
                    break; 
                }

                dashboard.addLogMessage(`Обработка пакета ${i + 1} из ${batches.length} (${batch.length} файлов)...`);

                let success = false;
                let attempts = 0;
                const maxAttempts = 3;

                while (!success && attempts < maxAttempts) {
                    attempts++;
                    try {
                        const payload = this.buildPayloadForPrompt(batch, promptTemplate.id);
                        const prompt = this.buildPrompt(payload, promptTemplate);
                        const batchFilePaths = batch.map(item => item.file.path);
                        
                        const { responseText, logFilePath } = await this.callGeminiAPI(prompt, modelToUse, batchFilePaths, promptTemplate.id, configForRole);
                        if (logFilePath) {
                            dashboard.addLogMessage(`API запрос отправлен. [Смотреть лог](obsidian://open?path=${encodeURIComponent(logFilePath)})`);
                        }

                        const results = this.parseBatchResponse(responseText);
                        const batchFileMap = new Map<string, TFile>(batch.map(item => [item.file.path, item.file]));

                        for (const result of results) {
                            if (!result.filename) continue; // Skip results without a filename
                            
                            const file = batchFileMap.get(result.filename);
                            if (file) {
                                await this.updateFile(file, result, modelToUse);
                                processedCount++;
                                batchFileMap.delete(result.filename);
                                this.updateDashboardStats(dashboard, totalFiles, processedCount, skippedCount);
                            } else {
                                dashboard.addLogMessage(`AI вернул результат для файла не из текущего пакета: ${result.filename}`, true);
                            }
                        }

                        // Report files that were in the batch but not returned by AI (potential AI error/omission)
                        if (batchFileMap.size > 0) {
                            for (const remainingPath of batchFileMap.keys()) {
                                dashboard.addLogMessage(`AI не вернул результат для файла: ${remainingPath}`, true);
                            }
                        }
                        
                        success = true; // Batch processed successfully
                        
                    } catch (batchError) {
                        const errorMessage = (batchError as Error).message || String(batchError);
                        
                        if (errorMessage.includes('429')) {
                            const retryMatch = errorMessage.match(/Please retry in ([\d.]+)s/);
                            const retrySeconds = retryMatch ? parseFloat(retryMatch[1]) + 1 : 60; // Add 1s buffer
                            
                            dashboard.addLogMessage(`Ошибка 429: Превышен лимит запросов. Пауза на ${Math.round(retrySeconds)} секунд, как рекомендовано API... (Попытка ${attempts}/${maxAttempts})`, true);
                            await this.sleep(retrySeconds * 1000);
                        } else {
                            dashboard.addLogMessage(`Ошибка при обработке пакета: ${errorMessage}`, true);
                            throw batchError; // Non-retriable error
                        }
                    }
                }

                if (!success) {
                    dashboard.addLogMessage(`Не удалось обработать пакет ${i + 1} после ${maxAttempts} попыток. Пропускаю.`, true);
                    processedCount += batch.length; // Count as 'processed' for progress bar advancement
                    this.updateDashboardStats(dashboard, totalFiles, processedCount, skippedCount);
                }

                dashboard.updateProgress(processedCount, filesToProcess.length);
                const delay = (60 * 1000) / this.settings.requestsPerMinute;
                await this.sleep(delay);
            }
            
            dashboard.addLogMessage('✅ Обработка успешно завершена.');
            new Notice(`${operationName} завершен(а).`);

        } catch (error) {
            const errorMessage = `Критическая ошибка (${operationName}): ${error.message}`;
            dashboard.addLogMessage(errorMessage, true);
            new Notice(errorMessage);
            console.error(errorMessage, error);
        } finally {
            this.abortController = null;
        }
    }
    
    private updateDashboardStats(dashboard: ProcessingDashboardView, total: number, processed: number, skipped: number) {
        const stats: DashboardStats = {
            totalFiles: total,
            processedFiles: processed,
            skippedFiles: skipped,
            pendingFiles: total - processed - skipped,
        };
        dashboard.updateStatistics(stats);
    }
    
    private async createBatchesAndProcess(files: TFile[], promptTemplate: PromptItem): Promise<FileWithContent[][]> {
         const filesWithContent: Promise<FileWithContent[]> = Promise.all(
            files.map(async (file) => ({ 
                file, 
                content: await this.app.vault.cachedRead(file),
                metadata: this.app.metadataCache.getFileCache(file)?.frontmatter
            }))
        );

        return filesWithContent.then(items => this.createBatches(items, this.settings.maxBatchSizeInChars));
    }

	private createBatches(items: FileWithContent[], maxSizeInChars: number): FileWithContent[][] {
        if (this.settings.debugModeEnabled) {
            console.log(`[Batcher] Starting batch creation for ${items.length} items with limit ${maxSizeInChars} chars.`);
        }
        const batches: FileWithContent[][] = [];
        if (items.length === 0) return batches;

        let currentBatch: FileWithContent[] = [];
        let currentBatchSize = 0;

        for (const item of items) {
            const itemSize = item.content.length;

            if (itemSize > maxSizeInChars) {
                if (this.settings.debugModeEnabled) {
                    console.warn(`[Batcher] Item ${item.file.path} (${itemSize} chars) is larger than the batch limit (${maxBatchSizeInChars}). Creating a separate batch for it.`);
                }
                if (currentBatch.length > 0) {
                    batches.push(currentBatch);
                }
                batches.push([item]);
                currentBatch = [];
                currentBatchSize = 0;
                continue;
            }

            if (currentBatch.length > 0 && (currentBatchSize + itemSize > maxSizeInChars)) {
                batches.push(currentBatch);
                currentBatch = [];
                currentBatchSize = 0;
            }

            currentBatch.push(item);
            currentBatchSize += itemSize;
        }

        if (currentBatch.length > 0) {
            batches.push(currentBatch);
        }
        
        if (this.settings.debugModeEnabled) {
            console.log(`[Batcher] Finished. Total batches created: ${batches.length}.`);
        }
        return batches;
	}
    
    private buildPayloadForPrompt(batch: FileWithContent[], promptId: string): any[] {
        if (promptId === 'text_analyzer') {
            return batch.map(item => ({
                filename: item.file.path,
                content: item.content
            }));
        }
        if (promptId === 'categorizer') {
            return batch.map(item => ({
                filename: item.file.path,
                summary: item.metadata?.summary || '',
                // CRITICAL FIX: Use indexer's normalizeTags to ensure proper array format for AI payload
                tags: this.indexer.normalizeTags(item.metadata?.tags) || [], 
                project: item.metadata?.project || ''
            }));
        }
        return [];
    }

    private buildPrompt(payload: any[], promptTemplate: PromptItem): string {
        const payloadJson = JSON.stringify(payload, null, 2);
        
        let prompt = `${promptTemplate.system_prompt}\n\n${promptTemplate.user_prompt_template}`;
        
        if (promptTemplate.id === 'text_analyzer') {
            const useDicts = this.settings.useTaxonomyInAnalysis;
            const contentTypesDesc = useDicts ? this.dataManager.getFormattedContentTypes() : 'Не использовать. Сгенерируй самостоятельно.';
            const statusesDesc = useDicts ? this.dataManager.getFormattedStatuses() : 'Не использовать. Сгенерируй самостоятельно.';
            const projectsDesc = useDicts ? this.dataManager.getFormattedProjects() : 'Не использовать. Сгенерируй самостоятельно.';
            const qualityInstruction = this.dataManager.getQualityScaleCriteria();

            prompt = prompt.replace(/{TEXT_CONTENT}/g, payloadJson);
            prompt = prompt.replace(/{CONTENT_TYPES_DESC}/g, contentTypesDesc);
            prompt = prompt.replace(/{STATUSES_DESC}/g, statusesDesc);
            prompt = prompt.replace(/{PROJECTS_DESC}/g, projectsDesc);
            prompt = prompt.replace(/{QUALITY_CRITERIA}/g, qualityInstruction);

        } else if (promptTemplate.id === 'categorizer') {
            const folderStructure = this.settings.rubricator ? stringifyYaml(this.settings.rubricator) : 'Структура папок не задана.';
            const singlePayload = payload[0] || {};
            prompt = prompt.replace(/{SUMMARY}/g, singlePayload.summary || 'Нет');
            prompt = prompt.replace(/{TAGS}/g, (singlePayload.tags || []).join(', ') || 'Нет');
            prompt = prompt.replace(/{PROJECT}/g, singlePayload.project || 'Нет');
            prompt = prompt.replace(/{TEXT_CONTENT}/g, "Полный текст не предоставляется для этой задачи.");
            prompt = prompt.replace(/{REAL_FOLDER_STRUCTURE}/g, folderStructure);
        }

        return prompt;
    }

	private async callGeminiAPI(prompt: string, modelName: GeminiModel | string, batchFilePaths: string[], promptId: string, generationConfig: GenerationConfig): Promise<{responseText: string, logFilePath: string | null}> {
		if(!this.settings.geminiApiKey) {
            const msg = 'Ключ Gemini API не установлен в настройках.';
            new Notice(msg, 10000);
            throw new Error(msg);
        }
        
        let logFilePath: string | null = null;
        if (this.settings.debugModeEnabled) {
            logFilePath = await this._logDebugData(prompt, "Pending...", modelName, batchFilePaths, promptId, generationConfig);
        }

        try {
            const ai = new GoogleGenAI({apiKey: this.settings.geminiApiKey});
            const finalConfig = {
                ...generationConfig,
                responseMimeType: "application/json",
            };

            const response: GenerateContentResponse = await ai.models.generateContent({
                model: modelName,
                contents: [{ parts: [{ text: prompt }] }],
                config: finalConfig,
            });

            const responseText = response.text;

            if (this.settings.debugModeEnabled) {
                if (logFilePath) {
                    await this._appendToLogFile(logFilePath, responseText);
                }
            }

            const finishReason = response.candidates?.[0]?.finishReason;
            if (finishReason === 'MAX_TOKENS') {
                const errorMsg = "Ответ от AI был обрезан из-за лимита токенов.";
                throw new Error(errorMsg);
            }

            if (!responseText) {
                throw new Error("Некорректный или пустой ответ от Gemini API.");
            }

            return { responseText, logFilePath };

        } catch (error) {
            const errorMessage = (error as Error).message || String(error);
            console.error("Ошибка Gemini API:", error);
            let userMessage = `Ошибка Gemini API: ${errorMessage}`;
            
            throw new Error(userMessage);
        }
	}
    
    public async getSemanticEmbedding(text: string): Promise<number[] | null> {
        if (!this.settings.geminiApiKey) {
            console.error('Ключ Gemini API не установлен в настройках.');
            return null;
        }
        
        const modelName = this.settings.embeddingModel;
        const EMBEDDING_CHAR_LIMIT = 8000;
        let textToSend = text;

        if (text.length > EMBEDDING_CHAR_LIMIT) {
            const halfLimit = Math.floor(EMBEDDING_CHAR_LIMIT / 2);
            const beginning = text.substring(0, halfLimit);
            const end = text.substring(text.length - halfLimit);
            textToSend = `${beginning}\n\n... [TRUNCATED] ...\n\n${end}`;
        }

        try {
            const ai = new GoogleGenAI({apiKey: this.settings.geminiApiKey});
            const result = await ai.models.embedContent({
                model: modelName,
                contents: { parts: [{ text: textToSend }] }
            });
            
            const embedding = result.embeddings?.[0];
            if (embedding?.values) {
                return embedding.values;
            }

            console.warn(`Embedding API (${modelName}) вернул пустой результат для текста.`);
            return null;

        } catch (error) {
            const errorMessage = (error as Error).message || String(error);
            console.error(`Критическая ошибка при запросе к Embedding API (${modelName}):`, error);
            new Notice(`Ошибка API эмбеддингов: ${errorMessage}`);
            return null;
        }
    }

    private async _logDebugData(prompt: string, response: string, modelUsed: string, batchFiles: string[], promptId: string, config: GenerationConfig): Promise<string | null> {
        const logFolderName = '_VCAI_Debug_Logs';
        
        try {
            if (!await this.app.vault.adapter.exists(logFolderName)) {
                await this.app.vault.createFolder(logFolderName);
            }

            const timestamp = new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
            const batchSize = batchFiles.length;
            const fileName = `${promptId}_${timestamp}__${batchSize}-files.md`;
            const filePath = `${logFolderName}/${fileName}`;

            const fileList = batchFiles.map(f => `- \`${f}\` и [превью](file:${f})`).join('\n');
            const logContent = `
# VCAI Debug Log

- **Timestamp:** ${new Date().toLocaleString()}
- **Prompt ID:** \`${promptId}\`
- **Model Used:** \`${modelUsed}\`
- **Files in Batch (${batchSize}):**
${fileList}

## ⚙️ Generation Parameters
\`\`\`yaml
${stringifyYaml(config)}
\`\`\`

---

## ➡️ Запрос (Prompt), отправленный в API

\`\`\`text
${prompt}
\`\`\`

---

## ⬅️ Ответ (Raw Response), полученный от API

\`\`\`json
${response}
\`\`\`
`;
            await this.app.vault.create(filePath, logContent.trim());
            return filePath;

        } catch (error) {
            console.error("Vault Cortex AI Debug Log Error: Failed to write to log file.", error);
            new Notice("Ошибка записи лога отладки. Проверьте консоль.");
            return null;
        }
    }

    private async _appendToLogFile(filePath: string, responseText: string): Promise<void> {
        try {
            const content = await this.app.vault.adapter.read(filePath);
            const updatedContent = content.replace("```json\nPending...\n```", `\`\`\`json\n${responseText || "EMPTY RESPONSE"}\n\`\``);
            await this.app.vault.adapter.write(filePath, updatedContent);
        } catch (error) {
            console.error(`Failed to append to log file ${filePath}:`, error);
        }
    }
    
	private parseBatchResponse(responseJson: string): AIProcessingResult[] {
        try {
            const parsed = JSON.parse(responseJson);
            if (Array.isArray(parsed)) {
                return parsed.filter(p => typeof p === 'object' && p !== null);
            }
            if (typeof parsed === 'object' && parsed !== null) {
                return [parsed];
            }
        } catch (e) {
            if (this.settings.debugModeEnabled) {
                console.log("[VCAI DEBUG] Full JSON parsing failed, attempting resilient extraction.", e);
            }
        }

        const results: AIProcessingResult[] = [];
        const objectCandidates = responseJson.match(/{[\s\S]*?}/g);

        if (!objectCandidates) {
            console.error('Не удалось распарсить пакетный ответ AI и не найдено кандидатов на JSON-объекты:', responseJson);
            throw new Error('AI вернул некорректный JSON, который не удалось восстановить.');
        }

        for (const candidate of objectCandidates) {
            try {
                const parsedObject = JSON.parse(candidate);
                if (typeof parsedObject === 'object' && parsedObject !== null) {
                    results.push(parsedObject);
                }
            } catch (error) {
                if (this.settings.debugModeEnabled) {
                    console.warn(`[VCAI DEBUG] Не удалось распарсить кандидата в JSON-объект, пропускаю:`, candidate, error);
                }
            }
        }
        
        if (results.length === 0 && objectCandidates.length > 0) {
             console.error('Не удалось распарсить ни одного кандидата из ответа AI:', responseJson);
             throw new Error('AI вернул некорректный JSON, который не удалось восстановить.');
        }

        return results;
	}

	private async updateFile(file: TFile, result: AIProcessingResult, modelUsed: string): Promise<void> {
		try {
            const { filename, ...dataFromApi } = result;

            const newTags = (typeof dataFromApi.tags === 'string')
                ? dataFromApi.tags.split(',').map(t => t.trim().replace(/^#/, '')).filter(Boolean)
                : (Array.isArray(dataFromApi.tags) ? dataFromApi.tags : []).map(t => String(t).trim().replace(/^#/, ''));

            const dataToSave: Partial<FileMetadata> = { ...dataFromApi, tags: newTags };
            
            let embeddingVector: number[] | null = null;
            
            const isAnalysis = 'summary' in dataToSave;
            
            if (isAnalysis) {
                const content = await this.app.vault.cachedRead(file);
                embeddingVector = await this.getSemanticEmbedding(content);
                
                if (embeddingVector) {
                    const plainSenseId = `sid-${this.calculateHash(content)}`;
                    dataToSave.sense_id = `[🔍 ${plainSenseId}](obsidian://vault-cortex-ai?action=similar&sense_id=${plainSenseId})`;
                }
            }

			await this.app.fileManager.processFrontMatter(file, (fm) => {
                const normalizeTagsToSet = (tags: unknown): Set<string> => {
                    if (!tags) return new Set();
                    const tagArray = Array.isArray(tags) ? tags : String(tags).split(',');
                    return new Set(tagArray.map(String).map(t => t.trim().replace(/^#/, '')).filter(Boolean));
                };
                
                const existingTags = normalizeTagsToSet(fm.tags);
                const aiTags = new Set(dataToSave.tags || []);
                const mergedTags = new Set([...existingTags, ...aiTags]);
                
                if (mergedTags.size > 0) {
                    fm.tags = Array.from(mergedTags);
                } else {
                    delete fm.tags;
                }
                
                delete dataToSave.tags;
                
                // CRITICAL FIX: Ensure these fields are explicitly deleted before assignment
                delete fm.filename; 
                delete fm.sense_id_plain;
                delete fm.embedding; // Ensure no old/temporary embedding field remains
                
                Object.assign(fm, dataToSave);
                
                fm.processed_date = new Date().toISOString().slice(0, 10);
                fm.ai_model = modelUsed;
 			});
            
            // CRITICAL ARCHITECTURE FIX: Call indexer directly, bypassing metadata-changed event listener for reliable indexing
            // The file's metadata is up to date, the indexer will re-read it and use the vector.
            await this.indexer.updateFileIndexAfterAI(file, embeddingVector, dataToSave);

		} catch (e) { console.error(`Не удалось обновить метаданные для ${file.path}`, e); }
	}

	private filterFiles(files: TFile[], promptId: string, singleFileOverride: boolean = false): TFile[] {
		return files.filter(file => {
            if (this.settings.skipProcessedFiles && !singleFileOverride) {
                const cache = this.app.metadataCache.getFileCache(file);
                if (promptId === 'text_analyzer') {
                    if (cache?.frontmatter?.processed_date || cache?.frontmatter?.sense_id) {
                        return false;
                    }
                }
                if (promptId === 'categorizer') {
                    // FIX: singleFileOverride logic must be handled correctly for categorizer.
                    // If it's a batch, skip if already suggested. 
                    // If it's a single file and singleFileOverride is true, DO NOT skip.
                    // REPAIR: if it's not a single-file override, skip processed.
                    if (!singleFileOverride && cache?.frontmatter?.suggested_path) return false; // FIX: Added !singleFileOverride
                }
            }

			const size = file.stat.size;
			if (this.settings.minFileSize && size < this.settings.minFileSize) return false;
			return true;
		});
	}

    public calculateHash(content: string): string { let hash = 0; for (let i = 0; i < content.length; i++) { const char = content.charCodeAt(i); hash = ((hash << 5) - hash) + char; hash |= 0; } return hash.toString(16); }
	private sleep(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }
}
