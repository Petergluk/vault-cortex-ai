// vault-cortex-ai/src/TFIDF_Engine.ts
// v2.1.0 @ 2025-11-20 15:00:00
/**
 * @file TFIDF_Engine.ts
 * @description Implements a Term Frequency-Inverse Document Frequency (TF-IDF) vectorizer.
 * @module TFIDF_Engine
 * 
 * @changelog
 * - 2.1.0 (2025-11-20): [REFACTOR/DRY] Centralized the stop words list by importing it from `core/stopwords.ts`.
 * - 2.0.1 (2025-11-20): [FIX/REGRESSION] Restored the full, expanded list of Russian stop words that was accidentally removed.
 * - 2.0.0 (2025-11-20): [FEATURE/PERFORMANCE] Offloaded heavy corpus processing to a Web Worker to prevent UI freezing.
 */

import { TokenizerMode } from './settings';
import TfidfWorker from './workers/tfidf.worker?worker';
import { RUSSIAN_STOP_WORDS } from './core/stopwords';

export interface TFIDFState {
    vocabulary: [string, number][];
    idf: [string, number][];
}

export class TFIDFEngine {
    private vocabulary: Map<string, number> = new Map();
    private idf: Map<string, number> = new Map();
    private isInitialized = false;
    private tokenizerMode: TokenizerMode = 'unicode';

    public setTokenizerMode(mode: TokenizerMode) {
        this.tokenizerMode = mode;
    }

    private _stripFrontmatter(content: string): string {
        const yamlRegex = /^---\s*[\s\S]*?---\s*/;
        return content.replace(yamlRegex, '').trim();
    }

    private tokenize(text: string): string[] {
        if (!text) return [];
        const cleanContent = this._stripFrontmatter(text);
        
        let regex: RegExp;
        switch (this.tokenizerMode) {
            case 'latin':
                regex = /[a-zA-Z]+/g;
                break;
            case 'cyrillic':
                regex = /[а-яА-ЯёЁ]+/g;
                break;
            case 'unicode':
            default:
                regex = /\p{L}+/gu;
                break;
        }

        const words = cleanContent.toLowerCase().match(regex);

        return words?.filter(word => 
                word.length >= 3 &&
                !RUSSIAN_STOP_WORDS.has(word) && 
                isNaN(parseInt(word))
            ) || [];
    }

    /**
     * @description Processes a corpus of documents in a Web Worker to build the vocabulary and IDF scores without blocking the UI.
     * @param { { content: string }[] } documents - An array of documents to process.
     * @returns {Promise<void>} A promise that resolves when processing is complete.
     * @example
     * // const docs = files.map(f => ({ content: f.content }));
     * // await tfidfEngine.processCorpus(docs);
     */
    public async processCorpus(documents: { content: string }[]): Promise<void> {
        return new Promise((resolve, reject) => {
            if (documents.length === 0) {
                this.isInitialized = false;
                return resolve();
            }

            const worker = new TfidfWorker();
            
            worker.onmessage = (event) => {
                const { success, payload, error } = event.data;
                if (success) {
                    this.vocabulary = new Map(payload.vocabulary);
                    this.idf = new Map(payload.idf);
                    this.isInitialized = true;
                    resolve();
                } else {
                    reject(new Error(error));
                }
                worker.terminate();
            };

            worker.onerror = (event) => {
                reject(new Error(`TF-IDF Worker error: ${event.message}`));
                worker.terminate();
            };

            worker.postMessage({ documents, tokenizerMode: this.tokenizerMode });
        });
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
