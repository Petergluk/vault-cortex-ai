// vault-cortex-ai/src/settings-ui.ts
// v3.0.1 @ 2025-11-19 16:00:00
/**
 * @file settings-ui.ts
 * @description Renders the main settings UI, acting as a controller for different settings panes.
 * @module settings-ui
 * 
 * @changelog
 * - 3.0.1 (2025-11-19): [FIX/REGRESSION] Restored full file content, fixing an omission of styles and the ApiKeysModal class.
 * - 3.0.0 (2025-11-19): [FEATURE/UX] Replaced single API key input with a button opening a modal for multi-key management. Created ApiKeysModal.
 * - 2.0.0 (2025-11-16): [REFACTOR] Major refactoring. Extracted Genesis Workbench and Prompts view logic into `settings-views.ts` to reduce file size and complexity.
 */

import { App, PluginSettingTab, Setting, Notice, SliderComponent, Modal, ButtonComponent } from 'obsidian';
import VaultCortex from './main';
import { GeminiModel, GEMINI_RATE_LIMITS, EmbeddingModel, TokenizerMode, ApiKeyEntry } from './settings';
import { renderTaxonomyView, renderRubricatorView } from './settings-editors';
import { renderGenesisWorkbenchView, renderPromptsView } from './settings-views';

export type TaxonomyView = 'contentTypes' | 'statuses' | 'projects' | 'qualityScale' | 'tags';

export class VaultCortexSettingTab extends PluginSettingTab {
	plugin: VaultCortex;
    activeTab: string = 'Genesis Workbench';
    
    public activeTaxonomyTab: TaxonomyView = 'contentTypes';
    public discoveredTerms: Map<TaxonomyView, Map<string, number>> = new Map([
        ['contentTypes', new Map()], ['statuses', new Map()], ['projects', new Map()], ['tags', new Map()],
    ]);

	constructor(app: App, plugin: VaultCortex) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
        this.addStyles();
        this.containerEl.closest('.modal')?.addClass('vait-settings-modal-wide');
        
        containerEl.createEl('h2', { text: 'Настройки Vault Cortex AI' });
        
        const tabContainer = containerEl.createDiv('vait-settings-tabs');
        const contentContainer = containerEl.createDiv('vait-settings-content');

        const mainTabs: Record<string, (el: HTMLElement) => void> = {
            'Genesis Workbench': (el) => renderGenesisWorkbenchView(this, el),
            'Общие и API': (el) => this.renderGeneralView(el),
            'Таксономия': (el) => renderTaxonomyView(this, el),
            'Рубрикатор': (el) => renderRubricatorView(this, el),
            'Промпты': (el) => renderPromptsView(this, el),
        };
        
        Object.keys(mainTabs).forEach(tabName => {
            const tabButton = tabContainer.createEl('button', { text: tabName, cls: 'vait-tab-button' });
            if (tabName === this.activeTab) { tabButton.addClass('active'); }
            tabButton.onClickEvent(() => { this.activeTab = tabName; this.display(); });
        });

        const activeContent = contentContainer.createDiv('vait-tab-content active');
        mainTabs[this.activeTab](activeContent);
	}
    
    onClose() {
        this.containerEl.closest('.modal')?.removeClass('vait-settings-modal-wide');
    }

    private renderGeneralView(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: 'Cloud AI (Gemini)' });

        new Setting(containerEl)
            .setName('Ключи Gemini API')
            .setDesc('Управление пулом API ключей для повышения отказоустойчивости и распределения нагрузки.')
            .addButton(button => {
                button
                    .setButtonText('Управлять API ключами')
                    .setCta()
                    .onClick(() => {
                        new ApiKeysModal(this.app, this.plugin, () => this.display()).open();
                    });
            });

        
        containerEl.createEl('h4', { text: 'Назначение моделей по ролям' });
        let rpmSetting: Setting;
        
        new Setting(containerEl).setName('Модель для анализа').addDropdown(dd => dd
            .addOption('gemini-2.5-flash', 'Gemini 2.5 Flash').addOption('gemini-2.5-pro', 'Gemini 2.5 Pro').setValue(this.plugin.settings.modelRoles.enrichment)
            .onChange(async (value: string) => {
                const selectedModel = value as GeminiModel;
                this.plugin.settings.modelRoles.enrichment = selectedModel;
                const newRpm = GEMINI_RATE_LIMITS[selectedModel] || 10;
                this.plugin.settings.requestsPerMinute = newRpm;
                await this.plugin.saveSettings();
                if (rpmSetting && rpmSetting.components[0]) { (rpmSetting.components[0] as SliderComponent).setValue(newRpm); }
            }));

        new Setting(containerEl).setName('Макс. токенов ответа (анализ)').addText(text => text.setValue(String(this.plugin.settings.enrichmentGenerationConfig.maxOutputTokens))
            .onChange(async (value) => { this.plugin.settings.enrichmentGenerationConfig.maxOutputTokens = Number(value) || 8192; await this.plugin.saveSettings(); }));
        
        new Setting(containerEl).setName('Модель для синтеза').addDropdown(dd => dd
            .addOption('gemini-2.5-pro', 'Gemini 2.5 Pro').addOption('gemini-2.5-flash', 'Gemini 2.5 Flash').setValue(this.plugin.settings.modelRoles.synthesis)
            .onChange(async (value: string) => { this.plugin.settings.modelRoles.synthesis = value as GeminiModel; await this.plugin.saveSettings(); }));
            
        new Setting(containerEl).setName('Макс. токенов ответа (синтез)').addText(text => text.setValue(String(this.plugin.settings.synthesisGenerationConfig.maxOutputTokens))
            .onChange(async (value) => { this.plugin.settings.synthesisGenerationConfig.maxOutputTokens = Number(value) || 8192; await this.plugin.saveSettings(); }));

        new Setting(containerEl).setName('Модель для эмбеддингов (Sense_ID)').addDropdown(dd => dd
            .addOption('gemini-embedding-001', 'gemini-embedding-001 (Stable)').setValue(this.plugin.settings.embeddingModel)
            .onChange(async (value: string) => { this.plugin.settings.embeddingModel = value as EmbeddingModel; await this.plugin.saveSettings(); }));
 
        containerEl.createEl('h3', { text: 'Обработка и API' });
        rpmSetting = new Setting(containerEl).setName('Запросов в минуту (RPM)').addSlider(slider => slider.setLimits(1, 60, 1).setValue(this.plugin.settings.requestsPerMinute).setDynamicTooltip()
                .onChange(async (value) => { this.plugin.settings.requestsPerMinute = value; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Макс. размер пакета (символы)').addText(text => text.setValue(String(this.plugin.settings.maxBatchSizeInChars)).onChange(async (value) => { this.plugin.settings.maxBatchSizeInChars = Number(value) || 180000; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Использовать словари при анализе').addToggle(toggle => toggle.setValue(this.plugin.settings.useTaxonomyInAnalysis).onChange(async (value) => { this.plugin.settings.useTaxonomyInAnalysis = value; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Включать подпапки при анализе').addToggle(toggle => toggle.setValue(this.plugin.settings.analyzeSubfolders).onChange(async (value) => { this.plugin.settings.analyzeSubfolders = value; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Пропускать обработанные файлы').addToggle(toggle => toggle.setValue(this.plugin.settings.skipProcessedFiles).onChange(async (value) => { this.plugin.settings.skipProcessedFiles = value; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Минимальный размер файла').addText(text => text.setValue(String(this.plugin.settings.minFileSize)).onChange(async (value) => { this.plugin.settings.minFileSize = Number(value) || 0; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Исключенные папки').addTextArea(text => text.setValue(this.plugin.settings.excludeFolders.join(', ')).onChange(async (value) => { this.plugin.settings.excludeFolders = value.split(',').map(f => f.trim()).filter(Boolean); await this.plugin.saveSettings(); }));
        
        containerEl.createEl('h3', { text: 'Visual Browser' });
        new Setting(containerEl).setName('Заметок на странице').addSlider(slider => slider.setLimits(10, 200, 10).setValue(this.plugin.settings.browserNotesPerPage).setDynamicTooltip().onChange(async (value) => { this.plugin.settings.browserNotesPerPage = value; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Сортировка по умолчанию').addDropdown(dropdown => dropdown
            .addOption('path', 'Путь файла').addOption('size', 'Размер').addOption('created', 'Дата создания')
            .addOption('modified', 'Дата изменения').addOption('quality_score', 'Качество')
            .setValue(this.plugin.settings.browserDefaultSortOrder).onChange(async (value: any) => { this.plugin.settings.browserDefaultSortOrder = value; await this.plugin.saveSettings(); }));
            
        containerEl.createEl('h4', { text: 'Кластеризация (TF-IDF)' });
        new Setting(containerEl).setName('Количество тематических столов').addSlider(slider => slider.setLimits(5, 50, 1).setValue(this.plugin.settings.numberOfClusters).setDynamicTooltip().onChange(async (value) => { this.plugin.settings.numberOfClusters = value; await this.plugin.saveSettings(); }));

        new Setting(containerEl)
            .setName('Режим анализатора слов (Tokenizer)')
            .setDesc('Определяет, какие символы считать "словами" при лексическом анализе. Требует принудительной переиндексации после изменения.')
            .addDropdown(dd => dd
                .addOption('unicode', 'Unicode (Все языки)')
                .addOption('latin', 'Только латиница (a-z)')
                .addOption('cyrillic', 'Только кириллица (а-я)')
                .setValue(this.plugin.settings.tokenizerMode)
                .onChange(async (value: string) => {
                    this.plugin.settings.tokenizerMode = value as TokenizerMode;
                    await this.plugin.saveSettings();
                    new Notice('Режим анализатора изменен. Запустите принудительную переиндексацию для применения.');
                })
            );

        containerEl.createEl('h3', { text: 'Отладка' });
        new Setting(containerEl).setName('Режим отладки').addToggle(toggle => toggle.setValue(this.plugin.settings.debugModeEnabled).onChange(async (value) => { this.plugin.settings.debugModeEnabled = value; await this.plugin.saveSettings(); }));
    }

    private addStyles() {
        const styleId = 'vait-settings-styles'; if (document.getElementById(styleId)) return;
        const style = document.createElement('style'); style.id = styleId;
        style.textContent = `
            .vait-settings-modal-wide { width: 90vw !important; height: 85vh !important; max-width: 1400px !important; }
            .vait-settings-tabs { display: flex; border-bottom: 1px solid var(--background-modifier-border); margin-bottom: 20px; }
            .vait-tab-button { background: none; border: none; padding: 10px 15px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; }
            .vait-tab-button:hover { color: var(--text-normal); }
            .vait-tab-button.active { color: var(--text-accent); border-bottom-color: var(--text-accent); }
            .vait-tab-content { display: none; }
            .vait-tab-content.active { display: block; }
            .vait-keys-modal .setting-item { flex-wrap: wrap; gap: 10px; border-top: 1px solid var(--background-modifier-border); padding-top: 10px; margin-top: 10px; }
            .vait-keys-modal .setting-item-info { width: 100%; margin-bottom: 5px; }
            .vait-keys-modal .setting-item-control { width: 100%; justify-content: space-between; }
            .vait-keys-modal .key-input-wrapper { display: flex; align-items: center; gap: 5px; flex-grow: 1; }
            .vait-keys-modal input[type="password"], .vait-keys-modal input[type="text"] { width: 100%; }
            .taxonomy-manager-table { width: 100%; border-collapse: collapse; margin-top: 10px; }
            .taxonomy-manager-table th, .taxonomy-manager-table td { padding: 8px 12px; border: 1px solid var(--background-modifier-border); text-align: left; }
            .taxonomy-manager-table th { background-color: var(--background-secondary); }
            .taxonomy-manager-table td div[contenteditable="true"]:hover { background-color: var(--background-modifier-hover); }
            .taxonomy-manager-table td div[contenteditable="true"]:focus { background-color: var(--background-primary); outline: 1px solid var(--interactive-accent); border-radius: 3px; }
            .taxonomy-manager-table .col-name { width: 25%; }
            .taxonomy-manager-table .col-desc { width: 55%; }
            .taxonomy-manager-table .col-actions { width: 20%; text-align: center; }
            .taxonomy-manager-table tr.discovered-term { font-style: italic; color: var(--text-muted); }
            .taxonomy-manager-table tr.drag-over { background-color: var(--background-modifier-success) !important; }
            .taxonomy-manager-footer { padding: 15px 0; border-top: 1px solid var(--background-modifier-border); margin-top: -1px; }
            .vait-error-box { background-color: var(--background-modifier-error); border: 1px solid var(--color-red); padding: 10px; border-radius: 5px; }
            .modal-content textarea { min-height: 80px; }
            .setting-item-description { width: 100%; }
            .vait-tooltip-icon { position: relative; display: inline-block; width: 16px; height: 16px; border-radius: 50%; background-color: var(--text-muted); color: var(--background-primary); text-align: center; font-size: 12px; line-height: 16px; cursor: help; margin-left: 8px; font-weight: bold; }
            .vait-tooltip-icon:hover::after { content: attr(aria-label); position: absolute; bottom: 125%; left: 50%; transform: translateX(-50%); background-color: var(--background-secondary); color: var(--text-normal); border: 1px solid var(--background-modifier-border); border-radius: 4px; padding: 8px; font-size: 12px; white-space: pre-wrap; z-index: 10; width: 350px; text-align: left; pointer-events: none; }
            .vait-prompt-variables details { margin-top: 15px; background-color: var(--background-secondary); border-radius: 5px; padding: 5px 10px; }
            .vait-prompt-variables summary { cursor: pointer; font-weight: bold; }
            .vait-prompt-variables ul { list-style-type: none; padding-left: 10px; }
            .vait-prompt-variables code { background-color: var(--background-modifier-border); padding: 2px 5px; border-radius: 4px; }
            .setting-item.vait-textarea-full-width { flex-direction: column; align-items: flex-start; }
            .setting-item.vait-textarea-full-width .setting-item-info { display: flex; align-items: center; margin-bottom: 8px; }
            .setting-item.vait-textarea-full-width .setting-item-control { width: 100%; }
            .setting-item.vait-textarea-full-width .setting-item-control textarea { width: 100%; }
            .vait-rubricator-tree { padding-left: 0; }
            .vait-tree-item { position: relative; }
            .vait-tree-item-content { display: flex; align-items: center; justify-content: space-between; padding: 4px; border-radius: 4px; }
            .vait-tree-item-content:hover { background-color: var(--background-modifier-hover); }
            .vait-tree-item-name { flex-grow: 1; cursor: pointer; display: flex; align-items: center; gap: 8px; }
            .vait-tree-item-name > span:first-of-type { padding: 2px 4px; border-radius: 3px;}
            .vait-tree-item-name > span:first-of-type:focus { background-color: var(--background-primary); outline: 1px solid var(--interactive-accent); }
            .vait-tree-item-description { color: var(--text-muted); font-style: italic; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 400px; display: inline-block; vertical-align: bottom; }
            .vait-tree-item-actions { display: flex; gap: 5px; opacity: 0; transition: opacity 0.2s ease-in-out; }
            .vait-tree-item-content:hover .vait-tree-item-actions { opacity: 1; }
            .vait-tree-item-actions button { font-size: 12px; padding: 2px 6px; }
            .vait-tree-children { margin-left: 20px; position: relative; }
            .vait-tree-children.is-hidden { display: none; }
            .vait-tree-children::before { content: ''; position: absolute; top: 0; bottom: 6px; left: -12px; border-left: 1px solid var(--background-modifier-border); }
            .vait-tree-item::before { content: ''; position: absolute; top: 15px; left: -12px; width: 12px; border-top: 1px solid var(--background-modifier-border); }
            .vait-tree-item.is-last::before { height: auto; }
            .vait-tree-item-toggle { cursor: pointer; width: 16px; height: 16px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
            .vait-tree-item-toggle::before { content: '▶'; font-size: 10px; color: var(--text-muted); transition: transform 0.1s ease-in-out; }
            .vait-tree-item-toggle.is-expanded::before { transform: rotate(90deg); }
            .vait-rubricator-footer { margin-top: 20px; border-top: 1px solid var(--background-modifier-border); padding-top: 10px; }
            .vait-genesis-status { margin-bottom: 20px; border: 1px solid var(--background-modifier-border); padding: 15px; border-radius: 8px; }
            .vait-status-message { font-size: 1.2em; margin: 0; }
            .vait-status-description { color: var(--text-muted); margin-top: 5px; }
            .vait-status-message.mod-error { color: var(--text-error); font-weight: bold; }
            .vait-status-message.mod-warning { color: var(--text-warning); font-weight: bold; }
            .vait-status-message.mod-cta { color: var(--interactive-accent); font-weight: bold; }
            .vait-alert-text.mod-warning { color: var(--text-warning); border: 1px solid var(--color-orange); padding: 5px; border-radius: 5px; }
        `;
        document.head.appendChild(style);
    }
}


class ApiKeysModal extends Modal {
    constructor(app: App, private plugin: VaultCortex, private onSave: () => void) {
        super(app);
    }

    onOpen() {
        this.modalEl.addClass('vait-keys-modal');
        this.contentEl.empty();
        const { contentEl } = this;
        contentEl.createEl('h2', { text: 'Управление API ключами' });

        new Setting(contentEl)
            .addButton(button => button
                .setButtonText('Добавить новый ключ')
                .setCta()
                .onClick(async () => {
                    this.plugin.settings.apiKeys.push({
                        id: `key_${Date.now()}`,
                        name: `Ключ #${this.plugin.settings.apiKeys.length + 1}`,
                        key: '',
                        enabled: true,
                        successCount: 0,
                        failureCount: 0,
                        lastUsed: 0,
                    });
                    await this.plugin.saveSettings();
                    this.onOpen(); // Re-render the modal
                }));

        this.plugin.settings.apiKeys.forEach((apiKey, index) => {
            const setting = new Setting(contentEl)
                .addText(text => {
                    text.setPlaceholder('Название ключа')
                        .setValue(apiKey.name)
                        .onChange(async (value) => {
                            apiKey.name = value;
                            await this.plugin.saveSettings();
                        });
                })
                .addExtraButton(button => {
                    button.setIcon('trash').setTooltip('Удалить ключ')
                        .onClick(async () => {
                            this.plugin.settings.apiKeys.splice(index, 1);
                            await this.plugin.saveSettings();
                            this.onOpen(); // Re-render
                        });
                });
            
            const keyWrapper = setting.controlEl.createDiv('key-input-wrapper');
            const keyInput = keyWrapper.createEl('input', { type: 'password' });
            keyInput.value = apiKey.key;
            keyInput.placeholder = 'AIza...';
            keyInput.onchange = async (e) => {
                apiKey.key = (e.target as HTMLInputElement).value;
                await this.plugin.saveSettings();
            };

            const toggleVisibility = new ButtonComponent(keyWrapper);
            toggleVisibility.setIcon('eye').setTooltip('Показать/скрыть ключ')
                .onClick(() => {
                    if (keyInput.type === 'password') {
                        keyInput.type = 'text';
                        toggleVisibility.setIcon('eye-off');
                    } else {
                        keyInput.type = 'password';
                        toggleVisibility.setIcon('eye');
                    }
                });
            
            setting.addToggle(toggle => {
                toggle.setValue(apiKey.enabled)
                    .setTooltip('Включить/выключить ключ')
                    .onChange(async (value) => {
                        apiKey.enabled = value;
                        await this.plugin.saveSettings();
                    });
            });

            setting.setDesc(`Статистика: Успешно ${apiKey.successCount} | Ошибок ${apiKey.failureCount}`);
        });
    }

    onClose() {
        this.contentEl.empty();
        this.onSave();
    }
}
