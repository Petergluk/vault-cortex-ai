// vault-cortex-ai/src/TFIDF_Engine.ts
// v1.2.1 @ 2025-11-16 19:40:00
/**
 * @file TFIDF_Engine.ts
 * @description Implements a Term Frequency-Inverse Document Frequency (TF-IDF) vectorizer. This engine analyzes a corpus of documents to create lexical vectors, enabling fast, local similarity searches.
 * @module TFIDF_Engine
 * 
 * @changelog
 * - 1.2.1 (2025-11-16): [FIX/CRITICAL] Replaced the non-Cyrillic-aware `\w+` regex with a Unicode-aware `\p{L}+` regex in `tokenize`. This fixes the root cause of incorrect clustering based on Latin-only keywords.
 * - 1.2.0 (2025-11-16): [FIX/LOGIC] Improved `tokenize` to filter out short words (less than 3 chars) to significantly improve cluster quality by removing noise.
 * - 1.1.0 (2025-11-16): [FIX/CRITICAL] Added `_stripFrontmatter` method to `tokenize` to prevent metadata keys from polluting the TF-IDF vocabulary.
 */

const RUSSIAN_STOP_WORDS = new Set([
    'и', 'в', 'во', 'не', 'что', 'он', 'на', 'я', 'с', 'со', 'как', 'а', 'то', 'все', 'она', 'так', 'его', 'но', 'да', 'ты', 'к', 'у', 'же', 'вы', 'за', 'бы', 'по', 'только', 'ее', 'мне', 'было', 'вот', 'от', 'меня', 'еще', 'нет', 'о', 'из', 'ему', 'теперь', 'когда', 'даже', 'ну', 'вдруг', 'ли', 'если', 'уже', 'или', 'ни', 'быть', 'был', 'него', 'до', 'вас', 'нибудь', 'опять', 'уж', 'вам', 'ведь', 'там', 'потом', 'себя', 'ничего', 'ей', 'может', 'они', 'тут', 'где', 'есть', 'надо', 'ней', 'для', 'мы', 'тебя', 'их', 'чем', 'была', 'сам', 'чтоб', 'без', 'будто', 'чего', 'раз', 'тоже', 'себе', 'под', 'будет', 'ж', 'тогда', 'кто', 'этот', 'того', 'потому', 'этого', 'какой', 'совсем', 'ним', 'здесь', 'этом', 'один', 'почти', 'мой', 'тем', 'чтобы', 'нее', 'сейчас', 'были', 'куда', 'зачем', 'всех', 'никогда', 'можно', 'при', 'наконец', 'два', 'об', 'другой', 'хоть', 'после', 'над', 'больше', 'тот', 'через', 'эти', 'нас', 'про', 'всего', 'них', 'какая', 'много', 'разве', 'три', 'эту', 'моя', 'впрочем', 'хорошо', 'свою', 'этой', 'перед', 'иногда', 'лучше', 'чуть', 'том', 'нельзя', 'такой', 'им', 'более', 'всегда', 'конечно', 'всю', 'между'
]);

export interface TFIDFState {
    vocabulary: [string, number][];
    idf: [string, number][];
}

export class TFIDFEngine {
    private vocabulary: Map<string, number> = new Map();
    private idf: Map<string, number> = new Map();
    private isInitialized = false;

    private _stripFrontmatter(content: string): string {
        const yamlRegex = /^---\s*[\s\S]*?---\s*/;
        return content.replace(yamlRegex, '').trim();
    }

    private tokenize(text: string): string[] {
        if (!text) return [];
        const cleanContent = this._stripFrontmatter(text);
        
        // FIX: Use Unicode-aware regex `\p{L}` to match letters from any language (including Cyrillic).
        // The `u` flag is essential for this to work.
        const words = cleanContent.toLowerCase().match(/\p{L}+/gu);

        return words?.filter(word => 
                word.length >= 3 && // Filter out very short words
                !RUSSIAN_STOP_WORDS.has(word) && 
                isNaN(parseInt(word))
            ) || [];
    }

    public processCorpus(documents: { content: string }[]): void {
        const docCount = documents.length;
        if (docCount === 0) return;

        const docFrequencies: Map<string, number> = new Map();
        const allWords = new Set<string>();

        for (const doc of documents) {
            const tokens = this.tokenize(doc.content);
            const uniqueTokensInDoc = new Set(tokens);
            for (const token of uniqueTokensInDoc) {
                docFrequencies.set(token, (docFrequencies.get(token) || 0) + 1);
                allWords.add(token);
            }
        }

        this.vocabulary = new Map(Array.from(allWords).map((word, index) => [word, index]));
        
        this.idf = new Map();
        for (const word of this.vocabulary.keys()) {
            const df = docFrequencies.get(word) || 0;
            const idfScore = Math.log((docCount + 1) / (df + 1)) + 1;
            this.idf.set(word, idfScore);
        }

        this.isInitialized = true;
    }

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
        
        const magnitude = Math.sqrt(vector.reduce((sum, val) => sum + val * val, 0));
        if (magnitude > 0) {
            return vector.map(val => val / magnitude);
        }

        return vector;
    }

    public getState(): TFIDFState {
        return {
            vocabulary: Array.from(this.vocabulary.entries()),
            idf: Array.from(this.idf.entries()),
        };
    }

    public loadState(state: TFIDFState): void {
        if (state.vocabulary && state.idf) {
            this.vocabulary = new Map(state.vocabulary);
            this.idf = new Map(state.idf);
            this.isInitialized = this.vocabulary.size > 0;
        }
    }
}
