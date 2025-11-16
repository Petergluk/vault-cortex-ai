// vault-cortex-ai/src/browser/renderer.ts
// v9.6.0 @ 2025-11-16 08:15:00
/**
 * @file renderer.ts
 * @description Handles all DOM rendering for the Visual Note Browser.
 * @module browser/renderer
 * 
 * @changelog
 * - 9.6.0 (2025-11-16): [FEATURE/CLUSTERING] UNLOCKED: Implemented display of `topTerms` on the cluster card for instant thematic clarity.
 * - 9.5.1 (2025-11-16): [FEATURE/CLUSTERING] Updated `renderClusterCard` to display AI-generated cluster name.
 * - 9.5.0 (2025-11-16): [FEATURE/SYNTHESIS] Added 'Синтезировать' button to bulk actions bar.
 */

import { debounce, MarkdownRenderer, Setting } from 'obsidian';
import { IndexedFile } from '../indexer';
import { BrowserState, SmartFilterOptions, ViewMode, SortField } from './types';
import { DictionaryItem } from '../defaults';
import { ClusterGroup } from './state'; // Import ClusterGroup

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

        // Only show content/status/project filters if not in cluster mode or if a cluster filter is active
        if (state.viewMode !== 'clusters' || state.clusterFilterId !== 'all') {
            const createDropdown = (key: keyof BrowserState, options: DictionaryItem[], placeholder: string) => {
                new Setting(rightGroup).addDropdown(dropdown => {
                    dropdown.addOption('all', placeholder);
                    options.forEach(opt => dropdown.addOption(opt.name, opt.name)); // Use name for both value and text
                    dropdown.setValue(state[key] as string);
                    dropdown.onChange(value => onStateChange(key, value));
                });
            };
    
            createDropdown('contentType', smartOptions.contentTypes, 'Все типы');
            createDropdown('status', smartOptions.statuses, 'Все статусы');
            createDropdown('project', smartOptions.projects, 'Все проекты');
        } else {
            // Show Cluster Status/ID Filter here if needed later
        }

        const viewModeSetting = new Setting(rightGroup);
        viewModeSetting.controlEl.addClass('vnb-view-mode-toggle');
        
        // NEW: Cluster View Button
        viewModeSetting.addButton(btn => btn
            .setIcon('cluster')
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
        selectedCount: number, // NEW: Receive selected count
        displayedCount: number, // NEW: Receive displayed count
        onStateChange: (key: keyof BrowserState, value: any) => void,
        handlers: {
            onRefresh: () => void,
            onSelectAll: () => void,
            onInvertSelection: () => void,
            onAcceptAll: () => void,
            onDeleteSelected: () => void,
            onClearClusterFilter: () => void, // NEW Handler
            onSynthesizeSelected: () => void, // NEW Handler for Synthesis
        }
    ) {
        const bulkButtons = this.container.querySelector('.vnb-bulk-buttons');
        if (!bulkButtons) return;
        bulkButtons.empty();
        
        // Display current stats
        if (state.clusterFilterId !== 'all') {
            this.stats.setText(`Файлов в кластере: ${displayedCount}. Выбрано: ${selectedCount}`);
        } else {
            this.stats.setText(`Выбрано: ${selectedCount} из ${displayedCount}`);
        }

        const leftSide = bulkButtons.createDiv('vnb-bulk-group');
        
        if (state.clusterFilterId !== 'all') {
            // New "Back to Clusters" button
            leftSide.createEl('button', { text: '← К Кластерам' }).onClickEvent(handlers.onClearClusterFilter);
        }
        
        leftSide.createEl('button', { text: 'Выделить все' }).onClickEvent(handlers.onSelectAll);
        leftSide.createEl('button', { text: 'Инвертировать' }).onClickEvent(handlers.onInvertSelection);
        
        // NEW: Synthesis Button
        leftSide.createEl('button', { 
            text: '🔀 Синтезировать', 
            cls: 'mod-cta',
            disabled: selectedCount < 2 
        }).onClickEvent(handlers.onSynthesizeSelected);


        leftSide.createEl('button', { text: '✅ Принять все' }).onClickEvent(handlers.onAcceptAll);
        leftSide.createEl('button', { text: '🗑️ Удалить', cls: 'mod-warning' }).onClickEvent(handlers.onDeleteSelected);

        const rightSide = bulkButtons.createDiv('vnb-bulk-group');
        const suggestionToggle = new Setting(rightSide)
            .setName('Только с предложениями AI')
            .addToggle(t => {
                t.setValue(state.showOnlyWithSuggestions);
                t.onChange(val => onStateChange('showOnlyWithSuggestions', val));
            });
        suggestionToggle.nameEl.setAttr('aria-label', 'Показывает только файлы, для которых AI предложил папку для перемещения');

        new Setting(rightSide).addButton(btn => btn
            .setIcon('refresh-cw')
            .setTooltip('Обновить список файлов из хранилища')
            .onClick(handlers.onRefresh)
        );
    }
    
    // NEW METHOD: Renders a thematic cluster card
    public renderClusterCard(
        clusterGroup: ClusterGroup,
        onClusterClick: (clusterId: number) => void
    ) {
        const card = this.grid.createDiv({ cls: 'vnb-cluster-card' });
        card.onClickEvent(() => onClusterClick(clusterGroup.id));
        
        // Use AI-generated name or fallback
        card.createEl('h3', { text: clusterGroup.name }); 
        
        card.createEl('p', { text: `Найдено ${clusterGroup.count} заметок`, cls: 'vnb-cluster-count' });
        
        // UNLOCKED: Display top terms (The final piece!)
        if (clusterGroup.topTerms && clusterGroup.topTerms.length > 0) {
            const termsEl = card.createDiv('vnb-cluster-terms');
            termsEl.createEl('span', { text: 'Ключевые слова: ', cls: 'vnb-meta-label' });
            clusterGroup.topTerms.forEach(term => {
                 termsEl.createEl('span', { text: term, cls: 'vnb-tag' }); // Use vnb-tag for styling consistency
            });
        }
        
        card.createEl('button', { text: 'Показать заметки', cls: 'mod-cta' });
    }

    public renderNoteCard(
        file: IndexedFile,
        isSelected: boolean,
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
        // NEW: Display Cluster ID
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
        handlers: {
            onSelectionChange: (filePath: string, isShiftClick: boolean) => void,
            onOpen: () => void;
            onExpand: (contentEl: HTMLElement, buttonEl: HTMLButtonElement) => Promise<void>;
        }
    ) {
        const item = this.grid.createDiv({ cls: `vnb-feed-item ${isSelected ? 'is-selected' : ''}` });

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
        const expandButton = actions.createEl('button', { text: 'Развернуть' });
        
        // UX FIX: Add an icon to the expand button
        expandButton.createSpan('', (span) => { span.addClass('vnb-expand-icon'); span.setText('▼'); });

        const expandedContent = item.createDiv('vnb-expanded-content');

        expandButton.onClickEvent(async (e) => {
            e.stopPropagation();
            const isExpanded = item.classList.toggle('is-expanded');
            const icon = expandButton.querySelector('.vnb-expand-icon') as HTMLElement;
            if (isExpanded) {
                icon.setText('▲');
                await handlers.onExpand(expandedContent, expandButton);
            } else {
                icon.setText('▼');
                expandButton.setText('Развернуть');
                expandButton.appendChild(icon);
            }
        });

        return item;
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
