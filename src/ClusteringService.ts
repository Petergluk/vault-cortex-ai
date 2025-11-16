// vault-cortex-ai/src/ClusteringService.ts
// v1.0.0 @ 2025-11-16 17:36:00
/**
 * @file ClusteringService.ts
 * @description Реализует логику кластеризации K-Means на основе лексических векторов (TF-IDF) для автоматического создания "Тематических Столов" и их именование через AI.
 * @module ClusteringService
 * 
 * @changelog
 * - 1.0.0 (2025-11-16): [REFACTOR] Initial creation. Logic moved from indexer.ts and clustering.ts to adhere to Single Responsibility Principle. Fixed critical bug with kmeans import.
 */

import { IndexedFile } from "./indexer";
import { TFIDFEngine } from "./TFIDF_Engine";
import kmeans from "ml-kmeans"; // FIX: Correctly import the kmeans function
import { Notice, stringifyYaml } from "obsidian";
import { AIEnrichmentEngine } from "./engine";
import { VaultCortexSettings, ClusterNameItem } from "./settings";

/**
 * @interface ClusterResult
 * @description Результат кластеризации для последующего сохранения в индексе.
 */
export interface ClusterResult {
    filePathToClusterId: Map<string, number>;
    clusterCentroids: number[][];
}

/**
 * @class ClusteringService
 * @description Сервис для выполнения K-Means кластеризации и AI-именования кластеров.
 */
export class ClusteringService {
    
    private settings: VaultCortexSettings;
    private engine: AIEnrichmentEngine;

    constructor(settings: VaultCortexSettings, engine: AIEnrichmentEngine) {
        this.settings = settings;
        this.engine = engine;
    }

    /**
     * Выполняет кластеризацию K-Means на лексических векторах (TF-IDF).
     * @param files Массив проиндексированных файлов.
     * @param numClusters Желаемое количество кластеров (K).
     * @returns Объект ClusterResult с Map'ом соответствия файлов кластерам и центроидами.
     */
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
            // FIX: The function is called directly from the import, not as a method of an object.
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
    
    /**
     * Извлекает ключевые слова из вектора центроида, используя словарь TF-IDF.
     * @param centroid Вектор центроида кластера.
     * @param tfidfEngine Экземпляр TFIDFEngine для доступа к словарю.
     * @param topN Количество ключевых слов для извлечения.
     * @returns Массив ключевых слов.
     */
    public getTopTermsForCentroid(centroid: number[], tfidfEngine: TFIDFEngine, topN: number = 5): string[] {
        const state = tfidfEngine.getState();
        const vocabulary = new Map(state.vocabulary); // word -> index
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
    
    /**
     * Отправляет ключевые слова кластеров в AI для генерации осмысленных имен.
     * @param clustersPayload Массив объектов с ID кластера и его ключевыми терминами.
     * @returns Промис, разрешающийся в массив объектов с ID кластера и именем.
     */
    public async generateClusterNames(clustersPayload: { id: number, terms: string[] }[]): Promise<ClusterNameItem[]> {
        if (clustersPayload.length === 0) return [];
        
        const promptTemplate = this.settings.prompts.find(p => p.id === 'cluster_namer');
        if (!promptTemplate) {
            new Notice('Ошибка: промпт "Cluster Namer" не найден.');
            return [];
        }
        
        const payloadYaml = stringifyYaml(clustersPayload);
        const prompt = promptTemplate.user_prompt_template.replace(/{CLUSTERS_PAYLOAD}/g, payloadYaml);
        const modelToUse = this.settings.modelRoles.synthesis; 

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
                // We don't need topTerms from the AI, we generate them locally.
                if (Array.isArray(parsed) && parsed.every(item => typeof item.id === 'number' && typeof item.name === 'string')) {
                    return parsed.map(item => ({ id: item.id, name: item.name, topTerms: [] })); // topTerms will be added by the caller
                }
            }

            console.error('[Clusterer] Не удалось распарсить ответ AI для именования кластеров:', responseText);
            return [];
            
        } catch (error) {
            console.error('[Clusterer] Ошибка при вызове AI для именования кластеров:', error);
            new Notice('Ошибка именования кластеров AI. Проверьте консоль.');
            return [];
        }
    }
}
