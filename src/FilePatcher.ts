// vault-cortex-ai/src/FilePatcher.ts
// v1.2.2 @ 2025-11-16 07:25:00
/**
 * @file FilePatcher.ts
 * @description A dedicated service for safely performing batch updates to the frontmatter of files in the vault.
 * @module FilePatcher
 * 
 * @changelog
 * - 1.2.2 (2025-11-16): [REFACTOR] Exported replaceTerm to a facade method to decouple the logic from settings UI.
 * - 1.2.1 (2025-11-16): [ARCHITECTURE] Exported PatchableField type as a contract for other modules (e.g., settings-editors).
 * - 1.2.0 (2025-11-16): [FIX/RELIABILITY] Updated `replaceTerm` to handle fields that might be arrays (like tags) or strings, ensuring robust frontmatter manipulation for the Taxonomic Workbench Merge feature. Added 'tags' to PatchableField.
 */

import { App, Notice, TFile } from 'obsidian';

export type PatchableField = 'content_type' | 'status' | 'project' | 'tags';

/**
 * @class FilePatcher
 * @description Provides safe, isolated methods for batch-modifying file frontmatter.
 */
export class FilePatcher {
    constructor(private app: App) {}

    /**
     * Replaces a specific term in a given frontmatter field across all markdown files in the vault.
     * 
     * Handles string fields (content_type, status, project) and string array fields (tags)
     * by replacing the `oldTerm` with the `newTerm`.
     * 
     * @param field The frontmatter key to target ('content_type', 'status', 'project', 'tags').
     * @param oldTerm The value to be replaced.
     * @param newTerm The new value to set.
     * @returns A promise that resolves with the number of files that were modified.
     * 
     * @example
     * // To merge 'статья' into 'Статья' for the 'content_type' field
     * const patcher = new FilePatcher(this.app);
     * const count = await patcher.replaceTerm('content_type', 'статья', 'Статья');
     * new Notice(`Successfully updated ${count} files.`);
     */
    public async replaceTerm(field: PatchableField, oldTerm: string, newTerm: string): Promise<number> {
        const files = this.app.vault.getMarkdownFiles();
        let changedCount = 0;
        const notice = new Notice(`Обновление терминов...`, 0);
        const normalizeTerm = (term: string) => term.toLowerCase().trim().replace(/^#/, '');

        const normalizedOldTerm = normalizeTerm(oldTerm);
        const normalizedNewTerm = normalizeTerm(newTerm);

        try {
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                let fileChanged = false;

                // Update progress notice periodically to avoid flickering
                if (i % 50 === 0) {
                    notice.setMessage(`Обработка файла ${i + 1} из ${files.length}...`);
                }

                try {
                    await this.app.fileManager.processFrontMatter(file, (fm) => {
                        const fieldValue = fm[field];

                        if (typeof fieldValue === 'string') {
                            // Handles fields like 'content_type', 'status', 'project'
                            if (normalizeTerm(fieldValue) === normalizedOldTerm) {
                                fm[field] = newTerm; // Use the provided newTerm string
                                fileChanged = true;
                            }
                        } else if (Array.isArray(fieldValue)) {
                            // Handles fields like 'tags' (or any other array)
                            const initialLength = fieldValue.length;
                            
                            // 1. Remove all instances of the old term (case-insensitive)
                            const filtered = fieldValue.filter(item => normalizeTerm(item) !== normalizedOldTerm);
                            
                            // 2. Add the new term if it was present and not already in the filtered list
                            const wasPresent = initialLength !== filtered.length;
                            const isAlreadyPresent = filtered.some(item => normalizeTerm(item) === normalizedNewTerm);
                            
                            if (wasPresent && normalizedNewTerm && !isAlreadyPresent) {
                                filtered.push(newTerm);
                            }
                            
                            if (initialLength !== filtered.length) {
                                fm[field] = filtered;
                                fileChanged = true;
                            }
                        }
                    });

                    if (fileChanged) {
                        changedCount++;
                    }
                } catch (e) {
                    // Log YAML parsing errors but continue the process
                    console.warn(`[FilePatcher] Пропущен файл с некорректным YAML: ${file.path}. Ошибка: ${(e as Error).message}`);
                }
            }
        } catch (error) {
            notice.hide();
            new Notice(`Произошла критическая ошибка во время обновления файлов: ${(error as Error).message}`);
            console.error('[FilePatcher] Critical error during batch update:', error);
            return changedCount;
        }

        notice.hide();
        new Notice(`Операция завершена. Обновлено ${changedCount} файлов.`);
        return changedCount;
    }
}
