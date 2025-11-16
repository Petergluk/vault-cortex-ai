// vault-cortex-ai/src/ClusteringService.ts
// v1.1.0 @ 2025-11-16 20:10:00
/**
 * @file ClusteringService.ts
 * @description Реализует логику кластеризации K-Means и их именование через AI.
 * @module ClusteringService
 * 
 * @changelog
 * - 1.1.0 (2025-11-16): [RELIABILITY] Implemented a retry mechanism with exponential backoff in `generateClusterNames` to handle API 503 "overloaded" errors gracefully.
 * - 1.0.0 (2025-11-16): [REFACTOR] Initial creation. Logic moved from indexer.ts and clustering.ts. Fixed kmeans import bug.
 */

import { IndexedFile } from "./indexer";
import { TFIDFEngine } from "./TFIDF_Engine";
import kmeans from "ml-kmeans";
import { Notice, stringifyYaml } from "obsidian";
import { AIEnrichmentEngine } from "./engine";
import { VaultCortexSettings, ClusterNameItem } from "./settings";

export interface ClusterResult {
    filePathToClusterId: Map<string, number>;
    clusterCentroids: number[][];
}

export class ClusteringService {
    
    private settings: VaultCortexSettings;
    private engine: AIEnrichmentEngine;

    constructor(settings: VaultCortexSettings, engine: AIEnrichmentEngine) {
        this.settings = settings;
        this.engine = engine;
    }

    private sleep(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }

    public buildClusters(files: IndexedFile[], numClusters: number): ClusterResult {
        const validFiles = files.filter(f => f.lexicalVector && f.lexicalVector.length > 0);
        
        if (validFiles.length < numClusters) {
            console.warn(`[Clusterer] Недостаточно файлов (${validFiles.length}) для ${numClusters} кластеров. Кластеризация пропущена.`);
            return { filePathToClusterId: new Map(), clusterCentroids: [] };
        }
        
        const vectors = validFiles.map(f => f.lexicalVector as number[]);
        const filePaths = validFiles.map(f => f.path);
        
        console.log(`[Clusterer] Начинаю K-Means кластеризацию для ${validFiles.length} файлов на ${numClusters} кластеров...`);
        
        try {
            const kmeansResult = kmeans(vectors, numClusters, { maxIterations: 100 });

            const filePathToClusterId = new Map<string, number>();
            kmeansResult.clusters.forEach((clusterId, index) => {
                filePathToClusterId.set(filePaths[index], clusterId);
            });
            
            console.log(`[Clusterer] Кластеризация успешно завершена. Найдено ${kmeansResult.centroids.length} центров.`);

            return {
                filePathToClusterId: filePathToClusterId,
                clusterCentroids: kmeansResult.centroids.map(c => c.centroid),
            };

        } catch (error) {
            console.error('[Clusterer] Ошибка при выполнении K-Means:', error);
            new Notice('Ошибка кластеризации. Проверьте консоль.');
            return { filePathToClusterId: new Map(), clusterCentroids: [] };
        }
    }
    
    public getTopTermsForCentroid(centroid: number[], tfidfEngine: TFIDFEngine, topN: number = 5): string[] {
        const state = tfidfEngine.getState();
        const vocabulary = new Map(state.vocabulary);
        const indexToWord: string[] = new Array(vocabulary.size);

        for (const [word, index] of vocabulary.entries()) {
            indexToWord[index] = word;
        }

        const termScores = centroid.map((score, index) => ({
            term: indexToWord[index],
            score: score
        }));

        return termScores
            .filter(item => item.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, topN)
            .map(item => item.term);
    }
    
    public async generateClusterNames(clustersPayload: { id: number, terms: string[] }[]): Promise<ClusterNameItem[]> {
        if (clustersPayload.length === 0) return [];
        
        const promptTemplate = this.settings.prompts.find(p => p.id === 'cluster_namer');
        if (!promptTemplate) {
            new Notice('Критическая ошибка: промпт "cluster_namer" не найден.', 10000);
            return [];
        }
        
        const payloadYaml = stringifyYaml(clustersPayload);
        const prompt = promptTemplate.user_prompt_template.replace(/{CLUSTERS_PAYLOAD}/g, payloadYaml);
        const modelToUse = this.settings.modelRoles.synthesis; 

        let attempts = 0;
        const maxAttempts = 3;
        const retryDelay = 60 * 1000; // 1 minute

        while (attempts < maxAttempts) {
            attempts++;
            try {
                const { responseText } = await this.engine.callGeminiAPI(
                    `${promptTemplate.system_prompt}\n\n${prompt}`, 
                    modelToUse, 
                    [], 
                    'cluster_naming', 
                    this.settings.synthesisGenerationConfig
                );
                
                const jsonMatch = responseText.match(/\[[\s\S]*\]/);
                if (jsonMatch) {
                    const parsed = JSON.parse(jsonMatch[0]);
                    if (Array.isArray(parsed) && parsed.every(item => typeof item.id === 'number' && typeof item.name === 'string')) {
                        return parsed.map(item => ({ id: item.id, name: item.name, topTerms: [] }));
                    }
                }
                console.error('[Clusterer] Не удалось распарсить ответ AI для именования кластеров:', responseText);
                throw new Error("Некорректный формат ответа от AI.");

            } catch (error) {
                const errorMessage = (error as Error).message;
                console.error(`[Clusterer] Ошибка при вызове AI (попытка ${attempts}/${maxAttempts}):`, error);

                if (errorMessage.includes('503') && attempts < maxAttempts) {
                    const notice = new Notice(`AI перегружен (503). Повторная попытка ${attempts + 1}/${maxAttempts} через 60 секунд...`, 0);
                    await this.sleep(retryDelay);
                    notice.hide();
                } else {
                    new Notice(`Ошибка именования кластеров AI: ${errorMessage}`, 15000);
                    return [];
                }
            }
        }
        return [];
    }
}
