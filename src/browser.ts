// vault-ai-toolkit/src/browser.ts

import { ItemView, WorkspaceLeaf, TFile } from 'obsidian';
import { VaultIndexer, IndexedFile } from './indexer';
import { VaultCortexSettings } from './settings';

export const BROWSER_VIEW_TYPE = 'vault-cortex-ai-browser';

export class VisualBrowserView extends ItemView {
    private indexer: VaultIndexer;
    private settings: VaultCortexSettings;
    private files: IndexedFile[] = [];
    private currentPage: number = 1;
    private notesPerPage: number = 50;
    private totalPages: number = 1;
    private currentSort: 'path' | 'size' | 'created' | 'modified' | 'quality_score';

    constructor(leaf: WorkspaceLeaf, indexer: VaultIndexer, settings: VaultCortexSettings) {
        super(leaf);
        this.indexer = indexer;
        this.settings = settings;
        this.notesPerPage = this.settings.browserNotesPerPage;
        this.currentSort = this.settings.browserDefaultSortOrder;
    }

    getViewType() { return BROWSER_VIEW_TYPE; }
    getDisplayText() { return 'Vault Cortex Browser'; }
    getIcon() { return 'brain-circuit'; }

    async onOpen() {
        this.contentEl.empty();
        this.contentEl.addClass('vcai-browser');
        await this.loadAndRender();
    }

    async onClose() {
        this.contentEl.empty();
    }

    async loadAndRender() {
        this.files = await this.indexer.getAllIndexedFiles();
        this.sortFiles();
        this.totalPages = Math.ceil(this.files.length / this.notesPerPage);
        this.render();
    }
    
    private sortFiles() {
        this.files.sort((a, b) => {
            switch (this.currentSort) {
                case 'size': return b.size - a.size;
                case 'created': return b.created.getTime() - a.created.getTime();
                case 'modified': return b.modified.getTime() - a.modified.getTime();
                case 'quality_score': 
                    const scoreA = a.metadata?.quality_score ?? 0;
                    const scoreB = b.metadata?.quality_score ?? 0;
                    return scoreB - scoreA;
                case 'path':
                default:
                    return a.path.localeCompare(b.path);
            }
        });
    }

    render() {
        this.contentEl.empty();

        // Header and controls
        const headerEl = this.contentEl.createDiv('vcai-browser-header');
        headerEl.createEl('h2', { text: 'Visual Browser' });
        
        const controlsEl = headerEl.createDiv('vcai-browser-controls');
        const sortDropdown = controlsEl.createEl('select');
        const sortOptions: Array<'path' | 'size' | 'created' | 'modified' | 'quality_score'> = ['path', 'size', 'created', 'modified', 'quality_score'];
        sortOptions.forEach(opt => {
            const optionEl = sortDropdown.createEl('option', { text: `Sort by ${opt.replace('_', ' ')}`, value: opt });
            if (opt === this.currentSort) optionEl.selected = true;
        });
        sortDropdown.onchange = (e) => {
            this.currentSort = (e.target as HTMLSelectElement).value as any;
            this.currentPage = 1;
            this.sortFiles();
            this.render();
        };

        // File list container
        const listContainer = this.contentEl.createDiv('vcai-browser-list');

        const startIndex = (this.currentPage - 1) * this.notesPerPage;
        const endIndex = startIndex + this.notesPerPage;
        const pageFiles = this.files.slice(startIndex, endIndex);

        if (pageFiles.length === 0) {
            listContainer.createEl('p', { text: 'No files found or index is empty. Please run the "Re-index Vault" command.' });
        } else {
            pageFiles.forEach(file => this.renderFileItem(file, listContainer));
        }

        // Pagination
        this.renderPagination(this.contentEl.createDiv('vcai-browser-pagination'));
    }
    
    private renderFileItem(file: IndexedFile, container: HTMLElement) {
        const itemEl = container.createDiv('vcai-browser-item');
        
        itemEl.createEl('div', { text: file.path, cls: 'vcai-item-path' }).onClickEvent(async () => {
            const abstractFile = this.app.vault.getAbstractFileByPath(file.path);
            if (abstractFile instanceof TFile) {
                await this.app.workspace.getLeaf().openFile(abstractFile);
            }
        });

        const metaEl = itemEl.createDiv('vcai-item-meta');
        metaEl.createSpan({ text: `Quality: ${file.metadata?.quality_score || 'N/A'}` });
        metaEl.createSpan({ text: `Status: ${file.metadata?.status || 'N/A'}` });
        metaEl.createSpan({ text: `Size: ${(file.size / 1024).toFixed(1)}kb` });
        
        if (file.metadata?.summary) {
            itemEl.createEl('p', { text: file.metadata.summary, cls: 'vcai-item-summary' });
        }
    }

    private renderPagination(container: HTMLElement) {
        if (this.totalPages <= 1) return;

        const prevButton = container.createEl('button', { text: 'Previous' });
        prevButton.disabled = this.currentPage === 1;
        prevButton.onClickEvent(() => {
            if (this.currentPage > 1) {
                this.currentPage--;
                this.render();
            }
        });
        
        container.createSpan({ text: `Page ${this.currentPage} of ${this.totalPages}` });

        const nextButton = container.createEl('button', { text: 'Next' });
        nextButton.disabled = this.currentPage === this.totalPages;
        nextButton.onClickEvent(() => {
            if (this.currentPage < this.totalPages) {
                this.currentPage++;
                this.render();
            }
        });
    }
}
