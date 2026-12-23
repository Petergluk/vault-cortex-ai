// vault-cortex-ai/src/indexer.ts
// v4.0.0 @ 2025-11-20 11:00:00

/**
 * @file indexer.ts
 * @description Управляет кэшем метаданных файлов хранилища на диске и в памяти.
 * @module indexer
 * 
 * @changelog
 * - 4.0.0 (2025-11-20): [REFACTOR/STABILITY] Strengthened AsyncLock usage across all index-mutating methods to ensure atomicity and prevent race conditions. Added stale file cleanup on load.
 * - 3.9.8 (2025-11-18): [FIX/CRITICAL] Made `processCorpus` asynchronous and removed JSON formatting during save to mitigate UI freezing and `Invalid string length` error on large indices.
 * - 3.9.7 (2025-11-18): [FIX/CRITICAL] Updated EventEmitter import to VaultCortexEventEmitter to resolve bundler conflict.
 */

import { Logger } from './utils/logger';
import { App, TFile, Notice, CachedMetadata } from 'obsidian';
import { VaultCortexSettings } from './settings';
import { ProcessingDashboardView } from './dashboard';
import { calculateHash as sharedCalculateHash, sleep as sharedSleep } from './utils/helpers';
import { shouldSkipSystemPath } from './utils/promptHelpers';
import { computeAverageMatchedSimilarity } from './utils/duplicateHelpers';
import { AsyncLock } from './utils/AsyncLock';
import VaultCortex from './main';
import { VaultCortexEventEmitter } from './utils/EventEmitter';

export interface FileMetadata {
    suggested_path?: string;
    tags?: string[];
    content_type?: string;
    status?: string;
    project?: string;
    quality_score?: number;
    sense_id?: string;
    summary?: string;
    embedding?: number[];
    processed_date?: string;
    ai_model?: string;
    category?: string;
    cluster_id?: number;
}

export interface IndexedFile {
    path: string;
    contentHash: string;
    size: number;
    bodyLength?: number;
    modified: Date;
    created: Date;
    metadata?: FileMetadata;
    content?: string;
}

export interface VaultIndex {
    version: string;
    indexed_at: string;
    stats: { total_files: number; with_ai_metadata: number; unique_tags: number; };
    files: IndexedFile[];
    embeddings: Record<string, number[]>;
}

export class VaultIndexer {
    private app: App;
    private settings: VaultCortexSettings;
    private index: VaultIndex | null = null;
    private indexPath: string;
    private embeddingsPath: string;
    private embeddingsDirty: boolean = false;
    private saveTimer: ReturnType<typeof setTimeout> | null = null;
    private lock: AsyncLock;
    private pluginEvents: VaultCortexEventEmitter;

    constructor(app: App, settings: VaultCortexSettings, events: VaultCortexEventEmitter) {
        this.app = app;
        this.settings = settings;
        const baseDir = `${this.app.vault.configDir}/plugins/vault-cortex-ai`;
        this.indexPath = `${baseDir}/metadata_cache.json`;
        this.embeddingsPath = `${baseDir}/embeddings_cache.json`;
        this.lock = new AsyncLock();
        this.pluginEvents = events;
    }

    private sleep(ms: number): Promise<void> { return sharedSleep(ms); }

    async reindexVault(force: boolean = false, dashboard?: ProcessingDashboardView): Promise<void> {
        if (!force && this.index && this.index.files.length > 0) {
            Logger.info('Vault Cortex AI: Индекс уже загружен. Пропуск полной переиндексации.');
            if (dashboard) dashboard.addLogMessage("Индекс уже в актуальном состоянии. Пропуск.");
            return;
        }

        const release = await this.lock.acquire();
        try {
            Logger.info('Vault Cortex AI: Начинаю переиндексацию хранилища...');
            const startTime = Date.now();
            const files = this.app.vault.getMarkdownFiles().filter(f => !this.shouldSkipFile(f));
            const totalFiles = files.length;
            const CHUNK_SIZE = 50;

            if (dashboard) {
                dashboard.addLogMessage(`Найдено ${totalFiles} файлов для индексации.`);
                dashboard.updateProgress(0, totalFiles * 2.5);
            }

            let indexedFiles: IndexedFile[] = [];
            const embeddings: Record<string, number[]> = {};

            for (let i = 0; i < totalFiles; i++) {
                const file = files[i];
                try {
                    const indexed = await this.indexFile(file);
                    if (indexed) {
                        indexedFiles.push(indexed);
                        if (indexed.metadata?.sense_id && indexed.metadata?.embedding) {
                            const plainSenseId = this.extractPlainSenseId(indexed.metadata.sense_id) || indexed.metadata.sense_id;
                            embeddings[plainSenseId] = indexed.metadata.embedding;
                            delete indexed.metadata.embedding;
                        }
                    }
                } catch (error) { Logger.error(`[Indexer] Ошибка индексации ${file.path}:`, error); }

                if (i % CHUNK_SIZE === 0) {
                    if (dashboard) {
                        dashboard.setTitle(`Этап 2/4: Индексация заметок и векторов... (${Math.round((i / totalFiles) * 100)}%)`);
                        dashboard.updateProgress(totalFiles * 1.5 + i, totalFiles * 2.5);
                    }
                    await this.sleep(0);
                }
            }

            const stats = this.calculateStats(indexedFiles);
            this.index = {
                version: '4.0.0',
                indexed_at: new Date().toISOString(),
                stats,
                files: indexedFiles,
                embeddings: { ...(this.index?.embeddings || {}), ...embeddings }
            };
            this.embeddingsDirty = true;

            await this._saveIndexInternal();
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            if (dashboard) dashboard.addLogMessage(`Индексация завершена за ${elapsed}с.`);
            Logger.info(`Vault Cortex AI: Индексация завершена. Обработано ${indexedFiles.length} файлов за ${elapsed}с.`);
        } finally {
            release();
        }
    }

    public async applyClusteringResult(filePathToClusterId: Map<string, number>): Promise<void> {
        const release = await this.lock.acquire();
        try {
            if (!this.index) { Logger.error('[Indexer] Cannot apply clustering result: index not loaded.'); return; }
            this.index.files.forEach(file => {
                const clusterId = filePathToClusterId.get(file.path);
                if (clusterId !== undefined) {
                    if (!file.metadata) file.metadata = {};
                    file.metadata.cluster_id = clusterId;
                } else {
                    if (file.metadata?.cluster_id !== undefined) { delete file.metadata.cluster_id; }
                }
            });
            await this._saveIndexInternal();
            Logger.info(`[Indexer] Результаты кластеризации применены к ${filePathToClusterId.size} файлам в индексе.`);
        } finally {
            release();
        }
    }

    async indexFile(file: TFile): Promise<IndexedFile | null> {
        try {
            // In Semantic mode, content is primarily parsed for hashing, vector applies via AI
            const content = await this.app.vault.cachedRead(file);
            const cache = this.app.metadataCache.getFileCache(file);
            const metadata = this.extractMetadata(cache);
            const contentHash = this.calculateHash(content);
            let previewContent = content;
            const yamlMatch = content.match(/^---\n[\s\S]*?\n---\n/);
            if (yamlMatch) {
                previewContent = content.substring(yamlMatch[0].length);
            }
            const fullBody = previewContent.trim();
            const bodyLength = fullBody.length;
            previewContent = fullBody.slice(0, 1000);

            return { path: file.path, contentHash, size: content.length, bodyLength, modified: new Date(file.stat.mtime), created: new Date(file.stat.ctime), metadata, content: previewContent };
        } catch (e) {
            const err = e as Error & { code?: string };
            if (err.name === 'YAMLParseError') { Logger.warn(`[Indexer] Пропущен файл с некорректным YAML: ${file.path}. Ошибка: ${err.message}`); return null; }
            if (err.code === 'ENOENT' || /ENOENT/i.test(err.message || '')) { Logger.warn(`[Indexer] Файл уже недоступен (пропущен): ${file.path}`); return null; }
            Logger.error(`[Indexer] Не удалось проиндексировать файл ${file.path}:`, e); throw e;
        }
    }

    private cleanTerm(term: any): string | undefined {
        if (typeof term !== 'string') return undefined;
        // Remove common AI artifacts like "Status:", "Project:", quotes, or markdown bolding
        let cleaned = term.replace(/^(Статус|Тип|Проект|Status|Type|Project|Analysis Report|Catégorie)[\s\:\-]+/i, '');
        cleaned = cleaned.replace(/[*"`']/g, '').trim();
        return cleaned.length > 0 ? cleaned : undefined;
    }

    private extractMetadata(cache: CachedMetadata | null): FileMetadata | undefined {
        const fm = cache?.frontmatter;
        if (!fm) return undefined;
        const metadata: FileMetadata = {
            suggested_path: fm.suggested_path,
            tags: this.normalizeTags(fm.tags),
            content_type: this.cleanTerm(fm.content_type),
            status: this.cleanTerm(fm.status),
            project: this.cleanTerm(fm.project),
            quality_score: typeof fm.quality_score === 'number' ? fm.quality_score : undefined,
            sense_id: fm.sense_id || fm.Sense_ID,
            summary: fm.summary,
            processed_date: fm.processed_date,
            ai_model: fm.ai_model,
            cluster_id: typeof fm.cluster_id === 'number' ? fm.cluster_id : undefined,
        };
        Object.keys(metadata).forEach(key => { if (metadata[key as keyof FileMetadata] === undefined || metadata[key as keyof FileMetadata] === null) { delete metadata[key as keyof FileMetadata]; } });
        return Object.keys(metadata).length > 0 ? metadata : undefined;
    }

    async getTaxonomyTermCounts(): Promise<Map<'contentTypes' | 'statuses' | 'projects' | 'tags', Map<string, number>>> {
        if (!this.index) await this.loadIndex();
        if (!this.index) return new Map();
        type TermMapKey = 'contentTypes' | 'statuses' | 'projects' | 'tags';
        const termCounts: Map<TermMapKey, Map<string, number>> = new Map([['contentTypes', new Map()], ['statuses', new Map()], ['projects', new Map()], ['tags', new Map()],]);
        const updateCount = (key: TermMapKey, term: string) => { const map = termCounts.get(key)!; map.set(term, (map.get(term) || 0) + 1); };
        this.index.files.forEach(file => {
            const md = file.metadata; if (!md) return;
            if (md.content_type) { updateCount('contentTypes', md.content_type); }
            if (md.status) { updateCount('statuses', md.status); }
            if (md.project) { updateCount('projects', md.project); }
            if (md.tags) { md.tags.forEach(tag => { updateCount('tags', tag); }); }
        });
        return termCounts;
    }

    async updateFileIndexAfterAI(file: TFile, vector: number[] | null, metadata: Partial<FileMetadata>): Promise<void> {
        const release = await this.lock.acquire();
        try {
            if (!this.index) await this.loadIndex();
            if (!this.index) throw new Error('Не удалось загрузить индекс для обновления после AI-обработки.');
            const fileIndex = this.index.files.findIndex(f => f.path === file.path);
            const plainSenseId = metadata.sense_id ? (this.extractPlainSenseId(metadata.sense_id) || metadata.sense_id) : null;
            if (plainSenseId && vector) { this.index.embeddings[plainSenseId] = vector; this.embeddingsDirty = true; }
            const newIndexedFile = await this.indexFile(file);
            if (newIndexedFile) {
                newIndexedFile.metadata = { ...newIndexedFile.metadata, ...metadata };
                if (fileIndex !== -1) { this.index.files[fileIndex] = newIndexedFile; }
                else { this.index.files.push(newIndexedFile); }
            } else if (fileIndex !== -1) {
                this.index.files.splice(fileIndex, 1);
            }
            this.index.stats = this.calculateStats(this.index.files);
            this.scheduleSave();
        } finally {
            release();
        }
    }

    async updateFileMetadata(filePath: string, metadata: FileMetadata): Promise<void> {
        const release = await this.lock.acquire();
        try {
            if (!this.index) await this.loadIndex();
            if (!this.index) throw new Error('Не удалось загрузить индекс для обновления.');
            const fileIndex = this.index.files.findIndex(f => f.path === filePath);
            if (metadata.sense_id && metadata.embedding) {
                const plainSenseId = this.extractPlainSenseId(metadata.sense_id) || metadata.sense_id;
                this.index.embeddings[plainSenseId] = metadata.embedding;
                this.embeddingsDirty = true;
                delete metadata.embedding;
            }
            if (fileIndex !== -1) { this.index.files[fileIndex].metadata = { ...this.index.files[fileIndex].metadata, ...metadata }; }
            else {
                const file = this.app.vault.getAbstractFileByPath(filePath) as TFile;
                if (file) {
                    const newIndexedFile = await this.indexFile(file);
                    if (newIndexedFile) { newIndexedFile.metadata = metadata; this.index.files.push(newIndexedFile); }
                }
            }
            this.index.stats = this.calculateStats(this.index.files);
            this.scheduleSave();
        } finally {
            release();
        }
    }

    async updateSingleFileIndex(file: TFile): Promise<void> {
        const release = await this.lock.acquire();
        try {
            if (!this.index) await this.loadIndex();
            if (!this.index) { Logger.error('[Indexer] Не удалось загрузить индекс для обновления.'); return; }
            const fileIndex = this.index.files.findIndex(f => f.path === file.path);
            if (this.shouldSkipFile(file)) {
                if (fileIndex !== -1) { this.index.files.splice(fileIndex, 1); }
            } else {
                const newIndexedData = await this.indexFile(file);
                if (newIndexedData) {
                    if (fileIndex !== -1) { this.index.files[fileIndex] = newIndexedData; }
                    else { this.index.files.push(newIndexedData); }
                } else if (fileIndex !== -1) {
                    this.index.files.splice(fileIndex, 1);
                }
            }
            this.index.stats = this.calculateStats(this.index.files);
            this.scheduleSave();
        } finally {
            release();
        }
    }

    async getFilesWithEmbeddings(): Promise<Array<{ file: IndexedFile, vector: number[] }>> {
        if (!this.index) await this.loadIndex();
        if (!this.index) return [];
        const result: Array<{ file: IndexedFile, vector: number[] }> = [];
        this.index.files.forEach(file => {
            if (file.metadata?.sense_id) {
                const plainId = this.extractPlainSenseId(file.metadata.sense_id);
                if (plainId && this.index!.embeddings[plainId]) {
                    result.push({ file, vector: this.index!.embeddings[plainId] });
                }
            }
        });
        return result;
    }

    async findSimilarFiles(senseId: string, threshold: number = 0.75, topN: number = 10): Promise<Array<{ file: IndexedFile, similarity: number }>> {
        if (!this.index) await this.loadIndex();
        const plainSenseId = this.extractPlainSenseId(senseId) || senseId;
        if (!this.index || !this.index.embeddings[plainSenseId]) { return []; }
        const targetVector = this.index.embeddings[plainSenseId];
        const similarities: Array<{ file: IndexedFile, similarity: number }> = [];
        for (const file of this.index.files) {
            if (!file.metadata?.sense_id) continue;
            const candidateSenseId = this.extractPlainSenseId(file.metadata.sense_id) || file.metadata.sense_id;
            if (candidateSenseId === plainSenseId) continue;
            const candidateVector = this.index.embeddings[candidateSenseId];
            if (!candidateVector) continue;
            const similarity = this.cosineSimilarity(targetVector, candidateVector);
            if (similarity >= threshold) { similarities.push({ file, similarity }); }
        }
        similarities.sort((a, b) => b.similarity - a.similarity);
        return similarities.slice(0, topN);
    }

    public async findDuplicateGroups(threshold: number): Promise<Array<{ files: IndexedFile[], averageSimilarity: number }>> {
        if (!this.index) await this.loadIndex();
        if (!this.index) return [];
        const notice = new Notice('Сравниваю файлы...', 0);
        try {
            const filesWithEmbeddings = this.index.files.filter(f => {
                if (!f.metadata?.sense_id) return false;
                if (!(this.app.vault.getAbstractFileByPath(f.path) instanceof TFile)) return false;
                const plainId = this.extractPlainSenseId(f.metadata.sense_id);
                return !!plainId && !!this.index?.embeddings[plainId];
            });
            const groups: Map<string, Set<string>> = new Map();
            const similarities: Map<string, number> = new Map();
            const fileByPath = new Map(filesWithEmbeddings.map(f => [f.path, f]));
            for (let i = 0; i < filesWithEmbeddings.length; i++) {
                if (i > 0 && i % 100 === 0) await this.sleep(0);
                for (let j = i + 1; j < filesWithEmbeddings.length; j++) {
                    const file1 = filesWithEmbeddings[i]; const file2 = filesWithEmbeddings[j];
                    const id1 = this.extractPlainSenseId(file1.metadata!.sense_id!)!; const id2 = this.extractPlainSenseId(file2.metadata!.sense_id!)!;
                    const vec1 = this.index.embeddings[id1]; const vec2 = this.index.embeddings[id2];
                    if (!vec1 || !vec2) continue;
                    const similarity = this.cosineSimilarity(vec1, vec2);
                    if (similarity >= threshold) {
                        const key = `${file1.path}|${file2.path}`; similarities.set(key, similarity);
                        let group1 = groups.get(file1.path); let group2 = groups.get(file2.path);
                        if (!group1 && !group2) { const newGroup = new Set([file1.path, file2.path]); groups.set(file1.path, newGroup); groups.set(file2.path, newGroup); }
                        else if (group1 && !group2) { group1.add(file2.path); groups.set(file2.path, group1); }
                        else if (!group1 && group2) { group2.add(file1.path); groups.set(file2.path, group2); }
                        else if (group1 && group2 && group1 !== group2) { group2.forEach(path => { group1!.add(path); groups.set(path, group1!); }); }
                    }
                }
            }
            const uniqueGroups = new Set(groups.values());
            const result: Array<{ files: IndexedFile[], averageSimilarity: number }> = [];
            uniqueGroups.forEach(groupPaths => {
                const groupFiles = Array.from(groupPaths).map(path => fileByPath.get(path)!).filter(Boolean);
                const averageSimilarity = computeAverageMatchedSimilarity(Array.from(groupPaths), similarities);
                result.push({ files: groupFiles, averageSimilarity });
            });
            return result.sort((a, b) => b.averageSimilarity - a.averageSimilarity);
        } finally {
            notice.hide();
        }
    }

    private cosineSimilarity(vecA: number[], vecB: number[]): number {
        if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
        let dotProduct = 0; let normA = 0; let normB = 0;
        for (let i = 0; i < vecA.length; i++) { dotProduct += vecA[i] * vecB[i]; normA += vecA[i] * vecA[i]; normB += vecB[i] * vecB[i]; }
        if (normA === 0 || normB === 0) return 0;
        return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
    }

    public async removeFilesFromIndex(paths: string[]): Promise<number> {
        if (!paths || paths.length === 0) return 0;
        const release = await this.lock.acquire();
        try {
            if (!this.index) await this.loadIndex();
            if (!this.index) return 0;
            const toRemove = new Set(paths);
            const before = this.index.files.length;
            this.index.files = this.index.files.filter(f => !toRemove.has(f.path));
            const removed = before - this.index.files.length;
            if (removed > 0) {
                this.index.stats = this.calculateStats(this.index.files);
                await this._saveIndexInternal();
            }
            return removed;
        } finally {
            release();
        }
    }

    public async renameFilesInIndex(renames: Array<{ oldPath: string; newPath: string }>): Promise<number> {
        if (!renames || renames.length === 0) return 0;
        const release = await this.lock.acquire();
        try {
            if (!this.index) await this.loadIndex();
            if (!this.index) return 0;
            const renameMap = new Map(renames.map(r => [r.oldPath, r.newPath]));
            let changed = 0;
            for (const entry of this.index.files) {
                const nextPath = renameMap.get(entry.path);
                if (nextPath && nextPath !== entry.path) {
                    entry.path = nextPath;
                    changed++;
                }
            }
            if (changed > 0) {
                await this._saveIndexInternal();
            }
            return changed;
        } finally {
            release();
        }
    }

    async getAllIndexedFiles(): Promise<IndexedFile[]> {
        if (!this.index) await this.loadIndex();
        if (!this.index) return [];
        // Never expose ghost entries whose files no longer exist in the vault.
        return this.index.files.filter(f => this.app.vault.getAbstractFileByPath(f.path) instanceof TFile);
    }
    private shouldSkipFile(file: TFile): boolean { return shouldSkipSystemPath(file.path, this.settings.excludeFolders); }
    public extractPlainSenseId(senseId: string | undefined | null): string | null {
        if (!senseId) return null;
        if (senseId.startsWith('sid-')) return senseId;
        const match = senseId.match(/\[.*?\]\(obsidian:\/\/vault-cortex-ai\?(?:action|cmd)=similar&sense_id=(sid-[^\s&\)]+)(?:&[^)]*)?\)/);
        return match ? match[1] : null;
    }

    public hasEmbedding(senseId: string | undefined | null): boolean {
        if (!senseId || !this.index?.embeddings) return false;
        const plainId = this.extractPlainSenseId(senseId) || senseId;
        const vec = this.index.embeddings[plainId];
        return Array.isArray(vec) && vec.length > 0;
    }

    public async getEmbeddingStats(): Promise<{
        totalFiles: number;
        withAiMetadata: number;
        withSenseIdLink: number;
        withVector: number;
        missingVectors: number;
        totalVectorsInCache: number;
    }> {
        if (!this.index) await this.loadIndex();
        const files = this.index?.files || [];
        const embeddings = this.index?.embeddings || {};
        let withSenseIdLink = 0;
        let withVector = 0;
        for (const file of files) {
            const rawSenseId = file.metadata?.sense_id;
            if (!rawSenseId) continue;
            withSenseIdLink++;
            const plainId = this.extractPlainSenseId(rawSenseId) || rawSenseId;
            const vec = embeddings[plainId];
            if (Array.isArray(vec) && vec.length > 0) {
                withVector++;
            }
        }
        const totalVectorsInCache = Object.values(embeddings).filter(v => Array.isArray(v) && v.length > 0).length;
        return {
            totalFiles: files.length,
            withAiMetadata: this.index?.stats?.with_ai_metadata || 0,
            withSenseIdLink,
            withVector,
            missingVectors: Math.max(0, withSenseIdLink - withVector),
            totalVectorsInCache,
        };
    }

    public stripYamlFrontmatter(content: string): string {
        if (!content.startsWith('---')) return content;
        const endOfYaml = content.indexOf('---', 3);
        if (endOfYaml === -1) return content;
        return content.substring(endOfYaml + 3).trim();
    }
    public normalizeTags(rawTags: unknown): string[] | undefined {
        if (!rawTags) return undefined; let tagsArray: string[] = [];
        if (typeof rawTags === 'string') { tagsArray = rawTags.split(','); }
        else if (Array.isArray(rawTags)) { tagsArray = rawTags.map(String); }
        else { return undefined; }
        const cleanedTags = tagsArray.map(tag => tag.trim().replace(/^#/, '').replace(/\s+/g, '_')).filter(tag => tag.length > 0);
        return cleanedTags.length > 0 ? cleanedTags : undefined;
    }
    private calculateHash(content: string): string { return sharedCalculateHash(content); }
    private calculateStats(files: IndexedFile[]): VaultIndex['stats'] { const uniqueTags = new Set<string>(); let withAiMetadata = 0; files.forEach(file => { if (file.metadata?.sense_id || file.metadata?.suggested_path) { withAiMetadata++; } file.metadata?.tags?.forEach(tag => uniqueTags.add(tag)); }); return { total_files: files.length, with_ai_metadata: withAiMetadata, unique_tags: uniqueTags.size }; }

    public async loadIndex(): Promise<void> {
        const release = await this.lock.acquire();
        try {
            if (await this.app.vault.adapter.exists(this.indexPath)) {
                const content = await this.app.vault.adapter.read(this.indexPath);
                this.index = JSON.parse(content);
                if (this.index) {
                    if (await this.app.vault.adapter.exists(this.embeddingsPath)) {
                        try {
                            const embContent = await this.app.vault.adapter.read(this.embeddingsPath);
                            this.index.embeddings = JSON.parse(embContent) || {};
                        } catch (embErr) {
                            Logger.error('Vault Cortex AI: Failed to load embeddings cache:', embErr);
                            this.index.embeddings = this.index.embeddings || {};
                        }
                    } else if (this.index.embeddings && Object.keys(this.index.embeddings).length > 0) {
                        this.embeddingsDirty = true;
                        await this._saveIndexInternal();
                    } else {
                        this.index.embeddings = {};
                    }
                    this.index.files.forEach(file => { file.modified = new Date(file.modified); file.created = new Date(file.created); });

                    const initialCount = this.index.files.length;
                    this.index.files = this.index.files.filter(file => this.app.vault.getAbstractFileByPath(file.path) instanceof TFile);
                    const deletedCount = initialCount - this.index.files.length;
                    if (deletedCount > 0) {
                        Logger.info(`[Indexer] Cleaned up ${deletedCount} stale file entries from the index.`);
                        this.index.stats = this.calculateStats(this.index.files);
                        await this._saveIndexInternal();
                    }
                }
            } else {
                this.index = { version: '4.0.0', indexed_at: new Date().toISOString(), stats: { total_files: 0, with_ai_metadata: 0, unique_tags: 0 }, files: [], embeddings: {} };
            }
        } catch (error) {
            Logger.error('Vault Cortex AI: Failed to load index:', error);
            this.index = null;
        } finally {
            release();
        }
    }

    private scheduleSave(delayMs: number = 1500): void {
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
        }
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            this.saveIndex().catch(err => Logger.error('Vault Cortex AI: Debounced save failed:', err));
        }, delayMs);
    }

    private async _saveIndexInternal(): Promise<void> {
        if (!this.index) return;
        try {
            const { embeddings, ...metadataOnly } = this.index;
            await this.app.vault.adapter.write(this.indexPath, JSON.stringify(metadataOnly));
            if (this.embeddingsDirty) {
                await this.app.vault.adapter.write(this.embeddingsPath, JSON.stringify(embeddings || {}));
                this.embeddingsDirty = false;
            }
            this.pluginEvents.emit(VaultCortex.EVENT_INDEX_UPDATED);
        } catch (error) {
            Logger.error('Vault Cortex AI: Не удалось сохранить кэш индекса:', error);
            new Notice('Не удалось сохранить кэш индекса: ' + (error as Error).message);
        }
    }

    public async saveIndex(): Promise<void> {
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        const release = await this.lock.acquire();
        try {
            await this._saveIndexInternal();
        } finally {
            release();
        }
    }
    async getStats(): Promise<VaultIndex['stats']> { if (!this.index) await this.loadIndex(); return this.index?.stats || { total_files: 0, with_ai_metadata: 0, unique_tags: 0 }; }
}
