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

import { Logger } from './utils/logger';
import { calculateHash, sleep } from './utils/helpers';
import { App, TFile, Notice, stringifyYaml, FrontMatterCache } from 'obsidian';
import { GenerateContentResponse, GenerationConfig } from '@google/genai';
import { GeminiClient, GeminiRetryOptions } from './api/GeminiClient';
import { VaultIndexer, FileMetadata } from './indexer';
import { VaultCortexSettings, GeminiModel, ApiKeyEntry } from './settings';
import { DataManager } from './DataManager';
import { ProcessingDashboardView, DashboardStats } from './dashboard';
import { AIProcessingStrategy, FileWithContent, TextAnalyzerStrategy, CategorizerStrategy } from './AI/strategies';
import { KeyManager } from './KeyManager';
import { AIProcessingResult, parseBatchResponse as sharedParseBatchResponse, normalizePathForMatch } from './AI/responseParser';
import { cleanFilenameStem } from './utils/filenameCleaner';
import { resolvePromptModel } from './utils/promptHelpers';

// Response schema and balanced-brace parser moved to ./AI/responseParser.ts

export class AIEnrichmentEngine {
    private app: App;
    private settings: VaultCortexSettings;
    private dataManager: DataManager;
    private indexer: VaultIndexer;
    private keyManager: KeyManager;
    private abortController: AbortController | null = null;
    private openDashboard: () => Promise<ProcessingDashboardView | null>;
    private client: GeminiClient;

    constructor(app: App, settings: VaultCortexSettings, dataManager: DataManager, indexer: VaultIndexer, keyManager: KeyManager, openDashboard: () => Promise<ProcessingDashboardView | null>) {
        this.app = app;
        this.settings = settings;
        this.dataManager = dataManager;
        this.indexer = indexer;
        this.keyManager = keyManager;
        this.openDashboard = openDashboard;
        this.client = new GeminiClient(app, keyManager, settings);
    }

    public abortCurrentOperation(): void {
        this.abortController?.abort();
    }

    public async analyzeFiles(files: TFile[], forceReprocess: boolean = false): Promise<{ successCount: number; skippedCount: number }> {
        try {
            const strategy = new TextAnalyzerStrategy(this.dataManager, this.settings);
            // Text Analyzer can handle large batches, so maxBatchSizeOverride is null
            return await this._runProcessingWithStrategy("Таксономический анализ", files, strategy, null, forceReprocess);
        } catch (e) {
            new Notice(`Ошибка подготовки анализа: ${(e as Error).message}`);
            return { successCount: 0, skippedCount: files.length };
        }
    }

    public async categorizeFiles(files: TFile[]): Promise<{ successCount: number; skippedCount: number }> {
        try {
            const strategy = new CategorizerStrategy(this.dataManager, this.settings, this.indexer);
            // Categorizer requires single-file processing due to prompt structure
            return await this._runProcessingWithStrategy("Категоризация файлов", files, strategy, 1);
        } catch (e) {
            new Notice(`Ошибка подготовки категоризации: ${(e as Error).message}`);
            return { successCount: 0, skippedCount: files.length };
        }
    }

    private async _runProcessingWithStrategy(operationName: string, files: TFile[], strategy: AIProcessingStrategy, maxBatchSizeOverride: number | null, forceReprocess: boolean = false): Promise<{ successCount: number; skippedCount: number }> {
        this.abortController = new AbortController();
        const dashboard = await this.openDashboard();
        if (!dashboard) return { successCount: 0, skippedCount: files.length };

        dashboard.clear();
        dashboard.setTitle(operationName);
        dashboard.setAbortHandler(() => this.abortCurrentOperation());
        dashboard.setProcessing(true);

        let processedCount = 0;
        let totalSkipped = 0;
        let wasAborted = false;

        try {
            const { filesToProcess, skippedCount } = this._filterFiles(files, strategy.promptTemplate.id, forceReprocess);
            totalSkipped = skippedCount;
            const totalFiles = files.length;

            if (filesToProcess.length === 0) {
                const msg = skippedCount > 0 ? `Все ${totalFiles} файлов были пропущены.` : "Нет файлов для обработки.";
                dashboard.addLogMessage(msg); new Notice(msg);
                return { successCount: 0, skippedCount: totalSkipped };
            }

            const modelToUse = resolvePromptModel(strategy.promptTemplate.model, this.settings.modelRoles.enrichment) as GeminiModel;
            dashboard.addLogMessage(`Начинаю операцию для ${filesToProcess.length} файлов. Пропущено: ${skippedCount}. Модель: ${modelToUse}`);

            this.updateDashboardStats(dashboard, totalFiles, 0, skippedCount);
            dashboard.updateProgress(0, filesToProcess.length);

            const batches = await this._batchFiles(filesToProcess, maxBatchSizeOverride);
            const config = this.settings.enrichmentGenerationConfig;

            for (let i = 0; i < batches.length; i++) {
                if (this.abortController?.signal.aborted) {
                    wasAborted = true;
                    break;
                }

                dashboard.addLogMessage(`Обработка пакета ${i + 1} из ${batches.length} (${batches[i].length} файлов)...`);

                try {
                    const results = await this._processBatchWithRetries(batches[i], strategy, modelToUse, config, dashboard);
                    if (this.abortController?.signal.aborted) {
                        wasAborted = true;
                        break;
                    }
                    const appliedCount = await this._applyResultsToFiles(results, batches[i], modelToUse, dashboard);
                    processedCount += appliedCount;
                } catch (batchError) {
                    if (this.abortController?.signal.aborted || (batchError as Error)?.name === 'AbortError') {
                        wasAborted = true;
                        break;
                    }
                    const errorMessage = `Ошибка обработки пакета ${i + 1}: ${(batchError as Error).message}`;
                    dashboard.addLogMessage(errorMessage, true);
                }

                this.updateDashboardStats(dashboard, totalFiles, processedCount, skippedCount);
                dashboard.updateProgress(processedCount, filesToProcess.length);

                if (i < batches.length - 1) {
                    const delay = (60 * 1000) / Math.max(1, this.settings.requestsPerMinute);
                    await this.sleep(delay, this.abortController?.signal);
                    if (this.abortController?.signal.aborted) {
                        wasAborted = true;
                        break;
                    }
                }
            }

            if (wasAborted) {
                dashboard.addLogMessage(`⏹ Операция прервана пользователем. Обработано: ${processedCount} из ${filesToProcess.length}.`, true);
                new Notice(`${operationName} прерван(а). Обработано файлов: ${processedCount}.`);
            } else {
                dashboard.addLogMessage(`✅ Обработка успешно завершена. Изменено файлов: ${processedCount} из ${filesToProcess.length}.`);
                new Notice(`${operationName} завершен(а). Исправлено файлов: ${processedCount}.`);
            }

        } catch (error) {
            const errorMessage = `Критическая ошибка (${operationName}): ${(error as Error).message}`;
            dashboard.addLogMessage(errorMessage, true);
            new Notice(errorMessage);
            Logger.error(errorMessage, error);
        } finally {
            dashboard.hideRateLimitBanner();
            dashboard.setProcessing(false);
            dashboard.setAbortHandler(null);
            this.abortController = null;
        }
        return { successCount: processedCount, skippedCount: totalSkipped };
    }

    private async _processBatchWithRetries(batch: FileWithContent[], strategy: AIProcessingStrategy, model: GeminiModel, config: GenerationConfig, dashboard: ProcessingDashboardView): Promise<AIProcessingResult[]> {
        const maxAttempts = this.settings.apiKeys.filter(k => k.enabled).length * 2 + 1;
        const payload = strategy.buildPayload(batch);
        const prompt = strategy.buildPrompt(payload);
        const batchFilePaths = batch.map(item => item.file.path);

        try {
            const { responseText, logFilePath } = await this.callGeminiAPI(
                prompt,
                model,
                batchFilePaths,
                strategy.promptTemplate.id,
                config,
                60000,
                {
                    maxRetries: maxAttempts,
                    baseDelayMs: 2000,
                    abortSignal: this.abortController?.signal,
                    systemInstruction: strategy.promptTemplate.system_prompt,
                    onRetry: (attempt, maxRetries, delayMs, _error, isKeyError) => {
                        if (isKeyError) {
                            dashboard.addLogMessage(`Ошибка квоты/ключа. Повторная попытка ${attempt}/${maxRetries} с другим ключом...`, true);
                        } else {
                            const secondsToWait = (delayMs / 1000).toFixed(1);
                            dashboard.addLogMessage(`Сетевая ошибка API. Повторная попытка ${attempt}/${maxRetries} через ${secondsToWait}с...`, true);
                            dashboard.showRateLimitBanner(delayMs);
                            setTimeout(() => dashboard.hideRateLimitBanner(), delayMs);
                        }
                    }
                }
            );
            if (logFilePath) {
                const vaultName = (this.app.vault as any).getName?.() || '';
                const logUrl = vaultName
                    ? `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(logFilePath)}`
                    : `obsidian://open?file=${encodeURIComponent(logFilePath)}`;
                dashboard.addLogMessage(`API запрос успешен. [Смотреть лог](${logUrl})`);
            }

            return this.parseBatchResponse(responseText);
        } catch (error) {
            if (this.abortController?.signal.aborted || (error as Error)?.name === 'AbortError') {
                throw error;
            }
            const errorMessage = (error as Error).message || String(error);
            dashboard.addLogMessage(`Критическая ошибка API: ${errorMessage}`, true);
            throw error;
        }
    }

    private async _applyResultsToFiles(results: AIProcessingResult[], batch: FileWithContent[], modelUsed: GeminiModel, dashboard: ProcessingDashboardView): Promise<number> {
        const batchFileMap = new Map<string, TFile>(batch.map(item => [item.file.path, item.file as TFile]));
        const batchIdMap = new Map<string, TFile>(batch.map((item, idx) => [`f${idx + 1}`, item.file as TFile]));
        let appliedCount = 0;

        for (const result of results) {
            const label = result.filename || result.file_id || '(без имени)';
            let file: TFile | undefined;

            // 1. Exact file_id match (immune to LLM mutating Russian paths or digits like "00")
            if (result.file_id) {
                const byId = batchIdMap.get(result.file_id.trim());
                if (byId && batchFileMap.has(byId.path)) {
                    file = byId;
                }
            }

            // 2. Exact full path match
            if (!file && result.filename) {
                file = batchFileMap.get(result.filename);
            }

            // 3. Exact basename match
            if (!file && result.filename && batchFileMap.size > 0) {
                const resultBasename = result.filename.split('/').pop()?.replace(/\.md$/i, '');
                for (const tfile of batchFileMap.values()) {
                    if (tfile.basename === resultBasename) {
                        file = tfile;
                        dashboard.addLogMessage(`⚠️ Неточное совпадение имени: ${label} -> ${file.path}`);
                        break;
                    }
                }
            }

            // 4. Normalized path / digit-stripped match (handles models stripping "00", dashes, extra spaces)
            if (!file && result.filename && batchFileMap.size > 0) {
                const normPath = normalizePathForMatch(result.filename, false);
                const normBase = normalizePathForMatch(result.filename.split('/').pop() || result.filename, false);
                const strippedBase = normalizePathForMatch(result.filename.split('/').pop() || result.filename, true);

                for (const tfile of batchFileMap.values()) {
                    if (
                        normalizePathForMatch(tfile.path, false) === normPath ||
                        normalizePathForMatch(tfile.basename, false) === normBase
                    ) {
                        file = tfile;
                        dashboard.addLogMessage(`⚠️ Нормализованное совпадение: ${label} -> ${file.path}`);
                        break;
                    }
                }

                if (!file && strippedBase.length >= 6) {
                    const digitMatches = Array.from(batchFileMap.values()).filter(
                        tfile => normalizePathForMatch(tfile.basename, true) === strippedBase
                    );
                    if (digitMatches.length === 1) {
                        file = digitMatches[0];
                        dashboard.addLogMessage(`⚠️ Совпадение без цифр: ${label} -> ${file.path}`);
                    }
                }
            }

            // 5. Single-file batch fallback
            if (!file && batch.length === 1 && results.length === 1 && batchFileMap.size === 1) {
                file = batchFileMap.values().next().value;
                if (file) {
                    dashboard.addLogMessage(`⚠️ Сопоставлено с единственным файлом пакета: ${label} -> ${file.path}`);
                }
            }

            if (file) {
                if (this.abortController?.signal.aborted) break;
                await this.updateFile(file, result, modelUsed);
                batchFileMap.delete(file.path);
                appliedCount++;
            } else {
                dashboard.addLogMessage(`❌ AI вернул результат для неизвестного файла: ${label}`, true);
            }
        }

        if (batchFileMap.size > 0 && !this.abortController?.signal.aborted) {
            for (const remainingPath of batchFileMap.keys()) {
                dashboard.addLogMessage(`❌ AI не вернул результат для файла: ${remainingPath}`, true);
            }
        }

        return appliedCount;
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

    public async callGeminiAPI(prompt: string, modelName: GeminiModel | string, batchFilePaths: string[], promptId: string, generationConfig: GenerationConfig, timeoutMs: number = 60000, retryOptions?: GeminiRetryOptions): Promise<{ responseText: string, logFilePath: string | null }> {
        return this.client.callGeminiAPI(prompt, modelName, batchFilePaths, promptId, generationConfig, timeoutMs, retryOptions);
    }

    public async getSemanticEmbedding(text: string): Promise<number[] | null> {
        return this.client.getSemanticEmbedding(text);
    }

    private parseBatchResponse(responseJson: string): AIProcessingResult[] {
        try {
            return sharedParseBatchResponse(responseJson);
        } catch (error) {
            Logger.error("Batch response parsing failed:", error);
            throw error;
        }
    }

    private async updateFile(file: TFile, result: AIProcessingResult, modelUsed: string): Promise<void> {
        try {
            const { filename, file_id, suggested_title, ...dataFromApi } = result;
            const newTags = this.indexer.normalizeTags(dataFromApi.tags) || [];

            // Strip nulls to satisfy Partial<FileMetadata> which expects undefined
            const cleanedData: Partial<FileMetadata> = {};
            for (const [key, value] of Object.entries(dataFromApi)) {
                if (value !== null && value !== undefined) {
                    (cleanedData as any)[key] = value;
                }
            }

            const dataToSave: Partial<FileMetadata> = { ...cleanedData, tags: newTags };

            let embeddingVector: number[] | null = null;
            if ('summary' in dataToSave) {
                const content = await this.app.vault.cachedRead(file);
                embeddingVector = await this.getSemanticEmbedding(content);
                if (embeddingVector) {
                    const plainSenseId = `sid-${this.calculateHash(content)}`;
                    dataToSave.sense_id = `[🔍 ${plainSenseId}](obsidian://vault-cortex-ai?cmd=similar&sense_id=${plainSenseId})`;
                }
            }
            await this.app.fileManager.processFrontMatter(file, (fm) => {
                const existingTags = new Set(this.indexer.normalizeTags(fm.tags) || []);
                const aiTags = new Set(this.indexer.normalizeTags(dataToSave.tags) || []);
                const mergedTags = new Set([...existingTags, ...aiTags]);
                if (mergedTags.size > 0) fm.tags = Array.from(mergedTags); else delete fm.tags;
                const { tags: _ignoredTags, ...restData } = dataToSave;
                delete fm.filename; delete fm.file_id; delete fm.sense_id_plain; delete fm.embedding;
                if (this.settings.generateAiTitles && suggested_title && !fm.original_title) {
                    fm.original_title = file.basename;
                }
                Object.assign(fm, restData);
                fm.processed_date = new Date().toISOString().slice(0, 10);
                fm.ai_model = modelUsed;
            });
            let targetFile = file;
            if (this.settings.generateAiTitles && typeof suggested_title === 'string' && suggested_title.trim().length > 0) {
                targetFile = await this.maybeRenameWithSuggestedTitle(file, suggested_title);
            }
            await this.indexer.updateFileIndexAfterAI(targetFile, embeddingVector, dataToSave);
        } catch (e) {
            const err = e as Error;
            Logger.error(`Не удалось обновить метаданные для ${file.path}: name=${err?.name} msg=${err?.message} stack=${err?.stack?.slice(0, 300)}`);
        }
    }

    private async maybeRenameWithSuggestedTitle(file: TFile, rawTitle: string): Promise<TFile> {
        const cleanedStem = cleanFilenameStem(rawTitle).slice(0, 90).trim();
        if (!cleanedStem || cleanedStem === 'note' || cleanedStem === file.basename) {
            return file;
        }
        const dir = file.parent && file.parent.path !== '/' ? `${file.parent.path}/` : '';
        const existingLower = new Set(
            this.app.vault.getMarkdownFiles().map(f => f.path.normalize('NFC').toLowerCase())
        );
        const oldKey = file.path.normalize('NFC').toLowerCase();
        let candidateStem = cleanedStem;
        let candidatePath = `${dir}${candidateStem}.md`;
        if (candidatePath.normalize('NFC').toLowerCase() !== oldKey && existingLower.has(candidatePath.normalize('NFC').toLowerCase())) {
            let suffix = 2;
            while (existingLower.has(`${dir}${cleanedStem} (${suffix}).md`.normalize('NFC').toLowerCase())) {
                suffix++;
            }
            candidateStem = `${cleanedStem} (${suffix})`;
            candidatePath = `${dir}${candidateStem}.md`;
        }
        try {
            await this.app.fileManager.renameFile(file, candidatePath);
            Logger.info(`[TitleGen] Переименован: ${file.path} → ${candidatePath}`);
            return file;
        } catch (err) {
            Logger.warn(`[TitleGen] Не удалось переименовать ${file.path} → ${candidatePath}: ${(err as Error)?.message}`);
            return file;
        }
    }

    private _filterFiles(files: TFile[], promptId: string, forceReprocess: boolean = false): { filesToProcess: TFile[], skippedCount: number } {
        const filesToProcess = files.filter(file => {
            // Always respect exclude folders (even in single-file mode)
            if (this.settings.excludeFolders?.some((folder: string) => folder && (file.path === folder || file.path.startsWith(folder + '/')))) return false;

            if (this.settings.skipProcessedFiles && !forceReprocess) {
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

    public calculateHash(content: string): string { return calculateHash(content); }
    private sleep(ms: number, signal?: AbortSignal): Promise<void> { return sleep(ms, signal); }
}
