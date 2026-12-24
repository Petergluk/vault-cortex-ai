// vault-cortex-ai/src/ServiceFacade.ts
// v1.7.0 @ 2025-11-22 10:00:00
/**
 * @file ServiceFacade.ts
 * @description Центральный фасад для всех ключевых сервисов плагина.
 * @module ServiceFacade
 *
 * @changelog
 * - 1.7.0 (2025-11-22): [REFACTOR] Removed the ExactDeduplicator service.
 * - 1.6.0 (2025-11-21): [FIX/CRITICAL] `runScoutingAnalysisInVault` now checks the analysis result before setting `genesisStage` to 'scouted', preventing false positives. Added confirmation dialogs for all major vault-wide operations.
 * - 1.5.0 (2025-11-20): [FEATURE/UX] Added confirmation dialogs before triggering heavy re-indexing operations, warning users about potential UI freezes.
 */

import { Logger } from './utils/logger';
import { App, Modal, TFile, TFolder, Notice } from 'obsidian';
import { VaultCortexSettings } from './settings';
import { VaultIndexer, IndexedFile } from './indexer';
import { AIEnrichmentEngine } from './engine';
import { DuplicateSynthesizer } from './synthesizer';
import { MetaAnalysisService } from './MetaAnalysisService';
import { FilePatcher, PatchableField } from './FilePatcher';
import VaultCortex from './main';
import { ClusteringService, ClusterNamerPayload } from './ClusteringService';
import { computeCentroid, isFallbackClusterName, mergeClusterNames, selectRepresentativeSummaries } from './utils/clusterNaming';
import { UXDialogs } from './utils/UXDialogs';
import { cleanFilenameStem, planEmojiFilenameCleanup } from './utils/filenameCleaner';
import { buildMetaAnalysisConfig } from './utils/promptHelpers';
import { buildMetadataTitlePrompt, chunkArray, parseTitleBatchResponse, resolveUniqueTitlePath, TitleBatchInput } from './utils/titleHelpers';
import { buildRubricatorMetadataPrompt, formatRubricatorTreeMarkdown, parseRubricatorProposal, renderRubricatorTreeLines, RubricatorFileInput, RubricatorProposal } from './utils/rubricatorHelpers';

export class ServiceFacade {
    private app: App;
    private plugin: VaultCortex;
    private settings: VaultCortexSettings;

    public indexer: VaultIndexer;
    public engine: AIEnrichmentEngine;
    public synthesizer: DuplicateSynthesizer;
    public metaAnalysisService: MetaAnalysisService;
    public patcher: FilePatcher;
    public clusteringService: ClusteringService;

    private getFilesFromFolder: (folder: TFolder) => TFile[];

    constructor(plugin: VaultCortex, getFilesFromFolder: (folder: TFolder) => TFile[]) {
        this.plugin = plugin;
        this.app = plugin.app;
        this.settings = plugin.settings;
        this.getFilesFromFolder = getFilesFromFolder;

        this.engine = plugin.enrichmentEngine;
        this.indexer = plugin.indexer;
        this.synthesizer = plugin.synthesizer;
        this.metaAnalysisService = plugin.metaAnalysisService;
        this.patcher = plugin.patcher;
        this.clusteringService = plugin.clusteringService;
    }

    public async runFullReindexAndClustering(force: boolean = false) {
        const dashboard = await this.plugin.openDashboard();
        if (!dashboard) {
            new Notice('Не удалось открыть дашборд для отображения прогресса.');
            return;
        }

        try {
            dashboard.clear();
            dashboard.setTitle('Полная переиндексация и кластеризация');

            await this.indexer.reindexVault(force, dashboard);

            const filesWithEmbeddings = await this.indexer.getFilesWithEmbeddings();
            if (filesWithEmbeddings.length === 0) {
                dashboard.addLogMessage('В хранилище нет файлов с векторами для кластеризации.');
                return;
            }

            dashboard.setTitle('Этап 3/4: Кластеризация Тематических Столов...');
            dashboard.addLogMessage('Этап 3/4: Кластеризация Тематических Столов...');
            dashboard.updateProgress(80, 100);

            const clusterResult = await this.clusteringService.buildClusters(filesWithEmbeddings, this.settings.numberOfClusters);

            if (clusterResult.clusterCentroids.length === 0) {
                dashboard.setTitle('Кластеризация не выполнена');
                dashboard.addLogMessage('Кластеризация не была выполнена (недостаточно данных).');
                return;
            }

            dashboard.setTitle('Этап 4/4: Именование кластеров (AI)...');
            dashboard.addLogMessage('Этап 4/4: Именование кластеров (AI)...');
            dashboard.updateProgress(85, 100);

            const fileMap = new Map(filesWithEmbeddings.map(f => [f.file.path, f.file]));
            const clusterIdToFiles = new Map<number, IndexedFile[]>();
            clusterResult.filePathToClusterId.forEach((clusterId, filePath) => {
                const fileEntry = fileMap.get(filePath);
                if (fileEntry) {
                    if (!clusterIdToFiles.has(clusterId)) {
                        clusterIdToFiles.set(clusterId, []);
                    }
                    clusterIdToFiles.get(clusterId)?.push(fileEntry);
                }
            });

            const embeddingMap = new Map(filesWithEmbeddings.map(f => [f.file.path, f.vector]));
            const clustersPayload = clusterResult.clusterCentroids.map((centroid, index) => {
                const clusterFiles = clusterIdToFiles.get(index) || [];
                const summaries = selectRepresentativeSummaries(
                    clusterFiles.map(f => ({
                        summary: f.metadata?.summary,
                        vector: embeddingMap.get(f.path),
                    })),
                    centroid
                );

                return {
                    id: index,
                    size: clusterFiles.length,
                    summaries,
                };
            }).filter(c => c.summaries.length > 0);

            const abortController = new AbortController();
            dashboard.setAbortHandler(() => abortController.abort());
            dashboard.setProcessing(true);

            let namesFromAI: { id: number; name: string; topTerms: string[] }[] = [];
            try {
                namesFromAI = await this.clusteringService.generateClusterNames(clustersPayload, dashboard, {
                    abortSignal: abortController.signal,
                    onProgress: (done, total) => {
                        const pct = total > 0 ? 85 + Math.round((done / total) * 14) : 99;
                        dashboard.updateProgress(pct, 100);
                    },
                });
            } finally {
                dashboard.setProcessing(false);
                dashboard.setAbortHandler(null);
            }

            const validIds = clustersPayload.map(c => c.id);
            const finalClusterNames = mergeClusterNames([], namesFromAI, validIds);
            const namedCount = finalClusterNames.filter(c => !isFallbackClusterName(c.name, c.id)).length;

            this.plugin.settings.clusterNames = finalClusterNames;
            await this.plugin.saveSettings();

            await this.indexer.applyClusteringResult(clusterResult.filePathToClusterId);

            dashboard.updateProgress(100, 100);
            dashboard.setTitle(`Готово · Найдено ${finalClusterNames.length} тематических столов`);
            dashboard.addLogMessage(`✅ Процесс завершен. Найдено ${finalClusterNames.length} столов (названо AI: ${namedCount}/${finalClusterNames.length}).`, false);
            new Notice(`Готово: ${finalClusterNames.length} столов (с названиями AI: ${namedCount}).`);

        } catch (error) {
            dashboard.setProcessing(false);
            dashboard.setAbortHandler(null);
            dashboard.setTitle('Ошибка при индексации и кластеризации');
            const errorMessage = `Критическая ошибка: ${(error as Error).message}`;
            dashboard.addLogMessage(errorMessage, true);
            Logger.error(errorMessage, error);
        }
    }

    public async renameExistingClusters(onlyUnnamed: boolean = false): Promise<void> {
        const allFiles = await this.indexer.getAllIndexedFiles();
        const clusterIdToFiles = new Map<number, IndexedFile[]>();
        for (const file of allFiles) {
            const cid = file.metadata?.cluster_id;
            if (cid === undefined) continue;
            if (!clusterIdToFiles.has(cid)) clusterIdToFiles.set(cid, []);
            clusterIdToFiles.get(cid)!.push(file);
        }

        if (clusterIdToFiles.size === 0) {
            new Notice('Кластеры ещё не созданы. Сначала запустите переиндексацию и кластеризацию.');
            return;
        }

        const existingMap = new Map(this.plugin.settings.clusterNames.map(c => [c.id, c]));
        const allClusterIds = Array.from(clusterIdToFiles.keys()).sort((a, b) => a - b);

        const targetIds = onlyUnnamed
            ? allClusterIds.filter(id => isFallbackClusterName(existingMap.get(id)?.name, id))
            : allClusterIds;

        if (targetIds.length === 0) {
            new Notice('У всех тематических столов уже есть названия.');
            return;
        }

        const filesWithEmbeddings = await this.indexer.getFilesWithEmbeddings();
        const embeddingMap = new Map(filesWithEmbeddings.map(f => [f.file.path, f.vector]));
        const clustersPayload: ClusterNamerPayload[] = targetIds.map(id => {
            const files = clusterIdToFiles.get(id) || [];
            const vectors = files
                .map(f => embeddingMap.get(f.path))
                .filter((v): v is number[] => Array.isArray(v) && v.length > 0);
            const centroid = computeCentroid(vectors);
            const summaries = selectRepresentativeSummaries(
                files.map(f => ({
                    summary: f.metadata?.summary,
                    vector: embeddingMap.get(f.path),
                })),
                centroid.length > 0 ? centroid : null
            );
            return { id, size: files.length, summaries };
        }).filter(c => c.summaries.length > 0);

        if (clustersPayload.length === 0) {
            new Notice('В выбранных кластерах нет резюме (summary) для именования.');
            return;
        }

        const dashboard = await this.plugin.openDashboard();
        if (!dashboard) {
            new Notice('Не удалось открыть дашборд для отображения прогресса.');
            return;
        }

        const abortController = new AbortController();
        dashboard.clear();
        dashboard.setTitle(`Именование тематических столов (0/${clustersPayload.length})`);
        dashboard.addLogMessage(`Запускаю AI-именование ${clustersPayload.length} столов пакетами (без пересчёта векторов и кластеров)...`);
        dashboard.updateProgress(0, clustersPayload.length);
        dashboard.setAbortHandler(() => abortController.abort());
        dashboard.setProcessing(true);

        try {
            const namesFromAI = await this.clusteringService.generateClusterNames(clustersPayload, dashboard, {
                abortSignal: abortController.signal,
                onProgress: (done, total) => {
                    dashboard.setTitle(`Именование тематических столов (${done}/${total})`);
                    dashboard.updateProgress(done, total);
                },
            });

            const merged = mergeClusterNames(this.plugin.settings.clusterNames, namesFromAI, allClusterIds);
            this.plugin.settings.clusterNames = merged;
            await this.plugin.saveSettings();
            this.plugin.events.emit(VaultCortex.EVENT_INDEX_UPDATED);

            const namedTotal = merged.filter(c => !isFallbackClusterName(c.name, c.id)).length;
            dashboard.setTitle(`Готово · Названо столов: ${namedTotal}/${allClusterIds.length}`);
            dashboard.updateProgress(clustersPayload.length, clustersPayload.length);
            dashboard.addLogMessage(`✅ Получено новых названий: ${namesFromAI.length}/${clustersPayload.length}. Всего названо: ${namedTotal}/${allClusterIds.length}.`);
            new Notice(`Обновлены названия столов: ${namesFromAI.length} новых (всего с именами: ${namedTotal}/${allClusterIds.length}).`);
        } catch (error) {
            const msg = `Ошибка именования столов: ${(error as Error).message}`;
            dashboard.setTitle('Ошибка именования столов');
            dashboard.addLogMessage(msg, true);
            Logger.error(msg, error);
            new Notice(msg);
        } finally {
            dashboard.setProcessing(false);
            dashboard.setAbortHandler(null);
        }
    }

    public async runMagicOrganize() {
        const confirmed = await UXDialogs.confirm(this.app, '✨ Волшебная кнопка (Magic Organize)', `Это запустит полный цикл наведения порядка: разведка, автоматическое создание словарей и финальная классификация всех файлов. В зависимости от размера хранилища это может занять много времени. Готовы?`, true, "Продолжить");
        if (!confirmed) return;

        const files = this.app.vault.getMarkdownFiles();
        if (files.length === 0) { new Notice('В хранилище нет файлов для анализа.'); return; }

        // Step 1: Scouting
        new Notice('🪄 Этап 1: Изучаю новые понятия (Scouting)...', 5000);
        this.settings.useTaxonomyInAnalysis = false;
        await this.plugin.saveSettings();
        await this.engine.analyzeFiles(files);

        // Step 2: Unification
        new Notice('🪄 Этап 2: Создаю идеальные словари (Unification)...', 5000);
        await this.metaAnalysisService.unifyAllTaxonomies();

        // Pause if Step 2.1 produced terms waiting for manual review so Step 3 never wipes the table
        const pending = this.settings.pendingTaxonomyReview;
        const pendingTotal = pending
            ? (pending.contentTypes?.length || 0) + (pending.statuses?.length || 0) + (pending.projects?.length || 0)
            : 0;
        if (pendingTotal > 0) {
            new Notice(`⏸ Magic Organize на паузе: проверьте ${pendingTotal} терминов в таблице Шага 2.1 в дашборде, нажмите «Запустить Шаг 2.2», затем запустите Шаги 3 и 4.`, 15000);
            return;
        }

        // Step 3: Classification
        new Notice('🪄 Этап 3: Раскладываю всё по полочкам (Classification)...', 5000);
        this.settings.useTaxonomyInAnalysis = true;
        await this.plugin.saveSettings();
        const { successCount } = await this.engine.analyzeFiles(files, true);

        this.settings.genesisStage = 'classified';
        await this.plugin.saveSettings();

        // Step 4: Semantic Clustering
        new Notice('🪄 Этап 4: Собираем Тематические Столы (Clustering)...', 5000);
        await this.runFullReindexAndClustering(true);

        new Notice(`✨ Магия совершена! Наведен порядок в ${successCount} файлах и созданы смысловые кластеры.`, 10000);
    }


    public async runScoutingAnalysisInVault() {
        const confirmed = await UXDialogs.confirm(this.app, 'Первичная Таксономификация (Шаг 1)', `Это запустит AI-анализ для ВСЕХ необработанных файлов в хранилище. Процесс может занять много времени и использовать токены API. Продолжить?`);
        if (!confirmed) return;

        const files = this.app.vault.getMarkdownFiles();
        if (files.length === 0) { new Notice('В хранилище нет файлов для анализа.'); return; }

        this.settings.useTaxonomyInAnalysis = false;
        await this.plugin.saveSettings();

        const { successCount } = await this.engine.analyzeFiles(files);

        if (successCount > 0) {
            this.settings.genesisStage = 'scouted';
            new Notice(`Первичная таксономификация завершена. Обработано ${successCount} файлов.`);
        } else {
            new Notice('Ни один файл не был обработан. Этап Genesis не изменен.');
        }

        this.settings.useTaxonomyInAnalysis = true;
        await this.plugin.saveSettings();
    }

    public async runFinalClassificationInVault() {
        const confirmed = await UXDialogs.confirm(this.app, 'Финальная Классификация (Шаг 3)', `Это запустит повторный AI-анализ ВСЕХ файлов, используя ваши унифицированные словари. Это может занять много времени. Продолжить?`, true, "Продолжить");
        if (!confirmed) return;

        const files = this.app.vault.getMarkdownFiles();
        if (files.length === 0) { new Notice('В хранилище нет файлов для классификации.'); return; }

        this.settings.useTaxonomyInAnalysis = true;
        await this.plugin.saveSettings();

        const { successCount } = await this.engine.analyzeFiles(files, true);

        if (successCount > 0) {
            this.settings.genesisStage = 'classified';
            await this.plugin.saveSettings();
            new Notice(`Финальная классификация завершена. Обновлено ${successCount} файлов.`);
        } else {
            new Notice('Ни один файл не был обновлен.');
        }
    }

    public async runAnalysisInFolder(folder?: TFolder) {
        const targetFolder = folder ?? this.app.workspace.getActiveFile()?.parent ?? this.app.vault.getRoot();
        const files = this.getFilesFromFolder(targetFolder);
        if (files.length === 0) {
            new Notice(`В папке "${targetFolder.name}" нет файлов для анализа.`);
            return;
        }
        await this.engine.analyzeFiles(files);
    }

    public async runTaxonomyDeduplication(field: 'contentTypes' | 'statuses' | 'projects', clearDashboard: boolean = true) {
        await this.metaAnalysisService.deduplicateTerms(field, clearDashboard);
    }

    public async runTaxonomyDescriptionGeneration(field: 'contentTypes' | 'statuses' | 'projects', clearDashboard: boolean = true) {
        await this.metaAnalysisService.generateDescriptions(field, clearDashboard);
    }

    public async runFileCategorization(folder?: TFolder) {
        const targetFolder = folder ?? this.app.workspace.getActiveFile()?.parent ?? this.app.vault.getRoot();
        const files = this.getFilesFromFolder(targetFolder);
        if (files.length === 0) { new Notice('В этой папке нет файлов для категоризации.'); return; }
        await this.engine.categorizeFiles(files);
    }

    public async cleanPluginMetadata(folder?: TFolder) {
        const targetFolder = folder ?? this.app.workspace.getActiveFile()?.parent;
        if (!targetFolder) { new Notice('Не удалось определить текущую папку.'); return; }

        const confirmed = await UXDialogs.confirm(
            this.app,
            'Очистка метаданных',
            `Вы уверены, что хотите удалить все метаданные Vault Cortex AI из файлов в папке "${targetFolder.path}"? Индекс обновится автоматически в фоновом режиме.`
        );

        if (!confirmed) {
            new Notice('Операция отменена пользователем.');
            return;
        }

        const files = this.getFilesFromFolder(targetFolder);
        let cleanedCount = 0;
        const fieldsToRemove = ['suggested_path', 'content_type', 'status', 'quality_score', 'sense_id', 'summary', 'processed_date', 'ai_model', 'project', 'sense_id_plain', 'cluster_id'];

        for (const file of files) {
            let changed = false;
            await this.app.fileManager.processFrontMatter(file, (fm) => {
                for (const field of fieldsToRemove) {
                    if (field in fm && fm[field] !== undefined) { delete fm[field]; changed = true; }
                }
            });
            if (changed) cleanedCount++;
        }
        new Notice(`Очищено ${cleanedCount} файлов. Индекс Vault Cortex AI будет обновлен в фоне.`);
    }

    public async runSemanticRecalculation() {
        const confirmed = await UXDialogs.confirm(
            this.app,
            'Пересчет Sense ID',
            `Вы уверены, что хотите пересчитать семантические отпечатки (sense_id) для ВСЕХ файлов в хранилище? Это может занять много времени и потратить токены API. Старые sense_id будут удалены.`
        );

        if (!confirmed) {
            new Notice('Операция отменена.');
            return;
        }

        const files = this.app.vault.getMarkdownFiles();
        for (const file of files) {
            await this.app.fileManager.processFrontMatter(file, (fm) => {
                delete fm.sense_id;
                delete fm.processed_date;
                delete fm.ai_model;
            });
        }
        await this.engine.analyzeFiles(files);
    }

    public async generateMissingEmbeddings() {
        const confirmed = await UXDialogs.confirm(
            this.app,
            'Восстановление эмбеддингов (Sense_ID)',
            `Запустить генерацию эмбеддингов для файлов с метаданными, у которых нет sense_id или отсутствует вектор в локальном индексе (embeddings_cache.json)? Токены Flash не тратятся.`
        );

        if (!confirmed) return;

        const files = this.app.vault.getMarkdownFiles();
        let processedCount = 0;
        let skippedDirectoryCount = 0;

        const dashboard = await this.plugin.openDashboard();
        if (!dashboard) {
            new Notice('Не удалось открыть дашборд.');
            return;
        }

        dashboard.clear();
        dashboard.setTitle('Восстановление эмбеддингов (Sense_ID)');
        new Notice('Начинаю генерацию Sense_ID (эмбеддингов)... Смотрите процесс в дашборде.');
        dashboard.addLogMessage(`Начинаем сканирование ${files.length} файлов...`);

        // Ensure index + embeddings cache are loaded before checking which vectors are missing
        const embStatsBefore = await this.indexer.getEmbeddingStats();
        dashboard.addLogMessage(`Сейчас в индексе векторов: ${embStatsBefore.withVector} из ${embStatsBefore.totalFiles} заметок (ярлыков sense_id: ${embStatsBefore.withSenseIdLink}, в кэше всего: ${embStatsBefore.totalVectorsInCache}).`);

        // First pass: identify files missing either sense_id link OR actual vector in embeddings_cache.json
        const filesToProcess = files.filter(file => {
            if (this.settings.excludeFolders?.some((folder: string) => folder && (file.path.startsWith(folder + '/') || file.path.startsWith(folder)))) {
                skippedDirectoryCount++;
                return false;
            }
            const cache = this.app.metadataCache.getFileCache(file);
            const fm = cache?.frontmatter;
            if (!fm) return false;
            const rawSenseId = fm.sense_id || fm.Sense_ID;
            if (rawSenseId) {
                return !this.indexer.hasEmbedding(String(rawSenseId));
            }
            return Boolean(fm.summary);
        });

        if (filesToProcess.length === 0) {
            dashboard.addLogMessage(`Нет файлов, требующих восстановления эмбеддингов. Пропущено (исключения): ${skippedDirectoryCount}`);
            new Notice('Нет файлов для обработки.');
            return;
        }

        dashboard.addLogMessage(`Найдено ${filesToProcess.length} файлов без отпечатка Sense_ID, но с метаданными. Начинаем генерацию...`);
        dashboard.updateStatistics({
            totalFiles: files.length,
            processedFiles: 0,
            skippedFiles: files.length - filesToProcess.length,
            pendingFiles: filesToProcess.length
        });

        for (const file of filesToProcess) {
            try {
                const content = await this.app.vault.cachedRead(file);
                const embeddingVector = await this.engine.getSemanticEmbedding(content);
                if (embeddingVector) {
                    const plainSenseId = `sid-${this.engine.calculateHash(content)}`;
                    const formattedSenseId = `[🔍 ${plainSenseId}](obsidian://vault-cortex-ai?cmd=similar&sense_id=${plainSenseId})`;
                    await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
                        frontmatter.sense_id = formattedSenseId;
                        delete frontmatter.Sense_ID;
                        delete frontmatter.sense_id_plain;
                    });
                    await this.indexer.updateFileIndexAfterAI(file, embeddingVector, { sense_id: formattedSenseId });
                    processedCount++;
                    dashboard.addLogMessage(`Сгенерирован вектор: ${file.path}`);

                    dashboard.updateStatistics({
                        totalFiles: files.length,
                        processedFiles: processedCount,
                        skippedFiles: files.length - filesToProcess.length,
                        pendingFiles: filesToProcess.length - processedCount
                    });
                    dashboard.updateProgress(processedCount, filesToProcess.length);
                    // Add a small delay to respect rate limits
                    await new Promise(r => setTimeout(r, (60000 / this.settings.requestsPerMinute) || 2000));
                }
            } catch (e: any) {
                dashboard.addLogMessage(`Ошибка файла ${file.path}: ${e.message}`, true);
                Logger.error(`[VCAI] Error generating embedding for ${file.path}:`, e);
            }
        }

        dashboard.addLogMessage(`✅ Обработка завершена. Сгенерировано ${processedCount} эмбеддингов.`);

        if (processedCount > 0) {
            dashboard.addLogMessage(`🔄 Запускаем переиндексацию баз данных и кластеризацию...`);
            await this.runFullReindexAndClustering(true);
        } else {
            dashboard.addLogMessage(`⏭️ Итоговая переиндексация пропущена, так как новые данные не сгенерированы.`);
        }

        new Notice(`Завершено. Сгенерировано ${processedCount} эмбеддингов Sense_ID.`);
    }

    public async cleanOldEmbeddings() {
        const confirmed = await UXDialogs.confirm(
            this.app,
            'Очистка старых эмбеддингов',
            `Вы уверены, что хотите удалить старое поле 'embedding' из ВСЕХ файлов в хранилище? Это действие запустит полную переиндексацию.`,
            true
        );

        if (!confirmed) {
            new Notice('Операция отменена.');
            return;
        }

        const files = this.app.vault.getMarkdownFiles(); let cleanedCount = 0;
        const notice = new Notice(`Проверяю ${files.length} файлов...`, 0);
        for (const file of files) {
            try {
                let changed = false;
                await this.app.fileManager.processFrontMatter(file, (fm) => { if (fm.embedding) { delete fm.embedding; changed = true; } });
                if (changed) cleanedCount++;
            } catch (e) { Logger.warn(`[Vault Cortex AI] Пропущен файл с некорректным YAML: ${file.path}.`); }
        }
        notice.hide();
        new Notice(`Очищено ${cleanedCount} файлов. Запускаю переиндексацию...`);
        await this.runFullReindexAndClustering(true);
    }

    public async replaceTaxonomyTerm(field: PatchableField, oldTerm: string, newTerm: string, skipConfirm: boolean = false) {
        if (!skipConfirm) {
            const confirmed = await UXDialogs.confirm(
                this.app,
                'Замена термина и Обновление Индекса',
                `Это действие заменит термин во всех файлах, после чего индекс хранилища будет обновлен. Продолжить?`,
                true
            );
            if (!confirmed) return;
        }

        await this.patcher.replaceTerm(field, oldTerm, newTerm);
        // Тихо обновляем локальный индекс без перетасовки столов (AI)
        const dashboard = await this.plugin.openDashboard();
        await this.indexer.reindexVault(true, dashboard || undefined);
    }

    public async batchDeleteTaxonomyTerms(field: PatchableField, termsToDelete: string[]) {
        if (!termsToDelete || termsToDelete.length === 0) return;

        const dashboard = await this.plugin.openDashboard();
        if (dashboard) {
            dashboard.clear();
            dashboard.setTitle('Массовое удаление терминов');
            dashboard.addLogMessage(`Начинаю удаление ${termsToDelete.length} терминов из категории "${field}"...`);
            dashboard.updateProgress(0, termsToDelete.length);
        }

        const replacesMap: Record<string, string> = {};
        for (const term of termsToDelete) {
            replacesMap[term] = '';
        }

        const changedFilesCount = await this.patcher.batchReplaceTerms(
            field,
            replacesMap,
            (processed, total) => {
                if (dashboard) {
                    // Prevent UI freezing by throttling rapid updates (optional, handled visually)
                    dashboard.updateProgress(processed, total);
                }
            }
        );

        if (dashboard) {
            dashboard.updateProgress(termsToDelete.length, termsToDelete.length);
            dashboard.addLogMessage(`✅ Физическое удаление завершено. Обновляю индекс...`);
        }

        await this.indexer.reindexVault(true, dashboard || undefined);
        new Notice(`Успешно удалено ${termsToDelete.length} терминов.`);
    }

    public async runTagMerging(config: { autoApply: boolean, passes: number, deleteSingletons: boolean }): Promise<void> {
        return this.plugin.withErrorHandler(
            () => this.metaAnalysisService.startTagMerging(Boolean(config?.autoApply)),
            'Анализ тегов'
        );
    }
    public async applyTagMerges(): Promise<void> {
        await this.metaAnalysisService.applyTagMerges();
    }

    public async cleanFilenamesInVault(): Promise<void> {
        const files = this.app.vault.getMarkdownFiles();
        const fileMap = new Map<string, TFile>(files.map(f => [f.path, f]));
        const plan = planEmojiFilenameCleanup(files.map(f => f.path), this.settings.excludeFolders || []);

        if (plan.length === 0) {
            new Notice('Файлов с эмодзи или битыми символами в именах не найдено.');
            return;
        }

        const collisions = plan.filter(item => item.hadCollision).length;
        const preview = plan.slice(0, 5).map(item => `• ${item.oldPath} → ${item.newPath}`).join('\n');
        const extra = plan.length > 5 ? `\n… и ещё ${plan.length - 5}` : '';
        const collisionNote = collisions > 0
            ? `\n\n⚠️ Совпадений имён: ${collisions} — к ним будет безопасно добавлен суффикс (2), ни один файл не будет удалён или перезаписан.`
            : '';

        const confirmed = await UXDialogs.confirm(
            this.app,
            'Очистка имён файлов',
            `Переименовать ${plan.length} файл(ов), удалив эмодзи и битые символы (\uFFFD)? Obsidian автоматически обновит внутренние ссылки.\n\n${preview}${extra}${collisionNote}`
        );
        if (!confirmed) return;

        const dashboard = await this.plugin.openDashboard();
        if (dashboard) {
            dashboard.clear();
            dashboard.setTitle('Очистка имён файлов');
            dashboard.updateProgress(0, plan.length);
        }

        let renamed = 0;
        let failed = 0;
        for (let i = 0; i < plan.length; i++) {
            const item = plan[i];
            const file = fileMap.get(item.oldPath);
            if (!file) continue;
            try {
                await this.app.fileManager.renameFile(file, item.newPath);
                renamed++;
                dashboard?.addLogMessage(`✅ ${item.oldPath} → ${item.newPath}${item.hadCollision ? ' (добавлен суффикс)' : ''}`);
            } catch (e) {
                failed++;
                const msg = (e as Error)?.message || String(e);
                dashboard?.addLogMessage(`❌ Не удалось переименовать ${item.oldPath}: ${msg}`, true);
                Logger.error(`[VCAI] Rename failed: ${item.oldPath} -> ${item.newPath}`, e);
            }
            dashboard?.updateProgress(i + 1, plan.length);
        }

        dashboard?.addLogMessage(`Готово. Переименовано: ${renamed}, ошибок: ${failed}.`);
        new Notice(`Очистка имён завершена: переименовано ${renamed}${failed > 0 ? `, ошибок ${failed}` : ''}.`);
        if (renamed > 0) {
            await this.indexer.reindexVault(true, dashboard || undefined);
        }
    }

    public async generateTitlesFromMetadata(folder?: TFolder, scopeAll: boolean = false): Promise<void> {
        const targetFiles = scopeAll
            ? this.app.vault.getMarkdownFiles().filter(f =>
                !(this.settings.excludeFolders || []).some(ex => ex && (f.path === ex || f.path.startsWith(ex + '/')))
            )
            : this.getFilesFromFolder(folder ?? this.app.workspace.getActiveFile()?.parent ?? this.app.vault.getRoot());

        if (targetFiles.length === 0) {
            new Notice('В выбранной области нет заметок для генерации заголовков.');
            return;
        }

        const candidates: Array<{ file: TFile; input: TitleBatchInput }> = [];
        let skippedAlreadyTitled = 0;
        let skippedNoMetadata = 0;

        for (let i = 0; i < targetFiles.length; i++) {
            const file = targetFiles[i];
            const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
            if (fm?.original_title) {
                skippedAlreadyTitled++;
                continue;
            }
            const summary = typeof fm?.summary === 'string' ? fm.summary.trim() : '';
            const tags = this.indexer.normalizeTags(fm?.tags) || [];
            if (!summary && tags.length === 0) {
                skippedNoMetadata++;
                continue;
            }
            candidates.push({
                file,
                input: {
                    file_id: `f${i + 1}`,
                    current_title: file.basename,
                    summary,
                    tags,
                    content_type: typeof fm?.content_type === 'string' ? fm.content_type : '',
                    project: typeof fm?.project === 'string' ? fm.project : '',
                },
            });
        }

        if (candidates.length === 0) {
            new Notice(`Подходящих заметок не найдено (уже переименованы: ${skippedAlreadyTitled}, без summary/tags: ${skippedNoMetadata}).`, 8000);
            return;
        }

        const CHUNK_SIZE = 60;
        const chunks = chunkArray(candidates, CHUNK_SIZE);
        const scopeLabel = scopeAll ? 'во всём хранилище' : `в папке «${(folder ?? this.app.workspace.getActiveFile()?.parent ?? this.app.vault.getRoot()).path}»`;
        const confirmed = await UXDialogs.confirm(
            this.app,
            'AI-Заголовки по метаданным',
            `Будет обработано ${candidates.length} заметок ${scopeLabel} (${chunks.length} пакет(ов) по ${CHUNK_SIZE}, без отправки полных текстов). Старые имена сохранятся в original_title, ссылки Obsidian обновит сам.\n\nПропущено: уже с original_title — ${skippedAlreadyTitled}, без summary/tags — ${skippedNoMetadata}.`,
            false,
            'Запустить'
        );
        if (!confirmed) return;

        const dashboard = await this.plugin.openDashboard();
        if (!dashboard) return;
        dashboard.clear();
        dashboard.setTitle('AI-Заголовки (по метаданным)');
        dashboard.updateProgress(0, candidates.length);

        const abortController = new AbortController();
        dashboard.setAbortHandler(() => abortController.abort());
        dashboard.setProcessing(true);

        const existingLower = new Set(
            this.app.vault.getMarkdownFiles().map(f => f.path.normalize('NFC').toLowerCase())
        );
        const modelToUse = this.settings.modelRoles.enrichment;
        const config = buildMetaAnalysisConfig(this.settings.enrichmentGenerationConfig, 8192);

        let renamed = 0;
        let failed = 0;
        let processed = 0;
        const indexRenames: Array<{ oldPath: string; newPath: string }> = [];

        const processChunk = async (
            chunk: Array<{ file: TFile; input: TitleBatchInput }>,
            label: string
        ): Promise<void> => {
            if (abortController.signal.aborted) return;
            const allowedIds = new Set(chunk.map(item => item.input.file_id));
            const byId = new Map(chunk.map(item => [item.input.file_id, item]));
            const prompt = buildMetadataTitlePrompt(chunk.map(item => item.input));

            dashboard.addLogMessage(`Пакет ${label} (${chunk.length} заметок, модель: ${modelToUse})...`);
            try {
                const { responseText } = await this.engine.callGeminiAPI(
                    prompt,
                    modelToUse,
                    chunk.map(item => item.file.path),
                    'metadata_title_generator',
                    config,
                    45000,
                    {
                        maxRetries: 2,
                        baseDelayMs: 2500,
                        responseMimeType: 'application/json',
                        abortSignal: abortController.signal,
                    }
                );
                const results = parseTitleBatchResponse(responseText, allowedIds);
                for (const res of results) {
                    if (abortController.signal.aborted) break;
                    const entry = byId.get(res.file_id);
                    if (!entry) continue;
                    const oldPath = entry.file.path;
                    const nextPath = resolveUniqueTitlePath(oldPath, res.suggested_title, existingLower, cleanFilenameStem);
                    if (!nextPath) continue;
                    try {
                        await this.app.fileManager.processFrontMatter(entry.file, fm => {
                            if (!fm.original_title) fm.original_title = entry.file.basename;
                        });
                        await this.app.fileManager.renameFile(entry.file, nextPath);
                        existingLower.delete(oldPath.normalize('NFC').toLowerCase());
                        existingLower.add(nextPath.normalize('NFC').toLowerCase());
                        indexRenames.push({ oldPath, newPath: nextPath });
                        renamed++;
                    } catch (err) {
                        failed++;
                        Logger.warn(`[TitleGenMeta] Rename failed for ${oldPath} -> ${nextPath}:`, err);
                    }
                }
                processed += chunk.length;
                dashboard.updateProgress(processed, candidates.length);
            } catch (err) {
                if (abortController.signal.aborted || (err as Error)?.name === 'AbortError') {
                    return;
                }
                if (chunk.length > 15) {
                    const mid = Math.ceil(chunk.length / 2);
                    dashboard.addLogMessage(`⚠️ Пакет ${label} не прошёл — делю пополам (${mid} + ${chunk.length - mid})...`, true);
                    await processChunk(chunk.slice(0, mid), `${label}a`);
                    if (!abortController.signal.aborted) {
                        await processChunk(chunk.slice(mid), `${label}b`);
                    }
                    return;
                }
                failed += chunk.length;
                processed += chunk.length;
                dashboard.updateProgress(processed, candidates.length);
                dashboard.addLogMessage(`❌ Ошибка пакета ${label}: ${(err as Error)?.message || String(err)}`, true);
            }
        };

        try {
            for (let c = 0; c < chunks.length; c++) {
                if (abortController.signal.aborted) {
                    dashboard.addLogMessage('⏹ Прервано пользователем. Уже переименованные заметки сохранены.');
                    break;
                }
                await processChunk(chunks[c], `${c + 1}/${chunks.length}`);
            }

            if (indexRenames.length > 0) {
                await this.indexer.renameFilesInIndex(indexRenames);
            }
            dashboard.addLogMessage(`Готово. Переименовано: ${renamed}, ошибок: ${failed}.`);
            new Notice(`AI-Заголовки: переименовано ${renamed}${failed > 0 ? `, ошибок ${failed}` : ''}.`, 8000);
        } finally {
            dashboard.setProcessing(false);
        }
    }

    public async generateRubricatorFromMetadata(onApplied?: () => void): Promise<void> {
        const allIndexed = await this.indexer.getAllIndexedFiles();
        const inputs: RubricatorFileInput[] = allIndexed
            .filter(f => !f.path.startsWith('_VCAI_Debug_Logs/'))
            .filter(f => Boolean(
                f.metadata?.summary?.trim()
                || f.metadata?.content_type?.trim()
                || f.metadata?.project?.trim()
                || (Array.isArray(f.metadata?.tags) && f.metadata.tags.length > 0)
            ))
            .map(f => ({
                path: f.path,
                summary: f.metadata?.summary,
                tags: this.indexer.normalizeTags(f.metadata?.tags),
                content_type: f.metadata?.content_type,
                status: f.metadata?.status,
                project: f.metadata?.project,
                quality_score: f.metadata?.quality_score,
            }));

        if (inputs.length === 0) {
            new Notice('Нет заметок с метаданными. Сначала запустите индексацию или AI-анализ.');
            return;
        }

        const built = buildRubricatorMetadataPrompt(inputs);
        const approxK = Math.round(built.approxTokens / 1000);
        const confirmed = await UXDialogs.confirm(
            this.app,
            'AI-Рубрикатор по метаданным',
            `Будет отправлен 1 запрос со сводкой и компактными метаданными ${built.includedCount} из ${built.totalCount} заметок (~${approxK} тыс. токенов).

Текущий рубрикатор и файлы на диске не изменятся без вашего подтверждения.`,
            false
        );
        if (!confirmed) return;

        const dashboard = await this.plugin.activateDashboardView();
        const abortController = new AbortController();
        dashboard.setAbortHandler(() => abortController.abort());
        dashboard.setProcessing(true);
        dashboard.setTitle('AI-Рубрикатор: анализ архива');
        dashboard.updateProgress(0, 1);
        dashboard.addLogMessage(`Отправляю метаданные ${built.includedCount} из ${built.totalCount} заметок (~${approxK} тыс. токенов)...`);

        try {
            const genConfig = buildMetaAnalysisConfig(this.settings.synthesisGenerationConfig, 16384);
            const { responseText } = await this.engine.callGeminiAPI(
                built.prompt,
                this.settings.modelRoles.synthesis || this.settings.modelRoles.enrichment,
                [],
                'rubricator_genesis',
                genConfig,
                120000,
                {
                    maxRetries: 2,
                    abortSignal: abortController.signal,
                    responseMimeType: 'application/json',
                    onRetry: (attempt, maxRetries, delayMs, err) => {
                        dashboard.addLogMessage(`⚠️ Повтор ${attempt}/${maxRetries} через ${Math.round(delayMs / 1000)}с: ${err.message}`);
                    },
                }
            );

            const proposal = parseRubricatorProposal(responseText);
            if (!proposal) {
                dashboard.addLogMessage('❌ Не удалось разобрать JSON со структурой папок.', true);
                new Notice('Не удалось разобрать ответ AI со структурой папок.');
                return;
            }

            dashboard.updateProgress(1, 1);
            dashboard.addLogMessage(`✅ Получен вариант «${proposal.name}» (${proposal.structure.length} разделов верхнего уровня).`);

            const meta = {
                includedCount: built.includedCount,
                totalCount: built.totalCount,
                approxTokens: built.approxTokens,
            };

            new RubricatorProposalModal(
                this.app,
                proposal,
                meta,
                async () => {
                    this.settings.rubricator = proposal;
                    await this.plugin.saveSettings();
                    new Notice(`Структура «${proposal.name}» применена в Рубрикатор!`);
                    onApplied?.();
                },
                async () => {
                    const folder = 'Аудит';
                    if (!await this.app.vault.adapter.exists(folder)) {
                        await this.app.vault.createFolder(folder);
                    }
                    const dateStr = new Date().toISOString().slice(0, 10);
                    let reportPath = `${folder}/Вариант структуры папок ${dateStr}.md`;
                    let suffix = 2;
                    while (await this.app.vault.adapter.exists(reportPath)) {
                        reportPath = `${folder}/Вариант структуры папок ${dateStr} (${suffix}).md`;
                        suffix++;
                    }
                    const md = formatRubricatorTreeMarkdown(proposal, meta);
                    const file = await this.app.vault.create(reportPath, md);
                    await this.app.workspace.getLeaf().openFile(file);
                    new Notice(`Отчёт сохранён: ${reportPath}`);
                }
            ).open();
        } catch (err) {
            if (abortController.signal.aborted) {
                dashboard.addLogMessage('⏹ Генерация структуры прервана пользователем.');
            } else {
                const msg = (err as Error)?.message || String(err);
                dashboard.addLogMessage(`❌ Ошибка генерации структуры: ${msg}`, true);
                new Notice(`Ошибка генерации структуры: ${msg}`, 8000);
            }
        } finally {
            dashboard.setAbortHandler(null);
            dashboard.setProcessing(false);
        }
    }
}

class RubricatorProposalModal extends Modal {
    private proposal: RubricatorProposal;
    private meta: { includedCount: number; totalCount: number; approxTokens: number };
    private onApply: () => Promise<void>;
    private onSaveReport: () => Promise<void>;

    constructor(
        app: App,
        proposal: RubricatorProposal,
        meta: { includedCount: number; totalCount: number; approxTokens: number },
        onApply: () => Promise<void>,
        onSaveReport: () => Promise<void>
    ) {
        super(app);
        this.proposal = proposal;
        this.meta = meta;
        this.onApply = onApply;
        this.onSaveReport = onSaveReport;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('vcai-rubricator-proposal-modal');

        contentEl.createEl('h2', { text: this.proposal.name });
        contentEl.createEl('p', {
            cls: 'vcai-rubricator-proposal-meta',
            text: `Проанализировано: ${this.meta.includedCount} из ${this.meta.totalCount} заметок · ~${Math.round(this.meta.approxTokens / 1000)} тыс. токенов`,
        });

        if (this.proposal.description) {
            contentEl.createEl('p', {
                cls: 'vcai-rubricator-proposal-desc',
                text: this.proposal.description,
            });
        }

        const treeEl = contentEl.createDiv({ cls: 'vcai-rubricator-proposal-tree' });
        for (const line of renderRubricatorTreeLines(this.proposal.structure)) {
            const row = treeEl.createDiv({ cls: `vcai-rubricator-proposal-row depth-${line.depth}` });
            row.createSpan({ text: line.folder, cls: 'vcai-rubricator-proposal-folder' });
            if (line.description) {
                row.createSpan({ text: ` — ${line.description}`, cls: 'vcai-rubricator-proposal-row-desc' });
            }
        }

        const buttons = contentEl.createDiv({ cls: 'vcai-rubricator-proposal-actions' });
        const applyBtn = buttons.createEl('button', { text: 'Применить в Рубрикатор', cls: 'mod-cta' });
        applyBtn.onClickEvent(async () => {
            applyBtn.disabled = true;
            await this.onApply();
            this.close();
        });

        const reportBtn = buttons.createEl('button', { text: 'Сохранить отчёт .md' });
        reportBtn.onClickEvent(async () => {
            reportBtn.disabled = true;
            await this.onSaveReport();
            reportBtn.disabled = false;
        });

        const cancelBtn = buttons.createEl('button', { text: 'Отмена' });
        cancelBtn.onClickEvent(() => this.close());
    }

    onClose() {
        this.contentEl.empty();
    }
}
