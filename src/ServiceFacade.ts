// vault-cortex-ai/src/ServiceFacade.ts
// v1.0.0 @ 2025-11-16 07:25:00
/**
 * @file ServiceFacade.ts
 * @description Центральный фасад для всех ключевых сервисов плагина. Предоставляет единый, чистый интерфейс для выполнения команд.
 * @module ServiceFacade
 * 
 * @changelog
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

/**
 * @class ServiceFacade
 * @description Содержит экземпляры всех ключевых сервисов и методы, которые используются командами Obsidian.
 */
export class ServiceFacade {
    private app: App;
    private settings: VaultCortexSettings;
    
    // Core Services
    public indexer: VaultIndexer;
    public engine: AIEnrichmentEngine;
    public synthesizer: DuplicateSynthesizer;
    public deduplicator: ExactDeduplicator;
    public metaAnalysisService: MetaAnalysisService;
    public patcher: FilePatcher;
    
    // Utility references
    private getFilesFromFolder: (folder: TFolder) => TFile[];

    constructor(plugin: VaultCortex, settings: VaultCortexSettings, getFilesFromFolder: (folder: TFolder) => TFile[]) {
        this.app = plugin.app;
        this.settings = settings;
        this.getFilesFromFolder = getFilesFromFolder;

        // The Engine must be created before the Indexer and Synthesizer
        this.engine = plugin.enrichmentEngine; // Already created in main.ts
        
        // Initialize Core Services (using plugin's existing instances)
        this.indexer = plugin.indexer;
        this.synthesizer = plugin.synthesizer;
        this.deduplicator = plugin.deduplicator;
        this.metaAnalysisService = plugin.metaAnalysisService;
        this.patcher = plugin.patcher;
    }
    
    // --- COMMAND AND UI-TRIGGERED METHODS ---
    
    /**
     * Запускает Genesis Phase I (AI-Разведка) для всего хранилища.
     */
    public async runScoutingAnalysisInVault() {
        const files = this.app.vault.getMarkdownFiles();
        if (files.length === 0) { new Notice('В хранилище нет файлов для анализа.'); return; }
        
        // Отключаем словари для "Разведки"
        this.settings.useTaxonomyInAnalysis = false;
        await this.app.saveData(this.settings);
        
        await this.engine.analyzeFiles(files);
        
        // Переключаем на следующий этап и восстанавливаем настройку
        this.settings.genesisStage = 'scouted';
        this.settings.useTaxonomyInAnalysis = true; 
        await this.app.saveData(this.settings);
    }
    
    /**
     * Запускает Genesis Phase III (Финальная Классификация) для всего хранилища.
     */
    public async runFinalClassificationInVault() {
        const files = this.app.vault.getMarkdownFiles();
        if (files.length === 0) { new Notice('В хранилище нет файлов для классификации.'); return; }
        
        // Включаем словари для "Финальной Классификации"
        this.settings.useTaxonomyInAnalysis = true; 
        await this.app.saveData(this.settings);
        
        await this.engine.analyzeFiles(files);
        
        // Переключаем на финальный этап
        this.settings.genesisStage = 'classified';
        await this.app.saveData(this.settings);
    }

    /**
     * Запускает анализ для всех файлов в активной папке.
     * @param folder Опциональный TFolder. Если не предоставлен, используется активная папка.
     */
    public async runAnalysisInFolder(folder?: TFolder) {
        const targetFolder = folder ?? this.app.workspace.getActiveFile()?.parent ?? this.app.vault.getRoot();
        const files = this.getFilesFromFolder(targetFolder);
        if (files.length === 0) { 
            new Notice(`В папке "${targetFolder.name}" нет файлов для анализа.`); 
            return; 
        }
        await this.engine.analyzeFiles(files);
    }
    
    /**
     * Запускает процесс унификации (MetaAnalysis Phase II) для всех трех словарей.
     */
    public async runTaxonomyUnification() {
        await this.metaAnalysisService.unifyAllTaxonomies();
    }
    
    /**
     * Запускает AI-категоризацию (предложение по перемещению) для файлов в активной папке.
     * @param folder Опциональный TFolder.
     */
    public async runFileCategorization(folder?: TFolder) {
        const targetFolder = folder ?? this.app.workspace.getActiveFile()?.parent ?? this.app.vault.getRoot();
        const files = this.getFilesFromFolder(targetFolder);
        if (files.length === 0) { new Notice('В этой папке нет файлов для категоризации.'); return; }
        await this.engine.categorizeFiles(files);
    }
    
    /**
     * Удаляет все метаданные VCAI из файлов в активной папке.
     */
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
        await this.indexer.reindexVault(true); // Forced reindex after mass removal
        new Notice(`Очищено ${cleanedCount} файлов.`);
    }

    /**
     * Пересчитывает все sense_id в хранилище (удаляет старые и запускает анализ).
     */
    public async runSemanticRecalculation() {
        if (!confirm(`Вы уверены, что хотите пересчитать семантические отпечатки (sense_id) для ВСЕХ файлов в хранилище? Это может занять много времени и потратить токены API. Старые sense_id будут удалены.`)) {
            new Notice('Операция отменена.');
            return;
        }
        
        const files = this.app.vault.getMarkdownFiles();
        
        // 1. Очистка старых данных
        for (const file of files) {
             await this.app.fileManager.processFrontMatter(file, (fm) => {
                 delete fm.sense_id;
                 delete fm.processed_date;
                 delete fm.ai_model;
             });
        }
        
        // 2. Запуск полного анализа
        await this.engine.analyzeFiles(files);
    }
    
    /**
     * Очищает старое поле 'embedding' из фронтматтера.
     */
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
        await this.indexer.reindexVault();
        notice.hide();
        new Notice(`Очищено ${cleanedCount} файлов от старого поля 'embedding'.`);
    }

    /**
     * Общий метод для замены термина в таксономии.
     */
    public async replaceTaxonomyTerm(field: PatchableField, oldTerm: string, newTerm: string) {
        await this.patcher.replaceTerm(field, oldTerm, newTerm);
        await this.indexer.reindexVault();
    }
}
