// vault-cortex-ai/src/engine.ts
// v14.0.0 @ 2025-11-16 18:45:00
/**
 * @file engine.ts
 * @description Ядро AI-обработки. Взаимодействует с Gemini API для анализа и обогащения заметок.
 * @module engine
 * 
 * @changelog
 * - 14.0.0 (2025-11-16): [REFACTOR/ARCHITECTURE] Implemented the Strategy pattern. `runProcessing` is now `_runProcessingWithStrategy` and is fully decoupled from prompt-specific logic. All prompt logic is moved to dedicated classes in `AI/strategies.ts`.
 * - 13.7.1 (2025-11-16): [FIX] Исправлена логика фильтрации в `filterFiles` для промпта 'categorizer'.
 * - 13.7.0 (2025-11-16): [FIX/INTEGRATION] Added `DashboardStats` interface and `updateStatistics` method.
 */

import { App, TFile, Notice, stringifyYaml, FrontMatterCache } from 'obsidian';
import { GoogleGenAI, GenerateContentResponse, GenerationConfig } from '@google/genai';
import { VaultIndexer, FileMetadata } from './indexer';
import { VaultCortexSettings, GeminiModel } from './settings';
import { DataManager } from './DataManager';
import { ProcessingDashboardView, DashboardStats } from './dashboard';
import { AIProcessingStrategy, FileWithContent, TextAnalyzerStrategy, CategorizerStrategy } from './AI/strategies';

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

    public async analyzeFiles(files: TFile[]): Promise<void> {
        try {
            const strategy = new TextAnalyzerStrategy(this.dataManager, this.settings);
            await this._runProcessingWithStrategy("Таксономический анализ", files, strategy);
        } catch(e) {
            new Notice(`Ошибка подготовки анализа: ${(e as Error).message}`);
        }
	}

    public async categorizeFiles(files: TFile[]): Promise<void> {
        try {
            const strategy = new CategorizerStrategy(this.dataManager, this.settings, this.indexer);
            await this._runProcessingWithStrategy("Категоризация файлов", files, strategy);
        } catch(e) {
            new Notice(`Ошибка подготовки категоризации: ${(e as Error).message}`);
        }
    }

	private async _runProcessingWithStrategy(operationName: string, files: TFile[], strategy: AIProcessingStrategy): Promise<void> {
        this.abortController = new AbortController();
        const dashboard = await this.openDashboard();
        if (!dashboard) return;
        
        dashboard.clear();
        dashboard.setTitle(operationName);
        
        let processedCount = 0;
        
        try {
            const { filesToProcess, skippedCount } = this._filterFiles(files, strategy.promptTemplate.id);
            const totalFiles = files.length;

			if (filesToProcess.length === 0) { 
                const msg = skippedCount > 0 ? `Все ${totalFiles} файлов были пропущены.` : "Нет файлов для обработки.";
                dashboard.addLogMessage(msg); new Notice(msg); return; 
            }
            
            const modelToUse = this.settings.modelRoles.enrichment;
            dashboard.addLogMessage(`Начинаю операцию для ${filesToProcess.length} файлов. Пропущено: ${skippedCount}. Модель: ${modelToUse}`);
            
            this.updateDashboardStats(dashboard, totalFiles, 0, skippedCount);
            
            const batches = await this._batchFiles(filesToProcess);
            const config = this.settings.enrichmentGenerationConfig;

            for (let i = 0; i < batches.length; i++) {
                if (this.abortController?.signal.aborted) { 
                    dashboard.addLogMessage('Обработка прервана пользователем.', true); break; 
                }
                
                dashboard.addLogMessage(`Обработка пакета ${i + 1} из ${batches.length} (${batches[i].length} файлов)...`);
                
                const results = await this._processBatchWithRetries(batches[i], strategy, modelToUse, config, dashboard);
                
                await this._applyResultsToFiles(results, batches[i], modelToUse, dashboard);

                processedCount += batches[i].length;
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
    }
    
    private async _processBatchWithRetries(batch: FileWithContent[], strategy: AIProcessingStrategy, model: GeminiModel, config: GenerationConfig, dashboard: ProcessingDashboardView): Promise<AIProcessingResult[]> {
        let attempts = 0;
        const maxAttempts = 3;
        
        while (attempts < maxAttempts) {
            attempts++;
            try {
                const payload = strategy.buildPayload(batch);
                const prompt = strategy.buildPrompt(payload);
                const batchFilePaths = batch.map(item => item.file.path);
                
                const { responseText, logFilePath } = await this.callGeminiAPI(prompt, model, batchFilePaths, strategy.promptTemplate.id, config);
                if (logFilePath) {
                    dashboard.addLogMessage(`API запрос отправлен. [Смотреть лог](obsidian://open?path=${encodeURIComponent(logFilePath)})`);
                }
                
                return this.parseBatchResponse(responseText);

            } catch (error) {
                const errorMessage = (error as Error).message || String(error);
                if (errorMessage.includes('429')) {
                    const retrySeconds = 60;
                    dashboard.addLogMessage(`Ошибка 429: Пауза на ${retrySeconds}с... (Попытка ${attempts}/${maxAttempts})`, true);
                    await this.sleep(retrySeconds * 1000);
                } else {
                    dashboard.addLogMessage(`Ошибка при обработке пакета: ${errorMessage}`, true);
                    if (attempts >= maxAttempts) throw error; // Re-throw non-retriable or final attempt error
                }
            }
        }
        return []; // Return empty if all retries fail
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
    
    private async _batchFiles(files: TFile[]): Promise<FileWithContent[][]> {
         const filesWithContent = await Promise.all(
            files.map(async (file) => ({ 
                file, 
                content: await this.app.vault.cachedRead(file),
                metadata: this.app.metadataCache.getFileCache(file)?.frontmatter
            }))
        );
        return this.createBatches(filesWithContent, this.settings.maxBatchSizeInChars);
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

	public async callGeminiAPI(prompt: string, modelName: GeminiModel | string, batchFilePaths: string[], promptId: string, generationConfig: GenerationConfig): Promise<{responseText: string, logFilePath: string | null}> {
		if(!this.settings.geminiApiKey) throw new Error('Ключ Gemini API не установлен в настройках.');
        
        let logFilePath: string | null = null;
        if (this.settings.debugModeEnabled) {
            logFilePath = await this._logDebugData(prompt, "Pending...", modelName, batchFilePaths, promptId, generationConfig);
        }
        try {
            const ai = new GoogleGenAI({apiKey: this.settings.geminiApiKey});
            const finalConfig = { ...generationConfig, responseMimeType: "application/json" };
            const response = await ai.models.generateContent({ model: modelName, contents: [{ parts: [{ text: prompt }] }], config: finalConfig });
            const responseText = response.text;
            if (this.settings.debugModeEnabled && logFilePath) { await this._appendToLogFile(logFilePath, responseText); }
            if (response.candidates?.[0]?.finishReason === 'MAX_TOKENS') throw new Error("Ответ от AI был обрезан из-за лимита токенов.");
            if (!responseText) throw new Error("Некорректный или пустой ответ от Gemini API.");
            return { responseText, logFilePath };
        } catch (error) {
            const errorMessage = (error as Error).message || String(error);
            console.error("Ошибка Gemini API:", error);
            throw new Error(`Ошибка Gemini API: ${errorMessage}`);
        }
	}
    
    public async getSemanticEmbedding(text: string): Promise<number[] | null> {
        if (!this.settings.geminiApiKey) {
            console.error('Ключ Gemini API не установлен.'); return null;
        }
        const modelName = this.settings.embeddingModel;
        const EMBEDDING_CHAR_LIMIT = 8000;
        let textToSend = text;
        if (text.length > EMBEDDING_CHAR_LIMIT) {
            const halfLimit = Math.floor(EMBEDDING_CHAR_LIMIT / 2);
            textToSend = `${text.substring(0, halfLimit)}\n\n... [TRUNCATED] ...\n\n${text.substring(text.length - halfLimit)}`;
        }
        try {
            const ai = new GoogleGenAI({apiKey: this.settings.geminiApiKey});
            const result = await ai.models.embedContent({ model: modelName, contents: { parts: [{ text: textToSend }] } });
            const embedding = result.embeddings?.[0];
            if (embedding?.values) return embedding.values;
            console.warn(`Embedding API (${modelName}) вернул пустой результат.`);
            return null;
        } catch (error) {
            const errorMessage = (error as Error).message || String(error);
            console.error(`Критическая ошибка Embedding API (${modelName}):`, error);
            new Notice(`Ошибка API эмбеддингов: ${errorMessage}`);
            return null;
        }
    }

    private async _logDebugData(prompt: string, response: string, modelUsed: string, batchFiles: string[], promptId: string, config: GenerationConfig): Promise<string | null> {
        const logFolderName = '_VCAI_Debug_Logs';
        try {
            if (!await this.app.vault.adapter.exists(logFolderName)) await this.app.vault.createFolder(logFolderName);
            const timestamp = new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
            const fileName = `${promptId}_${timestamp}__${batchFiles.length}-files.md`;
            const filePath = `${logFolderName}/${fileName}`;
            const fileList = batchFiles.map(f => `- \`${f}\``).join('\n');
            const logContent = `# VCAI Debug Log\n\n- **Timestamp:** ${new Date().toLocaleString()}\n- **Prompt ID:** \`${promptId}\`\n- **Model:** \`${modelUsed}\`\n- **Files (${batchFiles.length}):**\n${fileList}\n\n## ⚙️ Config\n\`\`\`yaml\n${stringifyYaml(config)}\n\`\`\`\n\n---\n\n## ➡️ Request\n\`\`\`text\n${prompt}\n\`\`\`\n\n---\n\n## ⬅️ Response\n\`\`\`json\n${response}\n\`\`\`\n`;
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
            const updatedContent = content.replace("```json\nPending...\n```", `\`\`\`json\n${responseText || "EMPTY RESPONSE"}\n\`\``);
            await this.app.vault.adapter.write(filePath, updatedContent);
        } catch (error) { console.error(`Failed to append to log file ${filePath}:`, error); }
    }
    
	private parseBatchResponse(responseJson: string): AIProcessingResult[] {
        try {
            const parsed = JSON.parse(responseJson);
            if (Array.isArray(parsed)) return parsed.filter(p => typeof p === 'object' && p !== null);
            if (typeof parsed === 'object' && parsed !== null) return [parsed];
        } catch (e) { /* resilient parsing below */ }
        const results: AIProcessingResult[] = [];
        const objectCandidates = responseJson.match(/{[\s\S]*?}/g);
        if (!objectCandidates) throw new Error('AI вернул некорректный JSON, который не удалось восстановить.');
        for (const candidate of objectCandidates) {
            try {
                const parsedObject = JSON.parse(candidate);
                if (typeof parsedObject === 'object' && parsedObject !== null) results.push(parsedObject);
            } catch (error) { /* ignore invalid candidates */ }
        }
        if (results.length === 0 && objectCandidates.length > 0) throw new Error('AI вернул некорректный JSON, который не удалось восстановить.');
        return results;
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
                if (promptId === 'text_analyzer' && (cache?.frontmatter?.processed_date || cache?.frontmatter?.sense_id)) return false;
                if (promptId === 'categorizer' && cache?.frontmatter?.suggested_path) return false;
            }
			if (this.settings.minFileSize && file.stat.size < this.settings.minFileSize) return false;
			return true;
		});
        return { filesToProcess, skippedCount: files.length - filesToProcess.length };
	}

    private calculateHash(content: string): string { let hash = 0; for (let i = 0; i < content.length; i++) { const char = content.charCodeAt(i); hash = ((hash << 5) - hash) + char; hash |= 0; } return hash.toString(16); }
	private sleep(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }
}
