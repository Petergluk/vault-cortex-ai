// vault-ai-toolkit/src/DataManager.ts
// v1.0.0 @ 2025-09-20 12:00:00

import { Vault } from 'obsidian';
import { VaultCortexPluginSettings } from './settings';

export interface NoteMetadata {
    path: string;
    tags?: string[];
    project?: string | null;
    content_type?: string;
    status?: string;
    quality_score?: number;
    summary?: string;
    hash?: string;
    last_processed?: number;
}

export class DataManager {
    private vault: Vault;
    private settings: VaultCortexPluginSettings;
    private metadataCache: Map<string, NoteMetadata> = new Map();
    
    // In a real plugin, this would load/save from a file.
    private dataPath = '.obsidian/plugins/vault-cortex-ai/data.json';

    constructor(vault: Vault, settings: VaultCortexPluginSettings) {
        this.vault = vault;
        this.settings = settings;
        this.loadMetadata();
    }

    async loadMetadata() {
        // In a real plugin, load from this.dataPath
        // For now, we'll start with an empty cache.
        console.log("DataManager: Metadata cache initialized.");
    }

    async saveMetadata() {
        // In a real plugin, save to this.dataPath
        console.log("DataManager: Metadata saved.");
    }

    getMetadata(filePath: string): NoteMetadata | undefined {
        return this.metadataCache.get(filePath);
    }
    
    updateMetadata(filePath: string, data: Partial<NoteMetadata>) {
        const existing = this.metadataCache.get(filePath) || { path: filePath };
        const updated = { ...existing, ...data, last_processed: Date.now() };
        this.metadataCache.set(filePath, updated as NoteMetadata);
    }
}
