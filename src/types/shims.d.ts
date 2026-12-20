declare module 'ml-kmeans' {
    export interface KMeansResult {
        clusters: number[];
        centroids: Array<{ centroid: number[]; error: number; size: number }>;
        iterations: number;
        converged: boolean;
    }
    export default function kmeans(
        data: number[][],
        k: number,
        options?: { maxIterations?: number; initialization?: string }
    ): KMeansResult;
}

declare module './workers/clustering.worker' {
    export default class ClusteringWorker extends Worker {
        constructor();
    }
}
