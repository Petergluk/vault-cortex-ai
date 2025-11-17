// vault-cortex-ai/src/main.ts
// v9.1.0 @ 2025-11-21 16:00:00
/**
 * @file main.ts
 * @description Основной файл плагина, инициализирующий все модули, команды и интеграции с Obsidian.
 * @module main
 * 
 * @changelog
 * - 9.1.0 (2025-11-21): [FIX/STABILITY] Ensured settings are fully loaded before initializing dependent services to prevent race conditions (e.g., with KeyManager). Renamed command to "Таксономификация".
 * - 9.0.1 (2025-11-19): [FIX/CRITICAL] Restored the `SimilarFilesModal` class that was mistakenly removed, fixing a critical runtime error.
 * - 9.0.0 (2025-11-19): [FEATURE/RELIABILITY] Implemented multi-key management system. Initialized KeyManager and added migration logic for old single API key.
 */

import { App, Plugin, TFile, Notice, MarkdownPostProcessorContext, TFolder, WorkspaceLeaf, Modal, Menu, debounce } from 'obsidian';
import { VaultIndexer, IndexedFile } from './indexer';
import { VisualNoteBrowser, VIEW_TYPE_VISUAL_BROWSER } from './browser/view';
import { AIEnrichmentEngine } from './engine';
import { DuplicateSynthesizer } from './synthesizer'; 
import { ExactDeduplicator } from './deduplicator';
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
    deduplicator: ExactDeduplicator;
    dataManager: DataManager;
    metaAnalysisService: MetaAnalysisService;
    patcher: FilePatcher; 
    clusteringService: ClusteringService;
    keyManager: KeyManager;
    
    public services: ServiceFacade;
    public events: VaultCortexEventEmitter;
    
    private debouncedIndexUpdate: ((file: TFile) => void) | null = null;

	async onload() {
		console.log('Vault Cortex AI: Загрузка плагина...');
		await this.loadSettings();
        
        this.initializeServices();

		this.registerView(VIEW_TYPE_VISUAL_BROWSER, (leaf) => new VisualNoteBrowser(leaf, this.settings, this.indexer, this.enrichmentEngine, this.events));
		this.registerView(VIEW_TYPE_PROCESSING_DASHBOARD, (leaf) => new ProcessingDashboardView(leaf));
        this.registerView(VIEW_TYPE_AI_SIDEBAR, (leaf) => new AISidebarView(leaf, this.enrichmentEngine, this.indexer, this.events));
		
        this.addRibbonIcon('brain-circuit', 'Vault Cortex AI', (evt: MouseEvent) => {
            const menu = new Menu();
            menu.addItem((item) => item.setTitle('Открыть AI Cortex Sidebar').setIcon('brain-circuit').onClick(() => this.openAISidebar()));
            menu.addItem((item) => item.setTitle('Открыть Visual Note Browser').setIcon('layout-grid').onClick(() => this.openVisualBrowser(null, true)));
            menu.addItem((item) => item.setTitle('Таксономический анализ папки').setIcon('sparkles').onClick(() => this.services.runAnalysisInFolder()));
            menu.addItem((item) => item.setTitle('Первичная Таксономификация хранилища').setIcon('vault').onClick(() => this.services.runScoutingAnalysisInVault()));
            menu.addItem((item) => item.setTitle('Предложить перемещение').setIcon('folder-move').onClick(() => this.services.runFileCategorization()));
            menu.showAtMouseEvent(evt);
        });

		this.registerCommands();
        this.registerMarkdownPostProcessor(this.createButtonPostProcessor());
		this.registerIntegrationEvents();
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
        this.deduplicator = new ExactDeduplicator(this.app);
        this.clusteringService = new ClusteringService(this.settings, this.enrichmentEngine);
        this.metaAnalysisService = new MetaAnalysisService(this.app, this.settings, this.indexer, this.dataManager, this.enrichmentEngine, this.openDashboard.bind(this));
        
        this.services = new ServiceFacade(this, this.getFilesFromFolder.bind(this));
    }
    
    // --- Public Event Names ---
    public static EVENT_INDEX_UPDATED = 'vault-cortex-ai:index-updated';

    private registerSidebarUpdateHandler(): void {
        this.registerEvent(this.app.workspace.on('file-open', (file) => { this.updateAISidebar(file); }));
        
        this.debouncedIndexUpdate = debounce(async (file: TFile) => { 
            const abstractFile = this.app.vault.getAbstractFileByPath(file.path);
            if (abstractFile instanceof TFile) {
                await this.indexer.updateSingleFileIndex(file); 
            }
        }, 2000, true);
        
        this.registerEvent(this.app.metadataCache.on('changed', (file) => {
            if (file === this.app.workspace.getActiveFile()) { this.updateAISidebar(file); }
            if (this.debouncedIndexUpdate) {
                this.debouncedIndexUpdate(file);
            }
        }));
        this.updateAISidebar(this.app.workspace.getActiveFile());
        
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
        this.app.workspace.detachLeavesOfType(VIEW_TYPE_PROCESSING_DASHBOARD);
        const leaf = this.app.workspace.getLeaf('tab');
        await leaf.setViewState({ type: VIEW_TYPE_PROCESSING_DASHBOARD, active: true });
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_PROCESSING_DASHBOARD)[0]?.view;
        if (view instanceof ProcessingDashboardView) { this.app.workspace.revealLeaf(leaf); return view; }
        return null;
    }
    
    private getFilesFromFolder(folder: TFolder): TFile[] {
        const allFiles = this.app.vault.getMarkdownFiles();
        if (this.settings.analyzeSubfolders) { return allFiles.filter(file => file.path.startsWith(folder.path + (folder.isRoot() ? '' : '/'))); } 
        else { return allFiles.filter(file => file.parent?.path === folder.path); }
    }
    
    private registerIntegrationEvents(): void {
        this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				if (file instanceof TFile && file.extension === 'md') {
					menu.addItem((item) => { item.setTitle('AI: Анализ метаданных').setIcon('sparkles').onClick(async () => { await this.services.engine.analyzeFiles([file]); }); });
                    menu.addItem((item) => { item.setTitle('AI: Найти похожие (Семантически)').setIcon('search').onClick(() => this.findSimilarToCurrentFile()); });
                    menu.addItem((item) => { item.setTitle('AI: Найти похожие (По терминам, Локально)').setIcon('search-code').onClick(() => this.findLexicallySimilarToCurrentFile()); });
                    menu.addItem((item) => { item.setTitle('AI: Синтезировать в мастер-текст').setIcon('combine')
                            .onClick(async () => { 
                                const activeFile = this.app.workspace.getActiveFile();
                                if (activeFile) { await this.services.synthesizer.synthesizeSelectedNotes([activeFile]); } 
                                else { new Notice('Нет активного файла для синтеза.'); }
                            });
                    });
				}
                if (file instanceof TFolder) {
                    menu.addItem((item) => { item.setTitle('Открыть в Visual Note Browser').setIcon('layout-grid').onClick(() => this.openVisualBrowser(file.path, true)); });
                    menu.addSeparator();
                    menu.addItem((item) => { item.setTitle('AI: Таксономический анализ').setIcon('sparkles').onClick(() => this.services.runAnalysisInFolder(file)); });
                }
			})
		);
        this.registerDomEvent(document, 'click', (evt: MouseEvent) => {
            if (evt.ctrlKey || evt.metaKey) {
                const target = evt.target as HTMLElement;
                const navFolder = target.closest('.nav-folder-title');
                if (navFolder) {
                    const folderPath = navFolder.getAttribute('data-path');
                    if (folderPath) { evt.preventDefault(); this.openVisualBrowser(folderPath, true); }
                }
            }
        });
        this.registerObsidianProtocolHandler("vault-cortex-ai", async (params) => {
            if (params.action === 'similar' && params.sense_id) {
                const activeFile = this.app.workspace.getActiveFile();
                const sourceFileName = activeFile ? activeFile.basename : params.sense_id;
                await this.showSimilarFilesInBrowser(sourceFileName, params.sense_id);
            } else { new Notice(`Неизвестное действие для Vault Cortex AI: ${params.action}`); }
        });
    }

    private createButtonPostProcessor(): (el: HTMLElement, ctx: MarkdownPostProcessorContext) => void {
        return (el, ctx) => {
            try { 
                if (!this.synthesizer.isReportFile(ctx.sourcePath)) { return; }
                const placeholders = el.findAll('code');
                placeholders.forEach(placeholder => {
                    const text = placeholder.innerText.trim();
                    const match = text.match(/^button-(synthesize|keep|delete-duplicates)-(.+)$/);
                    if (match) {
                        const [_, action, groupId] = match;
                        let button: HTMLButtonElement;
                        switch (action) {
                            case 'synthesize': button = this.createButton('🔀 Синтезировать', 'mod-cta mod-disabled', () => new Notice('Функция синтеза пока не реализована.')); break;
                            case 'keep': button = this.createButton('✅ Оставить все', '', () => this.services.synthesizer.keepGroupById(groupId)); break;
                            default: return;
                        }
                        placeholder.replaceWith(button);
                    }
                });
            } catch (error) {
                 console.error(`Post-processor error in ${ctx.sourcePath}:`, error);
            }
        };
    }

    private createButton(text: string, className: string, onClick: () => void): HTMLButtonElement {
        const button = document.createElement('button'); button.textContent = text;
        if (className) button.className = className; button.style.marginRight = '10px';
        button.addEventListener('click', onClick); return button;
    }
	
	registerCommands() {
		this.addCommand({ id: 'open-visual-browser', name: 'Открыть Visual Note Browser', callback: () => this.openVisualBrowser(null, true) });
        this.addCommand({ id: 'open-ai-sidebar', name: 'Открыть AI Cortex Sidebar', callback: () => this.openAISidebar() });
		this.addCommand({ id: 'run-taxonomic-analysis-in-folder', name: 'AI: Таксономический анализ папки', callback: () => this.services.runAnalysisInFolder() });
        this.addCommand({ id: 'run-taxonomic-analysis-in-vault', name: 'AI: Первичная Таксономификация хранилища', callback: () => this.services.runScoutingAnalysisInVault() });
        this.addCommand({ id: 'categorize-folder', name: 'AI: Предложить перемещение для файлов в папке', callback: () => this.services.runFileCategorization() });
        this.addCommand({ 
            id: 'find-exact-duplicates', 
            name: 'AI: Найти и удалить точные дубликаты в папке', 
            callback: async () => {
                const confirmed = await UXDialogs.confirm(
                    this.app,
                    'Поиск точных дубликатов',
                    'Вы уверены, что хотите запустить сканирование текущей папки и подпапок на предмет точных (100%) дубликатов? Вам будет предложено выбрать, какой файл сохранить.',
                    false
                );
                if (confirmed) {
                    await this.services.deduplicator.findAndRemoveDuplicates(this.app.workspace.getActiveFile()?.parent?.path || '/');
                }
            } 
        });
        this.addCommand({ 
            id: 'clean-metadata', 
            name: 'AI: Удалить метаданные Vault Cortex AI в папке', 
            callback: () => this.services.cleanPluginMetadata()
        });
        this.addCommand({ id: 'find-semantic-similar-to-current', name: 'AI: Найти похожие на текущий файл (Семантически)', callback: () => this.findSimilarToCurrentFile() });
        this.addCommand({ id: 'find-lexically-similar-notes', name: 'AI: Найти похожие на текущий файл (По терминам, Локально)', callback: () => this.findLexicallySimilarToCurrentFile() });
		this.addCommand({ id: 'reindex-vault', name: 'Принудительная переиндексация и кластеризация', callback: async () => { await this.services.runFullReindexAndClustering(true); } });
		this.addCommand({ id: 'find-similar-notes', name: 'AI: Найти похожие заметки и создать отчет (Семантически)', callback: () => this.services.synthesizer.findAndReportDuplicates(0.85) });
        this.addCommand({ 
            id: 'clean-old-embeddings', 
            name: "AI: Очистить хранилище от старых 'embedding'", 
            callback: () => this.services.cleanOldEmbeddings()
        });
        this.addCommand({ id: 'synthesize-notes', name: "AI: Синтезировать выбранные заметки", callback: () => { new Notice('Пожалуйста, используйте Visual Note Browser для выбора заметок и запуска синтеза.'); } });
        this.addCommand({ 
            id: 'recalculate-all-embeddings', 
            name: 'AI: Пересчитать все sense_id (семантически)', 
            callback: () => this.services.runSemanticRecalculation()
        });
        this.addCommand({
            id: 'reset-all-settings',
            name: 'RESET: Полный сброс всех настроек плагина',
            callback: async () => {
                const confirmed = await UXDialogs.confirm(
                    this.app,
                    'Полный Сброс Настроек',
                    'Вы уверены, что хотите полностью сбросить ВСЕ настройки Vault Cortex AI? Это действие необратимо.',
                    true
                );
                if (confirmed) {
                    this.settings = DEFAULT_SETTINGS;
                    await this.saveSettings();
                    new Notice('Все настройки плагина сброшены к стандартным.');
                }
            }
        });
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
            if (similarFiles.length === 0) { new Notice('Похожие файлы не найдены.'); return; }
            await this.openVisualBrowser(null, true);
            const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_VISUAL_BROWSER)[0]?.view;
            if (view instanceof VisualNoteBrowser) { await view.displaySimilarFiles(sourceFileName, similarFiles); }
        } catch (error) {
            notice.hide();
            new Notice(`Ошибка поиска похожих файлов: ${(error as Error).message}`);
            console.error(error);
        }
    }

    async findSimilarToCurrentFile() {
        const activeFile = this.app.workspace.getActiveFile(); if (!activeFile) { new Notice('Нет активного файла.'); return; }
        const cache = this.app.metadataCache.getFileCache(activeFile);
        const rawSenseId = cache?.frontmatter?.sense_id;
        if (!rawSenseId) { new Notice('У этого файла нет смыслового отпечатка (sense_id). Сначала проанализируйте его.'); return; }
        const plainSenseId = this.services.indexer.extractPlainSenseId(rawSenseId);
        if (!plainSenseId) { new Notice('Не удалось извлечь sense_id из метаданных.'); return; }
        const notice = new Notice('Идет поиск похожих файлов (семантически)...', 0);
        try { 
            const similarFiles = await this.services.indexer.findSimilarFiles(plainSenseId); 
            notice.hide();
            if (similarFiles.length === 0) { new Notice('Похожие файлы не найдены.'); } else { new SimilarFilesModal(this.app, activeFile.basename, similarFiles, 'семантически похожие').open(); }
        } catch (error) { 
            notice.hide(); 
            new Notice('Ошибка при поиске: ' + (error as Error).message); 
            console.error(error); 
        }
    }
    
    async findLexicallySimilarToCurrentFile() {
        const activeFile = this.app.workspace.getActiveFile();
        if (!activeFile) { new Notice('Нет активного файла.'); return; }
        const notice = new Notice('Идет поиск похожих файлов (по терминам, локально)...', 0);
        try { 
            const similarFiles = await this.services.indexer.findLexicallySimilarFiles(activeFile.path, 0.1, 15); 
            notice.hide();
            if (similarFiles.length === 0) { new Notice('Похожие файлы (по терминам) не найдены. Возможно, требуется полная переиндексация.'); }
            else { new SimilarFilesModal(this.app, activeFile.basename, similarFiles, 'похожие по терминам').open(); }
        } catch (error) { 
            notice.hide(); 
            new Notice('Ошибка при локальном поиске: ' + (error as Error).message); 
            console.error(error); 
        }
    }
	
	onunload() { 
        if (this.events) {
            this.events.removeAllListeners();
        }
        if (this.debouncedIndexUpdate && typeof (this.debouncedIndexUpdate as any).cancel === 'function') {
            (this.debouncedIndexUpdate as any).cancel();
        }
        console.log('Vault Cortex AI выгружен'); 
    }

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
            console.log("Vault Cortex AI: Migrated single API key to new multi-key system.");
            await this.saveData(settings);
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
}

export class SimilarFilesModal extends Modal {
    constructor(app: App, private sourceFileName: string, private similarFiles: Array<{file: IndexedFile, similarity: number}>, private searchType: 'похожие по терминам' | 'семантически похожие' = 'семантически похожие') { super(app); }
    onOpen() {
        const { contentEl } = this; 
        contentEl.createEl('h2', { text: `Файлы, ${this.searchType} на "${this.sourceFileName}"` });
        if (this.similarFiles.length === 0) { contentEl.createEl('p', { text: 'Похожие файлы не найдены.' }); return; }
        const list = contentEl.createEl('ul', { cls: 'similar-files-list' });
        this.similarFiles.forEach(item => {
            const listItem = list.createEl('li'); 
            const similarityPercentage = (item.similarity * 100).toFixed(1);
            listItem.createEl('a', { text: item.file.path, href: '#' }).onClickEvent(async (e) => { 
                e.preventDefault(); 
                const targetFile = this.app.vault.getAbstractFileByPath(item.file.path); 
                if (targetFile instanceof TFile) { this.close(); await this.app.workspace.getLeaf().openFile(targetFile); } 
            });
            listItem.createEl('span', { text: ` - ${similarityPercentage}% сходства` });
        });
    }
    onClose() { this.contentEl.empty(); }
}
