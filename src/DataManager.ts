// vault-ai-toolkit/src/DataManager.ts

import { TFile, Vault, TFolder } from 'obsidian';

export interface FileData {
    path: string;
    content: string;
    stat: {
        mtime: number;
        ctime: number;
        size: number;
    };
}

export class DataManager {
    private vault: Vault;

    constructor(vault: Vault) {
        this.vault = vault;
    }

    async getMarkdownFiles(): Promise<TFile[]> {
        return this.vault.getMarkdownFiles();
    }

    async readFile(file: TFile): Promise<FileData> {
        const content = await this.vault.cachedRead(file);
        return {
            path: file.path,
            content: content,
            stat: file.stat,
        };
    }
    
    async getFileContent(path: string): Promise<string | null> {
        const file = this.vault.getAbstractFileByPath(path);
        if (file instanceof TFile) {
            return this.vault.cachedRead(file);
        }
        return null;
    }
    
    async updateFile(path: string, newContent: string): Promise<void> {
         const file = this.vault.getAbstractFileByPath(path);
         if (file instanceof TFile) {
            await this.vault.modify(file, newContent);
         }
    }
    
    async createFile(path: string, content: string): Promise<TFile> {
        return this.vault.create(path, content);
    }

    getFolderStructure(): string {
        const folders: string[] = [];
        const traverse = (folder: TFolder) => {
            folders.push(folder.path);
            for (const child of folder.children) {
                if (child instanceof TFolder) {
                    traverse(child);
                }
            }
        };
        traverse(this.vault.getRoot());
        return folders.join('\n');
    }
}
