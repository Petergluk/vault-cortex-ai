// vault-cortex-ai/src/browser/state.ts
// v9.2.2 @ 2025-11-16 07:45:00
/**
 * @file state.ts
 * @description Manages the state and data logic for the Visual Note Browser.
 * @module browser/state
 * 
 * @changelog
 * - 9.2.2 (2025-11-16): [FEATURE/CLUSTERING] `ClusterGroup` now includes `topTerms` for display on cluster cards.
 * - 9.2.1 (2025-11-16): [FEATURE/CLUSTERING] Updated `groupAndSortClusters` to pull AI-generated cluster names from plugin settings.
 * - 9.2.0 (2025-11-16): [FEATURE/CLUSTERING] Added `clusterFilterId` to state and updated `applyFiltersAndSorting` to handle 'clusters' view logic.
 */

import { VaultCortexSettings } from '../settings';
import { IndexedFile } from '../indexer';
import { BrowserState, SmartFilterOptions, ViewMode } from './types';
import { matchesLowValueFilters, matchesMultiFilter } from './filters';
import { DictionaryItem } from '../defaults';

export interface ClusterGroup {
    id: number;
    name: string; 
    files: IndexedFile[];
    topTerms: string[]; // UPDATED: Ключевые слова
    count: number;
}

export class BrowserStateManager {
    public state: BrowserState;
    public selectedFiles: Set<string> = new Set();
    public filteredFiles: IndexedFile[] = [];
    public currentPage: number = 1;
    public lastClickedFile: string | null = null;
    public clusteredGroups: ClusterGroup[] = []; 
    
    private allVaultFiles: IndexedFile[] = [];

    constructor(private settings: VaultCortexSettings) {
        this.state = {
            searchQuery: '',
            showOnlyWithSuggestions: false,
            contentTypes: [],
            statuses: [],
            projects: [],
            sortField: settings.browserDefaultSortOrder,
            sortDirection: 'asc',
            viewMode: 'grid',
            clusterFilterId: 'all',
            maxSize: null,
            maxQuality: null,
            lowValuePreset: 'all',
        };
    }
    
    public setAllFiles(files: IndexedFile[]) {
        this.allVaultFiles = files;
    }

    public handleStateChange(key: keyof BrowserState, value: any) {
        (this.state as any)[key] = value;
        this.currentPage = 1;
    }

    public hasActiveFilters(): boolean {
        return Boolean(
            this.state.searchQuery.trim()
            || this.state.showOnlyWithSuggestions
            || this.state.contentTypes.length > 0
            || this.state.statuses.length > 0
            || this.state.projects.length > 0
            || this.state.maxSize !== null
            || this.state.maxQuality !== null
            || this.state.lowValuePreset !== 'all'
        );
    }

    public resetAllFilters() {
        this.state.searchQuery = '';
        this.state.showOnlyWithSuggestions = false;
        this.state.contentTypes = [];
        this.state.statuses = [];
        this.state.projects = [];
        this.state.maxSize = null;
        this.state.maxQuality = null;
        this.state.lowValuePreset = 'all';
        this.currentPage = 1;
    }

    private matchesStandardFilters(file: IndexedFile): boolean {
        const metadata = file.metadata || {};
        if (this.state.showOnlyWithSuggestions && !metadata.suggested_path) return false;
        if (this.state.searchQuery) {
            const q = this.state.searchQuery.toLowerCase();
            if (!file.path.toLowerCase().includes(q) && !(metadata.summary || file.content || '').toLowerCase().includes(q)) {
                return false;
            }
        }
        if (!matchesMultiFilter(this.state.contentTypes, metadata.content_type)) return false;
        if (!matchesMultiFilter(this.state.statuses, metadata.status)) return false;
        if (!matchesMultiFilter(this.state.projects, metadata.project)) return false;
        if (!matchesLowValueFilters(file, this.state)) return false;
        return true;
    }

    public applyFiltersAndSorting(currentFolderPath: string | null, specialViewModeFiles?: IndexedFile[]): SmartFilterOptions {
        let baseScope: IndexedFile[] = [];

        if (this.state.viewMode === 'clusters' && this.state.clusterFilterId === 'all') {
            baseScope = currentFolderPath
                ? this.allVaultFiles.filter(file => file.path.startsWith(currentFolderPath + '/'))
                : this.allVaultFiles.filter(file => !this.settings.excludeFolders.some(folder => file.path.startsWith(folder)));

            let clusterFiles = baseScope.filter(file => file.metadata?.cluster_id !== undefined);
            if (this.state.searchQuery.trim()) {
                const q = this.state.searchQuery.toLowerCase();
                clusterFiles = clusterFiles.filter(file =>
                    file.path.toLowerCase().includes(q)
                    || (file.metadata?.summary || '').toLowerCase().includes(q)
                );
            }
            this.filteredFiles = clusterFiles;
            this.groupAndSortClusters(this.filteredFiles);
        } else if (this.state.clusterFilterId !== 'all') {
            baseScope = this.allVaultFiles.filter(file => file.metadata?.cluster_id === this.state.clusterFilterId);
            this.filteredFiles = baseScope.filter(file => this.matchesStandardFilters(file));
            this.sortFiles(this.filteredFiles);
        } else if (specialViewModeFiles) {
            baseScope = [...specialViewModeFiles];
            this.filteredFiles = baseScope.filter(file => this.matchesStandardFilters(file));
            this.sortFiles(this.filteredFiles);
        } else {
            baseScope = currentFolderPath
                ? this.allVaultFiles.filter(file => file.path.startsWith(currentFolderPath + '/'))
                : this.allVaultFiles.filter(file => !this.settings.excludeFolders.some(folder => file.path.startsWith(folder)));

            this.filteredFiles = baseScope.filter(file => this.matchesStandardFilters(file));
            this.sortFiles(this.filteredFiles);
        }

        return this.generateSmartFilterOptions(baseScope);
    }

    private groupAndSortClusters(files: IndexedFile[]) {
        const clusterMap = new Map<number, IndexedFile[]>();
        files.forEach(file => {
            if (file.metadata?.cluster_id !== undefined) {
                const id = file.metadata.cluster_id;
                if (!clusterMap.has(id)) {
                    clusterMap.set(id, []);
                }
                clusterMap.get(id)?.push(file);
            }
        });

        const clusterNameMap = new Map(this.settings.clusterNames.map(cn => [cn.id, { name: cn.name, topTerms: cn.topTerms }]));

        this.clusteredGroups = Array.from(clusterMap.entries()).map(([id, files]) => {
            const clusterData = clusterNameMap.get(id) || { name: `Тематический Стол ${id + 1}`, topTerms: [] };
            return {
                id,
                files,
                count: files.length,
                name: clusterData.name, 
                topTerms: clusterData.topTerms, // Now correctly pulling top terms
            }
        }).sort((a, b) => b.count - a.count); // Сортируем по количеству файлов
    }
    
    private generateSmartFilterOptions(sourceFiles: IndexedFile[]): SmartFilterOptions {
        const smartOptions: SmartFilterOptions = { contentTypes: [], statuses: [], projects: [] };
        const seenContentTypes = new Set<string>();
        const seenStatuses = new Set<string>();
        const seenProjects = new Set<string>();

        sourceFiles.forEach(file => {
            if (file.metadata?.content_type) seenContentTypes.add(file.metadata.content_type);
            if (file.metadata?.status) seenStatuses.add(file.metadata.status);
            if (file.metadata?.project) seenProjects.add(file.metadata.project);
        });

        const toSortedItems = (set: Set<string>): DictionaryItem[] =>
            Array.from(set)
                .sort((a, b) => a.localeCompare(b, 'ru'))
                .map(name => ({ name, description: '' }));

        smartOptions.contentTypes = toSortedItems(seenContentTypes);
        smartOptions.statuses = toSortedItems(seenStatuses);
        smartOptions.projects = toSortedItems(seenProjects);

        return smartOptions;
    }

    private sortFiles(files: IndexedFile[]) {
        const { sortField, sortDirection } = this.state;
        const dir = sortDirection === 'asc' ? 1 : -1;
        files.sort((a, b) => {
            switch(sortField) {
                case 'path': return a.path.localeCompare(b.path) * dir;
                case 'size': return (a.size - b.size) * dir;
                case 'created': return (a.created.getTime() - b.created.getTime()) * dir;
                case 'modified': return (a.modified.getTime() - b.modified.getTime()) * dir;
                case 'quality_score':
                    const scoreA = a.metadata?.quality_score ?? -1;
                    const scoreB = b.metadata?.quality_score ?? -1;
                    return (scoreA - scoreB) * dir;
                default: return 0;
            }
        });
    }

    public handleFileSelection(clickedFilePath: string, isShiftClick: boolean) {
        if (isShiftClick && this.lastClickedFile) {
            const lastClickedIndex = this.filteredFiles.findIndex(f => f.path === this.lastClickedFile);
            const clickedIndex = this.filteredFiles.findIndex(f => f.path === clickedFilePath);

            if (lastClickedIndex !== -1 && clickedIndex !== -1) {
                const start = Math.min(lastClickedIndex, clickedIndex);
                const end = Math.max(lastClickedIndex, clickedIndex);
                for (let i = start; i <= end; i++) {
                    this.selectedFiles.add(this.filteredFiles[i].path);
                }
            }
        } else {
            if (this.selectedFiles.has(clickedFilePath)) {
                this.selectedFiles.delete(clickedFilePath);
            } else {
                this.selectedFiles.add(clickedFilePath);
            }
            this.lastClickedFile = clickedFilePath;
        }
    }

    public handleSelectAll() {
        this.selectedFiles = new Set(this.filteredFiles.map(f => f.path));
    }

    public handleInvertSelection() {
        const newSelection = new Set<string>();
        const currentSelection = this.selectedFiles;
        this.filteredFiles.forEach(file => {
            if (!currentSelection.has(file.path)) {
                newSelection.add(file.path);
            }
        });
        this.selectedFiles = newSelection;
    }
}
