// vault-cortex-ai/src/settings.ts
// v10.1.0 @ 2025-11-14 20:10:00

/**
 * @file settings.ts
 * @description Defines data structures, interfaces, and default values for the plugin's settings. This is the single source of truth for settings contracts.
 * @module settings
 * 
 * @changelog
 * - 10.1.0 (2025-11-14): [CRITICAL FIX] Changed `qualityScale` type from `string` to `DictionaryItem[]` to align with new data structure and fix UI rendering errors.
 * - 10.0.0 (2025-11-14): [REFACTOR] Major refactoring. This file now exclusively holds data contracts (interfaces, types) and default settings values. All UI logic has been moved to `settings-ui.ts` and `settings-editors.ts`.
 */

import { DEFAULT_PROMPTS, DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS, DEFAULT_QUALITY_SCALE } from './defaults';
import { DictionaryItem, PromptItem } from './defaults';

// Interfaces
export type GeminiModel = 'gemini-2.5-pro' | 'gemini-2.5-flash' | 'gemini-2.5-flash-latest' | 'gemini-2.5-flash-preview' | 'gemini-2.5-flash-lite' | 'gemini-2.5-flash-lite-preview';
export type EmbeddingModel = 'gemini-embedding-001' | 'gemini-embedding-exp-03-07';

export const GEMINI_RATE_LIMITS: Record<GeminiModel, number> = {
    'gemini-2.5-pro': 2,
    'gemini-2.5-flash': 10,
    'gemini-2.5-flash-latest': 10,
    'gemini-2.5-flash-preview': 10,
    'gemini-2.5-flash-lite': 15,
    'gemini-2.5-flash-lite-preview': 15,
};

export interface GenerationConfig { temperature: number; topP: number; maxOutputTokens: number; }

export interface VaultCortexSettings {
    geminiApiKey: string;
    ollamaEnabled: boolean;
    ollamaEndpoint: string;
    excludeFolders: string[];
    contentTypes: DictionaryItem[];
    statuses: DictionaryItem[];
    projects: DictionaryItem[];
    qualityScale: DictionaryItem[];
    rubricator: any;
    prompts: PromptItem[];
    maxBatchSizeInChars: number;
    skipProcessedFiles: boolean;
    minFileSize: number;
    categorizeWithFullText: boolean;
    requestsPerMinute: number;
    modelRoles: { enrichment: GeminiModel; synthesis: GeminiModel; local: string; };
    embeddingModel: EmbeddingModel;
    enrichmentGenerationConfig: GenerationConfig;
    synthesisGenerationConfig: GenerationConfig;
    browserNotesPerPage: number;
    browserDefaultSortOrder: 'path' | 'size' | 'created' | 'modified' | 'quality_score';
    backupEnabled: boolean;
    backupLocation: string;
    backupKeepDays: number;
    usageStatistics: { date: string; geminiRequests: number; tokensUsed: number; filesProcessedLocally: number; };
    yamlMigrationCompleted: boolean;
    debugModeEnabled: boolean;
    [key: string]: any;
}

export const DEFAULT_SETTINGS: VaultCortexSettings = {
    geminiApiKey: '',
    ollamaEnabled: false,
    ollamaEndpoint: 'http://localhost:11434',
    excludeFolders: ['.obsidian', '.trash', '_archive', '_VCAI_Debug_Logs'],
    contentTypes: DEFAULT_CONTENT_TYPES,
    statuses: DEFAULT_STATUSES,
    projects: DEFAULT_PROJECTS,
    qualityScale: DEFAULT_QUALITY_SCALE,
    rubricator: { name: "Не импортирован", structure: [] },
    prompts: DEFAULT_PROMPTS,
    maxBatchSizeInChars: 180000,
    skipProcessedFiles: true,
    minFileSize: 50,
    categorizeWithFullText: false,
    requestsPerMinute: GEMINI_RATE_LIMITS['gemini-2.5-flash'],
    modelRoles: { enrichment: 'gemini-2.5-flash', synthesis: 'gemini-2.5-pro', local: 'llama3' },
    embeddingModel: 'gemini-embedding-001',
    enrichmentGenerationConfig: { temperature: 0.5, topP: 0.95, maxOutputTokens: 65536 },
    synthesisGenerationConfig: { temperature: 0.7, topP: 0.9, maxOutputTokens: 65536 },
    browserNotesPerPage: 50,
    browserDefaultSortOrder: 'path',
    backupEnabled: true,
    backupLocation: '.backups/vault-cortex-ai',
    backupKeepDays: 7,
    usageStatistics: { date: new Date().toISOString().slice(0, 10), geminiRequests: 0, tokensUsed: 0, filesProcessedLocally: 0 },
    yamlMigrationCompleted: false,
    debugModeEnabled: false,
};
