// vault-cortex-ai/src/ServiceFacade.ts
// v1.1.0 @ 2025-11-16 17:36:00
/**
 * @file ServiceFacade.ts
 * @description Центральный фасад для всех ключевых сервисов плагина. Предоставляет единый, чистый интерфейс для выполнения команд.
 * @module ServiceFacade
 * 
 * @changelog
 * - 1.1.0 (2025-11-16): [REFACTOR] Added `runFullReindexAndClustering` to orchestrate indexing and clustering. Now accepts plugin instance to save settings, solving SRP violation.
 * - 1.0.0 (2025-11-16): Initial creation. Centralizes access to Indexer, Engine, Deduplicator, Synthesizer, and MetaAnalysisService.
 */

import { App, TFile, TFolder, Notice } from 'obsidian';
import { VaultCortexSettings } from './settings';
import { VaultIndexer } from './indexer';
import { AIEnrichmentEngine } from './engine';
import { DuplicateSynthesizer } from './synthesizer';
import { ExactDeduplicator } from './deduplicator';
import { MetaAnalysisService } from './MetaAnalysisService';
import { FilePatcher, PatchableField } from './FilePatcher';
import VaultCortex from './main';
import { ClusteringService } from './ClusteringService';

/**
 * @class ServiceFacade
 * @description Содержит экземпляры всех ключевых сервисов и методы, которые используются командами Obsidian.
 */
export class ServiceFacade {
    private app: App;
    private plugin: VaultCortex;
    private settings: VaultCortexSettings;
    
    // Core Services
    public indexer: VaultIndexer;
    public engine: AIEnrichmentEngine;
    public synthesizer: DuplicateSynthesizer;
    public deduplicator: ExactDeduplicator;
    public metaAnalysisService: MetaAnalysisService;
    public patcher: FilePatcher;
    public clusteringService: ClusteringService;
    
    // Utility references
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
    
    /**
     * Запускает полный процесс переиндексации и кластеризации хранилища.
     * @param force Принудительно запустить переиндексацию, даже если кэш уже загружен.
     */
    public async runFullReindexAndClustering(force: boolean = false) {
        // Step 1: Re-index the entire vault to get fresh lexical vectors.
        await this.indexer.reindexVault(force);
        const files = await this.indexer.getAllIndexedFiles();
        if (files.length === 0) {
            new Notice('В хранилище нет файлов для кластеризации.');
            return;
        }

        // Step 2: Build clusters based on the indexed files.
        const clusterNotice = new Notice('Кластеризация Тематических Столов...', 0);
        const clusterResult = this.clusteringService.buildClusters(files, this.settings.numberOfClusters);
        
        if (clusterResult.clusterCentroids.length === 0) {
            clusterNotice.hide();
            new Notice('Кластеризация не была выполнена (недостаточно данных).');
            return;
        }

        // Step 3: Get top terms for each cluster and then ask AI to name them.
        clusterNotice.setMessage('Именование кластеров (AI)...');
        const tfidfEngine = this.indexer.getTFIDFEngine();
        
        const clustersWithTerms = clusterResult.clusterCentroids.map((centroid, index) => ({
            id: index,
            terms: this.clusteringService.getTopTermsForCentroid(centroid, tfidfEngine, 7),
        })).filter(c => c.terms.length > 0);
        
        const namesFromAI = await this.clusteringService.generateClusterNames(clustersWithTerms);

        // Step 4: Merge AI names with locally generated top terms and save to settings.
        const finalClusterNames = clustersWithTerms.map(c => {
            const aiName = namesFromAI.find(n => n.id === c.id)?.name || `Тематический Стол ${c.id + 1}`;
            return { id: c.id, name: aiName, topTerms: c.terms };
        });
        
        this.plugin.settings.clusterNames = finalClusterNames;
        await this.plugin.saveSettings();

        // Step 5: Apply the cluster IDs back to the index.
        await this.indexer.applyClusteringResult(clusterResult.filePathToClusterId);

        clusterNotice.hide();
        new Notice(`Переиндексация и кластеризация завершены. Найдено ${finalClusterNames.length} тематических столов.`);
    }

    public async runScoutingAnalysisInVault() {
        const files = this.app.vault.getMarkdownFiles();
        if (files.length === 0) { new Notice('В хранилище нет файлов для анализа.'); return; }
        
        this.settings.useTaxonomyInAnalysis = false;
        await this.plugin.saveSettings();
        
        await this.engine.analyzeFiles(files);
        
        this.settings.genesisStage = 'scouted';
        this.settings.useTaxonomyInAnalysis = true; 
        await this.plugin.saveSettings();
    }
    
    public async runFinalClassificationInVault() {
        const files = this.app.vault.getMarkdownFiles();
        if (files.length === 0) { new Notice('В хранилище нет файлов для классификации.'); return; }
        
        this.settings.useTaxonomyInAnalysis = true; 
        await this.plugin.saveSettings();
        
        await this.engine.analyzeFiles(files);
        
        this.settings.genesisStage = 'classified';
        await this.plugin.saveSettings();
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
        if (!confirm(`Вы уверены, что хотите удалить все метаданные Vault Cortex AI из файлов в папке "${targetFolder.path}"?`)) { return; }
        
        const files = this.getFilesFromFolder(targetFolder); 
        let cleanedCount = 0; 
        const fieldsToRemove = ['suggested_path', 'content_type', 'status', 'quality_score', 'sense_id', 'summary', 'processed_date', 'ai_model', 'project', 'sense_id_plain', 'cluster_id'];
        
        for (const file of files) { 
            let changed = false; 
            await this.app.fileManager.processFrontMatter(file, (fm) => { 
                for (const field of fieldsToRemove) { 
                    if (fm[field]) { 
                        delete fm[field]; 
                        changed = true; 
                    } 
                } 
            }); 
            if (changed) cleanedCount++; 
        }
        await this.runFullReindexAndClustering(true);
        new Notice(`Очищено ${cleanedCount} файлов.`);
    }

    public async runSemanticRecalculation() {
        if (!confirm(`Вы уверены, что хотите пересчитать семантические отпечатки (sense_id) для ВСЕХ файлов в хранилище? Это может занять много времени и потратить токены API. Старые sense_id будут удалены.`)) {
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
        if (!confirm(`Вы уверены, что хотите удалить старое поле 'embedding' из ВСЕХ файлов в хранилище?`)) { return; }
        const files = this.app.vault.getMarkdownFiles(); let cleanedCount = 0;
        const notice = new Notice(`Проверяю ${files.length} файлов...`, 0);
        for (const file of files) {
            try {
                let changed = false;
                await this.app.fileManager.processFrontMatter(file, (fm) => { if (fm.embedding) { delete fm.embedding; changed = true; } });
                if (changed) cleanedCount++;
            } catch (e) { console.warn(`[Vault Cortex AI] Пропущен файл с некорректным YAML: ${file.path}.`); }
        }
        await this.runFullReindexAndClustering(true);
        notice.hide();
        new Notice(`Очищено ${cleanedCount} файлов от старого поля 'embedding'.`);
    }

    public async replaceTaxonomyTerm(field: PatchableField, oldTerm: string, newTerm: string) {
        await this.patcher.replaceTerm(field, oldTerm, newTerm);
        await this.runFullReindexAndClustering(true);
    }
}
