// vault-cortex-ai/src/ClusteringService.ts
// v3.1.0 @ 2025-11-22 10:00:00
/**
 * @file ClusteringService.ts
 * @description Реализует логику кластеризации K-Means и их именование через AI.
 * @module ClusteringService
 * 
 * @changelog
 * - 3.1.0 (2025-11-22): [DIAGNOSTIC] Improved error logging for AI cluster naming failures to provide full error context.
 * - 3.0.0 (2025-11-20): [FEATURE/PERFORMANCE] Replaced custom async K-Means with a Web Worker implementation using `ml-kmeans`, completely unblocking the UI thread.
 * - 2.0.0 (2025-11-20): [FEATURE/PERFORMANCE] Replaced synchronous `ml-kmeans` with a custom, non-blocking Async K-Means implementation.
 */

import { Logger } from './utils/logger';
import { IndexedFile } from "./indexer";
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
    size: number;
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
     * @description Executes K-Means clustering using Semantic Embeddings via Web Worker.
     * @param {Array<{file: IndexedFile, vector: number[]}>} filesWithVectors - Files and their semantic embeddings.
     * @param {number} numClusters - The desired number of clusters.
     */
    public async buildClusters(filesWithVectors: Array<{ file: IndexedFile, vector: number[] }>, numClusters: number): Promise<ClusterResult> {
        return new Promise((resolve, reject) => {
            if (filesWithVectors.length < numClusters || numClusters <= 0) {
                Logger.warn(`[Clusterer] Not enough files (${filesWithVectors.length}) for ${numClusters} clusters.`);
                return resolve({ filePathToClusterId: new Map(), clusterCentroids: [] });
            }

            const vectors = filesWithVectors.map(f => f.vector);
            const filePaths = filesWithVectors.map(f => f.file.path);

            Logger.info(`[Clusterer] Offloading K-Means to Web Worker for ${vectors.length} files...`);

            if (typeof ClusteringWorker !== 'function') {
                Logger.info('[Clusterer] Running synchronously in Node environment mock...');
                const kmeans = require('ml-kmeans').default || require('ml-kmeans');
                const kmeansResult = kmeans(vectors, numClusters, { maxIterations: 100, initialization: 'kmeans++' });
                const filePathToClusterId = new Map<string, number>();
                kmeansResult.clusters.forEach((clusterId: number, index: number) => filePathToClusterId.set(filePaths[index], clusterId));
                return resolve({
                    filePathToClusterId,
                    clusterCentroids: kmeansResult.centroids.map((c: any) => c.centroid)
                });
            }

            const worker = new ClusteringWorker();

            worker.onmessage = (event) => {
                const { success, payload, error } = event.data;
                if (success) {
                    const filePathToClusterId = new Map<string, number>(payload.clusterMapping);
                    Logger.info(`[Clusterer] Clustering successful. Found ${payload.clusterCentroids.length} centroids.`);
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

    // semantic centroid reverse engineering into words is not possible with pure numerical embeddings
    // so getTopTermsForCentroid has been removed.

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

        let responseText = "";
        let retries = 0;
        const maxRetries = 5;

        while (retries < maxRetries) {
            try {
                const result = await this.engine.callGeminiAPI(
                    prompt,
                    modelToUse,
                    [],
                    'cluster_naming',
                    this.settings.synthesisGenerationConfig
                );
                responseText = result.responseText;
                break;
            } catch (error) {
                retries++;
                const isRateLimit = String(error).includes('429') || String(error).includes('Quota') || String(error).includes('503');

                if (isRateLimit && retries < maxRetries) {
                    const delayMs = 5000 * Math.pow(2, retries - 1); // Exponential backoff: 5s, 10s, 20s...
                    const msg = `⚠️ Лимит квоты или сервер перегружен. Ожидание ${delayMs / 1000} сек перед сменой ключа... (Попытка ${retries}/${maxRetries})`;
                    if (dashboard) dashboard.addLogMessage(msg, true);
                    else Logger.warn(msg);
                    await new Promise(res => setTimeout(res, delayMs));
                } else if (retries >= maxRetries) {
                    const msg = `❌ Превышено количество попыток (${maxRetries}) из-за ошибок API: ${error}`;
                    if (dashboard) dashboard.addLogMessage(msg, true);
                    else Logger.error(msg);
                    return [];
                } else {
                    const delayMs = 2000;
                    const msg = `⚠️ Ошибка API. Смена ключа через ${delayMs / 1000} сек... (Попытка ${retries}/${maxRetries})`;
                    if (dashboard) dashboard.addLogMessage(msg, true);
                    else Logger.warn(msg);
                    await new Promise(res => setTimeout(res, delayMs));
                }
            }
        }

        try {
            const jsonMatch = responseText.match(/\[[\s\S]*\]/);
            if (!jsonMatch) {
                const msg = `AI вернул не-JSON ответ:\n${responseText}`;
                if (dashboard) dashboard.addLogMessage(msg, true);
                throw new Error("AI returned a non-array response.");
            }

            const parsedResult = ClusterNamerResultSchema.safeParse(JSON.parse(jsonMatch[0]));

            if (!parsedResult.success) {
                Logger.error('[Clusterer] Zod validation failed:', parsedResult.error);
                if (dashboard) dashboard.addLogMessage(`Ошибка валидации структуры от AI. Сырой ответ: ${jsonMatch[0]}`, true);
                throw new Error(`Invalid data structure from AI: ${parsedResult.error.message}`);
            }

            return parsedResult.data.map(item => ({ id: item.id, name: item.name, topTerms: [] }));

        } catch (error) {
            const errorMessage = (error as Error).message;
            const msg = `Ошибка именования кластеров AI: ${errorMessage}`;
            Logger.error(`[Clusterer] Full error object during AI call:`, error); // DIAGNOSTIC: Log the full error object.
            if (dashboard) dashboard.addLogMessage(msg, true);
            else new Notice(msg);
            return [];
        }
    }
}
