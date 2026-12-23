// vault-cortex-ai/src/synthesizer.ts
// v3.1.1 @ 2025-11-16 07:55:00

/**
 * @file synthesizer.ts
 * @description Реализует логику поиска семантически похожих заметок, создания интерактивных отчетов и синтеза выбранных заметок в мастер-документ (AI Co-Creation).
 * @module synthesizer
 * 
 * @changelog
 * - 3.1.1 (2025-11-16): [FIX] Восстановлен полный код метода `findAndReportDuplicates` (было пропущено).
 * - 3.1.0 (2025-11-16): [UX/DASHBOARD] Интегрировал synthesizeSelectedNotes с ProcessingDashboardView для консистентного UX длительных AI-операций.
 * - 3.0.0 (2025-11-16): [FEATURE/SYNTHESIS] Implemented `synthesizeSelectedNotes`. Takes selected TFiles, reads content, calls AI with 'note_synthesizer' prompt, and creates a new master file.
 */

import { Logger } from './utils/logger';
import { App, TFile, Notice } from 'obsidian';
import { VaultIndexer, IndexedFile } from './indexer';
import { VaultCortexSettings } from './settings';
import { AIEnrichmentEngine } from './engine';
import { PromptItem } from './defaults';
import { ProcessingDashboardView } from './dashboard';
import { resolvePromptModel, sanitizeSynthesizerPrompt } from './utils/promptHelpers';
import { UXDialogs } from './utils/UXDialogs';
import { buildUniqueSynthesisPath, pickBestDuplicateFile } from './utils/duplicateHelpers';

/**
 * @interface DuplicateGroup
 * @description Represents a group of semantically similar files, including their average similarity and processing status.
 */
interface DuplicateGroup {
    files: IndexedFile[];
    averageSimilarity: number;
    id: string;
    status: 'pending' | 'processed' | 'kept';
    masterFile?: string;
}

/**
 * @class DuplicateSynthesizer
 * @description Manages the workflow for finding, reporting on, and resolving semantic duplicates, and synthesizing master notes.
 */
export class DuplicateSynthesizer {
    private app: App;
    private settings: VaultCortexSettings;
    private indexer: VaultIndexer;
    private engine: AIEnrichmentEngine;
    private openDashboard: () => Promise<ProcessingDashboardView | null>;

    private reportFile: TFile | null = null;
    private duplicateGroups: Map<string, DuplicateGroup> = new Map();

    constructor(app: App, settings: VaultCortexSettings, indexer: VaultIndexer, engine: AIEnrichmentEngine, openDashboard: () => Promise<ProcessingDashboardView | null>) {
        this.app = app;
        this.settings = settings;
        this.indexer = indexer;
        this.engine = engine;
        this.openDashboard = openDashboard;
    }

    /**
     * Finds groups of similar files above a certain threshold and generates an interactive markdown report.
     * @param threshold The minimum cosine similarity to be considered a duplicate.
     */
    async findAndReportDuplicates(threshold: number = 0.85): Promise<void> {
        const notice = new Notice('Анализ хранилища на похожие заметки...', 0);

        try {
            const allFiles = await this.indexer.getAllIndexedFiles();
            const unprocessedCount = allFiles.filter(f => !f.metadata?.sense_id).length;

            if (allFiles.length === unprocessedCount) {
                new Notice('В индексе нет заметок с sense_id. Сначала запустите AI-анализ с генерацией векторов.', 10000);
                return;
            }

            const groupsData = await this.indexer.findDuplicateGroups(threshold);

            if (groupsData.length === 0) {
                const skippedSuffix = unprocessedCount > 0 ? ` (пропущено без векторов: ${unprocessedCount})` : '';
                new Notice(`Похожие заметки не найдены${skippedSuffix}.`);
                return;
            }

            this.duplicateGroups.clear();
            groupsData.forEach((group, index) => {
                const newGroup: DuplicateGroup = { ...group, id: `group_${Date.now()}_${index}`, status: 'pending' };
                this.duplicateGroups.set(newGroup.id, newGroup);
            });

            const reportContent = this.generateInteractiveReport(Array.from(this.duplicateGroups.values()));
            const reportPath = `Duplicate_Analysis_${new Date().toISOString().slice(0, 10)}.md`;

            const existingReport = this.app.vault.getAbstractFileByPath(reportPath);
            if (existingReport instanceof TFile) {
                await this.app.vault.modify(existingReport, reportContent);
                this.reportFile = existingReport;
            } else {
                this.reportFile = await this.app.vault.create(reportPath, reportContent);
            }

            const skippedSuffix = unprocessedCount > 0 ? ` Пропущено без векторов: ${unprocessedCount}.` : '';
            new Notice(`Найдено групп похожих заметок: ${groupsData.length}.${skippedSuffix} Отчёт открыт.`);
            await this.app.workspace.getLeaf().openFile(this.reportFile);

        } catch (error) {
            new Notice('Ошибка поиска дубликатов: ' + (error as Error).message);
            Logger.error('Duplicate search error:', error);
        } finally {
            notice.hide();
        }
    }

    /**
     * [CORE SYNTHESIS LOGIC] Combines content from multiple selected TFiles into a single, structured master note using the AI.
     * @param files The array of TFile objects selected for synthesis.
     */
    async synthesizeSelectedNotes(files: TFile[]): Promise<TFile | null> {
        if (!files || files.length === 0) {
            new Notice('Не выбраны файлы для синтеза.');
            return null;
        }
        const dashboard = await this.openDashboard();
        if (!dashboard) {
            new Notice('Не удалось открыть дашборд для отображения прогресса синтеза.');
            return null;
        }

        dashboard.clear();
        dashboard.setTitle(`AI Синтез: Создание мастер-текста`);
        dashboard.updateProgress(0, 3); // 3 steps: Read, Call AI, Write

        const promptTemplate = this.settings.prompts.find(p => p.id === 'note_synthesizer');
        if (!promptTemplate) {
            const msg = 'Ошибка: промпт "Note Synthesizer" не найден в настройках.';
            dashboard.addLogMessage(msg, true);
            new Notice(msg, 15000);
            return null;
        }

        try {
            // 1. Prepare Content for AI
            dashboard.addLogMessage(`1/3. Чтение и подготовка контента из ${files.length} файлов...`);
            dashboard.updateProgress(1, 3);
            const fileContents: { path: string, content: string }[] = await Promise.all(files.map(async (file) => ({
                path: file.path,
                content: await this.app.vault.cachedRead(file),
            })));

            // Format content into a single prompt section
            const combinedTexts = fileContents.map((item, index) =>
                `### [${index + 1}] ${item.path}\n\n${item.content.trim()}\n\n---`
            ).join('\n');

            const prompt = sanitizeSynthesizerPrompt(promptTemplate.user_prompt_template)
                .replace(/{count}/g, () => String(files.length))
                .replace(/{texts}/g, () => combinedTexts);

            // 2. Call AI for Synthesis
            const modelToUse = resolvePromptModel(promptTemplate.model, this.settings.modelRoles.synthesis);
            dashboard.addLogMessage(`2/3. Отправка запроса на синтез в AI... Модель: ${modelToUse}`);
            dashboard.updateProgress(2, 3);

            const { responseText } = await this.engine.callGeminiAPI(
                prompt,
                modelToUse,
                files.map(f => f.path),
                'note_synthesizer',
                this.settings.synthesisGenerationConfig,
                60000,
                {
                    maxRetries: 5,
                    baseDelayMs: 5000,
                    responseMimeType: 'text/plain',
                    systemInstruction: promptTemplate.system_prompt,
                    onRetry: (attempt, maxRetries, delayMs, _err, isKeyError) => {
                        const msg = isKeyError
                            ? `⚠️ Лимит квоты. Смена ключа... (Попытка ${attempt}/${maxRetries})`
                            : `⚠️ Ошибка API. Повтор через ${(delayMs / 1000).toFixed(1)} сек... (Попытка ${attempt}/${maxRetries})`;
                        dashboard.addLogMessage(msg, true);
                    }
                }
            );

            if (!responseText || responseText.trim().length < 50) {
                throw new Error('AI вернул слишком короткий или пустой ответ. Попробуйте с другими файлами.');
            }

            // 3. Create Master Note
            dashboard.addLogMessage('3/3. Создание и сохранение мастер-текста...');
            dashboard.updateProgress(3, 3);
            const synthesisTime = new Date().toISOString().slice(0, 10);

            // Generate a collision-free file name (handles vault root '/' without double slash).
            const masterPath = buildUniqueSynthesisPath(
                files[0].parent?.path,
                files[0].basename,
                synthesisTime,
                (candidate) => this.app.vault.getAbstractFileByPath(candidate) !== null
            );

            // Add Frontmatter to the synthesized content
            const sourceLinks = files.map(f => `  - "[[${f.path}]]"`).join('\n');
            const synthesizedContent = `---
content_type: Статья
status: Завершено
tags: [ai_synthesis, master_note]
processed_date: ${synthesisTime}
ai_model: ${modelToUse}
---

# 🔀 Мастер-Текст (Синтез ${files.length} заметок)

${responseText.trim()}

## Источники
${sourceLinks}
`;

            const newFile = await this.app.vault.create(masterPath, synthesizedContent);

            dashboard.addLogMessage(`✅ Синтез завершен. Файл: [[${newFile.path}]]`);
            new Notice(`✅ Мастер-текст создан: ${newFile.basename}`);
            this.app.workspace.getLeaf().openFile(newFile);
            return newFile;

        } catch (error) {
            const errorMessage = (error as Error).message || String(error);
            dashboard.addLogMessage(`❌ Критическая ошибка синтеза: ${errorMessage}`, true);
            new Notice(`❌ Ошибка синтеза: ${errorMessage}`, 10000);
            Logger.error('Synthesis Error:', error);
            return null;
        }
    }

    /**
     * Handles the 'keep all' action for a group, marking it as resolved.
     * @param id The ID of the duplicate group.
     */
    async keepGroupById(id: string) {
        const group = this.duplicateGroups.get(id);
        if (!group) return;
        group.status = 'kept';
        group.masterFile = 'Все файлы сохранены';
        new Notice(`Группа ${group.id.slice(-4)} отмечена как "сохранить все".`);
        await this.updateReport();
    }

    async synthesizeGroupById(id: string): Promise<void> {
        const group = this.duplicateGroups.get(id);
        if (!group || group.status !== 'pending') return;
        const files = group.files
            .map(entry => this.app.vault.getAbstractFileByPath(entry.path))
            .filter((f): f is TFile => f instanceof TFile);
        if (files.length < 2) {
            new Notice('В группе осталось меньше 2 существующих файлов для синтеза.');
            return;
        }
        const masterFile = await this.synthesizeSelectedNotes(files);
        if (masterFile) {
            group.status = 'processed';
            group.masterFile = masterFile.path;
            await this.updateReport();
        }
    }

    async keepBestInGroupById(id: string): Promise<void> {
        const group = this.duplicateGroups.get(id);
        if (!group || group.status !== 'pending') return;
        const existingEntries = group.files.filter(
            entry => this.app.vault.getAbstractFileByPath(entry.path) instanceof TFile
        );
        const best = pickBestDuplicateFile(existingEntries);
        if (!best || existingEntries.length < 2) {
            new Notice('Недостаточно существующих файлов в группе для очистки.');
            return;
        }
        const toTrash = existingEntries.filter(entry => entry.path !== best.path);
        const confirmed = await UXDialogs.confirm(
            this.app,
            'Оставить лучшую заметку',
            `Оставить «${best.path}» и переместить в корзину ${toTrash.length} дубликат(ов)?`,
            true,
            'Оставить лучшую'
        );
        if (!confirmed) return;

        const removedPaths: string[] = [];
        let failedCount = 0;
        for (const entry of toTrash) {
            const file = this.app.vault.getAbstractFileByPath(entry.path);
            if (!(file instanceof TFile)) {
                removedPaths.push(entry.path);
                continue;
            }
            try {
                await this.app.vault.trash(file, true);
                removedPaths.push(entry.path);
            } catch (error) {
                failedCount++;
                Logger.error(`[DuplicateSynthesizer] Failed to trash ${entry.path}:`, error);
            }
        }
        if (removedPaths.length > 0) {
            await this.indexer.removeFilesFromIndex(removedPaths);
        }
        if (failedCount > 0) {
            new Notice(`Удалено в корзину: ${removedPaths.length}, ошибок: ${failedCount}.`);
        } else {
            new Notice(`Оставлена «${best.path}», в корзину отправлено: ${removedPaths.length}.`);
        }
        if (failedCount === 0) {
            group.status = 'processed';
            group.masterFile = best.path;
            await this.updateReport();
        }
    }

    /**
     * Checks if a given file path corresponds to the currently active report file.
     * @param path The file path to check.
     * @returns True if the path matches the report file, false otherwise.
     */
    isReportFile(path: string): boolean {
        return this.reportFile?.path === path;
    }

    private generateInteractiveReport(groups: DuplicateGroup[]): string {
        let report = `# 🔍 Анализ похожих заметок\n\n`;
        report += `> Сформировано: ${new Date().toLocaleString()}\n`;
        report += `> Найдено групп: **${groups.length}**.\n\n---\n\n`;

        groups.forEach((group, index) => {
            report += this.generateGroupSection(group, index + 1);
        });

        return report;
    }

    private generateGroupSection(group: DuplicateGroup, index: number): string {
        const similarity = (group.averageSimilarity * 100).toFixed(1);

        let statusBadge = '⏳';
        if (group.status === 'processed') statusBadge = '✅';
        else if (group.status === 'kept') statusBadge = '📌';

        let section = `## ${statusBadge} Group ${index} (Similarity: ${similarity}%)\n\n`;

        if (group.status !== 'pending') {
            section += `> **Статус:** Обработано. Результат: ${group.masterFile?.startsWith('Все') ? group.masterFile : `[[${group.masterFile}]]`}\n\n`;
        }

        group.files.forEach((file) => {
            section += `### 📄 [[${file.path}]]\n`;
            if (file.metadata?.summary) {
                section += `> **Summary:** ${file.metadata.summary}\n\n`;
            } else if (file.content) {
                section += `> *${file.content.slice(0, 250).replace(/\n/g, ' ').trim()}...*\n\n`;
            }
            section += `- **Status:** ${file.metadata?.status || 'N/A'}, **Quality:** ${file.metadata?.quality_score || 'N/A'}/10\n\n`;
        });

        if (group.status === 'pending') {
            section += `#### Действия\n\n`;
            section += `\`button-synthesize-${group.id}\` `;
            section += `\`button-keep-best-${group.id}\` `;
            section += `\`button-keep-${group.id}\` `;
            section += `\n\n`;
        }

        section += `---\n\n`;
        return section;
    }

    /**
     * Regenerates the report content and updates the file on disk.
     */
    private async updateReport(): Promise<void> {
        if (!this.reportFile) return;
        const updatedContent = this.generateInteractiveReport(Array.from(this.duplicateGroups.values()));
        await this.app.vault.modify(this.reportFile, updatedContent);
    }
}
