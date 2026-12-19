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

declare module 'natural/lib/natural/tokenizers/regexp_tokenizer' {
    export class RegexpTokenizer {
        constructor(options?: { pattern?: RegExp; gaps?: boolean; discardEmpty?: boolean });
        tokenize(text: string): string[];
    }
    export class WordTokenizer extends RegexpTokenizer {}
}

declare module 'natural/lib/natural/stemmers/porter_stemmer_ru' {
    const PorterStemmerRu: {
        stem(token: string): string;
    };
    export default PorterStemmerRu;
}

declare module 'natural/lib/natural/stemmers/porter_stemmer' {
    const PorterStemmer: {
        stem(token: string): string;
    };
    export default PorterStemmer;
}
