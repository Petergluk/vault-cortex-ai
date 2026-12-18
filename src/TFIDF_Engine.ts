// vault-cortex-ai/src/TFIDF_Engine.ts
// v4.1.0
/**
 * @file TFIDF_Engine.ts
 * @description Implements synchronous TF-IDF vectorizer using natural submodules for lightweight bundle size,
 * proper pre-stem stopword filtering, and real TokenizerMode support.
 * @module TFIDF_Engine
 */

import { TokenizerMode } from './settings';
import { RUSSIAN_STOP_WORDS } from './core/stopwords';
import { WordTokenizer, RegexpTokenizer } from 'natural/lib/natural/tokenizers/regexp_tokenizer';
import PorterStemmerRu from 'natural/lib/natural/stemmers/porter_stemmer_ru';
import PorterStemmer from 'natural/lib/natural/stemmers/porter_stemmer';

const ENGLISH_STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'for', 'from',
    'has', 'have', 'he', 'her', 'his', 'in', 'is', 'it', 'its', 'of', 'on', 'or',
    'that', 'the', 'their', 'them', 'they', 'this', 'to', 'was', 'were', 'will', 'with'
]);

const CYRILLIC_CHAR_REGEX = /[\u0400-\u04FF]/;
const LATIN_WORD_REGEX = /^[a-z0-9]+$/;

export interface TFIDFState {
    vocabulary: [string, number][];
    idf: [string, number][];
}

export class TFIDFEngine {
    private vocabulary: Map<string, number> = new Map();
    private idf: Map<string, number> = new Map();
    private isInitialized = false;
    private tokenizerMode: TokenizerMode = 'unicode';
    private unicodeTokenizer = new WordTokenizer();
    private latinTokenizer = new RegexpTokenizer({ pattern: /[^a-zA-Z0-9]+/, gaps: true });
    private cyrillicTokenizer = new RegexpTokenizer({ pattern: /[^\u0400-\u04FF0-9]+/, gaps: true });

    public setTokenizerMode(mode: TokenizerMode): void {
        this.tokenizerMode = mode || 'unicode';
    }

    public getTokenizerMode(): TokenizerMode {
        return this.tokenizerMode;
    }

    private _stripFrontmatter(content: string): string {
        const yamlRegex = /^---\s*[\s\S]*?---\s*/;
        return content.replace(yamlRegex, '').trim();
    }

    private getActiveTokenizer(): RegexpTokenizer {
        if (this.tokenizerMode === 'latin') return this.latinTokenizer;
        if (this.tokenizerMode === 'cyrillic') return this.cyrillicTokenizer;
        return this.unicodeTokenizer;
    }

    /**
     * Tokenizes text, filters stopwords BEFORE stemming, and stems Cyrillic/Latin words separately.
     */
    private tokenize(text: string): string[] {
        if (!text) return [];
        const cleanContent = this._stripFrontmatter(text.toLowerCase());

        try {
            const rawTokens = this.getActiveTokenizer().tokenize(cleanContent);
            if (!rawTokens) return [];

            const stems: string[] = [];
            for (const rawToken of rawTokens) {
                const token = rawToken.trim();
                if (token.length < 2) continue;
                if (RUSSIAN_STOP_WORDS.has(token) || ENGLISH_STOP_WORDS.has(token)) continue;

                let stem = token;
                if (CYRILLIC_CHAR_REGEX.test(token)) {
                    stem = PorterStemmerRu.stem(token);
                } else if (LATIN_WORD_REGEX.test(token)) {
                    stem = PorterStemmer.stem(token);
                }

                if (stem.length >= 2) {
                    stems.push(stem);
                }
            }
            return stems;
        } catch (e) {
            console.error('Natural Tokenizer/Stemmer error:', e);
            return [];
        }
    }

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

    /**
     * Synchronous TF-IDF vector calculation so indexFile() receives number[] directly.
     */
    public calculateVector(content: string): number[] | null {
        if (!this.isInitialized) {
            console.warn('TF-IDF Engine not initialized.');
            return null;
        }

        const vector = new Array<number>(this.vocabulary.size).fill(0);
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
