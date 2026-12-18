// vault-cortex-ai/src/workers/clustering.worker.ts
// v1.0.0 @ 2025-11-20 12:30:00
/**
 * @file clustering.worker.ts
 * @description Web Worker for performing heavy K-Means clustering calculations off the main thread.
 * @module workers/clustering
 * 
 * @changelog
 * - 1.0.0 (2025-11-20): Initial creation. Implements K-Means calculation using 'ml-kmeans'.
 */

import kmeans from "ml-kmeans";

/**
 * @interface ClusteringMessage
 * @description Defines the structure of the data sent to this worker.
 */
interface ClusteringMessage {
    vectors: number[][];
    numClusters: number;
    filePaths: string[];
}

const ctx: Worker = self as any;

/**
 * @description Handles incoming messages from the main thread to start the clustering process.
 */
ctx.onmessage = (event: MessageEvent<ClusteringMessage>) => {
    const { vectors, numClusters, filePaths } = event.data;

    try {
        // Perform the synchronous, CPU-intensive K-Means calculation.
        const kmeansResult = kmeans(vectors, numClusters, { 
            maxIterations: 100,
            initialization: 'kmeans++' 
        });

        // Map the file paths to their assigned cluster IDs.
        const clusterMapping: [string, number][] = [];
        kmeansResult.clusters.forEach((clusterId: number, index: number) => {
            clusterMapping.push([filePaths[index], clusterId]);
        });

        const clusterCentroids = kmeansResult.centroids.map(c => c.centroid);

        // Send the successful result back to the main thread.
        ctx.postMessage({
            success: true,
            payload: {
                clusterMapping,
                clusterCentroids
            }
        });

    } catch (error) {
        // If an error occurs, send an error message back to the main thread.
        ctx.postMessage({
            success: false,
            error: (error as Error).message
        });
    }
};

// Export constructor type for TypeScript; esbuild-plugin-inline-worker replaces this import with an inline Worker constructor.
export default null as unknown as { new (): Worker };
