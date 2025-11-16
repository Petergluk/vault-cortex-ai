// vault-cortex-ai/src/indexer.ts
// v3.8.0 @ 2025-11-16 07:45:00
 
 /**
  * @file indexer.ts
  * @description Управляет кэшем метаданных файлов хранилища на диске и в памяти, включая семантические эмбеддинги и лексические векторы.
  * @module indexer
  * 
  * @changelog
  * - 3.8.0 (2025-11-16): [FEATURE/CLUSTERING] `reindexVault` теперь сохраняет `topTerms` вместе с именами кластеров в настройках для отображения в браузере.
  * - 3.7.1 (2025-11-16): [REFACTOR] Добавлен флаг `force` в `reindexVault` для поддержки принудительной переиндексации после операций очистки метаданных.
  * - 3.7.0 (2025-11-16): [FEATURE/CLUSTERING] Интеграция AI-именования: `reindexVault` теперь вызывает `generateClusterNames` и сохраняет результат в `settings.clusterNames`.
  */
 
 import { App, TFile, Notice, CachedMetadata, stringifyYaml } from 'obsidian';
 import { VaultCortexSettings, ClusterNameItem } from './settings';
 import { TFIDFEngine, TFIDFState } from './TFIDF_Engine';
 import { PatchableField } from './FilePatcher';
 import { LexicalClusterer } from './clustering'; 
 import { AIEnrichmentEngine } from './engine'; 
 
 /**
  * @interface FileMetadata
  * @description Represents the AI-generated metadata stored in a file's frontmatter and the indexer's cache.
  */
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
     cluster_id?: number; // NEW: Cluster ID for Lexical Clustering
 }
 
 /**
  * @interface IndexedFile
  * @description Represents a single file within the vault index, containing its path, stats, and metadata.
  */
 export interface IndexedFile {
     path: string;
     contentHash: string;
     size: number;
     modified: Date;
     created: Date;
     metadata?: FileMetadata;
     lexicalVector?: number[];
     content?: string; // Preview content
 }
 
 /**
  * @interface VaultIndex
  * @description The structure of the entire vault metadata cache.
  */
 export interface VaultIndex {
     version: string;
     indexed_at: string;
     stats: { total_files: number; with_ai_metadata: number; unique_tags: number; };
     files: IndexedFile[];
     embeddings: Record<string, number[]>; // Maps a plain sense_id to its semantic vector
     tfidfState?: TFIDFState;
 }
 
 /**
  * @class VaultIndexer
  * @description Manages the creation, loading, updating, and querying of the vault's metadata cache.
  */
 export class VaultIndexer {
 	private app: App;
 	private settings: VaultCortexSettings;
 	private index: VaultIndex | null = null;
 	private indexPath: string;
    private tfidfEngine: TFIDFEngine;
    private clusterer: LexicalClusterer; 
    private engine: AIEnrichmentEngine;
 	
 	constructor(app: App, settings: VaultCortexSettings, engine: AIEnrichmentEngine) {
 		this.app = app;
 		this.settings = settings;
        this.engine = engine;
        this.indexPath = `${this.app.vault.configDir}/plugins/vault-cortex-ai/metadata_cache.json`;
        this.tfidfEngine = new TFIDFEngine();
        this.clusterer = new LexicalClusterer(this.settings, this.engine);
 	}
 	
     /**
      * Scans the entire vault, re-indexing all markdown files to build a fresh metadata cache, including TF-IDF vectors.
      * @param force Если true, принудительно запускает переиндексацию.
      * @returns A promise that resolves to the newly created `VaultIndex`.
      */
 	async reindexVault(force: boolean = false): Promise<VaultIndex> {
        if (!force && this.index) {
             console.log('Vault Cortex AI: Индекс уже загружен. Пропуск полной переиндексации.');
             return this.index;
        }
 		console.log('Vault Cortex AI: Начинаю переиндексацию хранилища...');
 		const startTime = Date.now();
 		const files = this.app.vault.getMarkdownFiles().filter(f => !this.shouldSkipFile(f));
 		
        const reindexNotice = new Notice('Переиндексация: 1/3. Обработка корпуса (TF-IDF)...', 0);

        // 1. Process Corpus for TF-IDF
        const corpus = await Promise.all(
            files.map(async file => ({ content: await this.app.vault.cachedRead(file) }))
        );
        this.tfidfEngine = new TFIDFEngine(); // Reset engine
        this.tfidfEngine.processCorpus(corpus);

        // 2. Index Files and Calculate Lexical Vectors
        reindexNotice.setMessage('Переиндексация: 2/3. Расчет лексических векторов...');
        let indexedFiles: IndexedFile[] = [];
        const embeddings: Record<string, number[]> = {};

 		for (const file of files) {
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
 			} catch (error) {
 				console.error(`[Indexer] Критическая ошибка при индексации ${file.path}:`, error);
 			}
 		}
        
        // 3. Perform Clustering (K-Means)
        reindexNotice.setMessage('Переиндексация: 3/3. Кластеризация Тематических Столов...');
        const clusterResult = this.clusterer.buildClusters(indexedFiles, this.settings.numberOfClusters);
        
        // 4. Apply Cluster IDs and Generate Names
        indexedFiles.forEach(file => {
            const clusterId = clusterResult.filePathToClusterId.get(file.path);
            if (clusterId !== undefined) {
                if (!file.metadata) file.metadata = {};
                file.metadata.cluster_id = clusterId;
            }
        });
        
        let clusterNames: ClusterNameItem[] = [];
        if (clusterResult.clusterCentroids.length > 0) {
            reindexNotice.setMessage('Переиндексация: 3/3. Именование Кластеров (AI)...');
            
            // Get top terms for each centroid
            const clustersWithTerms: { id: number, terms: string[], centroid: number[] }[] = clusterResult.clusterCentroids.map((centroid, index) => ({
                id: index,
                terms: this.clusterer.getTopTermsForCentroid(centroid, this.tfidfEngine, 7),
                centroid: centroid,
            })).filter(c => c.terms.length > 0);
            
            // Call AI for naming
            const namesFromAI = await this.clusterer.generateClusterNames(clustersWithTerms.map(c => ({ id: c.id, terms: c.terms })));

            // Merge AI names with terms
            clusterNames = clustersWithTerms.map(c => {
                const aiName = namesFromAI.find(n => n.id === c.id)?.name || `Тематический Стол ${c.id + 1}`;
                return {
                    id: c.id,
                    name: aiName,
                    topTerms: c.terms, // Save top terms here
                }
            });
            
            // Save names to settings
            this.settings.clusterNames = clusterNames;
            await this.settings.saveSettings();
        } else {
            this.settings.clusterNames = [];
            await this.settings.saveSettings();
        }

        // 5. Finalize and Save Index
 		const stats = this.calculateStats(indexedFiles);
 		this.index = {
 			version: '3.8.0',
 			indexed_at: new Date().toISOString(),
 			stats,
 			files: indexedFiles,
            embeddings: this.index?.embeddings || embeddings,
            tfidfState: this.tfidfEngine.getState()
 		};

 		await this.saveIndex();
        reindexNotice.hide();
 		const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
 		console.log(`Vault Cortex AI: Индексация завершена. Обработано ${indexedFiles.length} файлов за ${elapsed}с. Кластеров найдено: ${clusterResult.clusterCentroids.length}`);
 		return this.index;
 	}
 
     /**
      * Creates an `IndexedFile` object for a single TFile, including its lexical vector.
      * @param file The `TFile` to index.
      * @returns A promise resolving to an `IndexedFile` object or null if parsing fails.
      */
 	async indexFile(file: TFile): Promise<IndexedFile | null> {
         try {
             const content = await this.app.vault.cachedRead(file);
             const cache = this.app.metadataCache.getFileCache(file);
             const metadata = this.extractMetadata(cache);
             const contentHash = this.calculateHash(content);
             
             // The TFIDF vector can only be calculated reliably AFTER the corpus is processed.
             const lexicalVector = this.tfidfEngine.calculateVector(content) ?? undefined;
             
             return { 
                 path: file.path, 
                 contentHash, 
                 size: content.length, 
                 modified: new Date(file.stat.mtime), 
                 created: new Date(file.stat.ctime), 
                 metadata, 
                 lexicalVector,
                 content: content.slice(0, 1000) 
             };
         } catch (e) {
             if (e.name === 'YAMLParseError') {
                 console.warn(`[Indexer] Пропущен файл с некорректным YAML: ${file.path}. Ошибка: ${(e as Error).message}`);
                 return null;
             } else {
                 console.error(`[Indexer] Не удалось проиндексировать файл ${file.path}:`, e);
                 throw e;
             }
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
             cluster_id: typeof fm.cluster_id === 'number' ? fm.cluster_id : undefined, // Include cluster_id if exists
         };
         Object.keys(metadata).forEach(key => { if (metadata[key as keyof FileMetadata] === undefined || metadata[key as keyof FileMetadata] === null) { delete metadata[key as keyof FileMetadata]; } });
         return Object.keys(metadata).length > 0 ? metadata : undefined;
     }
 	
     /**
      * Retrieves the count of unique terms found in the vault for the main taxonomy fields AND tags.
      * This is used by the Taxonomic Workbench to display term popularity.
      * @returns A promise resolving to a Map where keys are 'contentTypes', 'statuses', 'projects', 'tags' and values are Maps of terms to their file counts.
      */
     async getTaxonomyTermCounts(): Promise<Map<'contentTypes' | 'statuses' | 'projects' | 'tags', Map<string, number>>> {
        if (!this.index) await this.loadIndex();
        if (!this.index) return new Map();

        type TermMapKey = 'contentTypes' | 'statuses' | 'projects' | 'tags';
        const termCounts: Map<TermMapKey, Map<string, number>> = new Map([
            ['contentTypes', new Map()],
            ['statuses', new Map()],
            ['projects', new Map()],
            ['tags', new Map()], // NEW: Track tags
        ]);
        
        const updateCount = (key: TermMapKey, term: string) => {
            const map = termCounts.get(key)!;
            map.set(term, (map.get(term) || 0) + 1);
        };

        this.index.files.forEach(file => {
            const metadata = file.metadata;
            if (!metadata) return;

            // Content Type
            if (metadata.content_type) {
                updateCount('contentTypes', metadata.content_type);
            }

            // Status
            if (metadata.status) {
                updateCount('statuses', metadata.status);
            }

            // Project
            if (metadata.project) {
                updateCount('projects', metadata.project);
            }
            
            // Tags (NEW)
            if (metadata.tags) {
                metadata.tags.forEach(tag => {
                    updateCount('tags', tag); // Tags are already normalized strings
                });
            }
        });

        return termCounts;
    }

    /**
     * [CRITICAL ARCHITECTURE] Updates the index *directly* after the AI has written frontmatter to the file.
     * This bypasses the unreliable `metadata-changed` event dependency for core AI metadata.
     * @param file The TFile that was just processed by the AI.
     * @param vector The semantic embedding vector (if generated).
     * @param metadata The FileMetadata object created by the AI (now without the temporary embedding field).
     */
    async updateFileIndexAfterAI(file: TFile, vector: number[] | null, metadata: Partial<FileMetadata>): Promise<void> {
        if (!this.index) await this.loadIndex();
        if (!this.index) throw new Error('Не удалось загрузить индекс для обновления после AI-обработки.');

        const fileIndex = this.index.files.findIndex(f => f.path === file.path);
        const plainSenseId = metadata.sense_id ? (this.extractPlainSenseId(metadata.sense_id) || metadata.sense_id) : null;

        if (plainSenseId && vector) {
            this.index.embeddings[plainSenseId] = vector;
        }

        const newIndexedFile = await this.indexFile(file);

        if (newIndexedFile) {
            // Merge the new AI metadata into the newly indexed file (which already has current stats and lexicalVector)
            newIndexedFile.metadata = { ...newIndexedFile.metadata, ...metadata };

            if (fileIndex !== -1) {
                this.index.files[fileIndex] = newIndexedFile; // Update existing
            } else {
                this.index.files.push(newIndexedFile); // Add new
            }
        } else if (fileIndex !== -1) {
            this.index.files.splice(fileIndex, 1); // Remove if indexing failed
        }

        this.index.stats = this.calculateStats(this.index.files);
        await this.saveIndex();
    }
 
     /**
      * Updates the metadata for a specific file in the index and saves the changes.
      * This method is generally used for simpler updates or external triggers.
      * @param filePath The path of the file to update.
      * @param metadata The new metadata to merge with existing data.
      */
 	async updateFileMetadata(filePath: string, metadata: FileMetadata): Promise<void> {
 		if (!this.index) await this.loadIndex();
 		if (!this.index) throw new Error('Не удалось загрузить индекс для обновления.');
 		
         const fileIndex = this.index.files.findIndex(f => f.path === filePath);
 		
         if (metadata.sense_id && metadata.embedding) {
             const plainSenseId = this.extractPlainSenseId(metadata.sense_id) || metadata.sense_id;
             this.index.embeddings[plainSenseId] = metadata.embedding;
             delete metadata.embedding;
         }
 
         if (fileIndex !== -1) { 
             this.index.files[fileIndex].metadata = { ...this.index.files[fileIndex].metadata, ...metadata }; 
         } else { 
             const file = this.app.vault.getAbstractFileByPath(filePath) as TFile; 
             if (file) { 
                 const newIndexedFile = await this.indexFile(file); 
                 if (newIndexedFile) { 
                     newIndexedFile.metadata = metadata; 
                     this.index.files.push(newIndexedFile); 
                 } 
             } 
         }
 
 		this.index.stats = this.calculateStats(this.index.files);
 		await this.saveIndex();
 	}
 
     /**
      * Efficiently updates the index for a single file. Triggered on user-modified file events.
      * @param file The `TFile` that has been modified.
      */
     async updateSingleFileIndex(file: TFile): Promise<void> {
         if (!this.index) await this.loadIndex();
         if (!this.index) {
             console.error('[Indexer] Не удалось загрузить индекс для обновления.');
             return;
         }
 
         const fileIndex = this.index.files.findIndex(f => f.path === file.path);
 
         if (this.shouldSkipFile(file)) {
             if (fileIndex !== -1) {
                 this.index.files.splice(fileIndex, 1); // Remove if it's now excluded
             }
         } else {
             const newIndexedData = await this.indexFile(file);
             if (newIndexedData) {
                 if (fileIndex !== -1) {
                     this.index.files[fileIndex] = newIndexedData; // Update existing
                 } else {
                     this.index.files.push(newIndexedData); // Add new
                 }
             } else if (fileIndex !== -1) {
                 this.index.files.splice(fileIndex, 1); // Remove if indexing failed (e.g., YAML error)
             }
         }
 
         this.index.stats = this.calculateStats(this.index.files);
         await this.saveIndex();
     }
 
    /**
     * Finds files lexically (term-based, TF-IDF) similar to a given source file path.
     * @param sourceFilePath The path of the source file.
     * @param threshold The minimum cosine similarity score to be considered a match (0.0 to 1.0).
     * @param topN The maximum number of similar files to return.
     * @returns A promise resolving to a sorted array of similar files and their similarity scores.
     */
    async findLexicallySimilarFiles(sourceFilePath: string, threshold: number = 0.1, topN: number = 10): Promise<Array<{file: IndexedFile, similarity: number}>> {
        if (!this.index) await this.loadIndex();
        if (!this.index) return [];

        const sourceFile = this.index.files.find(f => f.path === sourceFilePath);
        if (!sourceFile || !sourceFile.lexicalVector) {
            new Notice('Невозможно выполнить локальный поиск. Пожалуйста, выполните полную переиндексацию хранилища.');
            return [];
        }

        const targetVector = sourceFile.lexicalVector;
        const similarities: Array<{file: IndexedFile, similarity: number}> = [];

        for (const file of this.index.files) {
            if (file.path === sourceFilePath || !file.lexicalVector) continue;

            const candidateVector = file.lexicalVector;
            if (candidateVector.length !== targetVector.length) continue; // Should not happen if TFIDF state is consistent

            const similarity = this.cosineSimilarity(targetVector, candidateVector);
            if (similarity >= threshold) { similarities.push({ file, similarity }); }
        }

        similarities.sort((a, b) => b.similarity - a.similarity);
        return similarities.slice(0, topN);
    }

     /**
      * Finds files semantically similar to a given sense_id by comparing embedding vectors.
      * @param senseId The sense_id (can be a markdown link or plain) of the source file.
      * @param threshold The minimum cosine similarity score to be considered a match.
      * @param topN The maximum number of similar files to return.
      * @returns A promise resolving to a sorted array of similar files and their similarity scores.
      */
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
     
     /**
      * Finds groups of semantically similar files (duplicates) across the entire vault.
      * @param threshold The cosine similarity threshold to group files.
      * @returns A promise resolving to an array of duplicate groups.
      */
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
                 const file1 = filesWithEmbeddings[i];
                 const file2 = filesWithEmbeddings[j];
 
                 const id1 = this.extractPlainSenseId(file1.metadata!.sense_id!)!;
                 const id2 = this.extractPlainSenseId(file2.metadata!.sense_id!)!;
 
                 const vec1 = this.index.embeddings[id1];
                 const vec2 = this.index.embeddings[id2];
                 
                 if (!vec1 || !vec2) continue;
 
                 const similarity = this.cosineSimilarity(vec1, vec2);
                 if (similarity >= threshold) {
                     const key = `${file1.path}|${file2.path}`;
                     similarities.set(key, similarity);
                     
                     let group1 = groups.get(file1.path);
                     let group2 = groups.get(file2.path);
 
                     if (!group1 && !group2) {
                         const newGroup = new Set([file1.path, file2.path]);
                         groups.set(file1.path, newGroup);
                         groups.set(file2.path, newGroup);
                     } else if (group1 && !group2) {
                         group1.add(file2.path);
                         groups.set(file2.path, group1);
                     } else if (!group1 && group2) {
                         group2.add(file1.path);
                         groups.set(file1.path, group2);
                     } else if (group1 && group2 && group1 !== group2) {
                         group2.forEach(path => {
                             group1!.add(path);
                             groups.set(path, group1!);
                         });
                     }
                 }
             }
         }
         notice.hide();
 
         const uniqueGroups = new Set(groups.values());
         const result: Array<{files: IndexedFile[], averageSimilarity: number}> = [];
 
         uniqueGroups.forEach(groupPaths => {
             const groupFiles = Array.from(groupPaths).map(path => filesWithEmbeddings.find(f => f.path === path)!);
             let totalSimilarity = 0;
             let count = 0;
             const paths = Array.from(groupPaths);
             for (let i = 0; i < paths.length; i++) {
                 for (let j = i + 1; j < paths.length; j++) {
                     const key1 = `${paths[i]}|${paths[j]}`;
                     const key2 = `${paths[j]}|${paths[i]}`;
                     const sim = similarities.get(key1) || similarities.get(key2) || 0;
                     totalSimilarity += sim;
                     count++;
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
 
     /**
      * Retrieves all files currently in the index. Loads from disk if not in memory.
      * @returns A promise that resolves to an array of `IndexedFile` objects.
      */
 	async getAllIndexedFiles(): Promise<IndexedFile[]> { if (!this.index) await this.loadIndex(); return this.index?.files || []; }
     
     /**
      * @returns The TFIDFEngine instance. Used by the Clusterer to get the vocabulary.
      */
     public getTFIDFEngine(): TFIDFEngine { return this.tfidfEngine; }
     
     private shouldSkipFile(file: TFile): boolean { return this.settings.excludeFolders.some((folder: string) => file.path.startsWith(folder)); }
     
     /**
      * Extracts the plain sense_id (e.g., "sid-...") from a markdown link format.
      * @param senseId The raw sense_id string from frontmatter.
      * @returns The plain sense_id or null if not found.
      */
     public extractPlainSenseId(senseId: string | undefined | null): string | null {
         if (!senseId) return null;
         if (senseId.startsWith('sid-')) return senseId;
         const match = senseId.match(/\[.*?\]\(obsidian:\/\/vault-cortex-ai\?action=similar&sense_id=(sid-.*?)\)/);
         return match ? match[1] : null;
     }
 
     private normalizeTags(rawTags: unknown): string[] | undefined {
         if (!rawTags) return undefined;
         let tagsArray: string[] = [];
         if (typeof rawTags === 'string') { tagsArray = rawTags.split(','); } 
         else if (Array.isArray(rawTags)) { tagsArray = rawTags.map(String); } 
         else { return undefined; }
         const cleanedTags = tagsArray.map(tag => tag.trim().replace(/^#/, '')).filter(tag => tag.length > 0);
         return cleanedTags.length > 0 ? cleanedTags : undefined;
     }
 
 	private calculateHash(content: string): string { let hash = 0; for (let i = 0; i < content.length; i++) { const char = content.charCodeAt(i); hash = ((hash << 5) - hash) + char; hash |= 0; } return hash.toString(16); }
 	private calculateStats(files: IndexedFile[]): VaultIndex['stats'] { const uniqueTags = new Set<string>(); let withAiMetadata = 0; files.forEach(file => { if (file.metadata?.sense_id || file.metadata?.suggested_path) { withAiMetadata++; } file.metadata?.tags?.forEach(tag => uniqueTags.add(tag)); }); return { total_files: files.length, with_ai_metadata: withAiMetadata, unique_tags: uniqueTags.size }; }
 	
     private async loadIndex(): Promise<void> {
         try {
             if (await this.app.vault.adapter.exists(this.indexPath)) {
                 const content = await this.app.vault.adapter.read(this.indexPath);
                 this.index = JSON.parse(content);
                 if (this.index) {
                     if (!this.index.embeddings) { this.index.embeddings = {}; }
                     if (this.index.tfidfState) { this.tfidfEngine.loadState(this.index.tfidfState); }
                     this.index.files.forEach(file => { file.modified = new Date(file.modified); file.created = new Date(file.created); });
                 }
             } else {
                 this.index = { version: '3.8.0', indexed_at: new Date().toISOString(), stats: { total_files: 0, with_ai_metadata: 0, unique_tags: 0 }, files: [], embeddings: {} };
             }
         } catch (error) {
             console.error('Vault Cortex AI: Не удалось загрузить индекс:', error);
             this.index = null;
         }
     }
 
 	private async saveIndex(): Promise<void> { 
        if (!this.index) return; 
        this.index.tfidfState = this.tfidfEngine.getState(); // Ensure state is always fresh before saving
        try { 
            await this.app.vault.adapter.write(this.indexPath, JSON.stringify(this.index, null, 2)); 
        } catch (error) { 
            console.error('Vault Cortex AI: Не удалось сохранить индекс:', error); 
            new Notice('Не удалось сохранить кэш индекса: ' + error.message); 
        } 
    }
     async getStats(): Promise<VaultIndex['stats']> { if (!this.index) await this.loadIndex(); return this.index?.stats || { total_files: 0, with_ai_metadata: 0, unique_tags: 0 }; }
 }
