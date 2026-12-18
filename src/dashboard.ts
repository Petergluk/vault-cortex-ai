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

import { ItemView, MarkdownRenderer, WorkspaceLeaf, Notice } from 'obsidian';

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
    private container!: HTMLElement;
    private titleEl!: HTMLElement;
    private progressBar!: HTMLProgressElement;
    private progressText!: HTMLElement;
    private logContainer!: HTMLElement;
    private statsContainer!: HTMLElement;
    private stopButton: HTMLButtonElement | null = null;
    private onAbortCallback: (() => void) | null = null; // New element to display detailed stats

    constructor(leaf: WorkspaceLeaf) {
        super(leaf);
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

        this.titleEl = this.container.createEl('h2', { text: 'AI-обработка...' });
        
        const topBar = this.container.createDiv('vcai-dashboard-topbar');
        const progressWrapper = topBar.createDiv('vcai-progress-wrapper');
        this.progressBar = progressWrapper.createEl('progress');
        this.progressBar.max = 100;
        this.progressBar.value = 0;
        this.progressText = progressWrapper.createDiv({ cls: 'vcai-progress-text', text: '0/0' });
        
        const actionButtons = topBar.createDiv({ cls: 'vcai-dashboard-actions' });
        this.stopButton = actionButtons.createEl('button', { text: 'Остановить', cls: 'mod-warning' });
        this.stopButton.style.display = 'none';
        this.stopButton.onClickEvent(() => {
            if (this.onAbortCallback) {
                this.onAbortCallback();
                this.addLogMessage('Запрошена остановка обработки...', true);
                if (this.stopButton) this.stopButton.disabled = true;
            }
        });

        const copyButton = actionButtons.createEl('button', { text: 'Копировать лог' });
        copyButton.onClickEvent(() => this.copyLogToClipboard());

        this.statsContainer = this.container.createDiv({ cls: 'vcai-stats-container' }); // Initialize new stats container
        
        this.logContainer = this.container.createEl('div', { cls: 'vcai-log-container' });
        
        this.addStyles();
    }
    
    setTitle(title: string) {
        if(this.titleEl) this.titleEl.setText(title);
    }

    setAbortHandler(onAbort: (() => void) | null) {
        this.onAbortCallback = onAbort;
        if (this.stopButton) {
            this.stopButton.style.display = onAbort ? 'inline-block' : 'none';
            this.stopButton.disabled = false;
        }
    }

    updateProgress(processed: number, total: number) {
        if(!this.progressBar || !this.progressText) return;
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
        
        const total = this.statsContainer.createDiv({cls: 'vcai-stat-item'});
        total.createSpan({text: 'Всего файлов: ', cls: 'vcai-stat-label'});
        total.createSpan({text: String(stats.totalFiles), cls: 'vcai-stat-value'});

        const processed = this.statsContainer.createDiv({cls: 'vcai-stat-item'});
        processed.createSpan({text: 'Обработано (Успех): ', cls: 'vcai-stat-label mod-success'});
        processed.createSpan({text: String(stats.processedFiles), cls: 'vcai-stat-value'});

        const skipped = this.statsContainer.createDiv({cls: 'vcai-stat-item'});
        skipped.createSpan({text: 'Пропущено (Критерий): ', cls: 'vcai-stat-label mod-warning'});
        skipped.createSpan({text: String(stats.skippedFiles), cls: 'vcai-stat-value'});
        
        const pending = this.statsContainer.createDiv({cls: 'vcai-stat-item'});
        pending.createSpan({text: 'В ожидании: ', cls: 'vcai-stat-label mod-pending'});
        pending.createSpan({text: String(stats.pendingFiles), cls: 'vcai-stat-value'});
    }

    addLogMessage(message: string, isError: boolean = false) {
        if(!this.logContainer) return;
        const logEntry = this.logContainer.createDiv({ cls: `vcai-log-entry ${isError ? 'is-error' : ''}` });
        const text = `[${new Date().toLocaleTimeString()}] ${message}`;
        
        MarkdownRenderer.render(this.app, text, logEntry, '', this);

        this.logContainer.scrollTop = this.logContainer.scrollHeight;
    }

    clear() {
        if(!this.progressBar || !this.progressText || !this.logContainer || !this.statsContainer) return;
        this.progressBar.value = 0;
        this.progressText.setText('0/0');
        this.logContainer.empty();
        this.statsContainer.empty(); // Clear stats on new operation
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
                console.error('Copy log error:', err);
            });
        }
    }

    private addStyles() {
        const styleId = 'vcai-dashboard-styles';
        if (document.getElementById(styleId)) return;
        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
            .vcai-dashboard { padding: 1rem; display: flex; flex-direction: column; height: 100%; }
            .vcai-dashboard-topbar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin: 1rem 0; }
            .vcai-dashboard-actions { display: flex; gap: 0.5rem; align-items: center; }
            .vcai-progress-wrapper { display: flex; align-items: center; gap: 1rem; flex-grow: 1; }
            .vcai-progress-wrapper progress { width: 100%; }
            .vcai-progress-text { font-family: var(--font-monospace); }
            .vcai-stats-container { display: flex; flex-wrap: wrap; gap: 15px; margin-bottom: 15px; padding: 10px; background-color: var(--background-secondary-alt); border-radius: 6px; }
            .vcai-stat-item { display: flex; gap: 5px; font-size: 0.9em; }
            .vcai-stat-label { color: var(--text-muted); }
            .vcai-stat-label.mod-success { color: var(--text-success); font-weight: bold; }
            .vcai-stat-label.mod-warning { color: var(--text-warning); font-weight: bold; }
            .vcai-stat-label.mod-pending { color: var(--interactive-accent); font-weight: bold; }
            .vcai-stat-value { font-weight: bold; }
            .vcai-log-container { flex-grow: 1; overflow-y: auto; background-color: var(--background-secondary); border-radius: 8px; padding: 1rem; font-family: var(--font-monospace); font-size: 0.9em; }
            .vcai-log-entry p { margin: 0 0 0.5em 0; }
            .vcai-log-entry.is-error { color: var(--text-error); }
        `;
        document.head.appendChild(style);
    }
}
