// vault-cortex-ai/src/clustering.ts
// v1.1.0 @ 2025-11-16 06:55:00
/**
 * @file clustering.ts
 * @description Реализует логику кластеризации K-Means на основе лексических векторов (TF-IDF) для автоматического создания "Тематических Столов" и их именование через AI.
 * @module clustering
 * 
 * @changelog
 * - 1.1.0 (2025-11-16): [FEATURE/AI] Added `generateClusterNames` method to call the AI for naming clusters based on their top terms.
 * - 1.0.0 (2025-11-16): Initial creation. Implements LexicalClusterer using ml-kmeans.
 */

import { IndexedFile } from "./indexer";
import { TFIDFEngine } from "./TFIDF_Engine";
import { default as KMeans } from "ml-kmeans";
import { Notice, stringifyYaml } from "obsidian";
import { AIEnrichmentEngine } from "./engine"; // Import engine
import { VaultCortexSettings, ClusterNameItem } from "./settings"; // Import settings/types

/**
 * @interface ClusterResult
 * @description Результат кластеризации для последующего сохранения в индексе.
 */
export interface ClusterResult {
    filePathToClusterId: Map<string, number>;
    clusterCentroids: number[][];
}

/**
 * @class LexicalClusterer
 * @description Сервис для выполнения K-Means кластеризации на массиве лексических векторов.
 */
export class LexicalClusterer {
    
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
        // 1. Фильтруем файлы и собираем векторы
        const validFiles = files.filter(f => f.lexicalVector && f.lexicalVector.length > 0);
        
        if (validFiles.length < numClusters) {
            console.warn(`[Clusterer] Недостаточно файлов (${validFiles.length}) для ${numClusters} кластеров. Кластеризация пропущена.`);
            return { filePathToClusterId: new Map(), clusterCentroids: [] };
        }
        
        const vectors = validFiles.map(f => f.lexicalVector as number[]);
        const filePaths = validFiles.map(f => f.path);
        
        console.log(`[Clusterer] Начинаю K-Means кластеризацию для ${validFiles.length} файлов на ${numClusters} кластеров...`);
        
        try {
            // 2. Выполняем K-Means
            const kmeansResult = KMeans.kmeans(vectors, numClusters, { maxIterations: 100 });

            // 3. Собираем результат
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

        // Сопоставляем значения центроида с индексами
        const termScores = centroid.map((score, index) => ({
            term: indexToWord[index],
            score: score
        }));

        // Сортируем по убыванию и берем Top N
        return termScores
            .filter(item => item.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, topN)
            .map(item => item.term);
    }
    
    /**
     * Отправляет ключевые слова кластеров в AI для генерации осмысленных имен.
     * @param centroids Векторы центроидов кластеров.
     * @param tfidfEngine Экземпляр TFIDFEngine.
     * @returns Промис, разрешающийся в массив объектов с ID кластера и именем.
     */
    public async generateClusterNames(centroids: number[][], tfidfEngine: TFIDFEngine): Promise<ClusterNameItem[]> {
        const promptTemplate = this.settings.prompts.find(p => p.id === 'cluster_namer');
        if (!promptTemplate) {
            new Notice('Ошибка: промпт "Cluster Namer" не найден.');
            return [];
        }
        
        const clustersPayload: { id: number, terms: string[] }[] = centroids.map((centroid, index) => ({
            id: index,
            terms: this.getTopTermsForCentroid(centroid, tfidfEngine, 7) // Берем 7 терминов для AI
        })).filter(c => c.terms.length > 0);
        
        if (clustersPayload.length === 0) return [];
        
        const payloadJson = stringifyYaml(clustersPayload);
        
        const prompt = promptTemplate.user_prompt_template
            .replace(/{CLUSTERS_PAYLOAD}/g, payloadJson);

        const modelToUse = this.settings.modelRoles.synthesis; 

        try {
            const { responseText } = await this.engine.callGeminiAPI(
                `${promptTemplate.system_prompt}\n\n${prompt}`, 
                modelToUse, 
                [], 
                'cluster_naming', 
                this.settings.synthesisGenerationConfig
            );
            
            // AI должен вернуть JSON-массив
            const jsonMatch = responseText.match(/\[[\s\S]*\]/);
            if (jsonMatch) {
                const parsed = JSON.parse(jsonMatch[0]);
                if (Array.isArray(parsed) && parsed.every(item => typeof item.id === 'number' && typeof item.name === 'string')) {
                    return parsed as ClusterNameItem[];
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
