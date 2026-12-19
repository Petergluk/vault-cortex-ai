// vault-cortex-ai/src/FilePatcher.ts
// v1.3.0 @ 2025-11-18 11:30:00
/**
 * @file FilePatcher.ts
 * @description A dedicated service for safely performing batch updates to the frontmatter of files in the vault.
 * @module FilePatcher
 * 
 * @changelog
 * - 1.3.0 (2025-11-18): [FEATURE/PERFORMANCE] Implemented parallel processing with concurrency control (CONCURRENCY=10) in replaceTerm to dramatically speed up batch updates across the vault.
 * - 1.2.2 (2025-11-16): [REFACTOR] Exported replaceTerm to a facade method to decouple the logic from settings UI.
 * - 1.2.1 (2025-11-16): [ARCHITECTURE] Exported PatchableField type as a contract for other modules (e.g., settings-editors).
 */

import { Logger } from './utils/logger';
import { sleep } from './utils/helpers';
import { App, Notice, TFile } from 'obsidian';

export type PatchableField = 'content_type' | 'status' | 'project' | 'tags';

/**
 * @class FilePatcher
 * @description Provides safe, isolated methods for batch-modifying file frontmatter.
 */
export class FilePatcher {
    constructor(private app: App) { }

    private normalizeTerm(term: string): string {
        return term.toLowerCase().trim().replace(/^#/, '');
    }

    private sleep(ms: number): Promise<void> { return sleep(ms); }

    /**
     * Replaces a specific term in a given frontmatter field across all markdown files in the vault.
     * 
     * Uses parallel processing with controlled concurrency to improve performance on large vaults.
     * 
     * @param field The frontmatter key to target ('content_type', 'status', 'project', 'tags').
     * @param oldTerm The value to be replaced.
     * @param newTerm The new value to set.
     * @returns A promise that resolves with the number of files that were modified.
     */
    public async replaceTerm(field: PatchableField, oldTerm: string, newTerm: string): Promise<number> {
        const files = this.app.vault.getMarkdownFiles();
        let changedCount = 0;
        const totalFiles = files.length;
        let processedCount = 0;

        const notice = new Notice(`Обновление терминов... 0 из ${totalFiles}`, 0);

        const CONCURRENCY = 10; // Максимальное количество одновременно обрабатываемых файлов
        const normalizedOldTerm = this.normalizeTerm(oldTerm);
        const normalizedNewTerm = this.normalizeTerm(newTerm);

        // Функция для обработки одного файла
        const processFile = async (file: TFile): Promise<boolean> => {
            let fileChanged = false;

            try {
                await this.app.fileManager.processFrontMatter(file, (fm) => {
                    const fieldValue = fm[field];

                    if (typeof fieldValue === 'string') {
                        // Handles fields like 'content_type', 'status', 'project'
                        if (this.normalizeTerm(fieldValue) === normalizedOldTerm) {
                            fm[field] = newTerm; // Use the provided newTerm string
                            fileChanged = true;
                        }
                    } else if (Array.isArray(fieldValue)) {
                        // Handles fields like 'tags' (or any other array)
                        const initialLength = fieldValue.length;

                        // 1. Remove all instances of the old term (case-insensitive)
                        const filtered = fieldValue.filter(item => this.normalizeTerm(item) !== normalizedOldTerm);

                        // 2. Add the new term if it was present and not already in the filtered list
                        const wasPresent = initialLength !== filtered.length;
                        const isAlreadyPresent = filtered.some(item => this.normalizeTerm(item) === normalizedNewTerm);

                        if (wasPresent && normalizedNewTerm && !isAlreadyPresent) {
                            filtered.push(newTerm);
                        }

                        if (initialLength !== filtered.length || (wasPresent && normalizedNewTerm && !isAlreadyPresent)) {
                            fm[field] = filtered;
                            fileChanged = true;
                        }
                    }
                });

                return fileChanged;
            } catch (e) {
                // Log YAML parsing errors but continue the process
                Logger.warn(`[FilePatcher] Пропущен файл с некорректным YAML: ${file.path}. Ошибка: ${(e as Error).message}`);
                return false;
            }
        };

        // Настройка пула параллельных задач
        const queue: TFile[] = [...files];
        const activeTasks: Promise<void>[] = [];

        try {
            while (processedCount < totalFiles || activeTasks.length > 0) {
                // Запуск новых задач
                while (activeTasks.length < CONCURRENCY && queue.length > 0) {
                    const file = queue.shift()!;
                    const task = processFile(file).then(isChanged => {
                        processedCount++;
                        if (isChanged) changedCount++;

                        // Обновляем Notice после каждой завершенной задачи
                        notice.setMessage(`Обновление терминов... ${processedCount} из ${totalFiles}`);

                        // Удаляем завершенную задачу из активного списка
                        activeTasks.splice(activeTasks.findIndex(t => t === task), 1);
                    }).catch(error => {
                        processedCount++;
                        // Обработка ошибок в потоке
                        activeTasks.splice(activeTasks.findIndex(t => t === task), 1);
                        Logger.error('[FilePatcher] Error in parallel task:', error);
                    });
                    activeTasks.push(task);
                }

                // Ждем завершения хотя бы одной задачи, если активные задачи еще есть
                if (activeTasks.length > 0) {
                    await Promise.race(activeTasks);
                } else if (queue.length === 0) {
                    break; // Все задачи завершены
                }
            }
        } catch (error) {
            notice.hide();
            new Notice(`Произошла критическая ошибка во время обновления файлов: ${(error as Error).message}`);
            Logger.error('[FilePatcher] Critical error during batch update:', error);
            return changedCount;
        }

        notice.hide();
        new Notice(`Операция завершена. Обновлено ${changedCount} файлов.`);
        return changedCount;
    }

    /**
     * Replaces multiple terms in a single pass over all vault files.
     * Maps `oldTerm` -> `newTerm` (if `newTerm` is empty string, the term is removed).
     */
    public async batchReplaceTerms(field: PatchableField, replaces: Record<string, string>, onProgress?: (processed: number, total: number) => void): Promise<number> {
        const files = this.app.vault.getMarkdownFiles();
        let changedCount = 0;
        const totalFiles = files.length;
        let processedCount = 0;
        const CONCURRENCY = 10;

        const normalizedReplaces: Record<string, string> = {};
        for (const [k, v] of Object.entries(replaces)) {
            normalizedReplaces[this.normalizeTerm(k)] = v;
        }

        const processFile = async (file: TFile): Promise<boolean> => {
            let fileChanged = false;
            try {
                await this.app.fileManager.processFrontMatter(file, (fm) => {
                    const fieldValue = fm[field];

                    if (typeof fieldValue === 'string') {
                        const searchNorm = this.normalizeTerm(fieldValue);
                        if (searchNorm in normalizedReplaces) {
                            if (normalizedReplaces[searchNorm] !== '') {
                                fm[field] = normalizedReplaces[searchNorm];
                            } else {
                                delete fm[field];
                            }
                            fileChanged = true;
                        }
                    } else if (Array.isArray(fieldValue)) {
                        let arrayModified = false;
                        const newArray = [];
                        for (const item of fieldValue) {
                            const searchNorm = this.normalizeTerm(item);
                            if (searchNorm in normalizedReplaces) {
                                const newVal = normalizedReplaces[searchNorm];
                                if (newVal) newArray.push(newVal);
                                arrayModified = true;
                            } else {
                                newArray.push(item);
                            }
                        }
                        if (arrayModified) {
                            fm[field] = Array.from(new Set(newArray));
                            fileChanged = true;
                        }
                    }
                });
                return fileChanged;
            } catch (e) {
                Logger.warn(`[FilePatcher] Пропущен файл с некорректным YAML: ${file.path}. Ошибка: ${(e as Error).message}`);
                return false;
            }
        };

        const queue: TFile[] = [...files];
        const activeTasks: Promise<void>[] = [];

        try {
            while (processedCount < totalFiles || activeTasks.length > 0) {
                while (activeTasks.length < CONCURRENCY && queue.length > 0) {
                    const file = queue.shift()!;
                    const task = processFile(file).then(isChanged => {
                        processedCount++;
                        if (isChanged) changedCount++;
                        if (onProgress) onProgress(processedCount, totalFiles);
                        activeTasks.splice(activeTasks.findIndex(t => t === task), 1);
                    }).catch(error => {
                        processedCount++;
                        activeTasks.splice(activeTasks.findIndex(t => t === task), 1);
                        Logger.error('[FilePatcher] Error in parallel batch task:', error);
                    });
                    activeTasks.push(task);
                }

                if (activeTasks.length > 0) {
                    await Promise.race(activeTasks);
                } else if (queue.length === 0) {
                    break;
                }
            }
        } catch (error) {
            Logger.error('[FilePatcher] Critical error during batch ReplaceTerms update:', error);
        }

        return changedCount;
    }
}
