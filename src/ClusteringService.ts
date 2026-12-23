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
import ClusteringWorker from './workers/clustering.worker?worker';
import {
    DEFAULT_CLUSTER_NAMING_CHUNK_SIZE,
    buildClusterNamingConfig,
    chunkArray,
    compactClusterPayload,
    extractClusterNamesJson,
    sanitizeClusterNamerPrompt,
} from './utils/clusterNaming';
import { resolvePromptModel } from './utils/promptHelpers';


export interface ClusterResult {
    filePathToClusterId: Map<string, number>;
    clusterCentroids: number[][];
}

export interface ClusterNamerPayload {
    id: number;
    size: number;
    summaries: string[];
}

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
    public async generateClusterNames(
        clustersPayload: ClusterNamerPayload[],
        dashboard?: ProcessingDashboardView,
        options?: {
            abortSignal?: AbortSignal;
            chunkSize?: number;
            onProgress?: (completedClusters: number, totalClusters: number) => void;
        }
    ): Promise<ClusterNameItem[]> {
        const compactPayload = compactClusterPayload(clustersPayload);
        if (compactPayload.length === 0) return [];

        const promptTemplate = this.settings.prompts.find(p => p.id === 'cluster_namer');
        if (!promptTemplate) {
            const errorMsg = 'Критическая ошибка: промпт "cluster_namer" не найден.';
            if (dashboard) dashboard.addLogMessage(errorMsg, true);
            else new Notice(errorMsg);
            return [];
        }

        const chunkSize = options?.chunkSize ?? DEFAULT_CLUSTER_NAMING_CHUNK_SIZE;
        const chunks = chunkArray(compactPayload, chunkSize);
        const modelToUse = resolvePromptModel(promptTemplate.model, this.settings.modelRoles.synthesis);
        const namingConfig = buildClusterNamingConfig(this.settings.synthesisGenerationConfig);
        const template = sanitizeClusterNamerPrompt(promptTemplate.user_prompt_template);

        const collected: ClusterNameItem[] = [];
        let completedClusters = 0;
        let failedChunks = 0;

        const runNamingBatch = async (batch: ClusterNamerPayload[], label: string, maxRetries: number): Promise<ClusterNameItem[]> => {
            const payloadYaml = stringifyYaml(batch);
            const prompt = template.replace(/{CLUSTERS_PAYLOAD}/g, () => payloadYaml);
            const allowedIds = new Set(batch.map(item => item.id));
            const result = await this.engine.callGeminiAPI(
                prompt,
                modelToUse,
                [],
                'cluster_naming',
                namingConfig,
                45000,
                {
                    maxRetries,
                    baseDelayMs: 4000,
                    abortSignal: options?.abortSignal,
                    systemInstruction: promptTemplate.system_prompt,
                    onRetry: (attempt, retries, delayMs, _err, isKeyError) => {
                        const msg = isKeyError
                            ? `⚠️ Лимит квоты (${label}). Смена ключа... (${attempt}/${retries})`
                            : `⚠️ Ошибка API (${label}). Повтор через ${(delayMs / 1000).toFixed(1)} сек... (${attempt}/${retries})`;
                        if (dashboard) dashboard.addLogMessage(msg, true);
                        else Logger.warn(msg);
                    }
                }
            );
            return extractClusterNamesJson(result.responseText, allowedIds);
        };

        for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
            if (options?.abortSignal?.aborted) {
                dashboard?.addLogMessage(`⏹ Именование остановлено пользователем (успешно: ${collected.length}/${compactPayload.length}).`, true);
                break;
            }

            const chunk = chunks[chunkIndex];
            const label = `пакет ${chunkIndex + 1}/${chunks.length}`;

            dashboard?.addLogMessage(`Именование кластеров: ${label} (столов: ${chunk.length}, без thinking_level)...`);

            try {
                const parsedItems = await runNamingBatch(chunk, label, 3);
                collected.push(...parsedItems);
                dashboard?.addLogMessage(`✅ Пакет ${chunkIndex + 1}/${chunks.length}: получено названий ${parsedItems.length}/${chunk.length}.`);
            } catch (error) {
                if ((error as Error)?.name === 'AbortError' || options?.abortSignal?.aborted) {
                    dashboard?.addLogMessage(`⏹ Именование остановлено пользователем (сохранено: ${collected.length}/${compactPayload.length}).`, true);
                    break;
                }
                if (chunk.length > 1) {
                    const mid = Math.ceil(chunk.length / 2);
                    const subChunks = [chunk.slice(0, mid), chunk.slice(mid)];
                    dashboard?.addLogMessage(`⚠️ Пакет ${chunkIndex + 1}/${chunks.length} не прошёл целиком. Пробую разделить пополам (${subChunks[0].length} + ${subChunks[1].length})...`, true);
                    let subFailed = 0;
                    for (let s = 0; s < subChunks.length; s++) {
                        if (options?.abortSignal?.aborted) break;
                        const sub = subChunks[s];
                        const subLabel = `пакет ${chunkIndex + 1}.${s + 1}/${chunks.length}`;
                        try {
                            const subItems = await runNamingBatch(sub, subLabel, 2);
                            collected.push(...subItems);
                            dashboard?.addLogMessage(`✅ ${subLabel}: получено названий ${subItems.length}/${sub.length}.`);
                        } catch (subError) {
                            if ((subError as Error)?.name === 'AbortError' || options?.abortSignal?.aborted) break;
                            subFailed++;
                            const errMsg = (subError as Error)?.message || String(subError);
                            const msg = `⚠️ ${subLabel} не удался: ${errMsg}`;
                            Logger.error(`[Clusterer] ${msg}`, subError);
                            dashboard?.addLogMessage(msg, true);
                        }
                    }
                    if (subFailed > 0) failedChunks++;
                    if (options?.abortSignal?.aborted) break;
                } else {
                    failedChunks++;
                    const errMsg = (error as Error)?.message || String(error);
                    const msg = `⚠️ Пакет ${chunkIndex + 1}/${chunks.length} не удался: ${errMsg}`;
                    Logger.error(`[Clusterer] ${msg}`, error);
                    if (dashboard) dashboard.addLogMessage(msg, true);
                }
            }

            completedClusters += chunk.length;
            options?.onProgress?.(completedClusters, compactPayload.length);
        }

        if (failedChunks > 0 && collected.length > 0) {
            dashboard?.addLogMessage(`⚠️ Сохранено ${collected.length} названий. Пропущено пакетов: ${failedChunks}. Повторить можно кнопкой «✨ Назвать пустые».`, true);
        } else if (collected.length === 0 && !options?.abortSignal?.aborted) {
            dashboard?.addLogMessage('❌ Не удалось получить названия кластеров от AI. Попробуйте позже или выберите другую модель для синтеза.', true);
        }

        return collected;
    }
}
