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

import { debounce, MarkdownRenderer, Menu, setIcon, setTooltip, Setting } from 'obsidian';
import { IndexedFile } from '../indexer';
import { BrowserState, SmartFilterOptions, ViewMode, SortField, LowValuePreset } from './types';
import { DictionaryItem } from '../defaults';
import { ClusterGroup } from './state';
import { formatCharCount, formatQualitySelectionLabel, toggleQualityFilter } from './filters';

/**
 * @class BrowserRenderer
 * @description Отвечает за отрисовку всех UI-элементов Visual Note Browser.
 */
export class BrowserRenderer {
    private container: HTMLElement;
    private grid: HTMLElement;
    private stats: HTMLElement;
    private bulkActions: HTMLElement;
    private loadMoreObserver: IntersectionObserver | null = null;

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

    private createIconButton(
        parent: HTMLElement,
        icon: string,
        tooltip: string,
        onClick: (evt: MouseEvent) => void,
        options?: { cls?: string; active?: boolean; disabled?: boolean; ariaLabel?: string }
    ): HTMLButtonElement {
        const btn = parent.createEl('button', {
            cls: `vnb-icon-btn clickable-icon${options?.active ? ' is-active' : ''}${options?.cls ? ` ${options.cls}` : ''}`,
            attr: {
                type: 'button',
                'aria-label': options?.ariaLabel ?? tooltip,
            },
        });
        btn.disabled = Boolean(options?.disabled);
        setIcon(btn, icon);
        setTooltip(btn, tooltip);
        btn.onClickEvent((evt) => {
            if (btn.disabled) return;
            evt.stopPropagation();
            onClick(evt);
        });
        return btn;
    }

    private openMultiSelectMenu(
        evt: MouseEvent,
        allLabel: string,
        options: DictionaryItem[],
        selected: string[],
        onChange: (next: string[]) => void
    ) {
        const menu = new Menu();
        menu.addItem(item => {
            item.setTitle(allLabel)
                .setChecked(selected.length === 0)
                .onClick(() => onChange([]));
        });
        if (options.length > 0) {
            menu.addSeparator();
            options.forEach(opt => {
                const isChecked = selected.includes(opt.name);
                menu.addItem(item => {
                    item.setTitle(opt.name)
                        .setChecked(isChecked)
                        .onClick(() => {
                            const next = isChecked
                                ? selected.filter(v => v !== opt.name)
                                : [...selected, opt.name];
                            onChange(next);
                        });
                });
            });
        }
        menu.showAtMouseEvent(evt);
    }

    private openSortMenu(
        evt: MouseEvent,
        state: BrowserState,
        onStateChange: (key: keyof BrowserState, value: any) => void
    ) {
        const menu = new Menu();
        const fields: Array<{ value: SortField; label: string }> = [
            { value: 'path', label: 'Путь файла' },
            { value: 'created', label: 'Дата создания' },
            { value: 'modified', label: 'Дата изменения' },
            { value: 'size', label: 'Размер' },
            { value: 'quality_score', label: 'Качество' },
        ];
        fields.forEach(f => {
            menu.addItem(item => {
                item.setTitle(f.label)
                    .setChecked(state.sortField === f.value)
                    .onClick(() => onStateChange('sortField', f.value));
            });
        });
        menu.addSeparator();
        menu.addItem(item => {
            item.setTitle('По возрастанию')
                .setIcon('arrow-up')
                .setChecked(state.sortDirection === 'asc')
                .onClick(() => onStateChange('sortDirection', 'asc'));
        });
        menu.addItem(item => {
            item.setTitle('По убыванию')
                .setIcon('arrow-down')
                .setChecked(state.sortDirection === 'desc')
                .onClick(() => onStateChange('sortDirection', 'desc'));
        });
        menu.showAtMouseEvent(evt);
    }

    private openSizeMenu(
        evt: MouseEvent,
        current: number | null,
        onSelect: (val: number | null) => void
    ) {
        const menu = new Menu();
        const options: Array<{ label: string; value: number | null }> = [
            { label: 'Любая длина текста', value: null },
            { label: '≤ 50 симв. (без YAML)', value: 50 },
            { label: '≤ 150 симв.', value: 150 },
            { label: '≤ 300 симв.', value: 300 },
            { label: '≤ 500 симв.', value: 500 },
            { label: '≤ 750 симв.', value: 750 },
            { label: '≤ 1 000 симв.', value: 1000 },
            { label: '≤ 2 000 симв.', value: 2000 },
            { label: '≤ 3 000 симв.', value: 3000 },
            { label: '≤ 4 000 симв.', value: 4000 },
            { label: '≤ 5 000 симв.', value: 5000 },
            { label: '≤ 10 000 симв.', value: 10000 },
            { label: '≤ 20 000 симв.', value: 20000 },
            { label: '≤ 30 000 симв.', value: 30000 },
        ];
        options.forEach(opt => {
            menu.addItem(item => {
                item.setTitle(opt.label)
                    .setChecked(current === opt.value)
                    .onClick(() => onSelect(opt.value));
            });
        });
        menu.showAtMouseEvent(evt);
    }

    private openQualityMenu(
        evt: MouseEvent,
        selected: number[],
        onChange: (next: number[]) => void
    ) {
        const menu = new Menu();
        const hasSameSet = (a: number[], b: number[]) =>
            a.length === b.length && b.every(v => a.includes(v));

        menu.addItem(item => {
            item.setTitle('Любое качество (сбросить)')
                .setChecked(selected.length === 0)
                .onClick(() => onChange([]));
        });
        menu.addSeparator();

        const presets: Array<{ label: string; values: number[] }> = [
            { label: 'Низкое (1–3)', values: [1, 2, 3] },
            { label: 'Среднее (4–6)', values: [4, 5, 6] },
            { label: 'Высокое (7–10)', values: [7, 8, 9, 10] },
        ];
        presets.forEach(preset => {
            menu.addItem(item => {
                item.setTitle(preset.label)
                    .setChecked(hasSameSet(selected, preset.values))
                    .onClick(() => onChange(hasSameSet(selected, preset.values) ? [] : preset.values));
            });
        });
        menu.addSeparator();

        for (let score = 1; score <= 10; score++) {
            const val = score;
            menu.addItem(item => {
                item.setTitle(`Качество ${val}`)
                    .setChecked(selected.includes(val))
                    .onClick(() => onChange(toggleQualityFilter(selected, val)));
            });
        }
        menu.showAtMouseEvent(evt);
    }

    private openSpecialPresetMenu(
        evt: MouseEvent,
        current: LowValuePreset,
        onSelect: (val: LowValuePreset) => void
    ) {
        const menu = new Menu();
        const options: Array<{ label: string; value: LowValuePreset }> = [
            { label: 'Все заметки', value: 'all' },
            { label: 'Битая кодировка (mojibake / U+FFFD)', value: 'mojibake' },
            { label: 'Видео/фото-заглушки', value: 'media_stub' },
        ];
        options.forEach(opt => {
            menu.addItem(item => {
                item.setTitle(opt.label)
                    .setChecked(current === opt.value)
                    .onClick(() => onSelect(opt.value));
            });
        });
        menu.showAtMouseEvent(evt);
    }

    private createMultiFilterChip(
        parent: HTMLElement,
        label: string,
        allLabel: string,
        options: DictionaryItem[],
        selected: string[],
        onChange: (next: string[]) => void
    ) {
        const count = selected.length;
        const btn = parent.createEl('button', {
            cls: `vnb-filter-chip${count > 0 ? ' is-active' : ''}`,
            attr: { type: 'button' },
        });
        btn.createSpan({ text: count > 0 ? `${label} · ${count}` : label });
        const chevron = btn.createSpan({ cls: 'vnb-chip-chevron' });
        setIcon(chevron, 'chevron-down');
        const tooltip = count > 0 ? `${label}: ${selected.join(', ')}` : `${allLabel} (можно выбрать несколько)`;
        setTooltip(btn, tooltip);
        btn.onClickEvent((evt) => {
            evt.stopPropagation();
            this.openMultiSelectMenu(evt, allLabel, options, selected, onChange);
        });
    }

    public renderFilters(
        state: BrowserState,
        smartOptions: SmartFilterOptions,
        onStateChange: (key: keyof BrowserState, value: any) => void,
        navHandlers?: {
            onResetFilters?: () => void;
            onClearClusterFilter?: () => void;
            onExitClusters?: () => void;
            hasActiveFilters?: boolean;
        }
    ) {
        const filterPanel = this.container.querySelector('.vnb-filters');
        if (!filterPanel) return;
        filterPanel.empty();

        const isClusterOverview = state.viewMode === 'clusters' && state.clusterFilterId === 'all';
        const isInsideCluster = state.clusterFilterId !== 'all';

        const leftGroup = filterPanel.createDiv('vnb-filter-group-left');

        if (isInsideCluster && navHandlers?.onClearClusterFilter) {
            this.createIconButton(
                leftGroup,
                'arrow-left',
                'Назад к тематическим столам',
                navHandlers.onClearClusterFilter,
                { cls: 'vnb-back-btn' }
            );
        } else if (isClusterOverview && navHandlers?.onExitClusters) {
            this.createIconButton(
                leftGroup,
                'arrow-left',
                'Выйти из тематических столов к заметкам',
                navHandlers.onExitClusters,
                { cls: 'vnb-back-btn' }
            );
        }

        const searchInput = leftGroup.createEl('input', {
            type: 'search',
            cls: 'vnb-search-input',
            attr: {
                placeholder: isClusterOverview ? 'Поиск столов…' : 'Поиск…',
                'aria-label': 'Поиск заметок',
            },
        });
        searchInput.value = state.searchQuery;
        const debouncedSearch = debounce((value: string) => onStateChange('searchQuery', value), 300, true);
        searchInput.addEventListener('input', () => debouncedSearch(searchInput.value));

        const rightGroup = filterPanel.createDiv('vnb-filter-group-right');

        if (!isClusterOverview) {
            this.createMultiFilterChip(
                rightGroup,
                'Типы',
                'Все типы',
                smartOptions.contentTypes,
                state.contentTypes,
                next => onStateChange('contentTypes', next)
            );
            this.createMultiFilterChip(
                rightGroup,
                'Статусы',
                'Все статусы',
                smartOptions.statuses,
                state.statuses,
                next => onStateChange('statuses', next)
            );
            this.createMultiFilterChip(
                rightGroup,
                'Проекты',
                'Все проекты',
                smartOptions.projects,
                state.projects,
                next => onStateChange('projects', next)
            );

            const divider = rightGroup.createDiv('vnb-toolbar-divider');
            divider.setAttr('aria-hidden', 'true');

            const sizeLabel = state.maxSize !== null
                ? `Текст: ≤ ${formatCharCount(state.maxSize)} симв. (без YAML)`
                : 'Длина основного текста (без YAML-шапки)';
            this.createIconButton(
                rightGroup,
                'hard-drive',
                sizeLabel,
                evt => this.openSizeMenu(evt, state.maxSize, val => onStateChange('maxSize', val)),
                { active: state.maxSize !== null }
            );

            const qualityLabel = formatQualitySelectionLabel(state.qualities);
            this.createIconButton(
                rightGroup,
                'star',
                qualityLabel,
                evt => this.openQualityMenu(evt, state.qualities, next => onStateChange('qualities', next)),
                { active: state.qualities.length > 0 }
            );

            const specialLabel = state.lowValuePreset === 'mojibake'
                ? 'Спецфильтр: битая кодировка'
                : state.lowValuePreset === 'media_stub'
                    ? 'Спецфильтр: видео/фото-заглушки'
                    : 'Спецфильтры (битая кодировка, видео-заглушки)';
            this.createIconButton(
                rightGroup,
                'file-warning',
                specialLabel,
                evt => this.openSpecialPresetMenu(evt, state.lowValuePreset, val => onStateChange('lowValuePreset', val)),
                { active: state.lowValuePreset !== 'all' }
            );

            if (navHandlers?.hasActiveFilters && navHandlers.onResetFilters) {
                this.createIconButton(
                    rightGroup,
                    'rotate-ccw',
                    'Сбросить все фильтры',
                    navHandlers.onResetFilters,
                    { cls: 'vnb-reset-filters-btn' }
                );
            }

            const sortTooltip = `Сортировка (${state.sortDirection === 'asc' ? 'по возрастанию' : 'по убыванию'})`;
            this.createIconButton(
                rightGroup,
                'arrow-up-down',
                sortTooltip,
                evt => this.openSortMenu(evt, state, onStateChange)
            );
        }

        const viewDivider = rightGroup.createDiv('vnb-toolbar-divider');
        viewDivider.setAttr('aria-hidden', 'true');

        const viewGroup = rightGroup.createDiv('vnb-view-mode-group');
        this.createIconButton(
            viewGroup,
            'boxes',
            state.viewMode === 'clusters' ? 'Выйти из тематических столов' : 'Тематические столы (Кластеры)',
            () => onStateChange('viewMode', state.viewMode === 'clusters' ? 'grid' : 'clusters'),
            { active: state.viewMode === 'clusters' }
        );
        this.createIconButton(
            viewGroup,
            'layout-grid',
            'Режим сетки',
            () => onStateChange('viewMode', 'grid'),
            { active: state.viewMode === 'grid' && state.clusterFilterId === 'all' }
        );
        this.createIconButton(
            viewGroup,
            'list',
            'Режим ленты',
            () => onStateChange('viewMode', 'feed'),
            { active: state.viewMode === 'feed' && state.clusterFilterId === 'all' }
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
            const suffix = unnamedCount > 0 ? ` · пустых: ${unnamedCount}` : '';
            this.stats.setText(`Столов: ${displayedCount}${suffix}`);
        } else if (state.clusterFilterId !== 'all') {
            this.stats.setText(`Кластер: ${displayedCount} · выбр. ${selectedCount}`);
        } else {
            this.stats.setText(`${selectedCount} / ${displayedCount}`);
        }

        const leftSide = bulkButtons.createDiv('vnb-bulk-group');
        const rightSide = bulkButtons.createDiv('vnb-bulk-group vnb-bulk-group-right');

        if (isClusterGrid) {
            if (unnamedCount > 0) {
                const btn = leftSide.createEl('button', {
                    text: `Назвать пустые (${unnamedCount})`,
                    cls: 'vnb-cluster-action-btn',
                });
                btn.onClickEvent(() => handlers.onRenameClusters(true));
            }
            if (displayedCount > 0) {
                this.createIconButton(
                    leftSide,
                    'sparkles',
                    unnamedCount === displayedCount ? 'Переименовать все столы (AI)' : 'Переименовать все столы заново (AI)',
                    () => handlers.onRenameClusters(false)
                );
            }
        } else {
            if (state.clusterFilterId !== 'all') {
                this.createIconButton(
                    leftSide,
                    'arrow-left',
                    'Вернуться к тематическим столам',
                    handlers.onClearClusterFilter
                );
            }

            if (state.viewMode === 'feed' && handlers.onToggleExpandAll && displayedCount > 0) {
                this.createIconButton(
                    leftSide,
                    allFeedExpanded ? 'chevrons-up' : 'chevrons-down',
                    allFeedExpanded ? 'Свернуть все видимые заметки' : 'Развернуть все видимые заметки',
                    handlers.onToggleExpandAll,
                    { cls: 'vnb-expand-all-btn' }
                );
            }

            this.createIconButton(leftSide, 'check-square', 'Выделить все', handlers.onSelectAll);
            this.createIconButton(leftSide, 'arrow-left-right', 'Инвертировать выделение', handlers.onInvertSelection);

            const sep1 = leftSide.createDiv('vnb-toolbar-divider');
            sep1.setAttr('aria-hidden', 'true');

            this.createIconButton(
                leftSide,
                'git-merge',
                selectedCount < 2 ? 'Синтезировать (выберите минимум 2 заметки)' : `Синтезировать (${selectedCount})`,
                handlers.onSynthesizeSelected,
                { cls: 'mod-cta vnb-icon-cta', disabled: selectedCount < 2 }
            );
            this.createIconButton(
                leftSide,
                'check-check',
                'Принять все предложения AI для выделенных заметок',
                handlers.onAcceptAll
            );
            this.createIconButton(
                leftSide,
                'folder-input',
                selectedCount === 0 ? 'Переместить в папку…' : `Переместить в папку (${selectedCount})…`,
                handlers.onMoveSelected,
                { disabled: selectedCount === 0 }
            );
            this.createIconButton(
                leftSide,
                'copy',
                selectedCount === 0 ? 'Скопировать в папку…' : `Скопировать в папку (${selectedCount})…`,
                handlers.onCopySelected,
                { disabled: selectedCount === 0 }
            );
            this.createIconButton(
                leftSide,
                'trash-2',
                selectedCount === 0 ? 'Удалить выделенные' : `Удалить (${selectedCount})`,
                handlers.onDeleteSelected,
                { cls: 'mod-warning vnb-icon-danger', disabled: selectedCount === 0 }
            );

            const suggestionTooltip = 'Только с предложенной AI-папкой';
            new Setting(rightSide)
                .setName(suggestionTooltip)
                .addToggle(t => {
                    t.setValue(state.showOnlyWithSuggestions);
                    t.setTooltip(suggestionTooltip);
                    t.onChange(val => onStateChange('showOnlyWithSuggestions', val));
                });
        }

        this.createIconButton(
            rightSide,
            'refresh-cw',
            'Обновить список файлов из хранилища',
            handlers.onRefresh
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
        card.dataset.filePath = file.path;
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

        if (file.metadata?.content_type) createTag(file.metadata.content_type, 'contentTypes', file.metadata.content_type);
        if (file.metadata?.status) createTag(file.metadata.status, 'statuses', file.metadata.status);
        if (file.metadata?.project) createTag(`🚀 ${file.metadata.project}`, 'projects', file.metadata.project);
        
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
            onQualityEdit?: () => void;
        }
    ): { item: HTMLElement; expandedContent: HTMLElement; expandButton: HTMLButtonElement } {
        const item = this.grid.createDiv({
            cls: `vnb-feed-item${isSelected ? ' is-selected' : ''}${isExpanded ? ' is-expanded' : ''}`,
        });
        item.dataset.filePath = file.path;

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
        const previewText = summary ? summary : (cleanedContent.slice(0, 200) + '...' || 'Нет содержимого');
        const summaryEl = textContent.createEl('p', { cls: 'vnb-summary vnb-feed-summary' });
        const qualityScore = file.metadata?.quality_score;
        if (typeof qualityScore === 'number' && Number.isFinite(qualityScore)) {
            const qualityBadge = summaryEl.createSpan({
                text: `⭐ ${qualityScore}/10`,
                cls: 'vnb-tag vnb-quality-tag vnb-feed-quality-badge vnb-clickable',
            });
            setTooltip(qualityBadge, 'Изменить оценку качества');
            if (handlers.onQualityEdit) {
                qualityBadge.onClickEvent((e) => {
                    e.stopPropagation();
                    handlers.onQualityEdit?.();
                });
            }
        }
        summaryEl.appendText(previewText);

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

    public syncSelectionInPlace(selectedFiles: Set<string>) {
        const items = this.grid.querySelectorAll<HTMLElement>('[data-file-path]');
        items.forEach((el) => {
            const filePath = el.dataset.filePath;
            if (!filePath) return;
            const isSelected = selectedFiles.has(filePath);
            el.toggleClass('is-selected', isSelected);
            const checkbox = el.querySelector<HTMLInputElement>('input.vnb-checkbox');
            if (checkbox) {
                checkbox.checked = isSelected;
            }
        });
    }

    public updateExpandAllButtonState(buttonEl: HTMLButtonElement, allExpanded: boolean) {
        buttonEl.empty();
        setIcon(buttonEl, allExpanded ? 'chevrons-up' : 'chevrons-down');
        const label = allExpanded ? 'Свернуть все видимые заметки' : 'Развернуть все видимые заметки';
        buttonEl.setAttr('aria-label', label);
        setTooltip(buttonEl, label);
    }

    public updateExpandButtonState(buttonEl: HTMLButtonElement, isExpanded: boolean, isLoading: boolean = false) {
        buttonEl.empty();
        setIcon(buttonEl, isExpanded ? 'chevron-up' : 'chevron-down');
        buttonEl.toggleClass('is-loading', isLoading);
        const label = isLoading ? 'Загрузка…' : (isExpanded ? 'Свернуть заметку' : 'Развернуть заметку');
        buttonEl.setAttr('aria-label', label);
        setTooltip(buttonEl, label);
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

    public cleanupObservers() {
        if (this.loadMoreObserver) {
            this.loadMoreObserver.disconnect();
            this.loadMoreObserver = null;
        }
    }

    public renderPagination(hasMore: boolean, onLoadMore: () => void) {
        this.cleanupObservers();
        const existingButton = this.grid.querySelector('.vnb-load-more');
        if (existingButton) existingButton.remove();

        if (hasMore) {
            const button = this.grid.createEl('button', { text: 'Загрузить ещё…', cls: 'vnb-load-more' });
            button.onClickEvent(onLoadMore);
            if (typeof IntersectionObserver !== 'undefined') {
                let triggered = false;
                this.loadMoreObserver = new IntersectionObserver(
                    (entries) => {
                        if (triggered) return;
                        if (entries.some(entry => entry.isIntersecting)) {
                            triggered = true;
                            this.cleanupObservers();
                            onLoadMore();
                        }
                    },
                    { root: this.grid, rootMargin: '320px 0px' }
                );
                this.loadMoreObserver.observe(button);
            }
        }
    }

    public clearGrid() {
        this.cleanupObservers();
        this.grid.empty();
    }
    public setEmptyMessage(message: string) { this.grid.setText(message); }
}
