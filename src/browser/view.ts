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

import { Logger } from '../utils/logger';
import { App, ItemView, Menu, TFile, WorkspaceLeaf, Notice, MarkdownRenderer } from 'obsidian';
import { VaultIndexer, IndexedFile } from '../indexer';
import { VaultCortexSettings } from '../settings';
import { AIEnrichmentEngine } from '../engine';
import { SimilarFilesModal } from '../ui/SimilarFilesModal';
import { BrowserRenderer } from './renderer';
import { BrowserStateManager, ClusterGroup } from './state';
import { FolderPickerModal, QualityScoreEditModal } from './modals';
import { VIEW_TYPE_VISUAL_BROWSER, BrowserState } from './types';
import VaultCortex from '../main';
import { VaultCortexEventEmitter } from '../utils/EventEmitter';
import { UXDialogs } from '../utils/UXDialogs';
import { isFallbackClusterName } from '../utils/clusterNaming';
import { toggleMultiFilter } from './filters';

export { VIEW_TYPE_VISUAL_BROWSER };

/**
 * @class VisualNoteBrowser
 * @description The main view class for the Visual Note Browser, handling state management, data filtering, and user interactions.
 */
export class VisualNoteBrowser extends ItemView {
    private settings: VaultCortexSettings;
    private indexer: VaultIndexer;
    private engine: AIEnrichmentEngine;
    private events: VaultCortexEventEmitter;

    private renderer: BrowserRenderer;
    private stateManager: BrowserStateManager;

    private currentFolderPath: string | null = null;
    private specialViewModeTitle: string | null = null;
    private specialModeFiles: IndexedFile[] | undefined;

    private expandedContentCache: Map<string, string> = new Map();
    private readonly EXPANDED_CONTENT_CACHE_LIMIT = 20;
    private expandedPaths: Set<string> = new Set();

    constructor(leaf: WorkspaceLeaf, settings: VaultCortexSettings, indexer: VaultIndexer, engine: AIEnrichmentEngine, events: VaultCortexEventEmitter) {
        super(leaf);
        this.settings = settings;
        this.indexer = indexer;
        this.engine = engine;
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

    onPaneMenu(menu: Menu, source: string) {
        super.onPaneMenu(menu, source);
        const state = this.stateManager.state;
        const isClusters = state.viewMode === 'clusters';

        menu.addItem(item => {
            item.setTitle('Обновить список')
                .setIcon('refresh-cw')
                .onClick(() => this.loadInitialData());
        });
        menu.addSeparator();
        menu.addItem(item => {
            item.setTitle('Тематические столы (Кластеры)')
                .setIcon('boxes')
                .setChecked(isClusters)
                .onClick(() => this.handleStateChange('viewMode', isClusters ? 'grid' : 'clusters'));
        });
        menu.addItem(item => {
            item.setTitle('Режим сетки')
                .setIcon('layout-grid')
                .setChecked(state.viewMode === 'grid' && state.clusterFilterId === 'all')
                .onClick(() => this.handleStateChange('viewMode', 'grid'));
        });
        menu.addItem(item => {
            item.setTitle('Режим ленты')
                .setIcon('list')
                .setChecked(state.viewMode === 'feed' && state.clusterFilterId === 'all')
                .onClick(() => this.handleStateChange('viewMode', 'feed'));
        });
        if (this.stateManager.hasActiveFilters()) {
            menu.addSeparator();
            menu.addItem(item => {
                item.setTitle('Сбросить все фильтры')
                    .setIcon('rotate-ccw')
                    .onClick(() => this.handleResetFilters());
            });
        }
        if (isClusters) {
            const unnamedCount = this.stateManager.clusteredGroups.filter(g => isFallbackClusterName(g.name, g.id)).length;
            menu.addSeparator();
            if (unnamedCount > 0) {
                menu.addItem(item => {
                    item.setTitle(`Назвать пустые столы (${unnamedCount})`)
                        .setIcon('sparkles')
                        .onClick(() => this.handleRenameClusters(true));
                });
            }
            menu.addItem(item => {
                item.setTitle('Переименовать все столы (AI)')
                    .setIcon('wand-2')
                    .onClick(() => this.handleRenameClusters(false));
            });
        }
    }

    async onOpen() {
        const container = this.containerEl.children[1] as HTMLElement;
        container.addClass('vcai-visual-browser');
        this.renderer = new BrowserRenderer(container);
        this.renderer.buildLayout();
        this.renderer.renderFilters(this.stateManager.state, { contentTypes: [], statuses: [], projects: [] }, this.handleStateChange.bind(this));
        await this.loadInitialData();
    }

    onClose() {
        this.renderer?.cleanupObservers();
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
        this.stateManager.handleStateChange('contentTypes', []);
        this.stateManager.handleStateChange('statuses', []);
        this.stateManager.handleStateChange('projects', []);
        this.stateManager.handleStateChange('maxSize', null);
        this.stateManager.handleStateChange('qualities', []);
        this.stateManager.handleStateChange('lowValuePreset', 'all');
        this.stateManager.state.clusterFilterId = 'all';

        this.specialModeFiles = similarFiles.map(item => item.file);

        this.stateManager.currentPage = 1;
        this.renderAll();
        this.app.workspace.trigger('layout-change');
    }

    getViewState() { return { currentFolderPath: this.currentFolderPath, state: this.stateManager.state }; }

    async setState(viewState: any) {
        if (viewState) {
            this.currentFolderPath = viewState.currentFolderPath ?? null;
            const incoming = viewState.state ? { ...viewState.state } : {};
            if ('contentType' in incoming) {
                if (!Array.isArray(incoming.contentTypes)) {
                    incoming.contentTypes = incoming.contentType && incoming.contentType !== 'all' ? [incoming.contentType] : [];
                }
                delete incoming.contentType;
            }
            if ('status' in incoming) {
                if (!Array.isArray(incoming.statuses)) {
                    incoming.statuses = incoming.status && incoming.status !== 'all' ? [incoming.status] : [];
                }
                delete incoming.status;
            }
            if ('project' in incoming) {
                if (!Array.isArray(incoming.projects)) {
                    incoming.projects = incoming.project && incoming.project !== 'all' ? [incoming.project] : [];
                }
                delete incoming.project;
            }
            if (incoming.lowValuePreset === 'short_low_quality') {
                incoming.lowValuePreset = 'all';
            }
            Object.assign(this.stateManager.state, incoming);
            this.specialViewModeTitle = null;
            this.specialModeFiles = undefined;
            await this.renderAll();
            this.app.workspace.trigger('layout-change');
        }
    }

    async loadInitialData(showNotice: boolean = true) {
        const loadingNotice = showNotice ? new Notice('Загрузка данных браузера...', 0) : null;
        const allFiles = await this.indexer.getAllIndexedFiles();
        this.stateManager.setAllFiles(allFiles);
        loadingNotice?.hide();
        if (showNotice) {
            this.app.workspace.trigger('layout-change'); // Force update sidebar/views to hide notice
            this.app.workspace.getLeavesOfType(VIEW_TYPE_VISUAL_BROWSER).forEach(leaf => {
                if (leaf.view === this) {
                    (leaf.view as VisualNoteBrowser).renderAll();
                }
            });
            new Notice('Данные браузера загружены.');
        }
    }

    private handleStateChange(key: keyof BrowserState, value: any) {
        this.stateManager.handleStateChange(key, value);
        this.specialViewModeTitle = null;
        this.specialModeFiles = undefined;

        if (key === 'viewMode') {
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

    private handleResetFilters() {
        this.stateManager.resetAllFilters();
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

        this.renderer.renderFilters(
            this.stateManager.state,
            smartOptions,
            this.handleStateChange.bind(this),
            {
                onResetFilters: this.handleResetFilters.bind(this),
                onClearClusterFilter: this.handleClearClusterFilter.bind(this),
                onExitClusters: () => this.handleStateChange('viewMode', 'grid'),
                hasActiveFilters: this.stateManager.hasActiveFilters(),
            }
        );

        this.updateBulkActionsBar();
        this.renderVisibleFiles();
    }

    private updateBulkActionsBar() {
        if (!this.renderer) return;

        const selectedCount = this.stateManager.selectedFiles.size;
        const displayedCount = this.stateManager.state.viewMode === 'clusters'
            ? this.stateManager.clusteredGroups.length
            : this.stateManager.filteredFiles.length;

        const unnamedCount = this.stateManager.state.viewMode === 'clusters'
            ? this.stateManager.clusteredGroups.filter(g => isFallbackClusterName(g.name, g.id)).length
            : 0;

        const visibleFeedFiles = this.stateManager.state.viewMode === 'feed'
            ? this.stateManager.filteredFiles.slice(0, this.stateManager.currentPage * this.settings.browserNotesPerPage)
            : [];
        const allFeedExpanded = visibleFeedFiles.length > 0
            && visibleFeedFiles.every(f => this.expandedPaths.has(f.path));

        this.renderer.renderBulkActions(
            this.stateManager.state,
            selectedCount,
            displayedCount,
            this.handleStateChange.bind(this), {
            onRefresh: this.loadInitialData.bind(this),
            onSelectAll: this.handleSelectAll.bind(this),
            onInvertSelection: this.handleInvertSelection.bind(this),
            onAcceptAll: this.acceptAllSuggestions.bind(this),
            onMoveSelected: this.moveSelectedToFolder.bind(this),
            onCopySelected: this.copySelectedToFolder.bind(this),
            onDeleteSelected: this.deleteSelected.bind(this),
            onClearClusterFilter: this.handleClearClusterFilter.bind(this),
            onSynthesizeSelected: this.synthesizeSelected.bind(this),
            onRenameClusters: this.handleRenameClusters.bind(this),
            onToggleExpandAll: this.toggleExpandAllFeed.bind(this),
        }, { unnamedCount, allFeedExpanded });
    }

    private syncSelectionUI() {
        if (!this.renderer) return;
        this.renderer.syncSelectionInPlace(this.stateManager.selectedFiles);
        this.updateBulkActionsBar();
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
            this.renderer.renderPagination(false, () => { });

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
                this.loadNextPage();
            });
        }
    }

    private loadNextPage() {
        if (this.stateManager.state.viewMode === 'clusters') return;
        const notesPerPage = this.settings.browserNotesPerPage;
        const prevEnd = this.stateManager.currentPage * notesPerPage;
        const total = this.stateManager.filteredFiles.length;
        if (prevEnd >= total) {
            this.renderer.renderPagination(false, () => { });
            return;
        }
        this.stateManager.currentPage++;
        const nextEnd = this.stateManager.currentPage * notesPerPage;
        const nextSlice = this.stateManager.filteredFiles.slice(prevEnd, nextEnd);
        if (this.stateManager.state.viewMode === 'grid') {
            nextSlice.forEach(file => this.renderCard(file));
        } else {
            nextSlice.forEach(file => this.renderFeedItem(file));
        }
        this.updateExpandAllButtonLabel();
        this.renderer.renderPagination(total > nextEnd, () => {
            this.loadNextPage();
        });
    }

    private async handleRenameClusters(onlyUnnamed: boolean) {
        const plugin = (this.app as any).plugins?.plugins?.['vault-cortex-ai'];
        if (plugin?.services?.renameExistingClusters) {
            await plugin.services.renameExistingClusters(onlyUnnamed);
            this.renderAll();
        } else {
            new Notice('Ошибка: модуль именования кластеров не найден.');
        }
    }

    private renderClusterCard(group: ClusterGroup) {
        if (!group) return;
        this.renderer.renderClusterCard(
            group,
            this.handleClusterClick.bind(this),
            isFallbackClusterName(group.name, group.id)
        );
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
                } else if (type === 'contentTypes' || type === 'statuses' || type === 'projects') {
                    const next = toggleMultiFilter(this.stateManager.state[type], value);
                    this.handleStateChange(type, next);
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

    private async loadAndRenderFeedContent(file: IndexedFile, contentEl: HTMLElement): Promise<void> {
        contentEl.empty();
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
        if (!contentEl.isConnected) return;
        contentEl.empty();
        await MarkdownRenderer.render(this.app, content, contentEl, file.path, this);
    }

    private toggleExpandAllFeed() {
        const endIndex = this.stateManager.currentPage * this.settings.browserNotesPerPage;
        const visibleFiles = this.stateManager.filteredFiles.slice(0, endIndex);
        if (visibleFiles.length === 0) return;

        const allExpanded = visibleFiles.every(f => this.expandedPaths.has(f.path));
        if (allExpanded) {
            visibleFiles.forEach(f => this.expandedPaths.delete(f.path));
        } else {
            visibleFiles.forEach(f => this.expandedPaths.add(f.path));
        }
        this.renderAll();
    }

    private renderFeedItem(file: IndexedFile) {
        const isInitiallyExpanded = this.expandedPaths.has(file.path);
        const { expandedContent, expandButton } = this.renderer.renderNoteFeedItem(
            file,
            this.stateManager.selectedFiles.has(file.path),
            isInitiallyExpanded,
            {
                onSelectionChange: this.handleFileSelection.bind(this),
                onOpen: () => {
                    const targetFile = this.app.vault.getAbstractFileByPath(file.path);
                    if (targetFile instanceof TFile) this.app.workspace.getLeaf().openFile(targetFile);
                },
                onQualityEdit: () => this.editQualityScore(file),
                onToggleExpand: async (itemEl, contentEl, buttonEl) => {
                    const willExpand = !this.expandedPaths.has(file.path);
                    if (willExpand) {
                        this.expandedPaths.add(file.path);
                        itemEl.addClass('is-expanded');
                        this.renderer.updateExpandButtonState(buttonEl, true, true);
                        await this.loadAndRenderFeedContent(file, contentEl);
                        if (buttonEl.isConnected) {
                            this.renderer.updateExpandButtonState(buttonEl, true, false);
                        }
                    } else {
                        this.expandedPaths.delete(file.path);
                        itemEl.removeClass('is-expanded');
                        this.renderer.updateExpandButtonState(buttonEl, false, false);
                    }
                    this.updateExpandAllButtonLabel();
                },
            }
        );

        if (isInitiallyExpanded) {
            this.renderer.updateExpandButtonState(expandButton, true, true);
            void this.loadAndRenderFeedContent(file, expandedContent).finally(() => {
                if (expandButton.isConnected && this.expandedPaths.has(file.path)) {
                    this.renderer.updateExpandButtonState(expandButton, true, false);
                }
            });
        }
    }

    private updateExpandAllButtonLabel() {
        const btn = this.containerEl.querySelector('.vnb-expand-all-btn') as HTMLButtonElement | null;
        if (!btn) return;
        const endIndex = this.stateManager.currentPage * this.settings.browserNotesPerPage;
        const visibleFiles = this.stateManager.filteredFiles.slice(0, endIndex);
        const allExpanded = visibleFiles.length > 0 && visibleFiles.every(f => this.expandedPaths.has(f.path));
        this.renderer.updateExpandAllButtonState(btn, allExpanded);
    }

    private handleFileSelection(clickedFilePath: string, isShiftClick: boolean) {
        this.stateManager.handleFileSelection(clickedFilePath, isShiftClick);
        this.syncSelectionUI();
    }

    private handleSelectAll() {
        this.stateManager.handleSelectAll();
        this.syncSelectionUI();
    }

    private handleInvertSelection() {
        this.stateManager.handleInvertSelection();
        this.syncSelectionUI();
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

        const plugin = (this.app as any).plugins?.plugins?.['vault-cortex-ai'];
        if (plugin?.synthesizer) {
            await plugin.synthesizer.synthesizeSelectedNotes(filesToSynthesize);
        } else {
            new Notice('Ошибка: Не удалось найти модуль синтеза.');
        }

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

    private async ensureFolderExists(folderPath: string): Promise<void> {
        const normalized = folderPath.trim().replace(/\\/g, '/').replace(/\/+$/g, '');
        if (!normalized) return;
        const exists = await this.app.vault.adapter.exists(normalized);
        if (!exists) {
            await this.app.vault.createFolder(normalized);
        }
    }

    private async resolveUniqueTargetPath(folderPath: string, file: TFile): Promise<string> {
        const ext = file.extension ? `.${file.extension}` : '';
        const base = file.basename;
        let candidate = `${folderPath}/${file.name}`;
        let counter = 2;
        while (await this.app.vault.adapter.exists(candidate)) {
            candidate = `${folderPath}/${base} (${counter})${ext}`;
            counter++;
        }
        return candidate;
    }

    private moveSelectedToFolder() {
        const selectedPaths = Array.from(this.stateManager.selectedFiles);
        if (selectedPaths.length === 0) {
            new Notice('Файлы не выбраны.');
            return;
        }
        new FolderPickerModal(this.app, 'move', selectedPaths.length, async (targetFolder) => {
            if (targetFolder.includes('..') || targetFolder.startsWith('/')) {
                new Notice(`Ошибка безопасности: недопустимый путь "${targetFolder}".`);
                return;
            }
            let movedCount = 0;
            const renames: Array<{ oldPath: string; newPath: string }> = [];
            try {
                await this.ensureFolderExists(targetFolder);
                for (const filePath of selectedPaths) {
                    const targetFile = this.app.vault.getAbstractFileByPath(filePath);
                    if (!(targetFile instanceof TFile)) continue;
                    const desiredPath = `${targetFolder}/${targetFile.name}`;
                    if (desiredPath === targetFile.path) continue;
                    const newPath = await this.resolveUniqueTargetPath(targetFolder, targetFile);
                    await this.app.fileManager.renameFile(targetFile, newPath);
                    renames.push({ oldPath: filePath, newPath });
                    movedCount++;
                }
                if (renames.length > 0) {
                    await this.indexer.renameFilesInIndex(renames);
                }
                this.stateManager.selectedFiles.clear();
                new Notice(`Перемещено файлов в «${targetFolder}»: ${movedCount}.`);
                await this.loadInitialData();
            } catch (error) {
                new Notice(`Ошибка перемещения: ${(error as Error).message}`);
                Logger.error(error);
            }
        }).open();
    }

    private copySelectedToFolder() {
        const selectedPaths = Array.from(this.stateManager.selectedFiles);
        if (selectedPaths.length === 0) {
            new Notice('Файлы не выбраны.');
            return;
        }
        new FolderPickerModal(this.app, 'copy', selectedPaths.length, async (targetFolder) => {
            if (targetFolder.includes('..') || targetFolder.startsWith('/')) {
                new Notice(`Ошибка безопасности: недопустимый путь "${targetFolder}".`);
                return;
            }
            let copiedCount = 0;
            try {
                await this.ensureFolderExists(targetFolder);
                for (const filePath of selectedPaths) {
                    const targetFile = this.app.vault.getAbstractFileByPath(filePath);
                    if (!(targetFile instanceof TFile)) continue;
                    const newPath = await this.resolveUniqueTargetPath(targetFolder, targetFile);
                    await this.app.vault.copy(targetFile, newPath);
                    copiedCount++;
                }
                this.stateManager.selectedFiles.clear();
                new Notice(`Скопировано файлов в «${targetFolder}»: ${copiedCount}.`);
                await this.loadInitialData();
            } catch (error) {
                new Notice(`Ошибка копирования: ${(error as Error).message}`);
                Logger.error(error);
            }
        }).open();
    }

    private async deleteSelected() {
        const selectedPaths = Array.from(this.stateManager.selectedFiles);
        if (selectedPaths.length === 0) {
            new Notice('Файлы не выбраны.');
            return;
        }
        const confirmed = await UXDialogs.confirm(
            this.app,
            'Удаление файлов',
            `Вы уверены, что хотите удалить ${selectedPaths.length} файлов?`,
            true
        );

        if (!confirmed) return;

        let trashedCount = 0;
        let staleCount = 0;
        let failedCount = 0;
        const pathsToRemoveFromIndex: string[] = [];

        for (const path of selectedPaths) {
            const file = this.app.vault.getAbstractFileByPath(path);
            if (file instanceof TFile) {
                try {
                    await this.app.vault.trash(file, true);
                    trashedCount++;
                    pathsToRemoveFromIndex.push(path);
                } catch (error) {
                    failedCount++;
                    Logger.error(`[VisualNoteBrowser] Failed to trash ${path}:`, error);
                }
            } else {
                // File is already absent on disk — drop stale ghost entry from index.
                staleCount++;
                pathsToRemoveFromIndex.push(path);
            }
        }

        if (pathsToRemoveFromIndex.length > 0) {
            for (const p of pathsToRemoveFromIndex) {
                this.expandedPaths.delete(p);
                this.expandedContentCache.delete(p);
            }
            await this.indexer.removeFilesFromIndex(pathsToRemoveFromIndex);
        }

        const allRemaining = await this.indexer.getAllIndexedFiles();
        this.stateManager.setAllFiles(allRemaining);
        this.stateManager.selectedFiles.clear();

        const parts = [`Удалено файлов: ${trashedCount}`];
        if (staleCount > 0) parts.push(`очищено устаревших записей: ${staleCount}`);
        if (failedCount > 0) parts.push(`ошибок: ${failedCount}`);
        new Notice(parts.join(' · ') + '.');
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

        if (suggestedPath.includes('..') || suggestedPath.startsWith('/')) {
            new Notice(`Ошибка безопасности: Недопустимый путь "${suggestedPath}"`);
            return;
        }

        const newPath = `${suggestedPath}/${targetFile.name}`;
        try {
            if (!await this.app.vault.adapter.exists(suggestedPath)) {
                await this.app.vault.createFolder(suggestedPath);
            }

            await this.app.fileManager.renameFile(targetFile, newPath);

            const movedFile = this.app.vault.getAbstractFileByPath(newPath);
            if (movedFile instanceof TFile) {
                await this.app.fileManager.processFrontMatter(movedFile, fm => delete fm.suggested_path);
            }

            new Notice(`Файл перемещен в ${suggestedPath}`);
        } catch (error) {
            new Notice(`Ошибка перемещения: ${(error as Error).message}`);
            Logger.error(error);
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
}
