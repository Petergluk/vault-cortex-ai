// vault-cortex-ai/src/main.ts
// v9.3.0 @ 2025-11-22 11:00:00
/**
 * @file main.ts
 * @description Основной файл плагина, инициализирующий все модули, команды и интеграции с Obsidian.
 * @module main
 * 
 * @changelog
 * - 9.3.0 (2025-11-22): [REFACTOR/UX] Renamed commands for clarity and consistency as part of the "Command Center" overhaul.
 * - 9.2.0 (2025-11-22): [REFACTOR] Removed the obsolete ExactDeduplicator service and its related commands.
 * - 9.1.0 (2025-11-21): [FIX/STABILITY] Ensured settings are fully loaded before initializing dependent services to prevent race conditions.
 */

import { App, Plugin, TFile, Notice, MarkdownPostProcessorContext, TFolder, WorkspaceLeaf, Modal, Menu, debounce } from 'obsidian';
import { Logger } from './utils/logger';
import { registerPluginCommands } from './commands';
import { registerIntegrationEvents } from './integrations';
import { SimilarFilesModal } from './ui/SimilarFilesModal';
import { VaultIndexer, IndexedFile } from './indexer';
import { VisualNoteBrowser, VIEW_TYPE_VISUAL_BROWSER } from './browser/view';
import { AIEnrichmentEngine } from './engine';
import { DuplicateSynthesizer } from './synthesizer';
import { VaultCortexSettings, DEFAULT_SETTINGS, ApiKeyEntry } from './settings';
import { DictionaryItem, DEFAULT_PROMPTS } from './defaults';
import { VaultCortexSettingTab } from './settings-ui';
import { DataManager } from './DataManager';
import { ProcessingDashboardView, VIEW_TYPE_PROCESSING_DASHBOARD } from './dashboard';
import { AISidebarView, VIEW_TYPE_AI_SIDEBAR } from './AI_SidebarView';
import { MetaAnalysisService } from './MetaAnalysisService';
import { ServiceFacade } from './ServiceFacade';
import { FilePatcher } from './FilePatcher';
import { ClusteringService } from './ClusteringService';
import { UXDialogs } from './utils/UXDialogs';
import { VaultCortexEventEmitter } from './utils/EventEmitter';
import { KeyManager } from './KeyManager';

export default class VaultCortex extends Plugin {
    settings: VaultCortexSettings;

    indexer: VaultIndexer;
    enrichmentEngine: AIEnrichmentEngine;
    synthesizer: DuplicateSynthesizer;
    dataManager: DataManager;
    metaAnalysisService: MetaAnalysisService;
    patcher: FilePatcher;
    clusteringService: ClusteringService;
    keyManager: KeyManager;

    public services: ServiceFacade;
    public events: VaultCortexEventEmitter;

    private debouncedIndexUpdate: ((file: TFile) => void) | null = null;

    async onload() {
        // Initialize logger first with naive debug enabled flag, updated later when settings load
        Logger.initialize(this.app, false);
        Logger.info('Vault Cortex AI: Загрузка плагина...');
        await this.loadSettings();

        this.initializeServices();

        this.registerView(VIEW_TYPE_VISUAL_BROWSER, (leaf) => new VisualNoteBrowser(leaf, this.settings, this.indexer, this.enrichmentEngine, this.events));
        this.registerView(VIEW_TYPE_PROCESSING_DASHBOARD, (leaf) => new ProcessingDashboardView(leaf, this));
        this.registerView(VIEW_TYPE_AI_SIDEBAR, (leaf) => new AISidebarView(leaf, this.enrichmentEngine, this.indexer, this.events));

        this.app.workspace.onLayoutReady(async () => {
            Logger.updateSettings(this.settings.debugModeEnabled);
            await Logger.cleanupOldLogs(this.settings.debugLogRetentionDays ?? 1);
        });

        this.addRibbonIcon('brain-circuit', 'Vault Cortex AI', (evt: MouseEvent) => {
            const menu = new Menu();
            menu.addItem((item) => item.setTitle('Открыть AI Cortex Sidebar').setIcon('brain-circuit').onClick(() => this.openAISidebar()));
            menu.addItem((item) => item.setTitle('Открыть Visual Note Browser').setIcon('layout-grid').onClick(() => this.openVisualBrowser(null, true)));
            menu.addItem((item) => item.setTitle('✨ Навести Порядок (Magic Organize)').setIcon('wand-2').onClick(() => this.services.runMagicOrganize()));
            menu.addSeparator();
            menu.addItem((item) => item.setTitle('AI-Анализ: Таксономификация папки').setIcon('sparkles').onClick(() => this.services.runAnalysisInFolder()));
            menu.showAtMouseEvent(evt);
        });

        registerPluginCommands(this);
        registerIntegrationEvents(this);
        this.addSettingTab(new VaultCortexSettingTab(this.app, this));

        this.app.workspace.onLayoutReady(async () => {
            if (!this.indexer) this.initializeServices(); // Safety net
            await this.indexer.loadIndex();
            this.registerSidebarUpdateHandler();
        });
    }

    private initializeServices(): void {
        this.events = new VaultCortexEventEmitter();
        this.keyManager = new KeyManager(this.settings, this.saveSettings.bind(this));
        this.dataManager = new DataManager(this.app, this.settings);
        this.patcher = new FilePatcher(this.app);
        this.indexer = new VaultIndexer(this.app, this.settings, this.events);
        this.enrichmentEngine = new AIEnrichmentEngine(this.app, this.settings, this.dataManager, this.indexer, this.keyManager, this.openDashboard.bind(this));
        this.synthesizer = new DuplicateSynthesizer(this.app, this.settings, this.indexer, this.enrichmentEngine, this.openDashboard.bind(this));
        this.clusteringService = new ClusteringService(this.settings, this.enrichmentEngine);
        this.metaAnalysisService = new MetaAnalysisService(this.app, this.settings, this.indexer, this.dataManager, this.enrichmentEngine, this.openDashboard.bind(this), this.saveSettings.bind(this));

        this.services = new ServiceFacade(this, this.getFilesFromFolder.bind(this));
    }

    async onunload() {
        if (this.events) { this.events.removeAllListeners(); }
        if (this.debouncedIndexUpdate && typeof (this.debouncedIndexUpdate as any).cancel === 'function') {
            (this.debouncedIndexUpdate as any).cancel();
        }
        Logger.info('Vault Cortex AI выгружен');
    }


    // --- Public Event Names ---
    public static EVENT_INDEX_UPDATED = 'vault-cortex-ai:index-updated';

    private registerSidebarUpdateHandler(): void {
        this.registerEvent(this.app.workspace.on('file-open', (file) => { this.updateAISidebar(file); }));

        this.debouncedIndexUpdate = debounce(async (file: TFile) => {
            const abstractFile = this.app.vault.getAbstractFileByPath(file.path);
            if (abstractFile instanceof TFile) {
                await this.indexer.updateSingleFileIndex(file);

                // Auto-Pilot Logic
                if (this.settings.autoOrganize) {
                    try {
                        await this.enrichmentEngine.analyzeFiles([file]);
                    } catch (e) {
                        // Silent fail for background processing
                        Logger.info(`Vault Cortex: Auto-pilot silent skip for ${file.path}`);
                    }
                }
            }
        }, 5000, false);

        this.registerEvent(this.app.metadataCache.on('changed', (file) => {
            if (file === this.app.workspace.getActiveFile()) { this.updateAISidebar(file); }
            if (this.debouncedIndexUpdate) {
                this.debouncedIndexUpdate(file);
            }
        }));
        this.updateAISidebar(this.app.workspace.getActiveFile());

        const pendingDeletedPaths = new Set<string>();
        const flushDeletedPaths = debounce(async () => {
            if (pendingDeletedPaths.size === 0) return;
            const batch = Array.from(pendingDeletedPaths);
            pendingDeletedPaths.clear();
            await this.indexer.removeFilesFromIndex(batch);
        }, 400, false);

        this.registerEvent(this.app.vault.on('delete', (file) => {
            if (file instanceof TFile && file.extension === 'md') {
                pendingDeletedPaths.add(file.path);
                flushDeletedPaths();
            }
        }));

        this.registerEvent(this.app.vault.on('rename', async (file, oldPath) => {
            if (file instanceof TFile && file.extension === 'md') {
                pendingDeletedPaths.delete(file.path);
                await this.indexer.renameFilesInIndex([{ oldPath, newPath: file.path }]);
            }
        }));

        this.registerEvent(this.events.on(VaultCortex.EVENT_INDEX_UPDATED, () => {
            this.updateAISidebar(this.app.workspace.getActiveFile());
        }));
    }

    private updateAISidebar(file: TFile | null) {
        this.app.workspace.getLeavesOfType(VIEW_TYPE_AI_SIDEBAR).forEach(leaf => {
            if (leaf.view instanceof AISidebarView) { (leaf.view as AISidebarView).setActiveFile(file); }
        });
    }

    async openDashboard(): Promise<ProcessingDashboardView | null> {
        let leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_PROCESSING_DASHBOARD);
        let leaf = leaves.length > 0 ? leaves[0] : null;

        if (!leaf) {
            leaf = this.app.workspace.getLeaf('tab');
            await leaf.setViewState({ type: VIEW_TYPE_PROCESSING_DASHBOARD, active: true });
            // Give Obsidian a moment to actually mount and call onOpen() for the DOM elements
            await new Promise(resolve => setTimeout(resolve, 300));
        }

        const view = leaf.view;
        if (view instanceof ProcessingDashboardView) {
            this.app.workspace.revealLeaf(leaf);
            return view;
        }
        return null;
    }

    private getFilesFromFolder(folder: TFolder): TFile[] {
        const allFiles = this.app.vault.getMarkdownFiles();
        if (this.settings.analyzeSubfolders) { return allFiles.filter(file => file.path.startsWith(folder.path + (folder.isRoot() ? '' : '/'))); }
        else { return allFiles.filter(file => file.parent?.path === folder.path); }
    }



    async openAISidebar() {
        const { workspace } = this.app;
        let leaf: WorkspaceLeaf | null = null;
        const leaves = workspace.getLeavesOfType(VIEW_TYPE_AI_SIDEBAR);
        if (leaves.length > 0) { leaf = leaves[0]; }
        else { leaf = workspace.getRightLeaf(false); if (leaf) { await leaf.setViewState({ type: VIEW_TYPE_AI_SIDEBAR, active: true }); } }
        if (leaf) { workspace.revealLeaf(leaf); this.updateAISidebar(this.app.workspace.getActiveFile()); }
    }

    async openVisualBrowser(folderPath: string | null, activate: boolean) {
        this.app.workspace.detachLeavesOfType(VIEW_TYPE_VISUAL_BROWSER);
        const leaf = this.app.workspace.getLeaf('tab');
        await leaf.setViewState({ type: VIEW_TYPE_VISUAL_BROWSER, active: activate });
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_VISUAL_BROWSER)[0]?.view;
        if (view instanceof VisualNoteBrowser) { await view.setFolder(folderPath); }
        if (activate) { this.app.workspace.revealLeaf(leaf); }
    }

    async showSimilarFilesInBrowser(sourceFileName: string, senseId: string) {
        const notice = new Notice(`Ищу файлы, похожие на ${sourceFileName}...`, 0);
        try {
            const similarFiles = await this.services.indexer.findSimilarFiles(senseId);
            notice.hide();
            if (similarFiles.length === 0) {
                if (!this.services.indexer.hasEmbedding(senseId)) {
                    const stats = await this.services.indexer.getEmbeddingStats();
                    new Notice(`В локальном индексе нет вектора для этого sense_id (векторов в базе: ${stats.withVector} из ${stats.totalFiles}). Запустите «Шаг 1.5» в настройках Magic Organize.`, 8000);
                } else {
                    new Notice('Похожие файлы не найдены.');
                }
                return;
            }
            await this.openVisualBrowser(null, true);
            const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_VISUAL_BROWSER)[0]?.view;
            if (view instanceof VisualNoteBrowser) { await view.displaySimilarFiles(sourceFileName, similarFiles); }
        } catch (error) {
            notice.hide();
            new Notice(`Ошибка поиска похожих файлов: ${(error as Error).message}`);
            Logger.error(error);
        }
    }

    async findSimilarToCurrentFile() {
        const activeFile = this.app.workspace.getActiveFile(); if (!activeFile) { new Notice('Нет активного файла.'); return; }
        const cache = this.app.metadataCache.getFileCache(activeFile);
        const rawSenseId = cache?.frontmatter?.sense_id || cache?.frontmatter?.Sense_ID;
        if (!rawSenseId) { new Notice('У этого файла нет смыслового отпечатка (sense_id). Сначала проанализируйте его.'); return; }
        const plainSenseId = this.services.indexer.extractPlainSenseId(rawSenseId);
        if (!plainSenseId) { new Notice('Не удалось извлечь sense_id из метаданных.'); return; }

        let cancelled = false;
        const frag = document.createDocumentFragment();
        const wrapper = frag.createEl('div', { cls: 'vcai-loading-notice' });
        wrapper.createEl('span', { cls: 'vcai-spinner' });
        wrapper.createEl('span', { text: 'Поиск похожих файлов (семантически)...' });
        const cancelBtn = wrapper.createEl('button', { text: 'Отменить', cls: 'vcai-cancel-btn' });
        cancelBtn.onclick = () => { cancelled = true; };
        const notice = new Notice(frag, 0);

        try {
            const similarFiles = await this.services.indexer.findSimilarFiles(plainSenseId);
            notice.hide();
            if (cancelled) { new Notice('Поиск отменён.'); return; }
            if (similarFiles.length === 0) {
                if (!this.services.indexer.hasEmbedding(plainSenseId)) {
                    const stats = await this.services.indexer.getEmbeddingStats();
                    new Notice(`В локальном индексе нет вектора для этого sense_id (векторов в базе: ${stats.withVector} из ${stats.totalFiles}). Запустите «Шаг 1.5» в настройках Magic Organize.`, 8000);
                } else {
                    new Notice('Похожие файлы не найдены.');
                }
            } else { new SimilarFilesModal(this.app, activeFile.basename, similarFiles, 'семантически похожие').open(); }
        } catch (error) {
            notice.hide();
            if (cancelled) { new Notice('Поиск отменён.'); return; }
            new Notice('Ошибка при поиске: ' + (error as Error).message);
            Logger.error(error);
        }
    }

    // (onunload is defined above)

    async loadSettings() {
        const savedData = await this.loadData();
        const settings = Object.assign({}, DEFAULT_SETTINGS, savedData);

        // --- MIGRATION LOGIC ---
        if (settings.geminiApiKey && (!settings.apiKeys || settings.apiKeys.length === 0)) {
            const newKeyEntry: ApiKeyEntry = {
                id: `key_${Date.now()}`,
                name: "Основной ключ (миграция)",
                key: settings.geminiApiKey,
                enabled: true,
                successCount: 0,
                failureCount: 0,
                lastUsed: 0
            };
            settings.apiKeys = [newKeyEntry];
            delete settings.geminiApiKey; // Remove old key
            Logger.info("Vault Cortex AI: Migrated single API key to new multi-key system.");
            await this.saveData(settings);
        }

        // Migration: fix invalid/removed saved embeddingModel values
        const invalidEmbeddingModels = ['text-embedding-004', 'gemini-embedding-exp-03-07'];
        if (invalidEmbeddingModels.includes(settings.embeddingModel)) {
            settings.embeddingModel = 'gemini-embedding-2';
            Logger.info('[VCAI] Migration: embeddingModel fixed to gemini-embedding-2');
        }

        if (savedData?.prompts) {
            const savedPrompts = new Map(savedData.prompts.map((p: any) => [p.id, p]));
            const mergedPrompts = DEFAULT_PROMPTS.map(defaultPrompt => {
                if (savedPrompts.has(defaultPrompt.id)) { return savedPrompts.get(defaultPrompt.id); }
                return defaultPrompt;
            });
            settings.prompts = mergedPrompts;
        } else {
            settings.prompts = DEFAULT_PROMPTS;
        }
        this.settings = settings;
    }

    async saveSettings() { await this.saveData(this.settings); }

  async withErrorHandler<T>(fn: () => Promise<T>, operationName: string): Promise<T | undefined> {
    try {
      return await fn();
    } catch (error) {
      const errorMessage = (error as Error).message || String(error);
      new Notice(`Ошибка ${operationName}: ${errorMessage}`);
      Logger.error(`Ошибка ${operationName}:`, error);
      return undefined;
    }
  }
}
