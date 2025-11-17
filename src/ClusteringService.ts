// vault-cortex-ai/src/ClusteringService.ts
// v3.0.0 @ 2025-11-20 12:30:00
/**
 * @file ClusteringService.ts
 * @description Реализует логику кластеризации K-Means и их именование через AI.
 * @module ClusteringService
 * 
 * @changelog
 * - 3.0.0 (2025-11-20): [FEATURE/PERFORMANCE] Replaced custom async K-Means with a Web Worker implementation using `ml-kmeans`, completely unblocking the UI thread. This is a planned architectural improvement, and the file size reduction is expected.
 * - 2.0.0 (2025-11-20): [FEATURE/PERFORMANCE] Replaced synchronous `ml-kmeans` with a custom, non-blocking Async K-Means implementation.
 * - 1.5.0 (2025-11-20): [FEATURE/ALGORITHM] Switched K-Means initialization to 'kmeans++'.
 */

import { IndexedFile } from "./indexer";
import { TFIDFEngine } from "./TFIDF_Engine";
import { Notice, stringifyYaml } from "obsidian";
import { AIEnrichmentEngine } from "./engine";
import { VaultCortexSettings, ClusterNameItem } from "./settings";
import { ProcessingDashboardView } from "./dashboard";
import { z } from "zod";
import ClusteringWorker from './workers/clustering.worker?worker';


export interface ClusterResult {
    filePathToClusterId: Map<string, number>;
    clusterCentroids: number[][];
}

export interface ClusterNamerPayload {
    id: number;
    terms: string[];
    summaries: string[];
}

const ClusterNamerResultSchema = z.array(
    z.object({
        id: z.number(),
        name: z.string(),
    })
);

export class ClusteringService {
    
    private settings: VaultCortexSettings;
    private engine: AIEnrichmentEngine;

    constructor(settings: VaultCortexSettings, engine: AIEnrichmentEngine) {
        this.settings = settings;
        this.engine = engine;
    }

    /**
     * @description Executes K-Means clustering in a separate thread using a Web Worker to prevent UI blocking.
     * @param {IndexedFile[]} files - The files to be clustered, which must have lexical vectors.
     * @param {number} numClusters - The desired number of clusters.
     * @returns {Promise<ClusterResult>} A promise that resolves with the clustering results.
     * @example
     * // const files = await indexer.getAllIndexedFiles();
     * // const result = await clusteringService.buildClusters(files, 15);
     * // console.log(result.filePathToClusterId);
     */
    public async buildClusters(files: IndexedFile[], numClusters: number): Promise<ClusterResult> {
        return new Promise((resolve, reject) => {
            const validFiles = files.filter(f => f.lexicalVector && f.lexicalVector.length > 0);
            if (validFiles.length < numClusters) {
                console.warn(`[Clusterer] Not enough files (${validFiles.length}) for ${numClusters} clusters.`);
                return resolve({ filePathToClusterId: new Map(), clusterCentroids: [] });
            }
            
            const vectors = validFiles.map(f => f.lexicalVector as number[]);
            const filePaths = validFiles.map(f => f.path);
            
            console.log(`[Clusterer] Offloading K-Means to Web Worker for ${vectors.length} files...`);

            const worker = new ClusteringWorker();

            worker.onmessage = (event) => {
                const { success, payload, error } = event.data;
                if (success) {
                    const filePathToClusterId = new Map<string, number>(payload.clusterMapping);
                    console.log(`[Clusterer] Clustering successful. Found ${payload.clusterCentroids.length} centroids.`);
                    resolve({
                        filePathToClusterId,
                        clusterCentroids: payload.clusterCentroids,
                    });
                } else {
                    reject(new Error(error));
                }
                worker.terminate();
            };

            worker.onerror = (event) => {
                reject(new Error(`Clustering Worker error: ${event.message}`));
                worker.terminate();
            };

            worker.postMessage({ vectors, numClusters, filePaths });
        });
    }
    
    /**
     * @description Gets the top N terms for a given cluster centroid vector.
     * @param {number[]} centroid - The centroid vector.
     * @param {TFIDFEngine} tfidfEngine - The TF-IDF engine instance to resolve term names.
     * @param {number} [topN=5] - The number of top terms to return.
     * @returns {string[]} An array of the top terms.
     */
    public getTopTermsForCentroid(centroid: number[], tfidfEngine: TFIDFEngine, topN: number = 5): string[] {
        const state = tfidfEngine.getState();
        if (!state.vocabulary) return [];

        const indexToWord: string[] = new Array(state.vocabulary.length);
        for (const [word, index] of state.vocabulary) {
            indexToWord[index] = word;
        }
        
        const termScores = centroid.map((score, index) => ({
            term: indexToWord[index] || `unknown_term_${index}`,
            score: score
        }));

        return termScores
            .filter(item => item.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, topN)
            .map(item => item.term);
    }
    
    /**
     * @description Calls the AI to generate human-readable names for clusters based on their top terms and file summaries.
     * @param {ClusterNamerPayload[]} clustersPayload - The payload containing data for each cluster.
     * @param {ProcessingDashboardView} [dashboard] - An optional dashboard to log progress.
     * @returns {Promise<ClusterNameItem[]>} A promise that resolves with the named clusters.
     */
    public async generateClusterNames(clustersPayload: ClusterNamerPayload[], dashboard?: ProcessingDashboardView): Promise<ClusterNameItem[]> {
        if (clustersPayload.length === 0) return [];
        
        const promptTemplate = this.settings.prompts.find(p => p.id === 'cluster_namer');
        if (!promptTemplate) {
            const errorMsg = 'Критическая ошибка: промпт "cluster_namer" не найден.';
            if (dashboard) dashboard.addLogMessage(errorMsg, true);
            else new Notice(errorMsg);
            return [];
        }
        
        const payloadYaml = stringifyYaml(clustersPayload);
        const prompt = promptTemplate.user_prompt_template.replace(/{CLUSTERS_PAYLOAD}/g, payloadYaml);
        const modelToUse = this.settings.modelRoles.synthesis; 

        try {
            const { responseText } = await this.engine.callGeminiAPI(
                prompt,
                modelToUse, 
                [], 
                'cluster_naming', 
                this.settings.synthesisGenerationConfig
            );
            
            const jsonMatch = responseText.match(/\[[\s\S]*\]/);
            if (!jsonMatch) throw new Error("AI returned a non-array response.");
            
            const parsedResult = ClusterNamerResultSchema.safeParse(JSON.parse(jsonMatch[0]));
            
            if (!parsedResult.success) {
                console.error('[Clusterer] Zod validation failed:', parsedResult.error);
                throw new Error(`Invalid data structure from AI: ${parsedResult.error.message}`);
            }
            
            return parsedResult.data.map(item => ({ id: item.id, name: item.name, topTerms: [] }));

        } catch (error) {
            const errorMessage = (error as Error).message;
            const msg = `Ошибка именования кластеров AI: ${errorMessage}`;
            console.error(`[Clusterer] Ошибка при вызове AI:`, error);
            if (dashboard) dashboard.addLogMessage(msg, true);
            else new Notice(msg);
            return [];
        }
    }
}
