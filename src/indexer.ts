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
 
 import { App, TFile, Notice, CachedMetadata } from 'obsidian';
 import { VaultCortexSettings } from './settings';
 import { TFIDFEngine, TFIDFState } from './TFIDF_Engine';
 import { ProcessingDashboardView } from './dashboard';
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
     modified: Date;
     created: Date;
     metadata?: FileMetadata;
     lexicalVector?: number[];
     content?: string;
 }
 
 export interface VaultIndex {
     version: string;
     indexed_at: string;
     stats: { total_files: number; with_ai_metadata: number; unique_tags: number; };
     files: IndexedFile[];
     embeddings: Record<string, number[]>;
     tfidfState?: TFIDFState;
 }
 
 export class VaultIndexer {
 	private app: App;
 	private settings: VaultCortexSettings;
 	private index: VaultIndex | null = null;
 	private indexPath: string;
    private tfidfEngine: TFIDFEngine;
    private lock: AsyncLock;
    private pluginEvents: VaultCortexEventEmitter;
 	
 	constructor(app: App, settings: VaultCortexSettings, events: VaultCortexEventEmitter) {
 		this.app = app;
 		this.settings = settings;
        this.indexPath = `${this.app.vault.configDir}/plugins/vault-cortex-ai/metadata_cache.json`;
        this.tfidfEngine = new TFIDFEngine();
        this.tfidfEngine.setTokenizerMode(this.settings.tokenizerMode);
        this.lock = new AsyncLock();
        this.pluginEvents = events;
 	}

    private sleep(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }
 	
 	async reindexVault(force: boolean = false, dashboard?: ProcessingDashboardView): Promise<void> {
        this.tfidfEngine.setTokenizerMode(this.settings.tokenizerMode);
        if (!force && this.index && this.index.files.length > 0) {
             console.log('Vault Cortex AI: Индекс уже загружен. Пропуск полной переиндексации.');
             if (dashboard) dashboard.addLogMessage("Индекс уже в актуальном состоянии. Пропуск.");
             return;
        }
 		
        const release = await this.lock.acquire();
        try {
            console.log('Vault Cortex AI: Начинаю переиндексацию хранилища...');
            const startTime = Date.now();
            const files = this.app.vault.getMarkdownFiles().filter(f => !this.shouldSkipFile(f));
            const totalFiles = files.length;
            const CHUNK_SIZE = 50;
            
            if (dashboard) {
                dashboard.addLogMessage(`Найдено ${totalFiles} файлов для индексации.`);
                dashboard.updateProgress(0, totalFiles * 2.5);
            }

            const corpus: { content: string }[] = [];
            for (let i = 0; i < totalFiles; i++) {
                corpus.push({ content: await this.app.vault.cachedRead(files[i]) });
                if (i % CHUNK_SIZE === 0) {
                    if (dashboard) {
                        dashboard.setTitle(`Этап 1/4: Чтение корпуса... (${Math.round((i / totalFiles) * 100)}%)`);
                        dashboard.updateProgress(i, totalFiles * 2.5);
                    }
                    await this.sleep(0); 
                }
            }
            
            if (dashboard) {
                dashboard.setTitle(`Этап 2/4: Обработка корпуса (TF-IDF)...`);
                dashboard.updateProgress(totalFiles, totalFiles * 2.5);
            }

            await this.tfidfEngine.processCorpus(corpus);

            let indexedFiles: IndexedFile[] = [];
            const existingEmbeddings = this.index?.embeddings || {};
            const activeSenseIds = new Set<string>();
            const mergedEmbeddings: Record<string, number[]> = {};

            for (let i = 0; i < totalFiles; i++) {
                const file = files[i];
                try {
                    const indexed = await this.indexFile(file);
                    if (indexed) {
                        indexedFiles.push(indexed);
                        if (indexed.metadata?.sense_id) {
                            const plainSenseId = this.extractPlainSenseId(indexed.metadata.sense_id) || indexed.metadata.sense_id;
                            activeSenseIds.add(plainSenseId);
                            if (indexed.metadata?.embedding) {
                                mergedEmbeddings[plainSenseId] = indexed.metadata.embedding;
                                delete indexed.metadata.embedding;
                            } else if (existingEmbeddings[plainSenseId]) {
                                mergedEmbeddings[plainSenseId] = existingEmbeddings[plainSenseId];
                            }
                        }
                    }
                } catch (error) { console.error(`[Indexer] Ошибка индексации ${file.path}:`, error); }

                if (i % CHUNK_SIZE === 0) {
                    if (dashboard) {
                        dashboard.setTitle(`Этап 2.5/4: Расчет векторов... (${Math.round((i / totalFiles) * 100)}%)`);
                        dashboard.updateProgress(totalFiles * 1.5 + i, totalFiles * 2.5);
                    }
                    await this.sleep(0); 
                }
            }

            for (const [sid, vec] of Object.entries(existingEmbeddings)) {
                if (activeSenseIds.has(sid) && !mergedEmbeddings[sid]) {
                    mergedEmbeddings[sid] = vec;
                }
            }

            const stats = this.calculateStats(indexedFiles);
            this.index = {
                version: '4.0.0',
                indexed_at: new Date().toISOString(),
                stats,
                files: indexedFiles,
                embeddings: mergedEmbeddings,
                tfidfState: this.tfidfEngine.getState()
            };

            await this._saveIndexInternal();
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            if (dashboard) dashboard.addLogMessage(`Индексация завершена за ${elapsed}с.`);
            console.log(`Vault Cortex AI: Индексация завершена. Обработано ${indexedFiles.length} файлов за ${elapsed}с.`);
        } finally {
            release();
        }
 	}
 	
    public async applyClusteringResult(filePathToClusterId: Map<string, number>): Promise<void> {
        const release = await this.lock.acquire();
        try {
            if (!this.index) { console.error('[Indexer] Cannot apply clustering result: index not loaded.'); return; }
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
            console.log(`[Indexer] Результаты кластеризации применены к ${filePathToClusterId.size} файлам в индексе.`);
        } finally {
            release();
        }
    }
 
 	async indexFile(file: TFile): Promise<IndexedFile | null> {
         try {
             const content = await this.app.vault.cachedRead(file);
             const cache = this.app.metadataCache.getFileCache(file);
             const metadata = this.extractMetadata(cache);
             const contentHash = this.calculateHash(content);
             const lexicalVector = this.tfidfEngine.calculateVector(content) ?? undefined;
             return { path: file.path, contentHash, size: content.length, modified: new Date(file.stat.mtime), created: new Date(file.stat.ctime), metadata, lexicalVector, content: content.slice(0, 1000) };
         } catch (e) {
             if ((e as Error).name === 'YAMLParseError') { console.warn(`[Indexer] Пропущен файл с некорректным YAML: ${file.path}. Ошибка: ${(e as Error).message}`); return null; } 
             else { console.error(`[Indexer] Не удалось проиндексировать файл ${file.path}:`, e); throw e; }
         }
 	}
 
     private extractMetadata(cache: CachedMetadata | null): FileMetadata | undefined {
         const fm = cache?.frontmatter;
         if (!fm) return undefined;
         const metadata: FileMetadata = {
             suggested_path: fm.suggested_path,
             tags: this.normalizeTags(fm.tags),
             content_type: fm.content_type,
             status: fm.status,
             project: fm.project,
             quality_score: typeof fm.quality_score === 'number' ? fm.quality_score : undefined,
             sense_id: fm.sense_id,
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
        const termCounts: Map<TermMapKey, Map<string, number>> = new Map([ ['contentTypes', new Map()], ['statuses', new Map()], ['projects', new Map()], ['tags', new Map()], ]);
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
            if (plainSenseId && vector) { this.index.embeddings[plainSenseId] = vector; }
            const newIndexedFile = await this.indexFile(file);
            if (newIndexedFile) {
                newIndexedFile.metadata = { ...newIndexedFile.metadata, ...metadata };
                if (fileIndex !== -1) { this.index.files[fileIndex] = newIndexedFile; } 
                else { this.index.files.push(newIndexedFile); }
            } else if (fileIndex !== -1) {
                this.index.files.splice(fileIndex, 1);
            }
            this.index.stats = this.calculateStats(this.index.files);
            await this._saveIndexInternal();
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
            await this._saveIndexInternal();
        } finally {
            release();
        }
 	}
 
     async updateSingleFileIndex(file: TFile): Promise<void> {
        const release = await this.lock.acquire();
        try {
            if (!this.index) await this.loadIndex();
            if (!this.index) { console.error('[Indexer] Не удалось загрузить индекс для обновления.'); return; }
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
            await this._saveIndexInternal();
        } finally {
            release();
        }
     }
 
    async findLexicallySimilarFiles(sourceFilePath: string, threshold: number = 0.1, topN: number = 10): Promise<Array<{file: IndexedFile, similarity: number}>> {
        if (!this.index) await this.loadIndex();
        if (!this.index) return [];
        const sourceFile = this.index.files.find(f => f.path === sourceFilePath);
        if (!sourceFile || !sourceFile.lexicalVector) { new Notice('Невозможно выполнить локальный поиск. Пожалуйста, выполните полную переиндексацию хранилища.'); return []; }
        const targetVector = sourceFile.lexicalVector;
        const similarities: Array<{file: IndexedFile, similarity: number}> = [];
        for (const file of this.index.files) {
            if (file.path === sourceFilePath || !file.lexicalVector) continue;
            const candidateVector = file.lexicalVector;
            if (candidateVector.length !== targetVector.length) continue;
            const similarity = this.cosineSimilarity(targetVector, candidateVector);
            if (similarity >= threshold) { similarities.push({ file, similarity }); }
        }
        similarities.sort((a, b) => b.similarity - a.similarity);
        return similarities.slice(0, topN);
    }

 	async findSimilarFiles(senseId: string, threshold: number = 0.75, topN: number = 10): Promise<Array<{file: IndexedFile, similarity: number}>> {
 		if (!this.index) await this.loadIndex();
         const plainSenseId = this.extractPlainSenseId(senseId) || senseId;
         if (!this.index || !this.index.embeddings[plainSenseId]) { return []; }
         const targetVector = this.index.embeddings[plainSenseId];
 		const similarities: Array<{file: IndexedFile, similarity: number}> = [];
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
     
     public async findDuplicateGroups(threshold: number): Promise<Array<{files: IndexedFile[], averageSimilarity: number}>> {
         if (!this.index) await this.loadIndex();
         if (!this.index) return [];
         const notice = new Notice('Сравниваю файлы...', 0);
         const filesWithEmbeddings = this.index.files.filter(f => {
             if (!f.metadata?.sense_id) return false;
             const plainId = this.extractPlainSenseId(f.metadata.sense_id);
             return !!plainId && !!this.index?.embeddings[plainId];
         });
         const groups: Map<string, Set<string>> = new Map();
         const similarities: Map<string, number> = new Map();
         for (let i = 0; i < filesWithEmbeddings.length; i++) {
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
                     else if (!group1 && group2) { group2.add(file1.path); groups.set(file1.path, group2); } 
                     else if (group1 && group2 && group1 !== group2) { group2.forEach(path => { group1!.add(path); groups.set(path, group1!); }); }
                 }
             }
         }
         notice.hide();
         const uniqueGroups = new Set(groups.values());
         const result: Array<{files: IndexedFile[], averageSimilarity: number}> = [];
         uniqueGroups.forEach(groupPaths => {
             const groupFiles = Array.from(groupPaths).map(path => filesWithEmbeddings.find(f => f.path === path)!);
             let totalSimilarity = 0; let count = 0;
             const paths = Array.from(groupPaths);
             for (let i = 0; i < paths.length; i++) {
                 for (let j = i + 1; j < paths.length; j++) {
                     const key1 = `${paths[i]}|${paths[j]}`; const key2 = `${paths[j]}|${paths[i]}`;
                     const sim = similarities.get(key1) || similarities.get(key2) || 0;
                     totalSimilarity += sim; count++;
                 }
             }
             const averageSimilarity = count > 0 ? totalSimilarity / count : 0;
             result.push({ files: groupFiles, averageSimilarity });
         });
         return result.sort((a, b) => b.averageSimilarity - a.averageSimilarity);
     }
     
 	private cosineSimilarity(vecA: number[], vecB: number[]): number {
 		if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
 		let dotProduct = 0; let normA = 0; let normB = 0;
 		for (let i = 0; i < vecA.length; i++) { dotProduct += vecA[i] * vecB[i]; normA += vecA[i] * vecA[i]; normB += vecB[i] * vecB[i]; }
 		if (normA === 0 || normB === 0) return 0;
 		return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
 	}
 
 	async getAllIndexedFiles(): Promise<IndexedFile[]> { if (!this.index) await this.loadIndex(); return this.index?.files || []; }
 	public getTFIDFEngine(): TFIDFEngine { return this.tfidfEngine; }
    private shouldSkipFile(file: TFile): boolean { return this.settings.excludeFolders.some((folder: string) => file.path.startsWith(folder)); }
 	public extractPlainSenseId(senseId: string | undefined | null): string | null {
         if (!senseId) return null; if (senseId.startsWith('sid-')) return senseId;
         const match = senseId.match(/\[.*?\]\(obsidian:\/\/vault-cortex-ai\?action=similar&sense_id=(sid-.*?)\)/);
         return match ? match[1] : null;
     }
    public normalizeTags(rawTags: unknown): string[] | undefined {
         if (!rawTags) return undefined; let tagsArray: string[] = [];
         if (typeof rawTags === 'string') { tagsArray = rawTags.split(','); } 
         else if (Array.isArray(rawTags)) { tagsArray = rawTags.map(String); } 
         else { return undefined; }
         const cleanedTags = tagsArray.map(tag => tag.trim().replace(/^#/, '')).filter(tag => tag.length > 0);
         return cleanedTags.length > 0 ? cleanedTags : undefined;
     }
	private calculateHash(content: string): string { let hash = 0; for (let i = 0; i < content.length; i++) { const char = content.charCodeAt(i); hash = ((hash << 5) - hash) + char; hash |= 0; } return (hash >>> 0).toString(16); }
 	private calculateStats(files: IndexedFile[]): VaultIndex['stats'] { const uniqueTags = new Set<string>(); let withAiMetadata = 0; files.forEach(file => { if (file.metadata?.sense_id || file.metadata?.suggested_path) { withAiMetadata++; } file.metadata?.tags?.forEach(tag => uniqueTags.add(tag)); }); return { total_files: files.length, with_ai_metadata: withAiMetadata, unique_tags: uniqueTags.size }; }
 	
     public async loadIndex(): Promise<void> {
        const release = await this.lock.acquire();
        try {
            if (await this.app.vault.adapter.exists(this.indexPath)) {
                const content = await this.app.vault.adapter.read(this.indexPath);
                this.index = JSON.parse(content);
                if (this.index) {
                    if (!this.index.embeddings) { this.index.embeddings = {}; }
                    if (this.index.tfidfState) { this.tfidfEngine.loadState(this.index.tfidfState); }
                    this.index.files.forEach(file => { file.modified = new Date(file.modified); file.created = new Date(file.created); });
                    
                    const initialCount = this.index.files.length;
                    this.index.files = this.index.files.filter(file => this.app.vault.getAbstractFileByPath(file.path) instanceof TFile);
                    const deletedCount = initialCount - this.index.files.length;
                    if (deletedCount > 0) {
                        console.log(`[Indexer] Cleaned up ${deletedCount} stale file entries from the index.`);
                        this.index.stats = this.calculateStats(this.index.files);
                        await this._saveIndexInternal();
                    }
                }
            } else {
                this.index = { version: '4.0.0', indexed_at: new Date().toISOString(), stats: { total_files: 0, with_ai_metadata: 0, unique_tags: 0 }, files: [], embeddings: {} };
            }
        } catch (error) {
            console.error('Vault Cortex AI: Failed to load index:', error);
            this.index = null;
        } finally {
            release();
        }
     }
 
 	private async _saveIndexInternal(): Promise<void> { 
        if (!this.index) return; 
        this.index.tfidfState = this.tfidfEngine.getState();
        try { 
            await this.app.vault.adapter.write(this.indexPath, JSON.stringify(this.index)); 
            this.pluginEvents.emit(VaultCortex.EVENT_INDEX_UPDATED); 
        } catch (error) { 
            console.error('Vault Cortex AI: Не удалось сохранить кэш индекса:', error); 
            new Notice('Не удалось сохранить кэш индекса: ' + (error as Error).message); 
        } 
    }

    public async saveIndex(): Promise<void> {
        const release = await this.lock.acquire();
        try {
            await this._saveIndexInternal();
        } finally {
            release();
        }
    }
     async getStats(): Promise<VaultIndex['stats']> { if (!this.index) await this.loadIndex(); return this.index?.stats || { total_files: 0, with_ai_metadata: 0, unique_tags: 0 }; }
 }
