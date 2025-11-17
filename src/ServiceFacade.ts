// vault-cortex-ai/src/ServiceFacade.ts
// v1.6.0 @ 2025-11-21 16:00:00
/**
 * @file ServiceFacade.ts
 * @description Центральный фасад для всех ключевых сервисов плагина.
 * @module ServiceFacade
 * 
 * @changelog
 * - 1.6.0 (2025-11-21): [FIX/CRITICAL] `runScoutingAnalysisInVault` now checks the analysis result before setting `genesisStage` to 'scouted', preventing false positives. Added confirmation dialogs for all major vault-wide operations.
 * - 1.5.0 (2025-11-20): [FEATURE/UX] Added confirmation dialogs before triggering heavy re-indexing operations, warning users about potential UI freezes.
 * - 1.4.1 (2025-11-20): [FIX/LOGIC] Removed the "junk cluster" filter.
 */

import { App, TFile, TFolder, Notice } from 'obsidian';
import { VaultCortexSettings } from './settings';
import { VaultIndexer, IndexedFile } from './indexer';
import { AIEnrichmentEngine } from './engine';
import { DuplicateSynthesizer } from './synthesizer';
import { ExactDeduplicator } from './deduplicator';
import { MetaAnalysisService } from './MetaAnalysisService';
import { FilePatcher, PatchableField } from './FilePatcher';
import VaultCortex from './main';
import { ClusteringService } from './ClusteringService';
import { UXDialogs } from './utils/UXDialogs';

export class ServiceFacade {
    private app: App;
    private plugin: VaultCortex;
    private settings: VaultCortexSettings;
    
    public indexer: VaultIndexer;
    public engine: AIEnrichmentEngine;
    public synthesizer: DuplicateSynthesizer;
    public deduplicator: ExactDeduplicator;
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
        this.deduplicator = plugin.deduplicator;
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
            
            const files = await this.indexer.getAllIndexedFiles();
            if (files.length === 0) {
                dashboard.addLogMessage('В хранилище нет файлов для кластеризации.');
                return;
            }

            dashboard.addLogMessage('Этап 3/4: Кластеризация Тематических Столов...');
            dashboard.updateProgress(80, 100);
            
            const clusterResult = await this.clusteringService.buildClusters(files, this.settings.numberOfClusters);
            
            if (clusterResult.clusterCentroids.length === 0) {
                dashboard.addLogMessage('Кластеризация не была выполнена (недостаточно данных).');
                return;
            }

            dashboard.addLogMessage('Этап 4/4: Именование кластеров (AI)...');
            dashboard.updateProgress(90, 100);
            const tfidfEngine = this.indexer.getTFIDFEngine();
            
            const clusterIdToFiles = new Map<number, IndexedFile[]>();
            clusterResult.filePathToClusterId.forEach((clusterId, filePath) => {
                const file = files.find(f => f.path === filePath);
                if (file) {
                    if (!clusterIdToFiles.has(clusterId)) {
                        clusterIdToFiles.set(clusterId, []);
                    }
                    clusterIdToFiles.get(clusterId)?.push(file);
                }
            });

            const clustersPayload = clusterResult.clusterCentroids.map((centroid, index) => {
                const clusterFiles = clusterIdToFiles.get(index) || [];
                const summaries = clusterFiles
                    .map(f => f.metadata?.summary)
                    .filter((s): s is string => !!s)
                    .slice(0, 5);

                return {
                    id: index,
                    size: clusterFiles.length,
                    terms: this.clusteringService.getTopTermsForCentroid(centroid, tfidfEngine, 7),
                    summaries: summaries,
                };
            })
            .filter(c => c.terms.length > 0);
            
            const namesFromAI = await this.clusteringService.generateClusterNames(clustersPayload, dashboard);

            let finalClusterNames = clustersPayload.map(c => {
                const aiName = namesFromAI.find(n => n.id === c.id)?.name || `Тематический Стол ${c.id + 1}`;
                return { id: c.id, name: aiName, topTerms: c.terms };
            });
            
            this.plugin.settings.clusterNames = finalClusterNames;
            await this.plugin.saveSettings();

            await this.indexer.applyClusteringResult(clusterResult.filePathToClusterId);

            dashboard.updateProgress(100, 100);
            dashboard.addLogMessage(`✅ Процесс завершен. Найдено ${finalClusterNames.length} тематических столов.`, false);
            new Notice('Переиндексация и кластеризация успешно завершены!');

        } catch (error) {
            const errorMessage = `Критическая ошибка: ${(error as Error).message}`;
            dashboard.addLogMessage(errorMessage, true);
            console.error(errorMessage, error);
        }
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
        const confirmed = await UXDialogs.confirm(this.app, 'Финальная Классификация (Шаг 3)', `Это запустит повторный AI-анализ ВСЕХ файлов, используя ваши унифицированные словари. Это может занять много времени. Продолжить?`, true);
        if (!confirmed) return;

        const files = this.app.vault.getMarkdownFiles();
        if (files.length === 0) { new Notice('В хранилище нет файлов для классификации.'); return; }
        
        this.settings.useTaxonomyInAnalysis = true; 
        await this.plugin.saveSettings();
        
        const { successCount } = await this.engine.analyzeFiles(files);
        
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
    
    public async runTaxonomyUnification() {
        await this.metaAnalysisService.unifyAllTaxonomies();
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
            'Очистка метаданных и Переиндексация',
            `Вы уверены, что хотите удалить все метаданные Vault Cortex AI из файлов в папке "${targetFolder.path}"? После этого будет запущена полная переиндексация хранилища.`,
            true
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
                    if (fm[field]) { delete fm[field]; changed = true; } 
                } 
            }); 
            if (changed) cleanedCount++; 
        }
        await this.runFullReindexAndClustering(true);
        new Notice(`Очищено ${cleanedCount} файлов.`);
    }

    public async runSemanticRecalculation() {
        const confirmed = await UXDialogs.confirm(
            this.app,
            'Пересчет Sense ID',
            `Вы уверены, что хотите пересчитать семантические отпечатки (sense_id) для ВСЕХ файлов в хранилище? Это может занять много времени и потратить токены API. Старые sense_id будут удалены.`,
            true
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
            } catch (e) { console.warn(`[Vault Cortex AI] Пропущен файл с некорректным YAML: ${file.path}.`); }
        }
        notice.hide();
        new Notice(`Очищено ${cleanedCount} файлов. Запускаю переиндексацию...`);
        await this.runFullReindexAndClustering(true);
    }

    public async replaceTaxonomyTerm(field: PatchableField, oldTerm: string, newTerm: string) {
        const confirmed = await UXDialogs.confirm(
            this.app,
            'Замена термина и Переиндексация',
            `Это действие заменит термин во всех файлах, после чего будет запущена полная переиндексация хранилища. В зависимости от размера хранилища, интерфейс Obsidian может временно "зависнуть". Это нормально. Продолжить?`,
            true
        );
        if (!confirmed) return;

        await this.patcher.replaceTerm(field, oldTerm, newTerm);
        await this.runFullReindexAndClustering(true);
    }
}
