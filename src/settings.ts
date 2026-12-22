// vault-cortex-ai/src/settings.ts
// v12.0.0 @ 2025-11-19 15:00:00
/**
 * @file settings.ts
 * @description Defines data structures, interfaces, and default values for the plugin's settings.
 * @module settings
 * 
 * @changelog
 * - 12.0.0 (2025-11-19): [FEATURE/RELIABILITY] Replaced single `geminiApiKey` with an `apiKeys` array to support multi-key rotation and failover. Added `ApiKeyEntry` interface.
 * - 11.5.0 (2025-11-16): [FEATURE/EXPERIMENT] Added `tokenizerMode` setting to allow user to choose between Unicode, Latin-only, and Cyrillic-only tokenization for clustering.
 * - 11.4.0 (2025-11-16): [FEATURE/CLUSTERING] Added `topTerms` to `ClusterNameItem`.
 */

import { DEFAULT_PROMPTS, DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS, DEFAULT_QUALITY_SCALE } from './defaults';
import { DictionaryItem, PromptItem } from './defaults';
import { SortField } from './browser/types';

export type GeminiModel =
    | 'gemini-helium'
    | 'gemini-3.8-flash'
    | 'gemini-3.5-flash'
    | 'gemini-3.5-flash-lite'
    | 'gemini-4-hydrogen'
    | 'gemini-4-neon'
    | 'gemini-4-argon'
    | 'gemini-4-carbon'
    | 'gemini-3.1-pro-preview'
    | 'gemini-3-pro-preview'
    | 'gemini-3-flash-preview'
    | 'gemini-2.5-pro'
    | 'gemini-2.5-flash'
    | 'gemini-2.5-flash-latest'
    | 'gemini-2.5-flash-preview'
    | 'gemini-2.5-flash-lite'
    | 'gemini-2.5-flash-lite-preview';

export type EmbeddingModel = 'gemini-embedding-2' | 'gemini-embedding-001';

export interface ModelOption<T extends string = string> {
    id: T;
    label: string;
}

export const GEMINI_MODEL_OPTIONS: ModelOption<GeminiModel>[] = [
    { id: 'gemini-helium', label: 'Gemini Helium ($1.50/$7.50 · Free)' },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Акция $0.75/$3.75 до 31.12.26, далее $1.50/$7.50)' },
    { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash ($1.50/$9.00 · Batch 50% off)' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Эконом · $0.30/$2.50 · Free)' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen ($1.50/$7.50 · Free)' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon (Сложный синтез · $3/$15 · Paid)' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon (Paid)' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon (Глубокий анализ · Paid)' },
    { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (Legacy)' },
    { id: 'gemini-3-pro-preview', label: 'Gemini 3 Pro (Legacy)' },
    { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (Legacy)' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Legacy)' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (Legacy)' },
];

export const EMBEDDING_MODEL_OPTIONS: ModelOption<EmbeddingModel>[] = [
    { id: 'gemini-embedding-2', label: 'gemini-embedding-2 (Рекомендуется · мультимодальная)' },
    { id: 'gemini-embedding-001', label: 'gemini-embedding-001 (Legacy text-only)' },
];

export const GEMINI_RATE_LIMITS: Record<GeminiModel, number> = {
    'gemini-helium': 10,
    'gemini-3.8-flash': 10,
    'gemini-3.5-flash': 10,
    'gemini-3.5-flash-lite': 15,
    'gemini-4-hydrogen': 10,
    'gemini-4-neon': 5,
    'gemini-4-argon': 5,
    'gemini-4-carbon': 5,
    'gemini-3.1-pro-preview': 2,
    'gemini-3-pro-preview': 2,
    'gemini-3-flash-preview': 10,
    'gemini-2.5-pro': 2,
    'gemini-2.5-flash': 10,
    'gemini-2.5-flash-latest': 10,
    'gemini-2.5-flash-preview': 10,
    'gemini-2.5-flash-lite': 15,
    'gemini-2.5-flash-lite-preview': 15,
};

export interface GenerationConfig {
    temperature: number;
    topP: number;
    maxOutputTokens: number;
}

export type GenesisStage = 'initial' | 'scouted' | 'unified' | 'classified';

export interface ClusterNameItem {
    id: number;
    name: string;
    topTerms: string[];
}

/**
 * @interface ApiKeyEntry
 * @description Structure for storing a single named API key with its usage statistics.
 */
export interface ApiKeyEntry {
    id: string; // Unique ID for React-like keying in UI
    name: string;
    key: string;
    enabled: boolean;
    successCount: number;
    failureCount: number;
    lastUsed: number; // timestamp
    consecutiveFailures?: number;
    cooldownUntil?: number;
    autoDisabledReason?: string;
    lastError?: string;
    lastErrorAt?: number;
}

export interface PendingTaxonomyItem {
    name: string;
    count: number;
}

export interface PendingTagMergeItem {
    targetTag: string;
    sourceTags: string[];
}

export interface VaultCortexSettings {
    apiKeys: ApiKeyEntry[];
    excludeFolders: string[];
    contentTypes: DictionaryItem[];
    statuses: DictionaryItem[];
    projects: DictionaryItem[];
    qualityScale: DictionaryItem[];
    pendingTaxonomyReview: {
        contentTypes: PendingTaxonomyItem[];
        statuses: PendingTaxonomyItem[];
        projects: PendingTaxonomyItem[];
    } | null;
    pendingTagReview: PendingTagMergeItem[] | null;
    rubricator: any;
    prompts: PromptItem[];
    maxBatchSizeInChars: number;
    skipProcessedFiles: boolean;
    minFileSize: number;
    useTaxonomyInAnalysis: boolean;
    analyzeSubfolders: boolean;
    autoOrganize: boolean;
    requestsPerMinute: number;
    modelRoles: { enrichment: GeminiModel; synthesis: GeminiModel; };
    embeddingModel: EmbeddingModel;
    enrichmentGenerationConfig: GenerationConfig;
    synthesisGenerationConfig: GenerationConfig;
    browserNotesPerPage: number;
    browserDefaultSortOrder: SortField;
    debugModeEnabled: boolean;
    debugLogRetentionDays: number; // 0 = keep forever, >0 = delete logs older than N days
    genesisStage: GenesisStage;
    numberOfClusters: number;
    clusterNames: ClusterNameItem[];
    tagMergeChunkSize: number;
}

export const DEFAULT_SETTINGS: VaultCortexSettings = {
    apiKeys: [],
    excludeFolders: ['.obsidian', '.trash', '_archive', '_VCAI_Debug_Logs'],
    contentTypes: DEFAULT_CONTENT_TYPES,
    statuses: DEFAULT_STATUSES,
    projects: DEFAULT_PROJECTS,
    qualityScale: DEFAULT_QUALITY_SCALE,
    pendingTaxonomyReview: null,
    pendingTagReview: null,
    rubricator: { name: "Не импортирован", structure: [] },
    prompts: DEFAULT_PROMPTS,
    maxBatchSizeInChars: 180000,
    skipProcessedFiles: true,
    minFileSize: 50,
    useTaxonomyInAnalysis: true,
    analyzeSubfolders: true,
    autoOrganize: false,
    requestsPerMinute: GEMINI_RATE_LIMITS['gemini-helium'],
    modelRoles: { enrichment: 'gemini-helium', synthesis: 'gemini-helium' },
    embeddingModel: 'gemini-embedding-2',
    enrichmentGenerationConfig: { temperature: 0.5, topP: 0.95, maxOutputTokens: 8192 },
    synthesisGenerationConfig: { temperature: 0.7, topP: 0.9, maxOutputTokens: 8192 },
    browserNotesPerPage: 50,
    browserDefaultSortOrder: 'path',
    debugModeEnabled: false,
    debugLogRetentionDays: 1,
    genesisStage: 'initial',
    numberOfClusters: 15,
    clusterNames: [],
    tagMergeChunkSize: 2000,
};
