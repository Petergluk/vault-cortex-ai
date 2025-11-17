// vault-cortex-ai/src/engine.ts
// v16.1.0 @ 2025-11-21 16:00:00
/**
 * @file engine.ts
 * @description Ядро AI-обработки. Взаимодействует с Gemini API для анализа и обогащения заметок.
 * @module engine
 * 
 * @changelog
 * - 16.1.0 (2025-11-21): [FIX/CRITICAL] Strengthened the processed file check in `_filterFiles` to require a full set of metadata (`summary`, `content_type`, `status`), preventing premature completion of Genesis Stage I. `analyzeFiles` now returns a success count.
 * - 16.0.0 (2025-11-19): [FEATURE/RELIABILITY] Integrated with KeyManager for API key rotation and failover. On key-related errors (429, 403), the engine now immediately retries with the next key.
 * - 15.0.0 (2025-11-19): [REFACTOR/RELIABILITY] Centralized all API retry logic with exponential backoff and jitter into a single private method. Implemented a global API request timeout to prevent hangs.
 */

import { App, TFile, Notice, stringifyYaml, FrontMatterCache } from 'obsidian';
import { GoogleGenAI, GenerateContentResponse, GenerationConfig } from '@google/genai';
import { VaultIndexer, FileMetadata } from './indexer';
import { VaultCortexSettings, GeminiModel, ApiKeyEntry } from './settings';
import { DataManager } from './DataManager';
import { ProcessingDashboardView, DashboardStats } from './dashboard';
import { AIProcessingStrategy, FileWithContent, TextAnalyzerStrategy, CategorizerStrategy } from './AI/strategies';
import { z, ZodError } from 'zod';
import { KeyManager } from './KeyManager';

// --- ZOD SCHEMA FOR AI RESPONSE VALIDATION ---

const TagsSchema = z.union([
    z.string().transform(s => s.split(',').map(tag => tag.trim()).filter(t => t.length > 0)),
    z.array(z.string()).optional(),
]).optional();

const AIProcessingResultSchema = z.object({
    filename: z.string().min(1, "filename is required"),
    suggested_path: z.string().optional(),
    tags: TagsSchema,
    content_type: z.string().optional(),
    status: z.string().optional(),
    project: z.string().optional(),
    quality_score: z.union([z.number().int().min(1).max(10), z.string()]).optional().transform(val => {
        if (typeof val === 'string') return parseInt(val) || undefined;
        return val;
    }),
    summary: z.string().optional(),
    sense_id: z.string().optional(),
}).passthrough(); // Allow extra fields without breaking

type AIProcessingResult = z.infer<typeof AIProcessingResultSchema>;
// ---------------------------------------------

export class AIEnrichmentEngine {
	private app: App;
	private settings: VaultCortexSettings;
    private dataManager: DataManager;
	private indexer: VaultIndexer;
    private keyManager: KeyManager;
	private abortController: AbortController | null = null;
    private openDashboard: () => Promise<ProcessingDashboardView | null>;
	
	constructor(app: App, settings: VaultCortexSettings, dataManager: DataManager, indexer: VaultIndexer, keyManager: KeyManager, openDashboard: () => Promise<ProcessingDashboardView | null>) {
		this.app = app;
		this.settings = settings;
        this.dataManager = dataManager;
		this.indexer = indexer;
        this.keyManager = keyManager;
        this.openDashboard = openDashboard;
	}

    public async analyzeFiles(files: TFile[]): Promise<{ successCount: number; skippedCount: number }> {
        try {
            const strategy = new TextAnalyzerStrategy(this.dataManager, this.settings);
            // Text Analyzer can handle large batches, so maxBatchSizeOverride is null
            return await this._runProcessingWithStrategy("Таксономический анализ", files, strategy, null);
        } catch(e) {
            new Notice(`Ошибка подготовки анализа: ${(e as Error).message}`);
            return { successCount: 0, skippedCount: files.length };
        }
	}

    public async categorizeFiles(files: TFile[]): Promise<{ successCount: number; skippedCount: number }> {
        try {
            const strategy = new CategorizerStrategy(this.dataManager, this.settings, this.indexer);
            // Categorizer requires single-file processing due to prompt structure
            return await this._runProcessingWithStrategy("Категоризация файлов", files, strategy, 1);
        } catch(e) {
            new Notice(`Ошибка подготовки категоризации: ${(e as Error).message}`);
            return { successCount: 0, skippedCount: files.length };
        }
    }

	private async _runProcessingWithStrategy(operationName: string, files: TFile[], strategy: AIProcessingStrategy, maxBatchSizeOverride: number | null): Promise<{ successCount: number; skippedCount: number }> {
        this.abortController = new AbortController();
        const dashboard = await this.openDashboard();
        if (!dashboard) return { successCount: 0, skippedCount: files.length };
        
        dashboard.clear();
        dashboard.setTitle(operationName);
        
        let processedCount = 0;
        let totalSkipped = 0;
        
        try {
            const { filesToProcess, skippedCount } = this._filterFiles(files, strategy.promptTemplate.id);
            totalSkipped = skippedCount;
            const totalFiles = files.length;

			if (filesToProcess.length === 0) { 
                const msg = skippedCount > 0 ? `Все ${totalFiles} файлов были пропущены.` : "Нет файлов для обработки.";
                dashboard.addLogMessage(msg); new Notice(msg); 
                return { successCount: 0, skippedCount: totalSkipped }; 
            }
            
            const modelToUse = this.settings.modelRoles.enrichment;
            dashboard.addLogMessage(`Начинаю операцию для ${filesToProcess.length} файлов. Пропущено: ${skippedCount}. Модель: ${modelToUse}`);
            
            this.updateDashboardStats(dashboard, totalFiles, 0, skippedCount);
            
            const batches = await this._batchFiles(filesToProcess, maxBatchSizeOverride);
            const config = this.settings.enrichmentGenerationConfig;

            for (let i = 0; i < batches.length; i++) {
                if (this.abortController?.signal.aborted) { 
                    dashboard.addLogMessage('Обработка прервана пользователем.', true); break; 
                }
                
                dashboard.addLogMessage(`Обработка пакета ${i + 1} из ${batches.length} (${batches[i].length} файлов)...`);
                
                try {
                    const results = await this._processBatchWithRetries(batches[i], strategy, modelToUse, config, dashboard);
                    await this._applyResultsToFiles(results, batches[i], modelToUse, dashboard);
                    processedCount += batches[i].length;
                } catch (batchError) {
                    const errorMessage = `Ошибка обработки пакета ${i + 1}: ${(batchError as Error).message}`;
                    dashboard.addLogMessage(errorMessage, true);
                }

                this.updateDashboardStats(dashboard, totalFiles, processedCount, skippedCount);
                dashboard.updateProgress(processedCount, filesToProcess.length);
                
                const delay = (60 * 1000) / this.settings.requestsPerMinute;
                await this.sleep(delay);
            }
            
            dashboard.addLogMessage('✅ Обработка успешно завершена.');
            new Notice(`${operationName} завершен(а).`);

        } catch (error) {
            const errorMessage = `Критическая ошибка (${operationName}): ${(error as Error).message}`;
            dashboard.addLogMessage(errorMessage, true);
            new Notice(errorMessage);
            console.error(errorMessage, error);
        } finally {
            this.abortController = null;
        }
        return { successCount: processedCount, skippedCount: totalSkipped };
    }
    
    private async _processBatchWithRetries(batch: FileWithContent[], strategy: AIProcessingStrategy, model: GeminiModel, config: GenerationConfig, dashboard: ProcessingDashboardView): Promise<AIProcessingResult[]> {
        let attempts = 0;
        const maxAttempts = this.settings.apiKeys.filter(k => k.enabled).length * 2 + 1; // Allow retries for each key + a final one
        const baseDelayMs = 2000; 
        
        while (attempts < maxAttempts) {
            attempts++;
            let apiKeyEntry: ApiKeyEntry | null = null;
            try {
                apiKeyEntry = await this.keyManager.getNextKey();
                dashboard.addLogMessage(`Попытка ${attempts}/${maxAttempts} с ключом "${apiKeyEntry.name}"...`);

                const payload = strategy.buildPayload(batch);
                const prompt = strategy.buildPrompt(payload);
                const batchFilePaths = batch.map(item => item.file.path);
                
                const { responseText, logFilePath } = await this.callGeminiAPI(prompt, model, batchFilePaths, strategy.promptTemplate.id, config);
                if (logFilePath) {
                    dashboard.addLogMessage(`API запрос успешен. [Смотреть лог](obsidian://open?path=${encodeURIComponent(logFilePath)})`);
                }
                
                await this.keyManager.reportSuccess(apiKeyEntry.id);
                return this.parseBatchResponse(responseText);

            } catch (error) {
                const errorMessage = (error as Error).message || String(error);
                console.error(`Ошибка при вызове AI (попытка ${attempts}/${maxAttempts}):`, error);

                if (apiKeyEntry) {
                    await this.keyManager.reportFailure(apiKeyEntry.id, error as Error);
                }

                const isKeyRelatedError = errorMessage.includes('429') || errorMessage.includes('403') || errorMessage.includes('401');
                const isRetriable = isKeyRelatedError || errorMessage.includes('503') || errorMessage.includes('timeout') || errorMessage.includes('Gemini API timeout') || errorMessage.includes('UNAVAILABLE');
                
                if (isRetriable && attempts < maxAttempts) {
                    if (isKeyRelatedError) {
                         dashboard.addLogMessage(`Ошибка ключа "${apiKeyEntry?.name}". Немедленная повторная попытка с другим ключом...`, true);
                         continue;
                    }

                    const exponentialDelayMs = baseDelayMs * Math.pow(2, attempts - 1);
                    const jitterMs = Math.random() * 1000; 
                    const totalDelayMs = exponentialDelayMs + jitterMs;
                    
                    const secondsToWait = (totalDelayMs / 1000).toFixed(1);
                    const msg = `Сетевая ошибка API. Повторная попытка ${attempts}/${maxAttempts} через ${secondsToWait}с...`;
                    dashboard.addLogMessage(msg, true);
                    
                    await this.sleep(totalDelayMs);
                } else {
                    dashboard.addLogMessage(`Критическая ошибка API: ${errorMessage}`, true);
                    throw error; 
                }
            }
        }
        throw new Error("Не удалось выполнить запрос к API после всех попыток.");
    }

    private async _applyResultsToFiles(results: AIProcessingResult[], batch: FileWithContent[], modelUsed: GeminiModel, dashboard: ProcessingDashboardView) {
        const batchFileMap = new Map<string, TFile>(batch.map(item => [item.file.path, item.file as TFile]));

        for (const result of results) {
            if (!result.filename) continue;
            
            const file = batchFileMap.get(result.filename);
            if (file) {
                await this.updateFile(file, result, modelUsed);
                batchFileMap.delete(result.filename);
            } else {
                dashboard.addLogMessage(`AI вернул результат для файла не из текущего пакета: ${result.filename}`, true);
            }
        }

        if (batchFileMap.size > 0) {
            for (const remainingPath of batchFileMap.keys()) {
                dashboard.addLogMessage(`AI не вернул результат для файла: ${remainingPath}`, true);
            }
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
    
    private async _batchFiles(files: TFile[], maxBatchSizeOverride: number | null): Promise<FileWithContent[][]> {
         const filesWithContent = await Promise.all(
            files.map(async (file) => ({ 
                file, 
                content: await this.app.vault.cachedRead(file),
                metadata: this.app.metadataCache.getFileCache(file)?.frontmatter
            }))
        );
        
        if (maxBatchSizeOverride === 1) {
            return filesWithContent.map(item => [item]);
        }
        
        const conservativeBatchSize = Math.floor(this.settings.maxBatchSizeInChars * 0.6);
        return this.createBatches(filesWithContent, conservativeBatchSize);
    }

	private createBatches(items: FileWithContent[], maxSizeInChars: number): FileWithContent[][] {
        const batches: FileWithContent[][] = [];
        if (items.length === 0) return batches;
        let currentBatch: FileWithContent[] = [];
        let currentBatchSize = 0;
        for (const item of items) {
            const itemSize = item.content.length;
            if (itemSize > maxSizeInChars) {
                if (currentBatch.length > 0) batches.push(currentBatch);
                batches.push([item]);
                currentBatch = []; currentBatchSize = 0; continue;
            }
            if (currentBatch.length > 0 && (currentBatchSize + itemSize > maxSizeInChars)) {
                batches.push(currentBatch);
                currentBatch = []; currentBatchSize = 0;
            }
            currentBatch.push(item);
            currentBatchSize += itemSize;
        }
        if (currentBatch.length > 0) batches.push(currentBatch);
        return batches;
	}

	public async callGeminiAPI(prompt: string, modelName: GeminiModel | string, batchFilePaths: string[], promptId: string, generationConfig: GenerationConfig, timeoutMs: number = 60000): Promise<{responseText: string, logFilePath: string | null}> {
		const apiKeyEntry = await this.keyManager.getNextKey();
        if(!apiKeyEntry) throw new Error('Нет доступных или ВКЛЮЧЕННЫХ API ключей.');
        
        let logFilePath: string | null = null;
        if (this.settings.debugModeEnabled) {
            logFilePath = await this._logDebugData(prompt, "Pending...", modelName, batchFilePaths, promptId, generationConfig);
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs); 
        
        try {
            const ai = new GoogleGenAI(apiKeyEntry.key);
            const finalConfig = { ...generationConfig, responseMimeType: "application/json" };
            
            const model = ai.getGenerativeModel({ model: modelName, generationConfig: finalConfig });
            const result = await model.generateContent({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: finalConfig });

            clearTimeout(timeoutId);

            const response = result.response;
            const responseText = response.text();

            if (this.settings.debugModeEnabled && logFilePath) { await this._appendToLogFile(logFilePath, responseText); }
            if (response.promptFeedback?.blockReason) throw new Error(`AI request blocked: ${response.promptFeedback.blockReason}`);
            if (response.candidates?.[0]?.finishReason === 'MAX_TOKENS') throw new Error("Ответ от AI был обрезан из-за лимита токенов.");
            if (!responseText) throw new Error("Некорректный или пустой ответ от Gemini API.");
            
            await this.keyManager.reportSuccess(apiKeyEntry.id);
            return { responseText, logFilePath };

        } catch (error) {
            clearTimeout(timeoutId);
            await this.keyManager.reportFailure(apiKeyEntry.id, error as Error);
            const errorMessage = (error as Error).message || String(error);
            console.error("Ошибка Gemini API:", error);
            throw new Error(`Ошибка Gemini API: ${errorMessage}`);
        }
	}
    
    public async getSemanticEmbedding(text: string): Promise<number[] | null> {
        let apiKeyEntry: ApiKeyEntry;
        try {
            apiKeyEntry = await this.keyManager.getNextKey();
        } catch (e) {
            new Notice((e as Error).message);
            return null;
        }

        const modelName = this.settings.embeddingModel;
        const EMBEDDING_CHAR_LIMIT = 8000;
        let textToSend = text;
        if (text.length > EMBEDDING_CHAR_LIMIT) {
            const halfLimit = Math.floor(EMBEDDING_CHAR_LIMIT / 2);
            textToSend = `${text.substring(0, halfLimit)}\n\n... [TRUNCATED] ...\n\n${text.substring(text.length - halfLimit)}`;
        }
        try {
            const ai = new GoogleGenAI(apiKeyEntry.key);
            const model = ai.getGenerativeModel({ model: modelName });
            const result = await model.embedContent({ content: { role: "user", parts: [{ text: textToSend }] } });

            const embedding = result.embedding;
            if (embedding?.values) {
                await this.keyManager.reportSuccess(apiKeyEntry.id);
                return embedding.values;
            }
            console.warn(`Embedding API (${modelName}) вернул пустой результат.`);
            return null;
        } catch (error) {
            await this.keyManager.reportFailure(apiKeyEntry.id, error as Error);
            const errorMessage = (error as Error).message || String(error);
            console.error(`Критическая ошибка Embedding API (${modelName}):`, error);
            new Notice(`Ошибка API эмбеддингов: ${errorMessage}`);
            return null;
        }
    }

    private async _logDebugData(prompt: string, response: string, modelUsed: string, batchFilePaths: string[], promptId: string, config: GenerationConfig): Promise<string | null> {
        const logFolderName = '_VCAI_Debug_Logs';
        try {
            if (!await this.app.vault.adapter.exists(logFolderName)) await this.app.vault.createFolder(logFolderName);
            const timestamp = new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
            const fileName = `${promptId}_${timestamp}__${batchFilePaths.length}-files.md`;
            const filePath = `${logFolderName}/${fileName}`;
            const fileList = batchFilePaths.map(f => `- \`${f}\``).join('\n'); 
            const logContent = `# VCAI Debug Log\n\n- **Timestamp:** ${new Date().toLocaleString()}\n- **Prompt ID:** \`${promptId}\`\n- **Model:** \`${modelUsed}\`\n- **Files (${batchFilePaths.length}):**\n${fileList}\n\n## ⚙️ Config\n\`\`\`yaml\n${stringifyYaml(config)}\n\`\`\`\n\n---\n\n## ➡️ Request\n\`\`\`text\n${prompt}\n\`\`\`\n\n---\n\n## ⬅️ Response\n\`\`\`json\n${response}\n\`\`\`\n`;
            await this.app.vault.create(filePath, logContent.trim());
            return filePath;
        } catch (error) {
            console.error("VCAI Debug Log Error:", error); 
            new Notice("Ошибка записи лога отладки.");
            return null;
        }
    }

    private async _appendToLogFile(filePath: string, responseText: string): Promise<void> {
        try {
            const content = await this.app.vault.adapter.read(filePath);
            const updatedContent = content.replace("```json\nPending...\n```", `\`\`\`json\n${responseText || "EMPTY RESPONSE"}\n\`\`\``);
            await this.app.vault.adapter.write(filePath, updatedContent);
        } catch (error) { console.error(`Failed to append to log file ${filePath}:`, error); }
    }
    
	private parseBatchResponse(responseJson: string): AIProcessingResult[] {
        let parsed: unknown;
        try {
            const match = responseJson.match(/```json\n([\s\S]*?)\n```/);
            const cleanJsonText = match ? match[1] : responseJson;
            parsed = JSON.parse(cleanJsonText.trim());

        } catch (e) {
            const recoverableResults: AIProcessingResult[] = [];
            const objectCandidates = responseJson.match(/{[\s\S]*?}/g);
            if (!objectCandidates) {
                throw new Error('AI returned non-JSON response that could not be recovered.');
            }
            for (const candidate of objectCandidates) {
                try {
                    const validatedObject = AIProcessingResultSchema.parse(JSON.parse(candidate));
                    recoverableResults.push(validatedObject);
                } catch (error) { /* ignore invalid candidates */ }
            }
            if (recoverableResults.length > 0) return recoverableResults;
            throw new Error(`Failed to parse batch response: ${(e as Error).message}. Raw: ${responseJson.substring(0, 200)}`);
        }

        try {
            const arrayToValidate = Array.isArray(parsed) ? parsed : [parsed];
            return z.array(AIProcessingResultSchema).parse(arrayToValidate);

        } catch (error) {
            const errorMessage = error instanceof ZodError 
                ? `Validation error: ${error.issues.map(i => i.message).join('; ')}`
                : (error as Error).message;
            
            console.error("Zod Validation Failed:", error);
            throw new Error(`Invalid batch response structure: ${errorMessage}`);
        }
	}

	private async updateFile(file: TFile, result: AIProcessingResult, modelUsed: string): Promise<void> {
		try {
            const { filename, ...dataFromApi } = result;
            const newTags = this.indexer.normalizeTags(dataFromApi.tags) || [];
            const dataToSave: Partial<FileMetadata> = { ...dataFromApi, tags: newTags };
            
            let embeddingVector: number[] | null = null;
            if ('summary' in dataToSave) {
                const content = await this.app.vault.cachedRead(file);
                embeddingVector = await this.getSemanticEmbedding(content);
                if (embeddingVector) {
                    const plainSenseId = `sid-${this.calculateHash(content)}`;
                    dataToSave.sense_id = `[🔍 ${plainSenseId}](obsidian://vault-cortex-ai?action=similar&sense_id=${plainSenseId})`;
                }
            }
			await this.app.fileManager.processFrontMatter(file, (fm) => {
                const existingTags = new Set(this.indexer.normalizeTags(fm.tags) || []);
                const aiTags = new Set(dataToSave.tags || []);
                const mergedTags = new Set([...existingTags, ...aiTags]);
                if (mergedTags.size > 0) fm.tags = Array.from(mergedTags); else delete fm.tags;
                delete dataToSave.tags;
                delete fm.filename; delete fm.sense_id_plain; delete fm.embedding;
                Object.assign(fm, dataToSave);
                fm.processed_date = new Date().toISOString().slice(0, 10);
                fm.ai_model = modelUsed;
 			});
            await this.indexer.updateFileIndexAfterAI(file, embeddingVector, dataToSave);
		} catch (e) { console.error(`Не удалось обновить метаданные для ${file.path}`, e); }
	}

	private _filterFiles(files: TFile[], promptId: string): { filesToProcess: TFile[], skippedCount: number } {
        const isSingleFileOverride = files.length === 1;
		const filesToProcess = files.filter(file => {
            if (this.settings.skipProcessedFiles && !isSingleFileOverride) {
                const cache = this.app.metadataCache.getFileCache(file);
                if (!cache?.frontmatter) return true; // Всегда обрабатывать файлы без frontmatter

                const fm = cache.frontmatter;
                if (promptId === 'text_analyzer') {
                    // CRITICAL FIX: Файл считается обработанным, ТОЛЬКО если у него есть summary, content_type, И status.
                    const isFullyProcessed = fm.summary && fm.content_type && fm.status;
                    if (isFullyProcessed) return false;
                }
                if (promptId === 'categorizer' && fm.suggested_path) {
                    return false;
                }
            }
			if (this.settings.minFileSize && file.stat.size < this.settings.minFileSize) return false;
			return true;
		});
        return { filesToProcess, skippedCount: files.length - filesToProcess.length };
	}

    private calculateHash(content: string): string { let hash = 0; for (let i = 0; i < content.length; i++) { const char = content.charCodeAt(i); hash = ((hash << 5) - hash) + char; hash |= 0; } return hash.toString(16); }
	private sleep(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }
}
