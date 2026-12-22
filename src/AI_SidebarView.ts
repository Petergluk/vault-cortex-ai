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

import { Logger } from './utils/logger';
import { ItemView, WorkspaceLeaf, TFile, MarkdownRenderer, Notice } from 'obsidian';
import { VaultIndexer, IndexedFile } from './indexer';
import { AIEnrichmentEngine } from './engine';
import { VIEW_TYPE_AI_SIDEBAR } from './browser/types';
import VaultCortex from './main';
import { VaultCortexEventEmitter } from './utils/EventEmitter';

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
    private metadataContainer: HTMLElement;
    private similarFilesContainer: HTMLElement;
    private engine: AIEnrichmentEngine;
    private indexer: VaultIndexer;
    private events: VaultCortexEventEmitter;
    private renderSeq: number = 0;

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
    }

    onClose() {
        this.events.off(VaultCortex.EVENT_INDEX_UPDATED, this.handleIndexUpdate);
    }

    public async setActiveFile(file: TFile | null) {
        this.file = file;
        this.render();
    }

    private async render() {
        const seq = ++this.renderSeq;
        this.metadataContainer.empty();
        this.similarFilesContainer.empty();

        if (!this.file) {
            this.metadataContainer.createEl('p', { text: 'Нет активного файла для анализа.' });
            return;
        }

        const currentFile = this.file;
        this.metadataContainer.createEl('h3', { text: currentFile.basename });
        this.metadataContainer.createEl('p', { text: `Путь: ${currentFile.path}`, cls: 'vcai-file-path' });

        const indexedFile = await this.indexer.indexFile(currentFile);
        if (seq !== this.renderSeq) return;

        if (!indexedFile || !indexedFile.metadata) {
            this.metadataContainer.createEl('p', { text: 'Метаданные не найдены. Запустите анализ файла.' });
            await this.renderSimilarFiles(indexedFile, seq);
            return;
        }

        this.renderMetadata(indexedFile);
        this.renderSuggestions(indexedFile);
        await this.renderSimilarFiles(indexedFile, seq);
    }

    private renderMetadata(indexedFile: IndexedFile) {
        const { metadata } = indexedFile;
        const metaEl = this.metadataContainer.createDiv('vcai-current-metadata');
        metaEl.createEl('h4', { text: 'Текущие Координаты Смысла' });

        const list = metaEl.createEl('ul');
        const addListItem = (key: keyof typeof metadata, label: string) => {
            if (metadata && metadata[key]) {
                const value = (metadata[key] instanceof Array) ? (metadata[key] as string[]).join(', ') : String(metadata[key]);
                list.createEl('li').createSpan({ text: `${label}: `, cls: 'vcai-meta-label' }).createSpan({ text: value });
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

    private async renderSimilarFiles(indexedFile: IndexedFile | null, seq: number = this.renderSeq) {
        if (seq !== this.renderSeq) return;
        this.similarFilesContainer.empty();
        this.similarFilesContainer.createEl('h3', { text: '🔍 Похожие Заметки (Динамический Контекст)' });

        const semanticSearch = this.similarFilesContainer.createDiv('vcai-search-group');
        const semanticH4 = semanticSearch.createEl('h4', { text: 'Семантически (Sense ID)' });
        semanticH4.setAttribute('title', 'Поиск по смыслу и концепции (Embedding). Требует Sense ID (AI-анализ).');

        if (!this.file) return;

        // 2. Semantic Search (API-based, only if sense_id exists)
        if (indexedFile?.metadata?.sense_id) {
            const plainSenseId = this.indexer.extractPlainSenseId(indexedFile.metadata.sense_id);
            if (plainSenseId) {
                const semanticFiles = await this.indexer.findSimilarFiles(plainSenseId, 0.75, 5);
                if (seq !== this.renderSeq) return;
                if (semanticFiles.length === 0 && !this.indexer.hasEmbedding(plainSenseId)) {
                    const stats = await this.indexer.getEmbeddingStats();
                    if (seq !== this.renderSeq) return;
                    semanticSearch.createEl('p', {
                        text: `Вектор для этого sense_id отсутствует в локальном индексе (векторов в базе: ${stats.withVector} из ${stats.totalFiles}). Запустите «Шаг 1.5» в Magic Organize.`,
                        cls: 'vcai-missing-vector-note',
                    });
                } else {
                    this.renderSimilarFilesList(semanticSearch, semanticFiles, 'semantic');
                }
            } else {
                semanticSearch.createEl('p', { text: 'Sense ID некорректен для поиска.' });
            }
        } else {
            semanticSearch.createEl('p', { text: 'Отсутствует Sense ID. Запустите AI-анализ для поиска.' });
        }
    }

    private renderSimilarFilesList(container: HTMLElement, files: Array<{ file: IndexedFile, similarity: number }>, type: 'lexical' | 'semantic') {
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

        if (suggestedPath.includes('..') || suggestedPath.startsWith('/')) {
            new Notice(`Ошибка безопасности: Недопустимый путь "${suggestedPath}"`);
            return;
        }

        const targetFile = this.app.vault.getAbstractFileByPath(indexedFile.path);
        if (!(targetFile instanceof TFile)) { new Notice(`Файл не найден: ${indexedFile.path}`); return; }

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
            this.setActiveFile(null); // Clear panel after move
        } catch (error) {
            new Notice(`Ошибка перемещения: ${(error as Error).message}`);
            Logger.error(error);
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
}
