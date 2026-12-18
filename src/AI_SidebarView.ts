// vault-cortex-ai/src/AI_SidebarView.ts
// v1.2.0 @ 2025-11-20 11:00:00
/**
 * @file AI_SidebarView.ts
 * @description Реализует боковую панель, отображающую метаданные, предложения по рубрикации и списки похожих файлов (семантический и лексический).
 * @module AI_SidebarView
 * 
 * @changelog
 * - 1.2.0 (2025-11-20): [FEATURE/SYNC] Implemented automatic view refresh on global index updates to ensure data is always current.
 * - 1.1.3 (2025-11-18): [FIX/CRITICAL] Updated EventEmitter import to VaultCortexEventEmitter to resolve bundler conflict.
 * - 1.1.2 (2025-11-18): [FEATURE/SYNC] Subscribed to the global index update event for automatic metadata refresh.
 */

import { ItemView, WorkspaceLeaf, TFile, MarkdownRenderer, Notice, normalizePath } from 'obsidian';
import { VaultIndexer, IndexedFile } from './indexer';
import { AIEnrichmentEngine } from './engine';
import { VIEW_TYPE_AI_SIDEBAR } from './browser/types';
import VaultCortex from './main';
import { VaultCortexEventEmitter } from './utils/EventEmitter';
import { sanitizeVaultFolderPath } from './utils/pathUtils';

export { VIEW_TYPE_AI_SIDEBAR };

/**
 * @interface SimilarFileLink
 * @description Structure for displaying a similar file with its score.
 */
interface SimilarFileLink {
    path: string;
    similarity: number;
    searchType: 'lexical' | 'semantic';
}

/**
 * @class AISidebarView
 * @description The main view class for the AI Metadata Sidebar, providing 'Dynamic Context' for the active file.
 */
export class AISidebarView extends ItemView {
    private file: TFile | null = null;
    private metadataContainer!: HTMLElement;
    private similarFilesContainer!: HTMLElement;
    private engine: AIEnrichmentEngine;
    private indexer: VaultIndexer;
    private events: VaultCortexEventEmitter;

    constructor(leaf: WorkspaceLeaf, engine: AIEnrichmentEngine, indexer: VaultIndexer, events: VaultCortexEventEmitter) {
        super(leaf);
        this.engine = engine;
        this.indexer = indexer;
        this.events = events;
        this.registerIndexUpdateListener();
    }
    
    private registerIndexUpdateListener() {
        this.events.on(VaultCortex.EVENT_INDEX_UPDATED, this.handleIndexUpdate);
    }
    
    private handleIndexUpdate = () => {
        if (this.file) {
            this.render(); 
        }
    }

    getViewType(): string { return VIEW_TYPE_AI_SIDEBAR; }
    getDisplayText(): string { return 'AI Cortex Sidebar'; }
    getIcon(): string { return 'brain-circuit'; }

    async onOpen() {
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        container.addClass('vcai-ai-sidebar');

        this.metadataContainer = container.createDiv('vcai-metadata-container');
        this.similarFilesContainer = container.createDiv('vcai-similar-files-container');

        this.addStyles();
    }
    
    async onClose(): Promise<void> {
        this.events.off(VaultCortex.EVENT_INDEX_UPDATED, this.handleIndexUpdate);
    }
    
    public async setActiveFile(file: TFile | null) {
        this.file = file;
        this.render();
    }

    private async render() {
        this.metadataContainer.empty();
        this.similarFilesContainer.empty();

        if (!this.file) {
            this.metadataContainer.createEl('p', { text: 'Нет активного файла для анализа.' });
            return;
        }

        this.metadataContainer.createEl('h3', { text: this.file.basename });
        this.metadataContainer.createEl('p', { text: `Путь: ${this.file.path}`, cls: 'vcai-file-path' });
        
        const indexedFile = await this.indexer.indexFile(this.file); 
        
        if (!indexedFile || !indexedFile.metadata) {
            this.metadataContainer.createEl('p', { text: 'Метаданные не найдены. Запустите анализ файла.' });
            this.renderSimilarFiles(indexedFile); 
            return;
        }

        this.renderMetadata(indexedFile);
        this.renderSuggestions(indexedFile);
        this.renderSimilarFiles(indexedFile);
    }
    
    private renderMetadata(indexedFile: IndexedFile) {
        const { metadata } = indexedFile;
        const metaEl = this.metadataContainer.createDiv('vcai-current-metadata');
        metaEl.createEl('h4', { text: 'Текущие Координаты Смысла' });
        
        const list = metaEl.createEl('ul');
        const addListItem = (key: keyof NonNullable<IndexedFile['metadata']>, label: string) => {
            if (metadata && metadata[key] !== undefined) {
                const rawVal = metadata[key];
                const value = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal);
                const li = list.createEl('li');
                li.createSpan({ text: `${label}: `, cls: 'vcai-meta-label' });
                li.createSpan({ text: value });
            }
        };

        addListItem('content_type', 'Тип');
        addListItem('status', 'Статус');
        addListItem('project', 'Проект');
        addListItem('quality_score', 'Качество');
        addListItem('tags', 'Теги');
        addListItem('summary', 'Резюме');
        
        if (metadata?.sense_id) {
            const senseIdEl = list.createEl('li');
            senseIdEl.createSpan({ text: 'Sense ID: ', cls: 'vcai-meta-label' });
            MarkdownRenderer.render(this.app, metadata.sense_id, senseIdEl, this.file?.path || '', this);
        }
    }

    private renderSuggestions(indexedFile: IndexedFile) {
        const { metadata } = indexedFile;
        if (metadata?.suggested_path) {
            const suggestEl = this.metadataContainer.createDiv('vcai-suggestion-panel mod-cta');
            suggestEl.createEl('h4', { text: 'AI Предложение (Рубрикация)' });
            suggestEl.createEl('p', { text: `Переместить в: `, cls: 'vcai-suggest-label' })
                     .createEl('strong', { text: metadata.suggested_path });

            const buttonGroup = suggestEl.createDiv('vcai-suggestion-actions');
            buttonGroup.createEl('button', { text: '✅ Принять' }).onClickEvent(async () => this.handleAcceptSuggestion(indexedFile));
            buttonGroup.createEl('button', { text: '❌ Отклонить', cls: 'mod-warning' }).onClickEvent(async () => this.handleRejectSuggestion(indexedFile));
        }
    }

    private async renderSimilarFiles(indexedFile: IndexedFile | null) {
        this.similarFilesContainer.createEl('h3', { text: '🔍 Похожие Заметки (Динамический Контекст)' });
        
        const localSearch = this.similarFilesContainer.createDiv('vcai-search-group');
        const localH4 = localSearch.createEl('h4', { text: 'По терминам (Локальный TF-IDF)' });
        localH4.setAttribute('title', 'Поиск по ключевым словам и их весу в хранилище (TF-IDF). Мгновенно, но ищет лексическую схожесть.');
        
        const semanticSearch = this.similarFilesContainer.createDiv('vcai-search-group');
        const semanticH4 = semanticSearch.createEl('h4', { text: 'Семантически (Sense ID)' });
        semanticH4.setAttribute('title', 'Поиск по смыслу и концепции (Embedding). Требует Sense ID (AI-анализ).');

        if (!this.file) return;

        // 1. Lexical Search (Local)
        const lexicalFiles = await this.indexer.findLexicallySimilarFiles(this.file.path, 0.1, 5);
        this.renderSimilarFilesList(localSearch, lexicalFiles, 'lexical');
        
        // 2. Semantic Search (API-based, only if sense_id exists)
        if (indexedFile?.metadata?.sense_id) {
            const plainSenseId = this.indexer.extractPlainSenseId(indexedFile.metadata.sense_id);
            if (plainSenseId) {
                const semanticFiles = await this.indexer.findSimilarFiles(plainSenseId, 0.75, 5);
                this.renderSimilarFilesList(semanticSearch, semanticFiles, 'semantic');
            } else {
                semanticSearch.createEl('p', { text: 'Sense ID некорректен для поиска.' });
            }
        } else {
            semanticSearch.createEl('p', { text: 'Отсутствует Sense ID. Запустите AI-анализ для поиска.' });
        }
    }
    
    private renderSimilarFilesList(container: HTMLElement, files: Array<{file: IndexedFile, similarity: number}>, type: 'lexical' | 'semantic') {
        const list = container.createEl('ul', { cls: 'vcai-similar-list' });
        if (files.length === 0) {
            list.createEl('li', { text: 'Похожих файлов не найдено.' });
            return;
        }

        files.forEach(item => {
            const listItem = list.createEl('li');
            const similarityPercentage = (item.similarity * 100).toFixed(1);
            
            listItem.createEl('a', { text: item.file.path, href: '#' }).onClickEvent(async (e) => { 
                e.preventDefault(); 
                const targetFile = this.app.vault.getAbstractFileByPath(item.file.path); 
                if (targetFile instanceof TFile) { 
                    await this.app.workspace.getLeaf().openFile(targetFile); 
                } 
            });
            listItem.createEl('span', { text: ` (${similarityPercentage}%)`, cls: `vcai-similarity-${type}` });
        });
    }

    private async handleAcceptSuggestion(indexedFile: IndexedFile) {
        const suggestedPath = indexedFile.metadata?.suggested_path;
        if (!suggestedPath || !this.file) return;
        
        const cleanFolder = sanitizeVaultFolderPath(suggestedPath);
        if (!cleanFolder) {
             new Notice(`Ошибка безопасности: Недопустимый путь "${suggestedPath}"`);
             return;
        }
        const safeFolder = normalizePath(cleanFolder);

        const targetFile = this.app.vault.getAbstractFileByPath(indexedFile.path);
        if (!(targetFile instanceof TFile)) { new Notice(`Файл не найден: ${indexedFile.path}`); return; }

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
            this.setActiveFile(null); // Clear panel after move
        } catch (error) {
            new Notice(`Ошибка перемещения: ${(error as Error).message}`);
            console.error(error);
        }
    }

    private async handleRejectSuggestion(indexedFile: IndexedFile) {
        if (!this.file) return;
        const targetFile = this.app.vault.getAbstractFileByPath(indexedFile.path);
        if (!(targetFile instanceof TFile)) { new Notice(`Файл не найден: ${indexedFile.path}`); return; }

        await this.app.fileManager.processFrontMatter(targetFile, fm => delete fm.suggested_path);

        new Notice(`Предложение для ${targetFile.basename} отклонено.`);
        this.setActiveFile(targetFile); 
    }

    private addStyles() {
        const styleId = 'vcai-sidebar-styles'; if (document.getElementById(styleId)) return;
        const style = document.createElement('style'); style.id = styleId;
        style.textContent = `
            .vcai-ai-sidebar { padding: 10px; font-size: 0.9em; }
            .vcai-ai-sidebar h3 { margin-top: 15px; margin-bottom: 5px; font-size: 1.1em; }
            .vcai-ai-sidebar h4 { margin-top: 10px; margin-bottom: 5px; font-size: 1em; color: var(--text-accent); }
            .vcai-file-path { color: var(--text-muted); font-style: italic; margin-bottom: 10px; }
            
            .vcai-current-metadata ul { list-style: none; padding-left: 0; margin: 0; }
            .vcai-current-metadata li { padding: 2px 0; border-bottom: 1px dashed var(--background-modifier-border); display: flex; align-items: baseline; }
            .vcai-meta-label { font-weight: bold; color: var(--text-normal); margin-right: 5px; flex-shrink: 0; }
            .vcai-current-metadata a { text-decoration: none; }
            
            .vcai-suggestion-panel { padding: 10px; border: 1px solid var(--interactive-accent); border-radius: 6px; margin: 15px 0; background-color: var(--background-modifier-success-rgb, 0, 100, 0); }
            .vcai-suggestion-panel h4 { color: white !important; margin-top: 0; }
            .vcai-suggest-label { color: white; margin-bottom: 5px; }
            .vcai-suggestion-panel strong { font-size: 1.1em; color: var(--text-highlight-rgb, 255, 255, 0); display: block; margin-bottom: 10px; }
            .vcai-suggestion-actions button { margin-right: 5px; padding: 4px 8px; }

            .vcai-similar-files-container { margin-top: 20px; padding-top: 10px; border-top: 1px solid var(--background-modifier-border); }
            .vcai-similar-list { list-style: none; padding-left: 0; }
            .vcai-similar-list li { padding: 3px 0; }
            .vcai-similar-list a { color: var(--text-normal); text-decoration: none; }
            .vcai-similar-list a:hover { color: var(--text-accent); }
            .vcai-similarity-semantic { color: var(--text-warning); font-weight: bold; }
            .vcai-similarity-lexical { color: var(--text-info); font-weight: bold; }
            .vcai-search-group { margin-bottom: 15px; }
            .vcai-status-message.mod-error { color: var(--text-error); font-weight: bold; }
            .vcai-status-message.mod-warning { color: var(--text-warning); font-weight: bold; }
            .vcai-status-message.mod-cta { color: var(--interactive-accent); font-weight: bold; }
            .vait-alert-text.mod-warning { color: var(--text-warning); border: 1px solid var(--color-orange); padding: 5px; border-radius: 5px; }
        `; document.head.appendChild(style);
    }
}
