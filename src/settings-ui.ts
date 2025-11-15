// vault-cortex-ai/src/settings-ui.ts
// v1.1.3 @ 2025-11-14 23:00:00

/**
 * @file settings-ui.ts
 * @description Renders the main settings UI, including the tab structure and simple settings panes. It acts as the primary controller for the settings interface.
 * @module settings-ui
 * 
 * @changelog
 * - 1.1.3 (2025-11-14): [UX] Added comprehensive CSS to render the Rubricator editor as a proper interactive tree with connector lines and collapsible nodes.
 * - 1.1.2 (2025-11-14): [UX/FIX] Refactored PromptEditModal to use the full-width textarea layout, fixing the narrow input field issue and improving UI consistency.
 * - 1.1.1 (2025-11-14): [UX/FIX] Added CSS rules to make textareas in settings modals full-width, fixing the narrow layout issue based on user feedback.
 */

import { App, PluginSettingTab, Setting, Modal, Notice, SliderComponent, TextAreaComponent } from 'obsidian';
import VaultCortex from './main';
import { GeminiModel, GEMINI_RATE_LIMITS, EmbeddingModel, PromptItem } from './settings';
import { DEFAULT_PROMPTS } from './defaults';
import { renderTaxonomyView, renderRubricatorView } from './settings-editors';

export class VaultCortexSettingTab extends PluginSettingTab {
	plugin: VaultCortex;
    activeTab: string = 'Общие и API';
    
    // Properties needed by editor functions
    public activeTaxonomyTab: 'contentTypes' | 'statuses' | 'projects' | 'qualityScale' = 'contentTypes';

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
            'Общие и API': (el) => this.renderGeneralView(el),
            'Таксономия': (el) => renderTaxonomyView(this, el),
            'Рубрикатор': (el) => renderRubricatorView(this, el),
            'Промпты': (el) => this.renderPromptsView(el),
        };
        
        Object.keys(mainTabs).forEach(tabName => {
            const tabButton = tabContainer.createEl('button', { text: tabName, cls: 'vait-tab-button' });
            if (tabName === this.activeTab) {
                tabButton.addClass('active');
            }
            tabButton.onClickEvent(() => {
                this.activeTab = tabName;
                this.display(); // Re-render whole settings tab
            });
        });

        const activeContent = contentContainer.createDiv('vait-tab-content active');
        mainTabs[this.activeTab](activeContent);
	}
    
    onClose() {
        this.containerEl.closest('.modal')?.removeClass('vait-settings-modal-wide');
    }

    private addTooltip(setting: Setting, text: string) {
        setting.nameEl.createEl('div', { text: '?', cls: 'vait-tooltip-icon' }).setAttribute('aria-label', text);
    }

    private renderGeneralView(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: 'Cloud AI (Gemini)' });
        new Setting(containerEl).setName('Ключ Gemini API').setDesc('Ваш ключ Google Gemini API').addText(text => text.setPlaceholder('Введите ваш API ключ').setValue(this.plugin.settings.geminiApiKey).onChange(async (value) => { this.plugin.settings.geminiApiKey = value; await this.plugin.saveSettings(); }));
        
        containerEl.createEl('h4', { text: 'Назначение моделей по ролям' });
        let rpmSetting: Setting;
        const enrichmentSetting = new Setting(containerEl).setName('Модель для анализа').setDesc('Быстрая и дешевая модель для массовой обработки.').addDropdown(dd => dd
            .addOption('gemini-2.5-flash', 'Gemini 2.5 Flash').addOption('gemini-2.5-pro', 'Gemini 2.5 Pro').setValue(this.plugin.settings.modelRoles.enrichment)
            .onChange(async (value: GeminiModel) => { 
                this.plugin.settings.modelRoles.enrichment = value; 
                const newRpm = GEMINI_RATE_LIMITS[value] || 10;
                this.plugin.settings.requestsPerMinute = newRpm;
                await this.plugin.saveSettings();
                if (rpmSetting && rpmSetting.components[0]) { (rpmSetting.components[0] as SliderComponent).setValue(newRpm); }
            }));
        this.addTooltip(enrichmentSetting, 'Эта модель будет использоваться по умолчанию для анализа и добавления метаданных в ваши заметки.');

        const synthesisSetting = new Setting(containerEl).setName('Модель для синтеза').setDesc('Мощная модель для качественного объединения текстов.').addDropdown(dd => dd
            .addOption('gemini-2.5-pro', 'Gemini 2.5 Pro').addOption('gemini-2.5-flash', 'Gemini 2.5 Flash').setValue(this.plugin.settings.modelRoles.synthesis)
            .onChange(async (value: GeminiModel) => { this.plugin.settings.modelRoles.synthesis = value; await this.plugin.saveSettings(); }));
        this.addTooltip(synthesisSetting, 'Эта модель будет использоваться для сложных задач, таких как слияние нескольких похожих заметок в одну.');

        const embeddingSetting = new Setting(containerEl).setName('Модель для эмбеддингов (Sense_ID)').setDesc('Модель для создания "смыслового отпечатка" файла.').addDropdown(dd => dd
            .addOption('gemini-embedding-001', 'gemini-embedding-001 (Stable)').setValue(this.plugin.settings.embeddingModel)
            .onChange(async (value: EmbeddingModel) => { this.plugin.settings.embeddingModel = value; await this.plugin.saveSettings(); }));
        this.addTooltip(embeddingSetting, 'Stable - надежная и проверенная модель.');
 
        containerEl.createEl('h3', { text: 'Обработка и API' });
        rpmSetting = new Setting(containerEl).setName('Запросов в минуту (RPM)').setDesc('Автоматически подстраивается под выбранную "Модель для анализа". Задержка = 60 / RPM секунд.')
            .addSlider(slider => slider.setLimits(1, 60, 1).setValue(this.plugin.settings.requestsPerMinute).setDynamicTooltip()
                .onChange(async (value) => { this.plugin.settings.requestsPerMinute = value; await this.plugin.saveSettings(); }));

        const maxBatchSizeSetting = new Setting(containerEl).setName('Макс. размер пакета (символы)').setDesc('Макс. суммарный размер текстов в одном пакете.').addText(text => text.setValue(String(this.plugin.settings.maxBatchSizeInChars)).onChange(async (value) => { this.plugin.settings.maxBatchSizeInChars = Number(value) || 180000; await this.plugin.saveSettings(); }));
        this.addTooltip(maxBatchSizeSetting, 'Предотвращает ошибки, связанные с превышением лимита контекста модели. Пакет будет сформирован, не превышая это значение.');

        new Setting(containerEl).setName('Пропускать обработанные файлы').setDesc('Пропускать файлы, у которых уже есть метаданные.').addToggle(toggle => toggle.setValue(this.plugin.settings.skipProcessedFiles).onChange(async (value) => { this.plugin.settings.skipProcessedFiles = value; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Минимальный размер файла').setDesc('Пропускать файлы меньше указанного размера (в символах).').addText(text => text.setValue(String(this.plugin.settings.minFileSize)).onChange(async (value) => { this.plugin.settings.minFileSize = Number(value) || 0; await this.plugin.saveSettings(); }));
        const categorizeSetting = new Setting(containerEl).setName('Категоризация по полному тексту').addToggle(toggle => toggle.setValue(this.plugin.settings.categorizeWithFullText).onChange(async (value) => { this.plugin.settings.categorizeWithFullText = value; await this.plugin.saveSettings(); }));
        this.addTooltip(categorizeSetting, 'Если включено, для определения категории (suggested_path) будет отправляться полный текст файла. Если отключено (по умолчанию), будут отправляться только его резюме и теги, что быстрее и дешевле.');
        new Setting(containerEl).setName('Исключенные папки').setDesc('Папки, которые следует игнорировать (через запятую).').addTextArea(text => text.setValue(this.plugin.settings.excludeFolders.join(', ')).onChange(async (value) => { this.plugin.settings.excludeFolders = value.split(',').map(f => f.trim()).filter(Boolean); await this.plugin.saveSettings(); }));
        
        containerEl.createEl('h3', { text: 'Visual Browser' });
        new Setting(containerEl).setName('Заметок на странице').setDesc('Количество заметок для отображения на одной странице').addSlider(slider => slider.setLimits(10, 200, 10).setValue(this.plugin.settings.browserNotesPerPage).setDynamicTooltip().onChange(async (value) => { this.plugin.settings.browserNotesPerPage = value; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Сортировка по умолчанию').setDesc('Сортировка по умолчанию для Visual Browser').addDropdown(dropdown => dropdown
            .addOption('path', 'Путь файла').addOption('size', 'Размер').addOption('created', 'Дата создания')
            .addOption('modified', 'Дата изменения').addOption('quality_score', 'Качество')
            .setValue(this.plugin.settings.browserDefaultSortOrder).onChange(async (value: any) => { this.plugin.settings.browserDefaultSortOrder = value; await this.plugin.saveSettings(); }));
        
        containerEl.createEl('h3', { text: 'Отладка' });
        new Setting(containerEl).setName('Режим отладки').setDesc('Логировать все запросы и ответы к AI в файл debug.log.md в папке плагина.')
            .addToggle(toggle => toggle.setValue(this.plugin.settings.debugModeEnabled).onChange(async (value) => { this.plugin.settings.debugModeEnabled = value; await this.plugin.saveSettings(); }));
    }

    private renderPromptsView(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: 'Промпты для AI' });
        this.plugin.settings.prompts.forEach((prompt, index) => {
            new Setting(containerEl).setName(prompt.name).setDesc(`ID: ${prompt.id} (нередактируемый)`)
                .addButton(btn => btn.setButtonText('Редактировать').onClick(() => {
                    new PromptEditModal(this.app, prompt, async (updatedPrompt) => { this.plugin.settings.prompts[index] = updatedPrompt; await this.plugin.saveSettings(); this.display(); }).open();
                }));
        });
        new Setting(containerEl).setName('Сброс промптов').setDesc('Восстановить все промпты к стандартным значениям. Ваши личные изменения будут утеряны.')
            .addButton(btn => btn.setButtonText('Сбросить промпты к стандартным').setWarning()
                .onClick(async () => {
                    if (confirm('Вы уверены, что хотите сбросить все промпты к стандартным?')) { this.plugin.settings.prompts = DEFAULT_PROMPTS; await this.plugin.saveSettings(); new Notice('Промпты сброшены.'); this.display(); }
                }));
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
            .taxonomy-manager-table { width: 100%; border-collapse: collapse; margin-top: 10px; }
            .taxonomy-manager-table th, .taxonomy-manager-table td { padding: 8px 12px; border: 1px solid var(--background-modifier-border); text-align: left; }
            .taxonomy-manager-table th { background-color: var(--background-secondary); }
            .taxonomy-manager-table td div[contenteditable="true"]:hover { background-color: var(--background-modifier-hover); }
            .taxonomy-manager-table td div[contenteditable="true"]:focus { background-color: var(--background-primary); outline: 1px solid var(--interactive-accent); border-radius: 3px; }
            .taxonomy-manager-table .col-id { width: 20%; font-family: var(--font-monospace); color: var(--text-muted); }
            .taxonomy-manager-table .col-name { width: 20%; }
            .taxonomy-manager-table .col-desc { width: 50%; }
            .taxonomy-manager-table .col-actions { width: 10%; text-align: center; }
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
            
            /* --- TREE VIEW STYLES --- */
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
        `; document.head.appendChild(style);
    }
}

class PromptEditModal extends Modal {
    private readonly promptVariables: Record<string, Record<string, string>> = {
        text_analyzer: {
            '{TEXT_CONTENT}': 'JSON-массив с объектами файлов, каждый из которых содержит `filename` и `content`.',
            '{CONTENT_TYPES_DESC}': 'Список всех доступных типов контента с их описаниями.',
            '{STATUSES_DESC}': 'Список всех доступных статусов с их описаниями.',
            '{PROJECTS_DESC}': 'Список всех доступных проектов с их описаниями.',
            '{QUALITY_CRITERIA}': 'YAML-структура с критериями оценки качества текста.'
        },
        categorizer: {
            '{SUMMARY}': 'Резюме анализируемой заметки.',
            '{TAGS}': 'Теги заметки, перечисленные через запятую.',
            '{PROJECT}': 'Проект, к которому относится заметка.',
            '{TEXT_CONTENT}': 'Полный текст заметки (если включена опция "Категоризация по полному тексту").',
            '{REAL_FOLDER_STRUCTURE}': 'YAML-структура папок из Рубрикатора.'
        },
        note_synthesizer: {
            '{count}': 'Количество объединяемых заметок.',
            '{texts}': 'Полные тексты всех заметок, разделенные разделителем.'
        }
    };
    
    private systemPromptComponent: TextAreaComponent;
    private userPromptComponent: TextAreaComponent;

    constructor(app: App, private prompt: PromptItem, private onSave: (prompt: PromptItem) => Promise<void>) { super(app); }
    onOpen() {
        const { contentEl } = this;
        contentEl.addClass('vait-prompt-modal');
        contentEl.createEl('h2', { text: 'Редактировать промпт' });
        new Setting(contentEl).setName('Название').addText(text => text.setValue(this.prompt.name).onChange(v => this.prompt.name = v));
        new Setting(contentEl).setName('ID (нередактируемый)').addText(text => text.setValue(this.prompt.id).setDisabled(true));

        this.createFullWidthTextArea(
            contentEl,
            'Системный промпт',
            'Определяет роль и общую задачу AI. Этот текст передается в API один раз и задает контекст для всех последующих запросов с этим промптом.',
            this.prompt.system_prompt,
            (component) => this.systemPromptComponent = component
        );
        
        this.createFullWidthTextArea(
            contentEl,
            'Шаблон пользовательского промпта',
            'Конкретное задание для AI. Сюда подставляются переменные (например, `{TEXT_CONTENT}`), и этот шаблон используется для каждого запроса к API.',
            this.prompt.user_prompt_template,
            (component) => this.userPromptComponent = component
        );

        this.renderVariableReference(contentEl);

        new Setting(contentEl).addButton(btn => btn.setButtonText('Сохранить').setCta().onClick(async () => {
            this.prompt.system_prompt = this.systemPromptComponent.getValue();
            this.prompt.user_prompt_template = this.userPromptComponent.getValue();
            await this.onSave(this.prompt);
            this.close();
        }));
    }
    
    private createFullWidthTextArea(
        container: HTMLElement,
        name: string,
        tooltip: string,
        initialValue: string,
        componentCallback: (component: TextAreaComponent) => void
    ) {
        const setting = new Setting(container).setClass('vait-textarea-full-width');
        
        setting.setName(name);
        setting.nameEl.createEl('div', { text: '?', cls: 'vait-tooltip-icon' }).setAttribute('aria-label', tooltip);

        setting.addTextArea(text => {
            text.setValue(initialValue);
            text.inputEl.rows = 6;
            componentCallback(text);
        });
    }

    private renderVariableReference(container: HTMLElement) {
        const variables = this.promptVariables[this.prompt.id];
        if (!variables) return;

        const details = container.createDiv('vait-prompt-variables').createEl('details');
        details.createEl('summary', { text: 'Доступные переменные' });
        const list = details.createEl('ul');
        for (const [variable, description] of Object.entries(variables)) {
            const item = list.createEl('li');
            item.createEl('code', { text: variable });
            item.createSpan({ text: ` — ${description}` });
        }
    }
    
    onClose() { this.contentEl.empty(); }
}
