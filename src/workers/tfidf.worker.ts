// vault-cortex-ai/src/workers/tfidf.worker.ts
// v1.1.0 @ 2025-11-20 15:00:00
/**
 * @file tfidf.worker.ts
 * @description Web Worker for processing the text corpus to build vocabulary and IDF scores.
 * @module workers/tfidf
 * @changelog
 * - 1.1.0 (2025-11-20): [REFACTOR/DRY] Centralized the stop words list by importing it from `core/stopwords.ts`.
 * - 1.0.1 (2025-11-20): [FIX/REGRESSION] Restored the full, expanded list of Russian stop words.
 */

import { RUSSIAN_STOP_WORDS } from '../core/stopwords';

/**
 * @interface CorpusMessage
 * @description Defines the structure of the data sent to this worker.
 */
interface CorpusMessage {
    documents: { content: string }[];
    tokenizerMode: 'unicode' | 'latin' | 'cyrillic';
}

const ctx: Worker = self as any;

const stripFrontmatter = (content: string): string => {
    const yamlRegex = /^---\s*[\s\S]*?---\s*/;
    return content.replace(yamlRegex, '').trim();
};

const tokenize = (text: string, tokenizerMode: 'unicode' | 'latin' | 'cyrillic'): string[] => {
    if (!text) return [];
    const cleanContent = stripFrontmatter(text);
    
    let regex: RegExp;
    switch (tokenizerMode) {
        case 'latin': regex = /[a-zA-Z]+/g; break;
        case 'cyrillic': regex = /[а-яА-ЯёЁ]+/g; break;
        default: regex = /\p{L}+/gu; break;
    }

    const words = cleanContent.toLowerCase().match(regex);

    return words?.filter(word => 
            word.length >= 3 &&
            !RUSSIAN_STOP_WORDS.has(word) && 
            isNaN(parseInt(word))
        ) || [];
};


/**
 * @description Handles incoming messages from the main thread to start corpus processing.
 */
ctx.onmessage = (event: MessageEvent<CorpusMessage>) => {
    const { documents, tokenizerMode } = event.data;
    const docCount = documents.length;
    if (docCount === 0) {
        ctx.postMessage({ success: true, payload: { vocabulary: [], idf: [] } });
        return;
    }

    try {
        const docFrequencies: Map<string, number> = new Map();
        const allWords = new Set<string>();

        // First pass: find all unique words and their document frequencies.
        for (let i = 0; i < docCount; i++) {
            const doc = documents[i];
            const tokens = tokenize(doc.content, tokenizerMode);
            const uniqueTokensInDoc = new Set(tokens);
            
            for (const token of uniqueTokensInDoc) {
                docFrequencies.set(token, (docFrequencies.get(token) || 0) + 1);
                allWords.add(token);
            }
        }

        // Create the vocabulary map (word -> index).
        const vocabulary = Array.from(allWords).map((word, index) => [word, index] as [string, number]);
        
        // Calculate IDF scores for each word.
        const idf: [string, number][] = [];
        for (const word of allWords) {
            const df = docFrequencies.get(word) || 0;
            const idfScore = Math.log((docCount + 1) / (df + 1)) + 1; 
            idf.push([word, idfScore]);
        }
        
        ctx.postMessage({ success: true, payload: { vocabulary, idf } });

    } catch (error) {
        ctx.postMessage({ success: false, error: (error as Error).message });
    }
};
