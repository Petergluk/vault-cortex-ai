// vault-ai-toolkit/src/indexer.ts
// v1.0.0 @ 2025-09-20 12:00:00

import { Vault, TFile } from 'obsidian';
import { DataManager } from './DataManager';

export class Indexer {
    private vault: Vault;
    private dataManager: DataManager;
    
    constructor(vault: Vault, dataManager: DataManager) {
        this.vault = vault;
        this.dataManager = dataManager;
    }

    async buildIndex() {
        const files = this.vault.getMarkdownFiles();
        for (const file of files) {
            // In a real scenario, we would check if the file needs re-indexing
            // based on modification time and last processed time.
            const metadata = this.dataManager.getMetadata(file.path);
            if (!metadata) {
                // new file, add to a queue for processing
            }
        }
        console.log(`Indexer: Found ${files.length} markdown files.`);
    }

    getUnprocessedFiles(folderPath: string): TFile[] {
        return this.vault.getMarkdownFiles().filter(file => {
            if (!file.path.startsWith(folderPath)) return false;
            const metadata = this.dataManager.getMetadata(file.path);
            // Simple logic: process if never processed before.
            return !metadata || !metadata.last_processed;
        });
    }
}
