// vault-cortex-ai/src/TFIDF_Engine.ts
// v1.0.0 @ 2025-11-15 15:00:00
/**
 * @file TFIDF_Engine.ts
 * @description Implements a Term Frequency-Inverse Document Frequency (TF-IDF) vectorizer. This engine analyzes a corpus of documents to create lexical vectors, enabling fast, local similarity searches.
 * @module TFIDF_Engine
 * 
 * @changelog
 * - 1.0.0 (2025-11-15): Initial creation. Implements corpus processing, vocabulary building, IDF calculation, and vector generation for individual documents.
 */

// A basic list of Russian stop words. This can be expanded.
const RUSSIAN_STOP_WORDS = new Set([
    'и', 'в', 'во', 'не', 'что', 'он', 'на', 'я', 'с', 'со', 'как', 'а', 'то', 'все', 'она', 'так', 'его', 'но', 'да', 'ты', 'к', 'у', 'же', 'вы', 'за', 'бы', 'по', 'только', 'ее', 'мне', 'было', 'вот', 'от', 'меня', 'еще', 'нет', 'о', 'из', 'ему', 'теперь', 'когда', 'даже', 'ну', 'вдруг', 'ли', 'если', 'уже', 'или', 'ни', 'быть', 'был', 'него', 'до', 'вас', 'нибудь', 'опять', 'уж', 'вам', 'ведь', 'там', 'потом', 'себя', 'ничего', 'ей', 'может', 'они', 'тут', 'где', 'есть', 'надо', 'ней', 'для', 'мы', 'тебя', 'их', 'чем', 'была', 'сам', 'чтоб', 'без', 'будто', 'чего', 'раз', 'тоже', 'себе', 'под', 'будет', 'ж', 'тогда', 'кто', 'этот', 'того', 'потому', 'этого', 'какой', 'совсем', 'ним', 'здесь', 'этом', 'один', 'почти', 'мой', 'тем', 'чтобы', 'нее', 'сейчас', 'были', 'куда', 'зачем', 'всех', 'никогда', 'можно', 'при', 'наконец', 'два', 'об', 'другой', 'хоть', 'после', 'над', 'больше', 'тот', 'через', 'эти', 'нас', 'про', 'всего', 'них', 'какая', 'много', 'разве', 'три', 'эту', 'моя', 'впрочем', 'хорошо', 'свою', 'этой', 'перед', 'иногда', 'лучше', 'чуть', 'том', 'нельзя', 'такой', 'им', 'более', 'всегда', 'конечно', 'всю', 'между'
]);


/**
 * @interface TFIDFState
 * @description Represents the serializable state of the TFIDFEngine, including the vocabulary and IDF weights.
 */
export interface TFIDFState {
    vocabulary: [string, number][]; // Word to index mapping
    idf: [string, number][];      // Word to IDF score mapping
}

/**
 * @class TFIDFEngine
 * @description Manages the creation of a vocabulary from a document corpus and calculates TF-IDF vectors.
 */
export class TFIDFEngine {
    private vocabulary: Map<string, number> = new Map();
    private idf: Map<string, number> = new Map();
    private isInitialized = false;

    /**
     * Tokenizes text into words, converts to lowercase, and removes stop words.
     * @param text The input string.
     * @returns An array of normalized words.
     */
    private tokenize(text: string): string[] {
        if (!text) return [];
        return text
            .toLowerCase()
            .match(/\b\w+\b/g) // Extracts words
            ?.filter(word => !RUSSIAN_STOP_WORDS.has(word) && isNaN(parseInt(word))) || []; // Removes stop words and numbers
    }

    /**
     * Processes a corpus of documents to build the vocabulary and calculate IDF scores.
     * This must be called before any vectors can be calculated.
     * @param documents An array of documents, each with content.
     */
    public processCorpus(documents: { content: string }[]): void {
        const docCount = documents.length;
        if (docCount === 0) return;

        const docFrequencies: Map<string, number> = new Map();
        const allWords = new Set<string>();

        // First pass: build vocabulary and document frequencies
        for (const doc of documents) {
            const tokens = this.tokenize(doc.content);
            const uniqueTokensInDoc = new Set(tokens);
            for (const token of uniqueTokensInDoc) {
                docFrequencies.set(token, (docFrequencies.get(token) || 0) + 1);
                allWords.add(token);
            }
        }

        // Create vocabulary map (word -> index)
        this.vocabulary = new Map(Array.from(allWords).map((word, index) => [word, index]));
        
        // Calculate IDF scores for each word in the vocabulary
        this.idf = new Map();
        for (const word of this.vocabulary.keys()) {
            const df = docFrequencies.get(word) || 0;
            // Use smoothing (add 1) to avoid division by zero
            const idfScore = Math.log((docCount + 1) / (df + 1)) + 1;
            this.idf.set(word, idfScore);
        }

        this.isInitialized = true;
    }

    /**
     * Calculates the TF-IDF vector for a single document's content.
     * @param content The text content of the document.
     * @returns A TF-IDF vector (number array) or null if the engine is not initialized.
     */
    public calculateVector(content: string): number[] | null {
        if (!this.isInitialized) {
            console.warn("TF-IDF Engine not initialized. Call processCorpus first.");
            return null;
        }

        const vector = new Array(this.vocabulary.size).fill(0);
        const tokens = this.tokenize(content);
        if (tokens.length === 0) return vector;

        const termFrequencies: Map<string, number> = new Map();
        for (const token of tokens) {
            termFrequencies.set(token, (termFrequencies.get(token) || 0) + 1);
        }

        for (const [term, count] of termFrequencies.entries()) {
            const termIndex = this.vocabulary.get(term);
            if (termIndex !== undefined) {
                const tf = count / tokens.length;
                const idf = this.idf.get(term) || 0;
                vector[termIndex] = tf * idf;
            }
        }
        
        // Normalize the vector (L2 normalization)
        const magnitude = Math.sqrt(vector.reduce((sum, val) => sum + val * val, 0));
        if (magnitude > 0) {
            return vector.map(val => val / magnitude);
        }

        return vector;
    }

    /**
     * Retrieves the current state of the engine for serialization.
     * @returns The engine's state.
     */
    public getState(): TFIDFState {
        return {
            vocabulary: Array.from(this.vocabulary.entries()),
            idf: Array.from(this.idf.entries()),
        };
    }

    /**
     * Loads a previously saved state into the engine.
     * @param state The state to load.
     */
    public loadState(state: TFIDFState): void {
        if (state.vocabulary && state.idf) {
            this.vocabulary = new Map(state.vocabulary);
            this.idf = new Map(state.idf);
            this.isInitialized = this.vocabulary.size > 0;
        }
    }
}
