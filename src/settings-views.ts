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
import { UXDialogs } from './utils/UXDialogs';

export async function renderGenesisWorkbenchView(tab: VaultCortexSettingTab, containerEl: HTMLElement) {
    containerEl.createEl('h3', { text: 'Рабочий Стол Genesis (The Genesis Workbench)' });
    containerEl.createEl('p', { text: 'Это пошаговый мастер для создания идеальной, унифицированной системы метаданных.' });
    
    const currentStage = tab.plugin.settings.genesisStage;
    const stats = await tab.plugin.indexer.getStats();
    
    const statusEl = containerEl.createDiv('vait-genesis-status');
    let statusText = '', statusClass = 'mod-error', statusDescription = '';

    switch (currentStage) {
        case 'initial':
            statusText = '🔴 Этап 0: Хаос (Хранилище не проанализировано)'; statusClass = 'mod-error';
            statusDescription = 'Начните с Первичной Таксономификации.'; break;
        case 'scouted':
            statusText = `🟡 Этап I: Первичная Таксономификация завершена`; statusClass = 'mod-warning';
            statusDescription = `Проанализировано ${stats.with_ai_metadata} из ${stats.total_files} файлов. Переходите к AI-Унификации терминов.`; break;
        case 'unified':
            statusText = '🟠 Этап II: Унификация завершена'; statusClass = 'mod-cta';
            statusDescription = 'Критично: Перейдите во вкладку "Таксономия", чтобы вручную проверить и утвердить словари.'; break;
        case 'classified':
            statusText = '🟢 Этап III: Финальная Таксономификация завершена!'; statusClass = 'mod-success';
            statusDescription = `Ваше хранилище полностью структурировано. Обработано ${stats.total_files} файлов.`; break;
    }
    statusEl.createEl('p', { text: statusText, cls: `vait-status-message ${statusClass}` });
    statusEl.createEl('p', { text: statusDescription, cls: 'vait-status-description' });
    
    containerEl.createEl('h4', { text: 'Пошаговый Процесс' });

    new Setting(containerEl).setName('ШАГ 1: Первичная Таксономификация').setDesc('AI анализирует хранилище и генерирует метаданные в свободном режиме.')
        .addButton(btn => {
            btn.setButtonText('Запустить Шаг 1').setDisabled(currentStage !== 'initial' && currentStage !== 'classified');
            if (currentStage === 'initial' || currentStage === 'classified') btn.setCta();
            btn.onClick(async () => { await tab.plugin.services.runScoutingAnalysisInVault(); tab.display(); });
        });
    
    new Setting(containerEl).setName('ШАГ 2: AI-Унификация Терминов').setDesc('AI автоматически сгруппирует сырые термины и создаст унифицированные словари.')
        .addButton(btn => {
            btn.setButtonText('Запустить Шаг 2').setDisabled(currentStage !== 'scouted');
            if (currentStage === 'scouted') btn.setCta();
            btn.onClick(async () => { await tab.plugin.services.runTaxonomyUnification(); tab.display(); });
        });
    
    if (currentStage === 'unified') {
        new Setting(containerEl).setName('Шаг 2.5: Ручная Проверка').setDesc('Нажмите, чтобы перейти на вкладку "Таксономия" и проверить словари.')
            .addButton(btn => btn.setButtonText('Перейти к проверке').setCta()
                .onClick(() => { tab.activeTab = 'Таксономия'; tab.display(); }));
    }

    new Setting(containerEl).setName('ШАГ 3: Финальная Таксономификация').setDesc('AI повторно анализирует хранилище, используя утвержденные словари.')
        .addButton(btn => btn.setButtonText('Запустить Шаг 3').setDisabled(currentStage !== 'unified').setWarning()
            .onClick(async () => { await tab.plugin.services.runFinalClassificationInVault(); tab.display(); }));
    
    new Setting(containerEl).setName('Сброс Рабочего Стола Genesis').setDesc('Сбросить процесс на Этап 0 (Хаос).')
        .addButton(btn => btn.setButtonText('Сбросить Этап').setWarning()
            .onClick(async () => {
                const confirmed = await UXDialogs.confirm(tab.app, 'Сброс процесса', 'Вы уверены?', true);
                if(confirmed) { tab.plugin.settings.genesisStage = 'initial'; await tab.plugin.saveSettings(); tab.display(); }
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

        new Setting(contentEl).setName('Модель по умолчанию').addDropdown(dd => dd
            .addOption('gemini-2.5-flash', 'Gemini 2.5 Flash')
            .addOption('gemini-2.5-pro', 'Gemini 2.5 Pro')
            .setValue(this.prompt.model || 'gemini-2.5-flash')
            .onChange(v => this.prompt.model = v));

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
        variablesEl.createEl('details', {}, (details) => {
            details.createEl('summary', { text: 'Доступные Переменные (Placeholders)' });
            details.createEl('ul', {}, (ul) => {
                ul.createEl('li', { text: '`{TEXT_CONTENT}`: Массив JSON с содержимым файлов.' });
                ul.createEl('li', { text: '`{CONTENT_TYPES_DESC}`: Словарь типов контента.' });
                ul.createEl('li', { text: '`{QUALITY_CRITERIA}`: Критерии шкалы качества.' });
                ul.createEl('li', { text: '`{REAL_FOLDER_STRUCTURE}`: Структура рубрикатора.' });
                ul.createEl('li', { text: 'И другие переменные, специфичные для промпта.' });
            });
        });

        new Setting(contentEl).addButton(btn => btn.setButtonText('Сохранить').setCta().onClick(async () => {
            await this.onSave(this.prompt);
            this.close();
        }));
    }
    onClose() { this.contentEl.empty(); }
}
