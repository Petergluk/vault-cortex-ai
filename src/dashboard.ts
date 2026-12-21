// vault-cortex-ai/src/dashboard.ts
// v1.3.0 @ 2025-11-16 05:05:00
/**
 * @file dashboard.ts
 * @description Implements a view to display real-time progress of background AI operations.
 * @module dashboard
 * 
 * @changelog
 * - 1.3.0 (2025-11-16): [FIX/INTEGRATION] Added `DashboardStats` interface and `updateStatistics` method to display detailed progress and fix a critical integration bug with `engine.ts`.
 * - 1.2.0 (2025-11-15): [UX] Added "Copy Log" button. The dashboard now retains the log of the last operation across reloads, clearing only when a new operation starts.
 * - 1.1.0 (2025-11-15): [DIAGNOSTIC/UX] Enhanced log messages to render Markdown for clickable links.
 */

import { Logger } from './utils/logger';
import { ItemView, MarkdownRenderer, WorkspaceLeaf, Notice, Setting, setIcon } from 'obsidian';
import type VaultCortex from './main';

export const VIEW_TYPE_PROCESSING_DASHBOARD = 'processing-dashboard-view';

/**
 * @interface DashboardStats
 * @description Structure for detailed statistics passed from the engine to the dashboard.
 */
export interface DashboardStats {
    totalFiles: number;
    processedFiles: number;
    skippedFiles: number;
    pendingFiles: number;
}

export class ProcessingDashboardView extends ItemView {
    private container: HTMLElement;
    private titleEl: HTMLElement;
    private progressBar: HTMLProgressElement;
    private progressText: HTMLElement;
    private logContainer: HTMLElement;
    private statsContainer: HTMLElement;
    private rateLimitBanner: HTMLElement;
    private rateLimitTimer: HTMLElement;
    private rateLimitTimeout: ReturnType<typeof setTimeout> | null = null;
    private spinnerEl: HTMLElement;
    private stopButton: HTMLButtonElement | null = null;
    private onAbortHandler: (() => void) | null = null;
    private interactiveContainer: HTMLElement;
    public plugin: VaultCortex;

    constructor(leaf: WorkspaceLeaf, plugin?: VaultCortex) {
        super(leaf);
        if (plugin) this.plugin = plugin;
    }

    getViewType(): string {
        return VIEW_TYPE_PROCESSING_DASHBOARD;
    }

    getDisplayText(): string {
        return 'AI Processing Dashboard';
    }

    getIcon(): string {
        return 'activity';
    }

    async onOpen() {
        this.container = this.containerEl.children[1] as HTMLElement;
        this.container.empty();
        this.container.addClass('vcai-dashboard');

        const titleWrapper = this.container.createDiv({ cls: 'vcai-title-wrapper' });
        titleWrapper.style.display = 'flex';
        titleWrapper.style.alignItems = 'center';
        titleWrapper.style.gap = '10px';

        this.titleEl = titleWrapper.createEl('h2', { text: 'AI-обработка...' });
        this.titleEl.style.margin = '0';

        this.spinnerEl = titleWrapper.createSpan({ cls: 'vcai-spinner is-hidden' });

        const topBar = this.container.createDiv('vcai-dashboard-topbar');
        const progressWrapper = topBar.createDiv('vcai-progress-wrapper');
        this.progressBar = progressWrapper.createEl('progress');
        this.progressBar.max = 100;
        this.progressBar.value = 0;
        this.progressText = progressWrapper.createDiv({ cls: 'vcai-progress-text', text: '0/0' });

        const actionsGroup = topBar.createDiv('vcai-topbar-actions');
        const stopButton = actionsGroup.createEl('button', { text: '⏹ Прервать', cls: 'vcai-stop-btn mod-warning is-hidden' });
        stopButton.onClickEvent(() => {
            if (this.onAbortHandler) {
                stopButton.disabled = true;
                stopButton.setText('Остановка...');
                this.onAbortHandler();
            }
        });
        this.stopButton = stopButton;

        const copyButton = actionsGroup.createEl('button', { text: 'Копировать лог' });
        copyButton.onClickEvent(() => this.copyLogToClipboard());

        this.statsContainer = this.container.createDiv({ cls: 'vcai-stats-container' });

        this.interactiveContainer = this.container.createDiv({ cls: 'vcai-interactive-container' });

        this.rateLimitBanner = this.container.createDiv({ cls: 'vcai-rate-limit-banner is-hidden' });
        this.rateLimitBanner.createSpan({ cls: 'vcai-rate-limit-icon', text: '⏳' });
        this.rateLimitBanner.createSpan({ cls: 'vcai-rate-limit-text', text: 'Ожидание после rate-limit...' });
        this.rateLimitTimer = this.rateLimitBanner.createSpan({ cls: 'vcai-rate-limit-timer', text: '' });

        this.logContainer = this.container.createEl('div', { cls: 'vcai-log-container' });

        if (this.plugin?.settings) {
            this.renderPendingReview();
            this.renderTagPendingReview();
        }
    }

    setTitle(title: string) {
        if (this.titleEl) this.titleEl.setText(title);
    }

    setAbortHandler(handler: (() => void) | null) {
        this.onAbortHandler = handler;
    }

    setProcessing(isProcessing: boolean) {
        if (this.spinnerEl) {
            if (isProcessing) {
                this.spinnerEl.removeClass('is-hidden');
            } else {
                this.spinnerEl.addClass('is-hidden');
            }
        }
        if (this.stopButton) {
            if (isProcessing) {
                this.stopButton.disabled = false;
                this.stopButton.setText('⏹ Прервать');
                this.stopButton.removeClass('is-hidden');
            } else {
                this.stopButton.disabled = false;
                this.stopButton.setText('⏹ Прервать');
                this.stopButton.addClass('is-hidden');
            }
        }
    }

    updateProgress(processed: number, total: number) {
        if (!this.progressBar || !this.progressText) return;
        if (total > 0) {
            this.progressBar.value = (processed / total) * 100;
        } else {
            this.progressBar.value = 0;
        }
        this.progressText.setText(`${processed} / ${total}`);
    }

    /**
     * @description Updates the detailed statistics display.
     * @param stats The detailed statistics object from the engine.
     */
    updateStatistics(stats: DashboardStats) {
        if (!this.statsContainer) return;
        this.statsContainer.empty();

        const total = this.statsContainer.createDiv({ cls: 'vcai-stat-item' });
        total.createSpan({ text: 'Всего файлов: ', cls: 'vcai-stat-label' });
        total.createSpan({ text: String(stats.totalFiles), cls: 'vcai-stat-value' });

        const processed = this.statsContainer.createDiv({ cls: 'vcai-stat-item' });
        processed.createSpan({ text: 'Обработано (Успех): ', cls: 'vcai-stat-label mod-success' });
        processed.createSpan({ text: String(stats.processedFiles), cls: 'vcai-stat-value' });

        const skipped = this.statsContainer.createDiv({ cls: 'vcai-stat-item' });
        skipped.createSpan({ text: 'Пропущено (Критерий): ', cls: 'vcai-stat-label mod-warning' });
        skipped.createSpan({ text: String(stats.skippedFiles), cls: 'vcai-stat-value' });

        const pending = this.statsContainer.createDiv({ cls: 'vcai-stat-item' });
        pending.createSpan({ text: 'В ожидании: ', cls: 'vcai-stat-label mod-pending' });
        pending.createSpan({ text: String(stats.pendingFiles), cls: 'vcai-stat-value' });
    }

    /**
     * @description Shows rate-limit banner with a countdown timer.
     * @param delayMs The delay in milliseconds before retrying.
     */
    showRateLimitBanner(delayMs: number) {
        if (!this.rateLimitBanner) return;
        this.rateLimitBanner.removeClass('is-hidden');
        let remaining = Math.ceil(delayMs / 1000);
        this.rateLimitTimer.setText(`${remaining}с`);
        if (this.rateLimitTimeout) clearInterval(this.rateLimitTimeout);
        this.rateLimitTimeout = setInterval(() => {
            remaining--;
            if (remaining <= 0) {
                this.hideRateLimitBanner();
            } else {
                this.rateLimitTimer.setText(`${remaining}с`);
            }
        }, 1000);
    }

    hideRateLimitBanner() {
        if (!this.rateLimitBanner) return;
        this.rateLimitBanner.addClass('is-hidden');
        if (this.rateLimitTimeout) { clearInterval(this.rateLimitTimeout); this.rateLimitTimeout = null; }
    }

    renderPendingReview(specificField?: 'contentTypes' | 'statuses' | 'projects') {
        if (!this.interactiveContainer || !this.plugin) return;
        this.interactiveContainer.empty();

        const fields: ('contentTypes' | 'statuses' | 'projects')[] = specificField ? [specificField] : ['contentTypes', 'statuses', 'projects'];
        let hasPending = false;
        let pendingCount = 0;

        fields.forEach(targetField => {
            const pendingReview = this.plugin.settings.pendingTaxonomyReview?.[targetField];
            if (!pendingReview || pendingReview.length === 0) return;
            hasPending = true;
            pendingCount++;

            const pendingContainer = this.interactiveContainer.createDiv({ cls: 'vait-pending-review-section' });
            pendingContainer.style.border = '2px solid var(--interactive-accent)';
            pendingContainer.style.padding = '10px';
            pendingContainer.style.marginBottom = '20px';
            pendingContainer.style.borderRadius = '8px';
            pendingContainer.style.backgroundColor = 'var(--background-secondary)';

            pendingContainer.createEl('h3', { text: `Шаг 2.1 Завершен: ${targetField}`, cls: 'vait-pending-title' });
            pendingContainer.createEl('p', { text: 'AI объединил дубли. Отредактируйте или удалите мусор перед генерацией описаний.' });

            const pt = pendingContainer.createEl('table', { cls: 'taxonomy-manager-table' });
            pt.style.width = '100%';
            const pHead = pt.createTHead().createEl('tr');
            pHead.createEl('th', { text: 'Термин (Редактируемо)', cls: 'col-name' });
            pHead.createEl('th', { text: 'Вхождений', cls: 'col-desc' });
            pHead.createEl('th', { text: 'Действия', cls: 'col-actions' });

            const pBody = pt.createTBody();
            pendingReview.forEach((item, index) => {
                const row = pBody.createEl('tr');
                const nameCell = row.createEl('td', { cls: 'col-name' });
                const div = nameCell.createDiv({ text: item.name });
                div.contentEditable = "true";
                div.style.padding = '5px';
                div.style.border = '1px solid var(--background-modifier-border)';
                div.onblur = async () => { const newName = div.innerText.trim(); if (pendingReview[index].name !== newName) { pendingReview[index].name = newName; await this.plugin.saveSettings(); } };

                row.createEl('td', { text: `${item.count} файлов`, cls: 'col-desc' });

                const actions = row.createEl('td', { cls: 'col-actions' });
                const delBtn = actions.createEl('button', { text: '🗑️ Удалить' });
                delBtn.style.background = 'var(--background-modifier-error)';
                delBtn.onClickEvent(async () => {
                    pendingReview.splice(index, 1);
                    await this.plugin.saveSettings();
                    this.renderPendingReview(specificField);
                });
            });

            const pFooter = pendingContainer.createDiv({ cls: 'taxonomy-manager-footer' });
            pFooter.style.marginTop = '15px';
            new Setting(pFooter)
                .setName('Сгенерировать описания')
                .setDesc(`Отправить этот список (${targetField}) обратно в AI для Шага 2.2.`)
                .addButton(btn => btn.setButtonText('Запустить Шаг 2.2').setCta().onClick(async () => {
                    this.interactiveContainer.empty();
                    await this.plugin.services.runTaxonomyDescriptionGeneration(targetField);
                }));
        });

        if (hasPending && pendingCount > 1) {
            const masterFooter = this.interactiveContainer.createDiv({ cls: 'taxonomy-manager-footer' });
            masterFooter.style.marginTop = '20px';
            masterFooter.style.padding = '10px';
            masterFooter.style.border = '2px dashed var(--interactive-accent)';
            new Setting(masterFooter)
                .setName('🚀 Сгенерировать ВСЕ описания')
                .setDesc('Запустить Шаг 2.2 разом для ВСЕХ таблиц, представленных выше.')
                .addButton(btn => btn.setButtonText('Сгенерировать всё').setCta().onClick(async () => {
                    this.interactiveContainer.empty();
                    await this.plugin.services.runTaxonomyDescriptionGeneration('contentTypes', false);
                    await this.plugin.services.runTaxonomyDescriptionGeneration('statuses', false);
                    await this.plugin.services.runTaxonomyDescriptionGeneration('projects', true); // clear on the last one
                }));
        }
    }

    renderTagPendingReview() {
        if (!this.interactiveContainer || !this.plugin) return;
        this.interactiveContainer.empty();

        const pendingReview = this.plugin.settings.pendingTagReview;
        if (!pendingReview || pendingReview.length === 0) return;

        let totalTags = 0;
        pendingReview.forEach(g => totalTags += g.sourceTags.length);

        const pendingContainer = this.interactiveContainer.createDiv({ cls: 'vait-pending-review-section' });
        pendingContainer.style.border = '2px solid var(--interactive-accent)';
        pendingContainer.style.padding = '10px';
        pendingContainer.style.marginBottom = '20px';
        pendingContainer.style.borderRadius = '8px';
        pendingContainer.style.backgroundColor = 'var(--background-secondary)';

        pendingContainer.createEl('h3', { text: `Склейка тегов: Найдено ${pendingReview.length} групп (${totalTags} тегов)`, cls: 'vait-pending-title' });
        pendingContainer.createEl('p', { text: 'Вы можете дублировать группу для ручного разделения, удалять отдельные теги из группы, или кликать на них для поиска в хранилище.' });

        const pt = pendingContainer.createEl('table', { cls: 'taxonomy-manager-table' });
        pt.style.width = '100%';
        const pHead = pt.createTHead().createEl('tr');
        pHead.createEl('th', { text: 'Целевой тег (Редактируемо)', cls: 'col-name' });
        pHead.createEl('th', { text: 'Сливаемые теги', cls: 'col-desc' });
        pHead.createEl('th', { text: 'Действия', cls: 'col-actions' });

const pBody = pt.createTBody();
// Сортировка целевых тегов по алфавиту (создаём копию, чтобы не мутировать оригинальный массив)
const sortedPendingReview = [...pendingReview].sort((a, b) => a.targetTag.localeCompare(b.targetTag));
sortedPendingReview.forEach((item) => {
            const realIndex = pendingReview.indexOf(item);
            const row = pBody.createEl('tr');
            row.style.verticalAlign = 'top';

            const nameCell = row.createEl('td', { cls: 'col-name' });
            const div = nameCell.createDiv({ text: item.targetTag });
            div.contentEditable = "true";
            div.style.padding = '5px';
            div.style.border = '1px solid var(--background-modifier-border)';
            div.style.borderRadius = '4px';
            div.onblur = async () => {
                const newTag = div.innerText.trim();
                if (newTag && item.targetTag !== newTag) {
                    item.targetTag = newTag;
                    await this.plugin!.saveSettings();
                }
            };

            const sourceCell = row.createEl('td', { cls: 'col-desc' });
            const sourceFlex = sourceCell.createDiv();
            sourceFlex.style.display = 'flex';
            sourceFlex.style.flexWrap = 'wrap';
            sourceFlex.style.gap = '6px';

            const renderSourceTags = () => {
                sourceFlex.empty();
                item.sourceTags.forEach((srcTag, tagIndex) => {
                    const tagSpan = sourceFlex.createEl('span');
                    tagSpan.style.display = 'inline-flex';
                    tagSpan.style.alignItems = 'center';
                    tagSpan.style.gap = '4px';
                    tagSpan.style.padding = '3px 8px';
                    tagSpan.style.backgroundColor = 'var(--background-modifier-success-transparent)';
                    tagSpan.style.border = '1px solid var(--background-modifier-success)';
                    tagSpan.style.borderRadius = '12px';
                    tagSpan.style.fontSize = '0.9em';

                    const tagLink = tagSpan.createEl('a', { text: `#${srcTag}` });
                    tagLink.style.color = 'var(--text-normal)';
                    tagLink.style.textDecoration = 'none';
                    tagLink.style.cursor = 'pointer';
                    tagLink.onclick = (e: MouseEvent) => {
                        e.preventDefault();
                        const searchPlugin = (this.plugin!.app as any).internalPlugins?.getPluginById('global-search');
                        if (searchPlugin && searchPlugin.instance) {
                            searchPlugin.instance.openGlobalSearch(`tag:#${srcTag}`);
                        }
                    };

                    const delBtn = tagSpan.createEl('span', { text: '×' });
                    delBtn.style.cursor = 'pointer';
                    delBtn.style.color = 'var(--text-muted)';
                    delBtn.style.fontWeight = 'bold';
                    delBtn.style.marginLeft = '4px';
                    delBtn.onclick = async () => {
                        item.sourceTags.splice(tagIndex, 1);
                        await this.plugin!.saveSettings();
                        renderSourceTags();
                    };
                });
            };
            renderSourceTags();

            const actionsCell = row.createEl('td', { cls: 'col-actions' });
            const actionsFlex = actionsCell.createDiv();
            actionsFlex.style.display = 'flex';
            actionsFlex.style.flexWrap = 'nowrap';
            actionsFlex.style.alignItems = 'center';
            actionsFlex.style.gap = '8px';

            const duplicateBtn = actionsFlex.createEl('div', { cls: 'clickable-icon', title: 'Создать копию группы (для ручного разделения)' });
            setIcon(duplicateBtn, 'copy');
            duplicateBtn.addEventListener('click', async () => {
                const clone = { targetTag: item.targetTag + '_split', sourceTags: [...item.sourceTags] };
                if (realIndex !== -1) pendingReview.splice(realIndex + 1, 0, clone);
                await this.plugin!.saveSettings();
                this.renderTagPendingReview();
            });

            const deleteBtn = actionsFlex.createEl('div', { cls: 'clickable-icon', title: 'Избежать слияния этой группы (Удалить)' });
            setIcon(deleteBtn, 'trash');
            deleteBtn.addEventListener('click', async () => {
                if (realIndex !== -1) pendingReview.splice(realIndex, 1);
                await this.plugin!.saveSettings();
                this.renderTagPendingReview();
            });
        });

        const actionFooter = pendingContainer.createDiv({ cls: 'taxonomy-manager-footer' });
        actionFooter.style.marginTop = '15px';
        new Setting(actionFooter)
            .setName('▶️ Завершить склейку тегов')
            .setDesc('Применить утвержденные слияния ко всем затронутым файлам.')
            .addButton(btn => btn.setButtonText('Применить слияние').setCta().onClick(async () => {
                this.interactiveContainer?.empty();
                await this.plugin!.services.applyTagMerges();
            }));
    }

    addLogMessage(message: string, isError: boolean = false) {
        if (!this.logContainer) return;

        const isHeader = message.includes('===');
        const logEntry = this.logContainer.createDiv({ cls: `vcai-log-entry ${isError ? 'is-error' : ''} ${isHeader ? 'is-header' : ''}` });
        const text = `[${new Date().toLocaleTimeString()}] ${message}`;

        MarkdownRenderer.render(this.app, text, logEntry, '', this);

        this.logContainer.scrollTop = this.logContainer.scrollHeight;
    }

    clear() {
        if (!this.progressBar || !this.progressText || !this.logContainer || !this.statsContainer) return;
        this.progressBar.value = 0;
        this.progressText.setText('0/0');
        this.logContainer.empty();
        this.statsContainer.empty(); // Clear stats on new operation
        if (this.interactiveContainer) this.interactiveContainer.empty();
    }

    private copyLogToClipboard() {
        if (this.logContainer) {
            const logText = Array.from(this.logContainer.children)
                .map(el => (el as HTMLElement).innerText)
                .join('\n');
            navigator.clipboard.writeText(logText).then(() => {
                new Notice('Лог скопирован в буфер обмена.');
            }, (err) => {
                new Notice('Не удалось скопировать лог.');
                Logger.error('Copy log error:', err);
            });
        }
    }

}

