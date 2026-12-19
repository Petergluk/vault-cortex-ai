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
        const notice = new Notice('Analyzing vault for similar notes...', 0);

        try {
            const allFiles = await this.indexer.getAllIndexedFiles();
            const unprocessedFiles = allFiles.filter(f => !f.metadata?.sense_id);

            if (unprocessedFiles.length > 0) {
                notice.hide();
                new Notice(`Found ${unprocessedFiles.length} unprocessed files. Please run "AI: Analyze and add coordinates" first to generate embeddings.`, 10000);
                return;
            }

            const groupsData = await this.indexer.findDuplicateGroups(threshold);

            if (groupsData.length === 0) {
                notice.hide();
                new Notice('No similar notes found.');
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

            notice.hide();
            new Notice(`Found ${groupsData.length} groups of similar notes. Report created.`);
            await this.app.workspace.getLeaf().openFile(this.reportFile);

        } catch (error) {
            notice.hide();
            new Notice('Error finding duplicates: ' + (error as Error).message);
            Logger.error('Duplicate search error:', error);
        }
    }

    /**
     * [CORE SYNTHESIS LOGIC] Combines content from multiple selected TFiles into a single, structured master note using the AI.
     * @param files The array of TFile objects selected for synthesis.
     */
    async synthesizeSelectedNotes(files: TFile[]): Promise<void> {
        const dashboard = await this.openDashboard();
        if (!dashboard) {
            new Notice('Не удалось открыть дашборд для отображения прогресса синтеза.');
            return;
        }

        dashboard.clear();
        dashboard.setTitle(`AI Синтез: Создание мастер-текста`);
        dashboard.updateProgress(0, 3); // 3 steps: Read, Call AI, Write

        const promptTemplate = this.settings.prompts.find(p => p.id === 'note_synthesizer');
        if (!promptTemplate) {
            const msg = 'Ошибка: промпт "Note Synthesizer" не найден в настройках.';
            dashboard.addLogMessage(msg, true);
            new Notice(msg, 15000);
            return;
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

            const prompt = promptTemplate.user_prompt_template
                .replace(/{count}/g, String(files.length))
                .replace(/{texts}/g, combinedTexts);

            const fullPrompt = `${promptTemplate.system_prompt}\n\n${prompt}`;

            // 2. Call AI for Synthesis
            dashboard.addLogMessage(`2/3. Отправка запроса на синтез в AI... Модель: ${this.settings.modelRoles.synthesis}`);
            dashboard.updateProgress(2, 3);
            const modelToUse = this.settings.modelRoles.synthesis;

            let responseText = "";
            let retries = 0;
            const maxRetries = 5;

            while (retries < maxRetries) {
                try {
                    const result = await this.engine.callGeminiAPI(
                        fullPrompt,
                        modelToUse,
                        files.map(f => f.path),
                        'note_synthesizer',
                        this.settings.synthesisGenerationConfig
                    );
                    responseText = result.responseText;
                    break;
                } catch (error) {
                    retries++;
                    const isRateLimit = String(error).includes('429') || String(error).includes('Quota') || String(error).includes('503');

                    if (isRateLimit && retries < maxRetries) {
                        const delayMs = 5000 * Math.pow(2, retries - 1); // Exponential backoff
                        const msg = `⚠️ Лимит квоты или сервер перегружен. Ожидание ${delayMs / 1000} сек перед сменой ключа... (Попытка ${retries}/${maxRetries})`;
                        dashboard.addLogMessage(msg, true);
                        await new Promise(res => setTimeout(res, delayMs));
                    } else if (retries >= maxRetries) {
                        throw new Error(`Превышено количество попыток (${maxRetries}) из-за ошибок API: ${error}`);
                    } else {
                        const delayMs = 2000;
                        const msg = `⚠️ Ошибка API. Смена ключа через ${delayMs / 1000} сек... (Попытка ${retries}/${maxRetries})`;
                        dashboard.addLogMessage(msg, true);
                        await new Promise(res => setTimeout(res, delayMs));
                    }
                }
            }

            if (!responseText || responseText.trim().length < 50) {
                throw new Error('AI вернул слишком короткий или пустой ответ. Попробуйте с другими файлами.');
            }

            // 3. Create Master Note
            dashboard.addLogMessage('3/3. Создание и сохранение мастер-текста...');
            dashboard.updateProgress(3, 3);
            const synthesisTime = new Date().toISOString().slice(0, 10);

            // Generate a more meaningful file name: Use the common part of the names or a generic term
            const baseName = files[0].basename.replace(/[^a-zA-Zа-яА-Я0-9]+/g, '_').slice(0, 20);
            const synthesizedFileName = `Синтез_${baseName}_${synthesisTime}.md`;
            const masterPath = files[0].parent?.path ? `${files[0].parent.path}/${synthesizedFileName}` : synthesizedFileName;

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

        } catch (error) {
            const errorMessage = (error as Error).message || String(error);
            dashboard.addLogMessage(`❌ Критическая ошибка синтеза: ${errorMessage}`, true);
            new Notice(`❌ Ошибка синтеза: ${errorMessage}`, 10000);
            Logger.error('Synthesis Error:', error);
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

    /**
     * Checks if a given file path corresponds to the currently active report file.
     * @param path The file path to check.
     * @returns True if the path matches the report file, false otherwise.
     */
    isReportFile(path: string): boolean {
        return this.reportFile?.path === path;
    }

    private generateInteractiveReport(groups: DuplicateGroup[]): string {
        let report = `# 🔍 Duplicate Notes Analysis\n\n`;
        report += `> Generated: ${new Date().toLocaleString()}\n`;
        report += `> Found **${groups.length}** groups of similar notes.\n\n---\n\n`;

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
            section += `#### Actions\n\n`;
            // NOTE: button-synthesize has been removed
            section += `\`button-keep-${group.id}\` `;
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
