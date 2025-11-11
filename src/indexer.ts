// vault-ai-toolkit/src/indexer.ts

import { TFile } from 'obsidian';
import { DataManager } from './DataManager';

export interface IndexedFile {
    path: string;
    mtime: number;
    metadata?: Record<string, any>; // For AI-generated metadata
}

export class Indexer {
    private dataManager: DataManager;
    private fileIndex: Map<string, IndexedFile>;

    constructor(dataManager: DataManager) {
        this.dataManager = dataManager;
        this.fileIndex = new Map();
    }

    async buildIndex(): Promise<void> {
        this.fileIndex.clear();
        const files = await this.dataManager.getMarkdownFiles();
        for (const file of files) {
            this.fileIndex.set(file.path, {
                path: file.path,
                mtime: file.stat.mtime,
            });
        }
        console.log(`Indexer: Built index with ${this.fileIndex.size} files.`);
    }

    getFilesNeedingUpdate(files: TFile[]): TFile[] {
        const toUpdate: TFile[] = [];
        for (const file of files) {
            const indexedFile = this.fileIndex.get(file.path);
            if (!indexedFile || indexedFile.mtime < file.stat.mtime) {
                toUpdate.push(file);
            }
        }
        return toUpdate;
    }

    updateFileMetadata(path: string, metadata: Record<string, any>) {
        const indexedFile = this.fileIndex.get(path);
        if (indexedFile) {
            indexedFile.metadata = metadata;
            this.fileIndex.set(path, indexedFile);
        }
    }
    
    getIndexedFile(path: string): IndexedFile | undefined {
        return this.fileIndex.get(path);
    }
}
