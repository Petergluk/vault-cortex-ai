// vault-cortex-ai/src/TFIDF_Engine.ts
// v4.0.0 @ 2025-11-18 04:55:00
/**
 * @file TFIDF_Engine.ts
 * @description Implements TF-IDF vectorizer using the 'natural' library for pure JavaScript stemming, ensuring compatibility with the Obsidian environment.
 * @module TFIDF_Engine
 * 
 * @changelog
 * - 4.0.0 (2025-11-18): [FIX/CRITICAL] Replaced the incompatible 'mystem3' library with the 'natural' library (PorterStemmerRu). This resolves the plugin load failure by using a pure JavaScript solution for word normalization.
 * - 3.2.0 (2025-11-22): [FIX/CRITICAL] Reverted to a static import for 'mystem3' and marked it as external in esbuild config to resolve plugin load failure.
 * - 3.1.0 (2025-11-22): [FIX/CRITICAL] Switched to dynamic `require` for 'mystem3'.
 */

import { TokenizerMode } from './settings';
import { RUSSIAN_STOP_WORDS } from './core/stopwords';
import { WordTokenizer, PorterStemmerRu } from 'natural';

export interface TFIDFState {
    vocabulary: [string, number][];
    idf: [string, number][];
}

export class TFIDFEngine {
    private vocabulary: Map<string, number> = new Map();
    private idf: Map<string, number> = new Map();
    private isInitialized = false;
    private tokenizer: WordTokenizer;
    private stemmer: typeof PorterStemmerRu;

    constructor() {
        this.tokenizer = new WordTokenizer();
        this.stemmer = PorterStemmerRu;
    }
    
    public setTokenizerMode(mode: TokenizerMode) { /* Deprecated, natural handles this better */ }

    private _stripFrontmatter(content: string): string {
        const yamlRegex = /^---\s*[\s\S]*?---\s*/;
        return content.replace(yamlRegex, '').trim();
    }

    /**
     * Uses the 'natural' library to tokenize and stem text.
     */
    private tokenize(text: string): string[] {
        if (!text) return [];
        const cleanContent = this._stripFrontmatter(text.toLowerCase());
        
        try {
            const tokens = this.tokenizer.tokenize(cleanContent);
            if (!tokens) return [];

            return tokens
                .map(token => this.stemmer.stem(token))
                .filter(stem => 
                    stem.length >= 2 && // Stems can be shorter
                    !RUSSIAN_STOP_WORDS.has(stem)
                );
        } catch (e) {
            console.error("Natural Tokenizer/Stemmer error:", e);
            return [];
        }
    }

    /**
     * Processes the entire corpus to build TF-IDF model. This is now fully synchronous.
     */
    public async processCorpus(documents: { content: string }[]): Promise<void> {
        const docCount = documents.length;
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

        const vocabulary = Array.from(allWords).map((word, index) => [word, index] as [string, number]);
        
        const idf: [string, number][] = [];
        for (const word of allWords) {
            const df = docFrequencies.get(word) || 0;
            const idfScore = Math.log((docCount + 1) / (df + 1)) + 1; 
            idf.push([word, idfScore]);
        }
        
        this.vocabulary = new Map(vocabulary);
        this.idf = new Map(idf);
        this.isInitialized = true;
    }

    public async calculateVector(content: string): Promise<number[] | null> {
        if (!this.isInitialized) {
            console.warn("TF-IDF Engine not initialized.");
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
