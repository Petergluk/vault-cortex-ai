// vault-cortex-ai/src/browser/view.ts
// v9.5.0 @ 2025-11-20 11:00:00
/**
 * @file view.ts
 * @description The main ItemView class for the Visual Note Browser. It coordinates the state manager and renderer.
 * @module browser/view
 * 
 * @changelog
 * - 9.5.0 (2025-11-20): [FEATURE/SYNC] Implemented automatic data reload on global index updates to ensure the browser is always in sync with the vault state.
 * - 9.4.6 (2025-11-19): [FIX/UX] Replaced synchronous `confirm()` with asynchronous `UXDialogs.confirm()` to prevent UI blocking on delete operations.
 * - 9.4.5 (2025-11-18): [FIX/CRITICAL] Updated EventEmitter import to VaultCortexEventEmitter to resolve bundler conflict.
 */

import { App, ItemView, TFile, WorkspaceLeaf, Notice, MarkdownRenderer, normalizePath } from 'obsidian';
import { VaultIndexer, IndexedFile } from '../indexer';
import { VaultCortexSettings } from '../settings';
import { AIEnrichmentEngine } from '../engine';
import { SimilarFilesModal } from '../main';
import { BrowserRenderer } from './renderer';
import { BrowserStateManager, ClusterGroup } from './state';
import { QualityScoreEditModal } from './modals';
import { VIEW_TYPE_VISUAL_BROWSER, BrowserState } from './types';
import VaultCortex from '../main';
import { VaultCortexEventEmitter } from '../utils/EventEmitter';
import { UXDialogs } from '../utils/UXDialogs';
import { DuplicateSynthesizer } from '../synthesizer';
import { sanitizeVaultFolderPath } from '../utils/pathUtils';

export { VIEW_TYPE_VISUAL_BROWSER };

/**
 * @class VisualNoteBrowser
 * @description The main view class for the Visual Note Browser, handling state management, data filtering, and user interactions.
 */
export class VisualNoteBrowser extends ItemView {
    private settings: VaultCortexSettings;
    private indexer: VaultIndexer;
    private engine: AIEnrichmentEngine;
    private synthesizer: DuplicateSynthesizer;
    private events: VaultCortexEventEmitter;
    
    private renderer!: BrowserRenderer;
    private stateManager: BrowserStateManager;

    private currentFolderPath: string | null = null;
    private specialViewModeTitle: string | null = null;
    private specialModeFiles: IndexedFile[] | undefined;

    private expandedContentCache: Map<string, string> = new Map();
    private readonly EXPANDED_CONTENT_CACHE_LIMIT = 20;

    constructor(leaf: WorkspaceLeaf, settings: VaultCortexSettings, indexer: VaultIndexer, engine: AIEnrichmentEngine, synthesizer: DuplicateSynthesizer, events: VaultCortexEventEmitter) {
        super(leaf);
        this.settings = settings;
        this.indexer = indexer;
        this.engine = engine;
        this.synthesizer = synthesizer;
        this.events = events;
        this.stateManager = new BrowserStateManager(settings);
        this.registerIndexUpdateListener();
    }
    
    private registerIndexUpdateListener() {
        this.events.on(VaultCortex.EVENT_INDEX_UPDATED, this.handleIndexUpdate);
    }
    
    private handleIndexUpdate = async () => {
        // Запускаем полную перезагрузку данных и рендер для актуальности
        await this.loadInitialData(false); 
        this.renderAll();
        this.app.workspace.trigger('layout-change');
    }

    getViewType(): string { return VIEW_TYPE_VISUAL_BROWSER; }
    getDisplayText(): string {
        if (this.stateManager.state.clusterFilterId !== 'all') {
            const clusterName = this.settings.clusterNames.find(c => c.id === this.stateManager.state.clusterFilterId)?.name;
            return `Кластер: ${clusterName || `Стол ${this.stateManager.state.clusterFilterId + 1}`}`;
        }
        return this.specialViewModeTitle || (this.currentFolderPath ? `Browser: ${this.currentFolderPath}` : 'Visual Note Browser');
    }
    getIcon(): string { return 'layout-grid'; }

    async onOpen() {
        const container = this.containerEl.children[1] as HTMLElement;
        container.addClass('vcai-visual-browser');
        this.renderer = new BrowserRenderer(container);
        this.addStyles();
        this.renderer.buildLayout();
        this.renderer.renderFilters(this.stateManager.state, { contentTypes: [], statuses: [], projects: [] }, this.handleStateChange.bind(this));
        await this.loadInitialData();
    }
    
    async onClose(): Promise<void> {
        this.events.off(VaultCortex.EVENT_INDEX_UPDATED, this.handleIndexUpdate);
    }

    async setFolder(folderPath: string | null) {
        this.currentFolderPath = folderPath;
        this.specialViewModeTitle = null;
        this.specialModeFiles = undefined;
        this.stateManager.currentPage = 1;
        this.stateManager.selectedFiles.clear();
        this.stateManager.lastClickedFile = null;
        this.stateManager.state.clusterFilterId = 'all';
        await this.leaf.setViewState({ type: VIEW_TYPE_VISUAL_BROWSER, state: this.getViewState(), active: true });
        this.renderAll();
        this.app.workspace.trigger('layout-change');
    }

    async displaySimilarFiles(sourceFileName: string, similarFiles: Array<{ file: IndexedFile, similarity: number }>) {
        this.currentFolderPath = null;
        this.specialViewModeTitle = `Специальный режим: Похожие на "${sourceFileName}"`;
        this.stateManager.handleStateChange('searchQuery', '');
        this.stateManager.handleStateChange('contentType', 'all');
        this.stateManager.handleStateChange('status', 'all');
        this.stateManager.handleStateChange('project', 'all');
        this.stateManager.state.clusterFilterId = 'all';
        
        this.specialModeFiles = similarFiles.map(item => item.file);

        this.stateManager.currentPage = 1;
        this.renderAll();
        this.app.workspace.trigger('layout-change');
    }

    getViewState() { return { currentFolderPath: this.currentFolderPath, state: this.stateManager.state }; }

    async setState(viewState: any) {
        if (viewState) {
            this.currentFolderPath = viewState.currentFolderPath;
            Object.assign(this.stateManager.state, viewState.state);
            this.specialViewModeTitle = null;
            this.specialModeFiles = undefined;
            await this.renderAll();
            this.app.workspace.trigger('layout-change');
        }
    }

    async loadInitialData(showNotice: boolean = true) {
        const loadingNotice = showNotice ? new Notice('Загрузка данных браузера...', 0) : null;
        try {
            const allFiles = await this.indexer.getAllIndexedFiles();
            this.stateManager.setAllFiles(allFiles);
            if (showNotice) {
                this.app.workspace.trigger('layout-change');
                this.renderAll();
                new Notice('Данные браузера загружены.');
            }
        } finally {
            loadingNotice?.hide();
        }
    }

    private handleStateChange(key: keyof BrowserState, value: any) {
        this.stateManager.handleStateChange(key, value);
        this.specialViewModeTitle = null;
        this.specialModeFiles = undefined;
        
        if (key === 'viewMode' && value !== 'clusters') {
            this.stateManager.state.clusterFilterId = 'all';
        }

        this.renderAll();
        this.app.workspace.trigger('layout-change');
    }
    
    private handleClusterClick(clusterId: number) {
        this.stateManager.handleStateChange('viewMode', 'grid');
        this.stateManager.handleStateChange('clusterFilterId', clusterId);
        this.stateManager.handleStateChange('searchQuery', '');
        this.stateManager.selectedFiles.clear();
        this.renderAll();
        this.app.workspace.trigger('layout-change');
    }
    
    private handleClearClusterFilter() {
        this.stateManager.handleStateChange('viewMode', 'clusters');
        this.stateManager.handleStateChange('clusterFilterId', 'all');
        this.stateManager.selectedFiles.clear();
        this.renderAll();
        this.app.workspace.trigger('layout-change');
    }

    private renderAll() {
        if (!this.renderer) return;

        const smartOptions = this.stateManager.applyFiltersAndSorting(this.currentFolderPath, this.specialModeFiles);
        
        const selectedCount = this.stateManager.selectedFiles.size;
        const displayedCount = this.stateManager.state.viewMode === 'clusters' 
            ? this.stateManager.clusteredGroups.length 
            : this.stateManager.filteredFiles.length;
        
        this.renderer.renderFilters(this.stateManager.state, smartOptions, this.handleStateChange.bind(this));
        
        this.renderer.renderBulkActions(
            this.stateManager.state, 
            selectedCount, 
            displayedCount,
            this.handleStateChange.bind(this), {
            onRefresh: this.loadInitialData.bind(this),
            onSelectAll: this.handleSelectAll.bind(this),
            onInvertSelection: this.handleInvertSelection.bind(this),
            onAcceptAll: this.acceptAllSuggestions.bind(this),
            onDeleteSelected: this.deleteSelected.bind(this),
            onClearClusterFilter: this.handleClearClusterFilter.bind(this),
            onSynthesizeSelected: this.synthesizeSelected.bind(this),
        });

        this.renderVisibleFiles();
        this.leaf.setViewState({ type: VIEW_TYPE_VISUAL_BROWSER, state: this.getViewState(), active: true });
    }

    private renderVisibleFiles() {
        this.renderer.clearGrid();
        this.renderer.updateLayout(this.stateManager.state.viewMode);
        const notesPerPage = this.settings.browserNotesPerPage;
        const endIndex = this.stateManager.currentPage * notesPerPage;
        
        if (this.stateManager.state.viewMode === 'clusters') {
            const groupsToDisplay = this.stateManager.clusteredGroups;
            
            if (groupsToDisplay.length === 0) {
                 this.renderer.setEmptyMessage('Кластеры не найдены. Убедитесь, что вы запустили полную переиндексацию хранилища.');
                 return;
            }
            
            groupsToDisplay.forEach(group => this.renderClusterCard(group));
            this.renderer.renderPagination(false, () => {});
            
        } else {
            const filesToDisplay = this.stateManager.filteredFiles.slice(0, endIndex);

            if (filesToDisplay.length === 0) {
                this.renderer.setEmptyMessage(this.specialViewModeTitle ? `Похожие файлы не найдены.` : (this.currentFolderPath ? `В папке "${this.currentFolderPath}" нет файлов, соответствующих фильтрам.` : 'Нет файлов для отображения.'));
            } else {
                if (this.stateManager.state.viewMode === 'grid') {
                    filesToDisplay.forEach(file => this.renderCard(file));
                } else {
                    filesToDisplay.forEach(file => this.renderFeedItem(file));
                }
            }
            this.renderer.renderPagination(this.stateManager.filteredFiles.length > endIndex, () => {
                this.stateManager.currentPage++;
                this.renderVisibleFiles();
            });
        }
    }
    
    private renderClusterCard(group: ClusterGroup) {
        if (!group) return;
        this.renderer.renderClusterCard(group, this.handleClusterClick.bind(this));
    }


    private renderCard(file: IndexedFile) {
        const card = this.renderer.renderNoteCard(file, this.stateManager.selectedFiles.has(file.path), this.stateManager.state, {
            onSelectionChange: this.handleFileSelection.bind(this),
            onOpen: () => {
                const targetFile = this.app.vault.getAbstractFileByPath(file.path);
                if (targetFile instanceof TFile) this.app.workspace.getLeaf().openFile(targetFile);
            },
            onTagClick: (type, value) => {
                if (type === 'clusterFilterId') {
                    this.stateManager.handleStateChange('viewMode', 'grid');
                    this.stateManager.handleStateChange('clusterFilterId', Number(value));
                    this.renderAll();
                } else {
                    this.handleStateChange(type, value);
                }
            },
            onQualityEdit: () => this.editQualityScore(file),
            onFindSimilar: () => this.findSimilar(file),
        });

        if (file.metadata?.suggested_path) {
            this.renderer.renderSuggestion(card, file, () => this.acceptSuggestion(file), () => this.rejectSuggestion(file));
        }
    }

    private renderFeedItem(file: IndexedFile) {
        this.renderer.renderNoteFeedItem(file, this.stateManager.selectedFiles.has(file.path), {
            onSelectionChange: this.handleFileSelection.bind(this),
            onOpen: () => {
                const targetFile = this.app.vault.getAbstractFileByPath(file.path);
                if (targetFile instanceof TFile) this.app.workspace.getLeaf().openFile(targetFile);
            },
            onExpand: async (contentEl: HTMLElement, buttonEl: HTMLButtonElement) => {
                contentEl.empty();
                buttonEl.setText('Загрузка...');

                let content = this.expandedContentCache.get(file.path);
                if (!content) {
                    const tFile = this.app.vault.getAbstractFileByPath(file.path);
                    if (tFile instanceof TFile) {
                        content = await this.app.vault.read(tFile);

                        if (this.expandedContentCache.size >= this.EXPANDED_CONTENT_CACHE_LIMIT) {
                            const oldestKey = this.expandedContentCache.keys().next().value;
                            if (oldestKey) {
                                this.expandedContentCache.delete(oldestKey);
                            }
                        }
                        this.expandedContentCache.set(file.path, content);
                    } else {
                        content = 'Не удалось загрузить содержимое файла.';
                    }
                }

                await MarkdownRenderer.render(this.app, content, contentEl, file.path, this);
                buttonEl.setText('Свернуть');
            },
        });
    }

    private handleFileSelection(clickedFilePath: string, isShiftClick: boolean) {
        this.stateManager.handleFileSelection(clickedFilePath, isShiftClick);
        this.renderAll();
    }

    private handleSelectAll() {
        this.stateManager.handleSelectAll();
        this.renderAll();
    }

    private handleInvertSelection() {
        this.stateManager.handleInvertSelection();
        this.renderAll();
    }

    private async synthesizeSelected() {
        const selectedPaths = Array.from(this.stateManager.selectedFiles);
        
        if (selectedPaths.length < 2) {
            new Notice('Выберите как минимум два файла для синтеза.', 3000);
            return;
        }

        const filesToSynthesize: TFile[] = [];
        for (const path of selectedPaths) {
            const file = this.app.vault.getAbstractFileByPath(path);
            if (file instanceof TFile) {
                filesToSynthesize.push(file);
            }
        }
        
        if (filesToSynthesize.length < 2) {
            new Notice('Не найдено достаточно валидных файлов для синтеза.', 3000);
            return;
        }

        await this.synthesizer.synthesizeSelectedNotes(filesToSynthesize);
        
        this.stateManager.selectedFiles.clear();
        this.renderAll();
    }

    private async editQualityScore(file: IndexedFile) {
        new QualityScoreEditModal(this.app, file, async (newScore) => {
            const targetFile = this.app.vault.getAbstractFileByPath(file.path);
            if (!(targetFile instanceof TFile)) return;

            await this.app.fileManager.processFrontMatter(targetFile, fm => { fm.quality_score = newScore; });
            
            new Notice(`Оценка для ${targetFile.basename} обновлена.`);
        }).open();
    }

    private async findSimilar(file: IndexedFile) {
        if (!file.metadata?.sense_id) {
            new Notice('У файла нет смыслового отпечатка (sense_id).');
            return;
        }
        const plainSenseId = this.indexer.extractPlainSenseId(file.metadata.sense_id);
        if (!plainSenseId) {
            new Notice('Не удалось извлечь sense_id для поиска.');
            return;
        }
        const notice = new Notice('Ищу похожие файлы...', 0);
        try {
            const similarFiles = await this.indexer.findSimilarFiles(plainSenseId);
            notice.hide();
            if (similarFiles.length === 0) {
                new Notice('Похожие файлы не найдены.');
            } else {
                new SimilarFilesModal(this.app, file.path.split('/').pop() || '', similarFiles).open();
            }
        } catch (error) {
            notice.hide();
            new Notice(`Ошибка поиска: ${(error as Error).message}`);
        }
    }

    private async acceptAllSuggestions() {
        const filesToProcess = Array.from(this.stateManager.selectedFiles)
            .map(path => this.stateManager.filteredFiles.find(f => f.path === path))
            .filter((f): f is IndexedFile => !!f && !!f.metadata?.suggested_path);

        if (filesToProcess.length === 0) {
            new Notice('Не выбрано файлов с предложениями.');
            return;
        }
        for (const file of filesToProcess) {
            await this.acceptSuggestion(file);
        }
        new Notice(`Обработано ${filesToProcess.length} предложений.`);
    }

    private async deleteSelected() {
        if (this.stateManager.selectedFiles.size === 0) {
            new Notice('Файлы не выбраны.');
            return;
        }
        const confirmed = await UXDialogs.confirm(
            this.app, 
            'Удаление файлов',
            `Вы уверены, что хотите удалить ${this.stateManager.selectedFiles.size} файлов?`,
            true
        );

        if (!confirmed) return;

        let deletedCount = 0;
        for (const path of this.stateManager.selectedFiles) {
            const file = this.app.vault.getAbstractFileByPath(path);
            if (file instanceof TFile) {
                await this.app.vault.trash(file, true);
                deletedCount++;
            }
        }

        const currentSelected = this.stateManager.selectedFiles;
        this.stateManager.setAllFiles(this.stateManager.filteredFiles.filter(f => !currentSelected.has(f.path)));
        this.stateManager.selectedFiles.clear();
        new Notice(`Удалено ${deletedCount} файлов.`);
        this.renderAll();
    }

    private async acceptSuggestion(file: IndexedFile) {
        const suggestedPath = file.metadata?.suggested_path;
        if (!suggestedPath) return;

        const targetFile = this.app.vault.getAbstractFileByPath(file.path);
        if (!(targetFile instanceof TFile)) {
            new Notice(`Файл не найден: ${file.path}`);
            return;
        }
        
        const cleanFolder = sanitizeVaultFolderPath(suggestedPath);
        if (!cleanFolder) {
             new Notice(`Ошибка безопасности: Недопустимый путь "${suggestedPath}"`);
             return;
        }
        const safeFolder = normalizePath(cleanFolder);

        const newPath = normalizePath(`${safeFolder}/${targetFile.name}`);
        try {
            if (!await this.app.vault.adapter.exists(safeFolder)) {
                await this.app.vault.createFolder(safeFolder);
            }
            
            await this.app.fileManager.renameFile(targetFile, newPath);

            const movedFile = this.app.vault.getAbstractFileByPath(newPath);
            if (movedFile instanceof TFile) {
                await this.app.fileManager.processFrontMatter(movedFile, fm => delete fm.suggested_path);
            }
            
            new Notice(`Файл перемещен в ${suggestedPath}`);
        } catch (error) {
            new Notice(`Ошибка перемещения: ${(error as Error).message}`);
            console.error(error);
        }
    }

    private async rejectSuggestion(file: IndexedFile) {
        const targetFile = this.app.vault.getAbstractFileByPath(file.path);
        if (!(targetFile instanceof TFile)) {
            new Notice(`Файл не найден: ${file.path}`);
            return;
        }

        await this.app.fileManager.processFrontMatter(targetFile, fm => delete fm.suggested_path);

        new Notice(`Предложение для ${targetFile.basename} отклонено.`);
    }

    private addStyles() {
        const styleId = 'vcai-browser-styles'; if (document.getElementById(styleId)) return;
        const style = document.createElement('style'); style.id = styleId;
        style.textContent = `
             .vcai-visual-browser .view-header { padding-block: 0 !important; }
             .vcai-visual-browser { display: flex; flex-direction: column; height: 100%; }
             .vnb-filters { padding: 5px 10px; background: var(--background-secondary); border-bottom: 1px solid var(--background-modifier-border); display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
             .vnb-filters .setting-item { padding: 0; border: none; }
             .vnb-filters .setting-item-info { display: none; }
             .vnb-filter-group-left, .vnb-filter-group-right { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
             .vnb-view-mode-toggle .setting-item-control { display: flex; gap: 5px; }
 
             .vnb-note-grid, .vnb-cluster-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 1rem; padding: 1rem; overflow-y: auto; flex: 1; }
             .vnb-note-card { background-color: var(--background-secondary); border-radius: 8px; padding: 1rem; cursor: pointer; display: flex; flex-direction: column; justify-content: space-between; gap: 0.75rem; border: 1px solid var(--background-modifier-border); transition: all 0.2s ease; }
             .vnb-note-card:hover { border-color: var(--interactive-accent); }
             .vnb-note-card.is-selected { border-color: var(--interactive-accent); box-shadow: 0 0 0 2px var(--interactive-accent); }
             
             .vnb-cluster-card { background-color: var(--background-secondary-alt); border-radius: 10px; padding: 1.5rem; cursor: pointer; display: flex; flex-direction: column; justify-content: space-between; gap: 0.75rem; border: 2px solid var(--text-accent-rgb, 100, 100, 255); transition: all 0.3s ease; }
             .vnb-cluster-card:hover { transform: translateY(-3px); box-shadow: 0 4px 10px var(--background-modifier-box-shadow); }
             .vnb-cluster-card h3 { color: var(--text-accent); margin-top: 0; margin-bottom: 5px; font-size: 1.2em; }
             .vnb-cluster-count { font-weight: bold; color: var(--text-normal); margin-bottom: 10px; }
             .vnb-cluster-terms { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--background-modifier-border); }
             .vnb-cluster-terms .vnb-tag { background-color: var(--background-modifier-success); color: white; }
             .vnb-cluster-tag { background-color: var(--color-green); color: white !important; }
 
             .vnb-card-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
             .vnb-checkbox { position: static; flex-shrink: 0; margin-top: 2px; }
             .vnb-card-header h3 { flex-grow: 1; margin: 0; font-size: 1.1em; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
 
             .vnb-summary { font-size: 0.9em; color: var(--text-muted); margin: 0; font-style: italic; max-height: 100px; overflow: hidden; }
             .vnb-meta-panel { display: flex; flex-wrap: wrap; gap: 0.5rem; }
             .vnb-tag { background-color: var(--background-modifier-border); color: var(--text-muted); padding: 2px 8px; border-radius: 12px; font-size: 0.8em; }
             .vnb-tag.vnb-clickable { cursor: pointer; transition: background-color 0.2s ease; }
             .vnb-tag.vnb-clickable:hover { background-color: var(--background-modifier-hover); }
             .vnb-quality-tag { background-color: #f5a623; color: white; }
             .vnb-sorter-panel { margin-top: 0.75rem; padding: 0.75rem; background-color: var(--background-primary); border-radius: 6px; font-size: 0.9em; }
             .vnb-sorter-panel strong { color: var(--text-accent); }
             .vnb-button-group { display: flex; gap: 0.5rem; margin-top: 0.5rem; }
             .vnb-button-group button { flex: 1; }
 
             .vnb-note-feed { display: flex; flex-direction: column; gap: 0.5rem; padding: 1rem; overflow-y: auto; flex: 1; }
             .vnb-feed-item { background-color: var(--background-secondary); border-radius: 6px; border: 1px solid var(--background-modifier-border); padding: 0.75rem; transition: all 0.2s ease; }
             .vnb-feed-item.is-selected { border-color: var(--interactive-accent); }
             .vnb-feed-main { display: flex; align-items: flex-start; gap: 1rem; }
             .vnb-feed-main .vnb-checkbox { position: static; margin-top: 5px; }
             .vnb-feed-text { flex: 1; }
             .vnb-feed-text h3 { margin: 0; cursor: pointer; }
             .vnb-feed-text h3:hover { color: var(--text-accent); }
             .vnb-feed-actions { margin-left: auto; }
             .vnb-expanded-content { display: none; margin-top: 1rem; padding-top: 1rem; border-top: 1px solid var(--background-modifier-border); }
             .vnb-feed-item.is-expanded .vnb-expanded-content { display: block; }
 
             .vnb-bulk-actions { padding: 5px 10px; border-top: 1px solid var(--background-modifier-border); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
             .vnb-bulk-buttons { display: flex; justify-content: space-between; align-items: center; flex-grow: 1; }
             .vnb-bulk-group { display: flex; gap: 10px; align-items: center; }
             .vnb-bulk-group .setting-item { padding: 0; border: none; }
             .vnb-bulk-group .setting-item-info { display: none; }
             .vnb-stats { font-size: 0.9em; color: var(--text-muted); }
             .vnb-load-more { width: 100%; grid-column: 1 / -1; margin-top: 1rem; }
             .vnb-note-feed .vnb-load-more { grid-column: auto; }
             .vcai-quality-score-value { margin-left: 10px; font-weight: bold; min-width: 50px; text-align: center; }
         `; document.head.appendChild(style);
    }
}
