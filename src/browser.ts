// vault-ai-toolkit/src/browser.ts
// v1.0.0 @ 2025-09-20 12:00:00

/**
 * @file browser.ts
 * @description Implements the "Visual Browser" as a custom Obsidian view to display indexed file metadata.
 * @module browser
 */

import { ItemView, WorkspaceLeaf } from 'obsidian';
import VaultCortexAIPlugin from './main';
import { IndexedFile } from './indexer';

export const VIEW_TYPE_BROWSER = 'vault-cortex-ai-browser-view';

/**
 * @class BrowserView
 * @description A custom view component for Obsidian that displays indexed vault data.
 */
export class BrowserView extends ItemView {
    plugin: VaultCortexAIPlugin;
    container: HTMLElement;

    constructor(leaf: WorkspaceLeaf, plugin: VaultCortexAIPlugin) {
        super(leaf);
        this.plugin = plugin;
    }

    /**
     * @returns The unique identifier for this view type.
     */
    getViewType(): string {
        return VIEW_TYPE_BROWSER;
    }

    /**
     * @returns The text displayed in the view's header.
     */
    getDisplayText(): string {
        return 'Vault Cortex Browser';
    }

    /**
     * @returns The name of the icon for the view.
     */
    getIcon(): string {
        return 'vcai-icon';
    }

    /**
     * Called when the view is first opened.
     */
    async onOpen() {
        this.container = this.contentEl;
        this.container.empty();
        this.container.addClass('vcai-browser');
        this.render();
    }

    /**
     * Called when the view is closed.
     */
    async onClose() {
        // Cleanup if needed
    }

    /**
     * Renders the content of the browser view.
     */
    async render() {
        this.container.empty();
        const header = this.container.createDiv('browser-header');
        header.createEl('h3', { text: 'Vault Files' });
        
        // TODO: Add controls here in the future (filter, sort)
        
        const filesContainer = this.container.createDiv('files-container');
        
        const indexedFiles = await this.plugin.indexer.getAllIndexedFiles();

        if (indexedFiles.length === 0) {
            filesContainer.createEl('p', { text: 'No files indexed yet. Run the "Re-index vault" command.' });
            return;
        }

        const table = filesContainer.createEl('table', { cls: 'vcai-browser-table' });
        const thead = table.createEl('thead');
        const headerRow = thead.createEl('tr');
        headerRow.createEl('th', { text: 'File' });
        headerRow.createEl('th', { text: 'Summary' });
        headerRow.createEl('th', { text: 'Quality' });
        headerRow.createEl('th', { text: 'Status' });
        
        const tbody = table.createEl('tbody');
        
        for (const file of indexedFiles) {
            const row = tbody.createEl('tr');
            const fileCell = row.createEl('td');
            fileCell.createEl('a', {
                text: file.path,
                href: file.path,
                cls: 'internal-link',
                attr: { 'data-path': file.path, 'target': '_blank', 'rel': 'noopener' }
            }).addEventListener('click', (e) => {
                e.preventDefault();
                this.app.workspace.openLinkText(file.path, file.path);
            });

            row.createEl('td', { text: file.metadata?.summary || '' });
            row.createEl('td', { text: file.metadata?.quality_score?.toString() || 'N/A' });
            row.createEl('td', { text: file.metadata?.status || 'N/A' });
        }
    }
}
