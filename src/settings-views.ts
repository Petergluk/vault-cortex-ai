// vault-cortex-ai/src/settings-views.ts
// v1.2.0 @ 2025-11-21 16:00:00
/**
 * @file settings-views.ts
 * @description Contains rendering functions for complex views within the settings tab, like Genesis Workbench and Prompt Editor.
 * @module settings-views
 * 
 * @changelog
 * - 1.2.0 (2025-11-21): [UX/RENAME] Renamed Genesis Workbench steps to "Таксономификация" for professional clarity.
 * - 1.1.0 (2025-11-19): [FIX/UX] Replaced all synchronous `confirm()` calls with asynchronous `UXDialogs.confirm()` for a non-blocking UI.
 * - 1.0.0 (2025-11-16): [REFACTOR] Initial creation. Extracted Genesis Workbench and Prompts View logic from the monolithic settings-ui.ts to improve modularity and reduce file size.
 */

import { App, Setting, Modal, Notice } from 'obsidian';
import { VaultCortexSettingTab } from './settings-ui';
import { PromptItem, DEFAULT_PROMPTS } from './defaults';
import { GEMINI_MODEL_OPTIONS } from './settings';
import { UXDialogs } from './utils/UXDialogs';
import { getPromptVariablesHelp } from './utils/promptHelpers';

export async function renderMagicOrganizeView(tab: VaultCortexSettingTab, containerEl: HTMLElement) {
    containerEl.createEl('h3', { text: '✨ Волшебная кнопка (Magic Organize)' });
    containerEl.createEl('p', { text: 'Нажмите одну кнопку, чтобы ИИ проанализировал хранилище, создал словари и привел всё к единому стандарту смыслов.' });

    const stats = await tab.plugin.indexer.getStats();
    const embStats = await tab.plugin.indexer.getEmbeddingStats();

    const statusEl = containerEl.createDiv('vait-genesis-status');
    statusEl.createEl('p', { text: `📊 В базе: ${stats.total_files} файлов. Проанализировано: ${stats.with_ai_metadata}.`, cls: 'vait-status-message mod-cta' });
    const embWarning = embStats.missingVectors > 0
        ? ` · ⚠️ Без вектора при наличии sense_id: ${embStats.missingVectors} (нажмите «Шаг 1.5»)`
        : '';
    statusEl.createEl('p', {
        text: `🧭 Векторов в базе: ${embStats.withVector} из ${embStats.totalFiles} заметок${embWarning}`,
        cls: embStats.missingVectors > 0 ? 'vait-status-message mod-warning' : 'vait-status-message',
    });

    new Setting(containerEl).setName('Навести Порядок (Всё сразу)').setDesc('Запустит фоновый процесс: Разведка -> Унификация -> Финальная классификация -> Кластеризация.')
        .addButton(btn => btn.setButtonText('✨ Сделать Красиво!').setCta()
            .onClick(async () => {
                if (tab.plugin.services.runMagicOrganize) {
                    await tab.plugin.services.runMagicOrganize();
                } else {
                    new Notice('Функция Magic Organize в разработке...');
                }
                tab.display();
            }));

    containerEl.createEl('h4', { text: '🧪 Пошаговое тестирование (Для отладки)' });

    new Setting(containerEl).setName('Шаг 1: Разведка (Scouting)').setDesc('Извлекает эмбеддинги и саммари из текстов.')
        .addButton(btn => btn.setButtonText('▶️ Выполнить').onClick(async () => {
            await tab.plugin.services.runScoutingAnalysisInVault();
        }));

    new Setting(containerEl).setName('Шаг 1.5: Восстановить эмбеддинги (Sense_ID)').setDesc('Досчитывает векторы для файлов с метаданными без sense_id И для файлов, у которых есть ярлык sense_id, но сам вектор отсутствует в кэше. Токены Flash не тратятся.')
        .addButton(btn => btn.setButtonText('▶️ Сгенерировать').onClick(async () => {
            await tab.plugin.services.generateMissingEmbeddings();
        }));

    new Setting(containerEl).setName('Шаг 2: Унификация словарей').setDesc('Создает идеальную таксономию на базе сырых тегов.')
        .addButton(btn => btn.setButtonText('▶️ Выполнить').onClick(async () => {
            await tab.plugin.metaAnalysisService.unifyAllTaxonomies();
        }));

    new Setting(containerEl).setName('Шаг 3: Финальная классификация').setDesc('Раскладывает файлы по утвержденным словарям.')
        .addButton(btn => btn.setButtonText('▶️ Выполнить').onClick(async () => {
            await tab.plugin.services.runFinalClassificationInVault();
        }));

    new Setting(containerEl).setName('Шаг 4: Семантическая кластеризация').setDesc('Группирует векторы в тематические столы и дает им названия.')
        .addButton(btn => btn.setButtonText('▶️ Выполнить').onClick(async () => {
            await tab.plugin.services.runFullReindexAndClustering(true);
        }));
}

export function renderPromptsView(tab: VaultCortexSettingTab, containerEl: HTMLElement) {
    containerEl.createEl('h3', { text: 'Промпты для AI' });
    tab.plugin.settings.prompts.forEach((prompt, index) => {
        new Setting(containerEl).setName(prompt.name).setDesc(`ID: ${prompt.id}`)
            .addButton(btn => btn.setButtonText('Редактировать').onClick(() => {
                new PromptEditModal(tab.app, prompt, async (updatedPrompt) => {
                    tab.plugin.settings.prompts[index] = updatedPrompt;
                    await tab.plugin.saveSettings();
                    tab.display();
                }).open();
            }));
    });
    new Setting(containerEl).setName('Сброс промптов').setDesc('Восстановить все промпты к стандартным значениям.')
        .addButton(btn => btn.setButtonText('Сбросить промпты').setWarning()
            .onClick(async () => {
                const confirmed = await UXDialogs.confirm(tab.app, 'Сброс промптов', 'Вы уверены?', true);
                if (confirmed) {
                    tab.plugin.settings.prompts = DEFAULT_PROMPTS;
                    await tab.plugin.saveSettings();
                    new Notice('Промпты сброшены.');
                    tab.display();
                }
            }));
}

class PromptEditModal extends Modal {
    constructor(app: App, private prompt: PromptItem, private onSave: (prompt: PromptItem) => Promise<void>) { super(app); }
    onOpen() {
        const { contentEl } = this;
        contentEl.createEl('h2', { text: `Редактирование промпта: ${this.prompt.name}` });

        new Setting(contentEl).setName('Модель по умолчанию').addDropdown(dd => {
            dd.addOption('', 'По роли (как в основных настройках)');
            GEMINI_MODEL_OPTIONS.forEach(opt => dd.addOption(opt.id, opt.label));
            dd.setValue(this.prompt.model || '')
                .onChange(v => this.prompt.model = v);
        });

        contentEl.createEl('h4', { text: 'System Prompt (Роль AI)' });
        new Setting(contentEl).setClass('vait-textarea-full-width').addTextArea(text => {
            text.setValue(this.prompt.system_prompt).onChange(v => this.prompt.system_prompt = v);
            text.inputEl.rows = 5;
        });

        contentEl.createEl('h4', { text: 'User Prompt Template (Задание)' });
        new Setting(contentEl).setClass('vait-textarea-full-width').addTextArea(text => {
            text.setValue(this.prompt.user_prompt_template).onChange(v => this.prompt.user_prompt_template = v);
            text.inputEl.rows = 10;
        });

        const variablesEl = contentEl.createDiv('vait-prompt-variables');
        const vars = getPromptVariablesHelp(this.prompt.id);
        variablesEl.createEl('details', {}, (details) => {
            details.createEl('summary', { text: `Доступные переменные (${vars.length})` });
            details.createEl('ul', {}, (ul) => {
                vars.forEach(v => {
                    const li = ul.createEl('li');
                    li.createEl('code', { text: v.name });
                    li.appendText(` — ${v.description}`);
                });
            });
        });

        const footerSetting = new Setting(contentEl);
        const defaultDef = DEFAULT_PROMPTS.find(p => p.id === this.prompt.id);
        if (defaultDef) {
            footerSetting.addButton(btn => btn.setButtonText('Сбросить этот промпт').setWarning().onClick(async () => {
                const confirmed = await UXDialogs.confirm(
                    this.app,
                    'Сброс промпта',
                    `Восстановить стандартный текст для «${this.prompt.name}»? Остальные промпты не изменятся.`,
                    true
                );
                if (!confirmed) return;
                this.prompt = { ...defaultDef };
                await this.onSave(this.prompt);
                new Notice(`Промпт «${defaultDef.name}» сброшен к стандартному.`);
                (this as any).close();
            }));
        }
        footerSetting.addButton(btn => btn.setButtonText('Сохранить').setCta().onClick(async () => {
            await this.onSave(this.prompt);
            (this as any).close();
        }));
    }
    onClose() { this.contentEl.empty(); }
}
