// vault-cortex-ai/src/browser/types.ts
// v9.3.0 @ 2025-11-16 06:45:00
/**
 * @file types.ts
 * @description Defines shared types, interfaces, and constants for the Visual Note Browser module.
 * @module browser/types
 * 
 * @changelog
 * - 9.3.0 (2025-11-16): [FEATURE/CLUSTERING] Added 'clusters' to ViewMode for the new "Тематические Столы" feature.
 * - 9.2.0 (2025-11-16): Added VIEW_TYPE_AI_SIDEBAR.
 * - 9.1.0 (2025-11-15): [REFACTOR/PARADIGM] Implemented dynamic filter option generation.
 */

import { DictionaryItem } from '../defaults';
import type { LowValuePreset } from './filters';

export type { LowValuePreset };

export const VIEW_TYPE_VISUAL_BROWSER = 'visual-note-browser';
export const VIEW_TYPE_AI_SIDEBAR = 'ai-cortex-sidebar-view';

export type SortField = 'path' | 'created' | 'modified' | 'size' | 'quality_score';
export type SortDirection = 'asc' | 'desc';
export type ViewMode = 'grid' | 'feed' | 'clusters'; // <-- НОВОЕ ЗНАЧЕНИЕ

export interface BrowserState {
    searchQuery: string;
    showOnlyWithSuggestions: boolean;
    contentTypes: string[];
    statuses: string[];
    projects: string[];
    sortField: SortField;
    sortDirection: SortDirection;
    viewMode: ViewMode;
    // Новый фильтр для кластеров (будет использоваться как временный фильтр)
    clusterFilterId: number | 'all';
    maxSize: number | null;
    maxQuality: number | null;
    lowValuePreset: LowValuePreset;
}

export interface SmartFilterOptions {
    contentTypes: DictionaryItem[];
    statuses: DictionaryItem[];
    projects: DictionaryItem[];
}
