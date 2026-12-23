// vault-cortex-ai/src/browser/renderer.ts
// v9.6.1 @ 2025-11-16 19:15:00
/**
 * @file renderer.ts
 * @description Handles all DOM rendering for the Visual Note Browser.
 * @module browser/renderer
 * 
 * @changelog
 * - 9.6.1 (2025-11-16): [FIX/REGRESSION] Passed the `state` object to `renderNoteCard` to fix a critical `ReferenceError: state is not defined` bug that broke all card rendering.
 * - 9.6.0 (2025-11-16): [FEATURE/CLUSTERING] UNLOCKED: Implemented display of `topTerms` on the cluster card for instant thematic clarity.
 * - 9.5.1 (2025-11-16): [FEATURE/CLUSTERING] Updated `renderClusterCard` to display AI-generated cluster name.
 */

import { debounce, MarkdownRenderer, setIcon, Setting } from 'obsidian';
import { IndexedFile } from '../indexer';
import { BrowserState, SmartFilterOptions, ViewMode, SortField, LowValuePreset } from './types';
import { DictionaryItem } from '../defaults';
import { ClusterGroup } from './state';

/**
 * @class BrowserRenderer
 * @description Отвечает за отрисовку всех UI-элементов Visual Note Browser.
 */
export class BrowserRenderer {
    private container: HTMLElement;
    private grid: HTMLElement;
    private stats: HTMLElement;
    private bulkActions: HTMLElement;

    constructor(container: HTMLElement) {
        this.container = container;
        this.container.empty();
    }

    public buildLayout() {
        this.container.createDiv('vnb-filters');
        this.grid = this.container.createDiv('vnb-note-grid');
        this.bulkActions = this.container.createDiv('vnb-bulk-actions');
        this.bulkActions.createDiv('vnb-bulk-buttons');
        this.stats = this.bulkActions.createDiv('vnb-stats');
    }

    public updateLayout(viewMode: ViewMode) {
        if (viewMode === 'clusters') {
            this.grid.className = 'vnb-cluster-grid';
        } else if (viewMode === 'grid') {
            this.grid.className = 'vnb-note-grid';
        } else {
            this.grid.className = 'vnb-note-feed';
        }
    }

    private _stripFrontmatter(content: string): string {
        const yamlRegex = /^---\s*[\s\S]*?---\s*/;
        return content.replace(yamlRegex, '').trim();
    }

    public renderFilters(
        state: BrowserState,
        smartOptions: SmartFilterOptions,
        onStateChange: (key: keyof BrowserState, value: any) => void
    ) {
        const filterPanel = this.container.querySelector('.vnb-filters');
        if (!filterPanel) return;
        filterPanel.empty();

        const leftGroup = filterPanel.createDiv('vnb-filter-group-left');
        new Setting(leftGroup).addSearch(s => {
            s.setPlaceholder('Поиск...');
            s.setValue(state.searchQuery);
            s.onChange(debounce((value) => onStateChange('searchQuery', value), 300, true));
        });

        const sortSetting = new Setting(leftGroup);
        sortSetting.addDropdown(dd => dd
            .addOption('path', 'Путь файла')
            .addOption('created', 'Дата создания')
            .addOption('modified', 'Дата изменения')
            .addOption('size', 'Размер')
            .addOption('quality_score', 'Качество')
            .setValue(state.sortField)
            .onChange(value => onStateChange('sortField', value as SortField))
        );
        sortSetting.addButton(btn => btn
            .setIcon(state.sortDirection === 'asc' ? 'arrow-up' : 'arrow-down')
            .setTooltip(state.sortDirection === 'asc' ? 'По возрастанию' : 'По убыванию')
            .onClick(() => onStateChange('sortDirection', state.sortDirection === 'asc' ? 'desc' : 'asc'))
        );

        const rightGroup = filterPanel.createDiv('vnb-filter-group-right');

        if (state.viewMode !== 'clusters' || state.clusterFilterId !== 'all') {
            const createDropdown = (key: keyof BrowserState, options: DictionaryItem[], placeholder: string) => {
                new Setting(rightGroup).addDropdown(dropdown => {
                    dropdown.addOption('all', placeholder);
                    options.forEach(opt => dropdown.addOption(opt.name, opt.name));
                    dropdown.setValue(state[key] as string);
                    dropdown.onChange(value => onStateChange(key, value));
                });
            };
    
            createDropdown('contentType', smartOptions.contentTypes, 'Все типы');
            createDropdown('status', smartOptions.statuses, 'Все статусы');
            createDropdown('project', smartOptions.projects, 'Все проекты');

            const presetSetting = new Setting(rightGroup);
            presetSetting.addDropdown(dd => {
                dd.addOption('all', 'Все заметки');
                dd.addOption('short_low_quality', 'Короткие / низкое качество');
                dd.addOption('mojibake', 'Битая кодировка (mojibake)');
                dd.addOption('media_stub', 'Видео/фото-заглушки');
                dd.setValue(state.lowValuePreset);
                dd.onChange(val => onStateChange('lowValuePreset', val as LowValuePreset));
            });

            const sizeSetting = new Setting(rightGroup);
            sizeSetting.addDropdown(dd => {
                dd.addOption('all', 'Любой размер');
                dd.addOption('200', '≤ 200 Б');
                dd.addOption('500', '≤ 500 Б');
                dd.addOption('1024', '≤ 1 КБ');
                dd.addOption('2048', '≤ 2 КБ');
                dd.setValue(state.maxSize !== null ? String(state.maxSize) : 'all');
                dd.onChange(val => onStateChange('maxSize', val === 'all' ? null : Number(val)));
            });

            const qualitySetting = new Setting(rightGroup);
            qualitySetting.addDropdown(dd => {
                dd.addOption('all', 'Любое качество');
                dd.addOption('2', 'Качество ≤ 2');
                dd.addOption('3', 'Качество ≤ 3');
                dd.addOption('4', 'Качество ≤ 4');
                dd.addOption('5', 'Качество ≤ 5');
                dd.setValue(state.maxQuality !== null ? String(state.maxQuality) : 'all');
                dd.onChange(val => onStateChange('maxQuality', val === 'all' ? null : Number(val)));
            });

            const hasCleanupFilter = state.lowValuePreset !== 'all' || state.maxSize !== null || state.maxQuality !== null;
            if (hasCleanupFilter) {
                const resetBtn = rightGroup.createEl('button', {
                    text: 'Сбросить фильтры',
                    cls: 'vnb-reset-cleanup-btn',
                });
                resetBtn.onClickEvent(() => {
                    onStateChange('lowValuePreset', 'all');
                    onStateChange('maxSize', null);
                    onStateChange('maxQuality', null);
                });
            }
        }

        const viewModeSetting = new Setting(rightGroup);
        viewModeSetting.controlEl.addClass('vnb-view-mode-toggle');
        
        viewModeSetting.addButton(btn => btn
            .setIcon('boxes') // FIX: Used an existing icon name
            .setTooltip('Тематические столы (Кластеры)')
            .onClick(() => onStateChange('viewMode', 'clusters'))
            .setDisabled(state.viewMode === 'clusters')
        );

        viewModeSetting.addButton(btn => btn
            .setIcon('layout-grid')
            .setTooltip('Режим сетки')
            .onClick(() => onStateChange('viewMode', 'grid'))
            .setDisabled(state.viewMode === 'grid')
        );
        viewModeSetting.addButton(btn => btn
            .setIcon('list')
            .setTooltip('Режим ленты')
            .onClick(() => onStateChange('viewMode', 'feed'))
            .setDisabled(state.viewMode === 'feed')
        );
    }

    public renderBulkActions(
        state: BrowserState,
        selectedCount: number,
        displayedCount: number,
        onStateChange: (key: keyof BrowserState, value: any) => void,
        handlers: {
            onRefresh: () => void,
            onSelectAll: () => void,
            onInvertSelection: () => void,
            onAcceptAll: () => void,
            onMoveSelected: () => void,
            onCopySelected: () => void,
            onDeleteSelected: () => void,
            onClearClusterFilter: () => void,
            onSynthesizeSelected: () => void,
            onRenameClusters: (onlyUnnamed: boolean) => void,
            onToggleExpandAll?: () => void,
        },
        viewMeta?: { unnamedCount: number; allFeedExpanded?: boolean }
    ) {
        const bulkButtons = this.container.querySelector('.vnb-bulk-buttons');
        if (!bulkButtons) return;
        bulkButtons.empty();

        const isClusterGrid = state.viewMode === 'clusters';
        const unnamedCount = viewMeta?.unnamedCount ?? 0;
        const allFeedExpanded = viewMeta?.allFeedExpanded ?? false;

        if (isClusterGrid) {
            const suffix = unnamedCount > 0 ? ` · без названия: ${unnamedCount}` : '';
            this.stats.setText(`Тематических столов: ${displayedCount}${suffix}`);
        } else if (state.clusterFilterId !== 'all') {
            this.stats.setText(`Файлов в кластере: ${displayedCount}. Выбрано: ${selectedCount}`);
        } else {
            this.stats.setText(`Выбрано: ${selectedCount} из ${displayedCount}`);
        }

        const leftSide = bulkButtons.createDiv('vnb-bulk-group');
        const rightSide = bulkButtons.createDiv('vnb-bulk-group');

        if (isClusterGrid) {
            if (unnamedCount > 0) {
                leftSide.createEl('button', {
                    text: `✨ Назвать пустые (${unnamedCount})`,
                    cls: 'vnb-cluster-action-btn',
                }).onClickEvent(() => handlers.onRenameClusters(true));
            }
            if (displayedCount > 0) {
                leftSide.createEl('button', {
                    text: unnamedCount === displayedCount ? 'Переименовать все (AI)' : '✨ Переименовать все',
                }).onClickEvent(() => handlers.onRenameClusters(false));
            }
        } else {
            if (state.clusterFilterId !== 'all') {
                leftSide.createEl('button', { text: '← К Кластерам' }).onClickEvent(handlers.onClearClusterFilter);
            }

            if (state.viewMode === 'feed' && handlers.onToggleExpandAll && displayedCount > 0) {
                const expandAllBtn = leftSide.createEl('button', {
                    text: allFeedExpanded ? 'Свернуть все' : 'Развернуть все',
                    cls: 'vnb-expand-all-btn',
                });
                expandAllBtn.setAttr('title', allFeedExpanded ? 'Свернуть все видимые заметки' : 'Развернуть все видимые заметки');
                expandAllBtn.onClickEvent(handlers.onToggleExpandAll);
            }
            leftSide.createEl('button', { text: 'Выделить все' }).onClickEvent(handlers.onSelectAll);
            leftSide.createEl('button', { text: 'Инвертировать' }).onClickEvent(handlers.onInvertSelection);

            leftSide.createEl('button', {
                text: '🔀 Синтезировать',
                cls: 'mod-cta',
                disabled: selectedCount < 2
            }).onClickEvent(handlers.onSynthesizeSelected);

            leftSide.createEl('button', { text: '✅ Принять все' }).onClickEvent(handlers.onAcceptAll);
            leftSide.createEl('button', {
                text: '📁 Переместить…',
                disabled: selectedCount === 0,
            }).onClickEvent(handlers.onMoveSelected);
            leftSide.createEl('button', {
                text: '📄 Скопировать…',
                disabled: selectedCount === 0,
            }).onClickEvent(handlers.onCopySelected);
            leftSide.createEl('button', { text: '🗑️ Удалить', cls: 'mod-warning' }).onClickEvent(handlers.onDeleteSelected);

            const suggestionTooltip = 'Показывает только файлы, для которых AI предложил папку для перемещения';
            const suggestionToggle = new Setting(rightSide)
                .setName('Только с AI-папкой')
                .addToggle(t => {
                    t.setValue(state.showOnlyWithSuggestions);
                    t.setTooltip(suggestionTooltip);
                    t.toggleEl.setAttribute('title', suggestionTooltip);
                    t.toggleEl.setAttribute('aria-label', suggestionTooltip);
                    t.onChange(val => onStateChange('showOnlyWithSuggestions', val));
                });
            suggestionToggle.settingEl.addClass('vnb-suggestion-toggle');
            suggestionToggle.settingEl.setAttribute('title', suggestionTooltip);
            suggestionToggle.nameEl.setAttribute('aria-label', suggestionTooltip);
        }

        new Setting(rightSide).addButton(btn => btn
            .setIcon('refresh-cw')
            .setTooltip('Обновить список файлов из хранилища')
            .onClick(handlers.onRefresh)
        );
    }

    public renderClusterCard(
        clusterGroup: ClusterGroup,
        onClusterClick: (clusterId: number) => void,
        isUnnamed: boolean = false
    ) {
        const card = this.grid.createDiv({ cls: `vnb-cluster-card${isUnnamed ? ' is-unnamed' : ''}` });
        card.onClickEvent(() => onClusterClick(clusterGroup.id));

        const top = card.createDiv('vnb-cluster-card-top');
        top.createEl('h3', { text: clusterGroup.name });
        top.createEl('p', { text: `Заметок: ${clusterGroup.count}`, cls: 'vnb-cluster-count' });

        if (clusterGroup.topTerms && clusterGroup.topTerms.length > 0) {
            const termsEl = card.createDiv('vnb-cluster-terms');
            termsEl.createEl('span', { text: 'Ключевые слова: ', cls: 'vnb-meta-label' });
            clusterGroup.topTerms.forEach(term => {
                termsEl.createEl('span', { text: term, cls: 'vnb-tag' });
            });
        }

        const openBtn = card.createEl('button', { text: 'Открыть заметки →', cls: 'vnb-cluster-open-btn' });
        openBtn.onClickEvent((evt) => {
            evt.stopPropagation();
            onClusterClick(clusterGroup.id);
        });
    }

    public renderNoteCard(
        file: IndexedFile,
        isSelected: boolean,
        state: BrowserState, // FIX: Pass state object here
        handlers: {
            onSelectionChange: (filePath: string, isShiftClick: boolean) => void,
            onOpen: () => void,
            onTagClick: (type: keyof BrowserState, value: string) => void,
            onQualityEdit: () => void,
            onFindSimilar: () => void,
        }
    ) {
        const card = this.grid.createDiv({ cls: `vnb-note-card ${isSelected ? 'is-selected' : ''}` });
        card.onClickEvent(async (evt) => { if (!(evt.target as HTMLElement).closest('button, input, .vnb-tag')) handlers.onOpen(); });

        const header = card.createDiv('vnb-card-header');
        header.createEl('h3', { text: file.path.split('/').pop()?.replace('.md', '') || 'Без имени' });

        const checkbox = header.createEl('input', { type: 'checkbox', cls: 'vnb-checkbox' });
        checkbox.checked = isSelected;
        checkbox.onClickEvent((e) => {
            e.stopPropagation();
            handlers.onSelectionChange(file.path, e.shiftKey);
        });

        const summary = file.metadata?.summary;
        const cleanedContent = this._stripFrontmatter(file.content || '');
        const previewText = summary ? `📝 ${summary}` : (cleanedContent.slice(0, 150) + '...' || 'Нет содержимого');
        card.createEl('p', { text: previewText, cls: 'vnb-summary' });

        const metaPanel = card.createDiv('vnb-meta-panel');

        const createTag = (text: string, type: keyof BrowserState, value: string, extraCls: string = '') => {
            const tag = metaPanel.createEl('span', { text, cls: `vnb-tag vnb-clickable ${extraCls}` });
            tag.dataset.filterType = type;
            tag.dataset.filterValue = value;
            tag.onClickEvent(e => { e.stopPropagation(); handlers.onTagClick(type, value); });
            return tag;
        };

        if (file.metadata?.content_type) createTag(file.metadata.content_type, 'contentType', file.metadata.content_type);
        if (file.metadata?.status) createTag(file.metadata.status, 'status', file.metadata.status);
        if (file.metadata?.project) createTag(`🚀 ${file.metadata.project}`, 'project', file.metadata.project);
        
        // FIX: Check state.clusterFilterId
        if (file.metadata?.cluster_id !== undefined && state.clusterFilterId === 'all') {
            const clusterTag = createTag(`📚 Стол ${file.metadata.cluster_id + 1}`, 'clusterFilterId', String(file.metadata.cluster_id), 'vnb-cluster-tag');
            clusterTag.onClickEvent(e => { e.stopPropagation(); handlers.onTagClick('clusterFilterId', String(file.metadata.cluster_id)); });
        }

        if (file.metadata?.quality_score) {
            const qualityTag = createTag(`⭐ ${file.metadata.quality_score}/10`, 'searchQuery', '', 'vnb-quality-tag');
            qualityTag.removeAttribute('data-filter-type');
            qualityTag.onClickEvent(e => { e.stopPropagation(); handlers.onQualityEdit(); });
        }

        if (file.metadata?.sense_id) {
            const senseTag = metaPanel.createEl('span', { text: `🔍 Похожие`, cls: 'vnb-tag vnb-clickable' });
            senseTag.onClickEvent(e => { e.stopPropagation(); handlers.onFindSimilar(); });
        }

        return card;
    }

    public renderNoteFeedItem(
        file: IndexedFile,
        isSelected: boolean,
        isExpanded: boolean,
        handlers: {
            onSelectionChange: (filePath: string, isShiftClick: boolean) => void,
            onOpen: () => void;
            onToggleExpand: (itemEl: HTMLElement, contentEl: HTMLElement, buttonEl: HTMLButtonElement) => Promise<void>;
        }
    ): { item: HTMLElement; expandedContent: HTMLElement; expandButton: HTMLButtonElement } {
        const item = this.grid.createDiv({
            cls: `vnb-feed-item${isSelected ? ' is-selected' : ''}${isExpanded ? ' is-expanded' : ''}`,
        });

        const mainContent = item.createDiv('vnb-feed-main');
        const checkbox = mainContent.createEl('input', { type: 'checkbox', cls: 'vnb-checkbox' });
        checkbox.checked = isSelected;
        checkbox.onClickEvent((e) => {
            e.stopPropagation();
            handlers.onSelectionChange(file.path, e.shiftKey);
        });

        const textContent = mainContent.createDiv('vnb-feed-text');
        const title = textContent.createEl('h3', { text: file.path.split('/').pop()?.replace('.md', '') || 'Без имени' });
        title.onClickEvent(handlers.onOpen);

        const summary = file.metadata?.summary;
        const cleanedContent = this._stripFrontmatter(file.content || '');
        const previewText = summary ? `📝 ${summary}` : (cleanedContent.slice(0, 200) + '...' || 'Нет содержимого');
        textContent.createEl('p', { text: previewText, cls: 'vnb-summary' });

        const actions = mainContent.createDiv('vnb-feed-actions');
        const expandButton = actions.createEl('button', { cls: 'vnb-expand-btn clickable-icon' });
        this.updateExpandButtonState(expandButton, isExpanded);

        const expandedContent = item.createDiv('vnb-expanded-content');

        expandButton.onClickEvent(async (e) => {
            e.stopPropagation();
            await handlers.onToggleExpand(item, expandedContent, expandButton);
        });

        return { item, expandedContent, expandButton };
    }

    public updateExpandButtonState(buttonEl: HTMLButtonElement, isExpanded: boolean, isLoading: boolean = false) {
        buttonEl.empty();
        setIcon(buttonEl, isExpanded ? 'chevron-up' : 'chevron-down');
        buttonEl.toggleClass('is-loading', isLoading);
        const label = isLoading ? 'Загрузка…' : (isExpanded ? 'Свернуть заметку' : 'Развернуть заметку');
        buttonEl.setAttr('aria-label', label);
        buttonEl.setAttr('title', label);
        buttonEl.setAttr('aria-expanded', isExpanded ? 'true' : 'false');
    }

    public renderSuggestion(card: HTMLElement, file: IndexedFile, onAccept: () => void, onReject: () => void) {
        const sorterPanel = card.createDiv('vnb-sorter-panel');
        sorterPanel.createDiv({ text: `AI предлагает переместить в:` });
        sorterPanel.createEl('strong', { text: file.metadata?.suggested_path });
        const buttonGroup = sorterPanel.createDiv('vnb-button-group');
        buttonGroup.createEl('button', { text: '✅ Принять', cls: 'mod-cta' }).onClickEvent(async (e) => { e.stopPropagation(); onAccept(); });
        buttonGroup.createEl('button', { text: '❌ Отклонить', cls: 'mod-warning' }).onClickEvent(async (e) => { e.stopPropagation(); onReject(); });
    }

    public renderPagination(hasMore: boolean, onLoadMore: () => void) {
        const existingButton = this.grid.querySelector('.vnb-load-more');
        if (existingButton) existingButton.remove();

        if (hasMore) {
            const button = this.grid.createEl('button', { text: 'Загрузить еще...', cls: 'vnb-load-more' });
            button.onClickEvent(onLoadMore);
        }
    }
    
    public clearGrid() { this.grid.empty(); }
    public setEmptyMessage(message: string) { this.grid.setText(message); }
}
