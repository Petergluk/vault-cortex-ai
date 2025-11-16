// vault-cortex-ai/src/settings-ui.ts
// v1.12.2 @ 2025-11-16 06:40:00

/**
 * @file settings-ui.ts
 * @description Renders the main settings UI, including the tab structure and simple settings panes. It acts as the primary controller for the settings interface.
 * @module settings-ui
 * 
 * @changelog
 * - 1.12.2 (2025-11-16): [FIX] Восстановлен полный код файла, включая класс PromptEditModal.
 * - 1.12.1 (2025-11-16): [FEATURE] Added slider control for `numberOfClusters` setting.
 * - 1.12.0 (2025-11-16): [UX] Улучшен UX Genesis Workbench: добавлена явная кнопка-ссылка на вкладку "Таксономия" для Шага 2 (Unified) и улучшена логика запуска Шага 3.
 */

import { App, PluginSettingTab, Setting, Modal, Notice, SliderComponent, TextAreaComponent } from 'obsidian';
import VaultCortex from './main';
import { GeminiModel, GEMINI_RATE_LIMITS, EmbeddingModel, PromptItem, GenesisStage } from './settings';
import { DEFAULT_PROMPTS } from './defaults';
import { renderTaxonomyView, renderRubricatorView, discoverTerms } from './settings-editors';

export type TaxonomyView = 'contentTypes' | 'statuses' | 'projects' | 'qualityScale' | 'tags'; // Added 'tags'

export class VaultCortexSettingTab extends PluginSettingTab {
	plugin: VaultCortex;
    activeTab: string = 'Genesis Workbench'; // Set as default starting tab
    
    public activeTaxonomyTab: TaxonomyView = 'contentTypes';
    // Now stores the file count for each term: Map<'contentTypes', Map<termName, fileCount>>
    public discoveredTerms: Map<TaxonomyView, Map<string, number>> = new Map([
        ['contentTypes', new Map()],
        ['statuses', new Map()],
        ['projects', new Map()],
        ['tags', new Map()], // Initialize tags map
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
            'Genesis Workbench': (el) => this.renderGenesisWorkbenchView(el),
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
                this.display();
            });
        });

        const activeContent = contentContainer.createDiv('vait-tab-content active');
        mainTabs[this.activeTab](activeContent);
	}
    
    // --- NEW GENESIS WORKBENCH VIEW ---
    private renderGenesisWorkbenchView(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: 'Рабочий Стол Genesis (The Genesis Workbench)' });
        containerEl.createEl('p', { text: 'Это пошаговый мастер для создания идеальной, унифицированной системы метаданных. От Хаоса (непроанализированного хранилища) к Космосу (полностью структурированной базе знаний).' });
        
        const currentStage = this.plugin.settings.genesisStage;
        
        // --- Status Block ---
        const statusEl = containerEl.createDiv('vait-genesis-status');
        let statusText = '';
        let statusClass = 'mod-error';
        let statusDescription = '';

        switch (currentStage) {
            case 'initial':
                statusText = '🔴 Этап 0: Хаос (Хранилище не проанализировано)';
                statusClass = 'mod-error';
                statusDescription = 'Начните с AI-Разведки. Этап I временно отключит использование словарей, чтобы AI мог свободно генерировать термины, отражающие содержание ваших заметок.';
                break;
            case 'scouted':
                statusText = '🟡 Этап I: AI-Разведка завершена. Сырые данные собраны.';
                statusClass = 'mod-warning';
                statusDescription = 'Переходите к AI-Унификации. AI проанализирует все сгенерированные термины, сгруппирует похожие, отфильтрует мусор и создаст чистые словари с описаниями.';
                break;
            case 'unified':
                statusText = '🟠 Этап II: Унификация завершена. Готова новая Таксономия.';
                statusClass = 'mod-cta';
                statusDescription = 'Критично: Перейдите во вкладку "Таксономия", чтобы вручную проверить и при необходимости отредактировать предложенные AI словари.';
                break;
            case 'classified':
                statusText = '🟢 Этап III: Финальная Классификация завершена. Космос наведен!';
                statusClass = 'mod-success';
                statusDescription = 'Ваше хранилище полностью структурировано. Вы можете запустить процесс сначала для нового сбора данных.';
                break;
        }
        statusEl.createEl('p', { text: statusText, cls: `vait-status-message ${statusClass}` });
        statusEl.createEl('p', { text: statusDescription, cls: 'vait-status-description' });
        
        // --- Action Buttons (Macro Steps) ---
        containerEl.createEl('h4', { text: 'Пошаговый Процесс' });

        // Phase I: AI Scouting (Analysis without dictionaries)
        new Setting(containerEl)
            .setName('ШАГ 1: AI-Разведка (Создание Сырых Метаданных)')
            .setDesc('Запускает анализ хранилища. AI генерирует термины в свободном режиме.')
            .addButton(btn => btn
                .setButtonText('Запустить Разведку')
                .setDisabled(currentStage !== 'initial' && currentStage !== 'classified')
                .setCta(currentStage === 'initial' || currentStage === 'classified')
                .onClick(async () => {
                    const originalSetting = this.plugin.settings.useTaxonomyInAnalysis;
                    this.plugin.settings.useTaxonomyInAnalysis = false;
                    await this.plugin.saveSettings();
                    await this.plugin.runFileAnalysisInVault();
                    
                    this.plugin.settings.useTaxonomyInAnalysis = originalSetting; // Restore original setting
                    this.plugin.settings.genesisStage = 'scouted';
                    await this.plugin.saveSettings();
                    this.display();
                })
            );

        // Phase II: AI Unification and Description
        new Setting(containerEl)
            .setName('ШАГ 2: AI-Унификация (Meta-Analysis)')
            .setDesc('AI автоматически сгруппирует сырые термины, отфильтрует мусор и создаст унифицированные словари с качественными описаниями.')
            .addButton(btn => btn
                .setButtonText('Оптимизировать Таксономию')
                .setDisabled(currentStage !== 'scouted')
                .setCta(currentStage === 'scouted')
                .onClick(async () => {
                    // This launches the MetaAnalysisService for ALL three fields
                    await this.plugin.metaAnalysisService.unifyAndDescribeTaxonomy('contentTypes');
                    await this.plugin.metaAnalysisService.unifyAndDescribeTaxonomy('statuses');
                    await this.plugin.metaAnalysisService.unifyAndDescribeTaxonomy('projects');
                    
                    // Stage update is handled inside MetaAnalysisService on success
                    this.display();
                })
            );
            
        // CRITICAL UX: Link to Taxonomic Workbench
        if (currentStage === 'unified') {
            new Setting(containerEl)
                .setName('Шаг 2.5: Ручная Проверка Таксономии')
                .setDesc('Нажмите, чтобы перейти на вкладку "Таксономия" и проверить/отредактировать предложенные AI словари перед запуском финальной классификации.')
                .addButton(btn => btn
                    .setButtonText('Перейти к проверке')
                    .setCta()
                    .onClick(() => {
                        this.activeTab = 'Таксономия';
                        this.display();
                    })
                )
        }


        // Phase III: Final Classification (Analysis WITH unified dictionaries)
        new Setting(containerEl)
            .setName('ШАГ 3: Финальная Классификация (Закрепление Порядка)')
            .setDesc('Запускает финальный анализ, используя унифицированные словари. Все метаданные будут приведены к единому стандарту.')
            .addButton(btn => btn
                .setButtonText('Закрепить Порядок')
                .setDisabled(currentStage !== 'unified')
                .setWarning()
                .onClick(async () => {
                    this.plugin.settings.useTaxonomyInAnalysis = true;
                    await this.plugin.saveSettings();
                    await this.plugin.runFileAnalysisInVault();
                    
                    this.plugin.settings.genesisStage = 'classified';
                    await this.plugin.saveSettings();
                    this.display();
                })
            );
            
        // Reset Button
        new Setting(containerEl)
            .setName('Сброс Рабочего Стола Genesis')
            .setDesc('Сбросить процесс на Этап 0 (Хаос). Это не удалит метаданные из файлов.')
            .addButton(btn => btn
                .setButtonText('Сбросить Этап')
                .setWarning()
                .onClick(async () => {
                    if(confirm('Вы уверены, что хотите сбросить Рабочий Стол Genesis на Начальный Этап? Это не удалит метаданные из файлов.')) {
                        this.plugin.settings.genesisStage = 'initial';
                        this.plugin.settings.useTaxonomyInAnalysis = true; // Revert to safe default
                        await this.plugin.saveSettings();
                        this.display();
                    }
                })
            );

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
        
        new Setting(containerEl).setName('Модель для анализа').setDesc('Быстрая и дешевая модель для массовой обработки.').addDropdown(dd => dd
            .addOption('gemini-2.5-flash', 'Gemini 2.5 Flash').addOption('gemini-2.5-pro', 'Gemini 2.5 Pro').setValue(this.plugin.settings.modelRoles.enrichment)
            .onChange(async (value: GeminiModel) => { 
                this.plugin.settings.modelRoles.enrichment = value; 
                const newRpm = GEMINI_RATE_LIMITS[value] || 10;
                this.plugin.settings.requestsPerMinute = newRpm;
                await this.plugin.saveSettings();
                if (rpmSetting && rpmSetting.components[0]) { (rpmSetting.components[0] as SliderComponent).setValue(newRpm); }
            }));

        new Setting(containerEl).setName('Макс. токенов ответа (анализ)').addText(text => text.setValue(String(this.plugin.settings.enrichmentGenerationConfig.maxOutputTokens))
            .onChange(async (value) => { this.plugin.settings.enrichmentGenerationConfig.maxOutputTokens = Number(value) || 8192; await this.plugin.saveSettings(); }));
        
        new Setting(containerEl).setName('Модель для синтеза').setDesc('Мощная модель для качественного объединения текстов.').addDropdown(dd => dd
            .addOption('gemini-2.5-pro', 'Gemini 2.5 Pro').addOption('gemini-2.5-flash', 'Gemini 2.5 Flash').setValue(this.plugin.settings.modelRoles.synthesis)
            .onChange(async (value: GeminiModel) => { this.plugin.settings.modelRoles.synthesis = value; await this.plugin.saveSettings(); }));
            
        new Setting(containerEl).setName('Макс. токенов ответа (синтез)').addText(text => text.setValue(String(this.plugin.settings.synthesisGenerationConfig.maxOutputTokens))
            .onChange(async (value) => { this.plugin.settings.synthesisGenerationConfig.maxOutputTokens = Number(value) || 8192; await this.plugin.saveSettings(); }));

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
        
        const useTaxonomySetting = new Setting(containerEl).setName('Использовать словари при анализе').addToggle(toggle => toggle.setValue(this.plugin.settings.useTaxonomyInAnalysis).onChange(async (value) => { this.plugin.settings.useTaxonomyInAnalysis = value; await this.plugin.saveSettings(); }));
        this.addTooltip(useTaxonomySetting, 'Включено: AI будет использовать ваши словари (Типы, Статусы, Проекты) для классификации. Отключено ("Режим Разведки"): AI будет генерировать термины свободно, основываясь только на тексте. Полезно для первичного анализа и создания таксономии.');

        const analyzeSubfoldersSetting = new Setting(containerEl).setName('Включать подпапки при анализе').addToggle(toggle => toggle.setValue(this.plugin.settings.analyzeSubfolders).onChange(async (value) => { this.plugin.settings.analyzeSubfolders = value; await this.plugin.saveSettings(); }));
        this.addTooltip(analyzeSubfoldersSetting, 'Если включено, команда "Таксономический анализ папки" будет обрабатывать файлы во всех вложенных подпапках.');

        new Setting(containerEl).setName('Пропускать обработанные файлы').setDesc('Пропускать файлы, у которых уже есть метаданные.').addToggle(toggle => toggle.setValue(this.plugin.settings.skipProcessedFiles).onChange(async (value) => { this.plugin.settings.skipProcessedFiles = value; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Минимальный размер файла').setDesc('Пропускать файлы меньше указанного размера (в символах).').addText(text => text.setValue(String(this.plugin.settings.minFileSize)).onChange(async (value) => { this.plugin.settings.minFileSize = Number(value) || 0; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Исключенные папки').setDesc('Папки, которые следует игнорировать (через запятую).').addTextArea(text => text.setValue(this.plugin.settings.excludeFolders.join(', ')).onChange(async (value) => { this.plugin.settings.excludeFolders = value.split(',').map(f => f.trim()).filter(Boolean); await this.plugin.saveSettings(); }));
        
        containerEl.createEl('h3', { text: 'Visual Browser' });
        new Setting(containerEl).setName('Заметок на странице').setDesc('Количество заметок для отображения на одной странице').addSlider(slider => slider.setLimits(10, 200, 10).setValue(this.plugin.settings.browserNotesPerPage).setDynamicTooltip().onChange(async (value) => { this.plugin.settings.browserNotesPerPage = value; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Сортировка по умолчанию').setDesc('Сортировка по умолчанию для Visual Browser').addDropdown(dropdown => dropdown
            .addOption('path', 'Путь файла').addOption('size', 'Размер').addOption('created', 'Дата создания')
            .addOption('modified', 'Дата изменения').addOption('quality_score', 'Качество')
            .setValue(this.plugin.settings.browserDefaultSortOrder).onChange(async (value: any) => { this.plugin.settings.browserDefaultSortOrder = value; await this.plugin.saveSettings(); }));
            
        containerEl.createEl('h4', { text: 'Кластеризация' });
        new Setting(containerEl).setName('Количество тематических столов (Кластеров)').setDesc('Определяет, на сколько тем будет разбито ваше хранилище (K-Means).')
            .addSlider(slider => slider.setLimits(5, 50, 1).setValue(this.plugin.settings.numberOfClusters).setDynamicTooltip().onChange(async (value) => { this.plugin.settings.numberOfClusters = value; await this.plugin.saveSettings(); }));

        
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
                    if (confirm('Выверены, что хотите сбросить все промпты к стандартным?')) { this.plugin.settings.prompts = DEFAULT_PROMPTS; await this.plugin.saveSettings(); new Notice('Промпты сброшены.'); this.display(); }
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
            
            .vait-genesis-status { margin-bottom: 20px; border: 1px solid var(--background-modifier-border); padding: 15px; border-radius: 8px; }
            .vait-status-message { font-size: 1.2em; margin: 0; }
            .vait-status-description { color: var(--text-muted); margin-top: 5px; }
            .vait-status-message.mod-error { color: var(--text-error); font-weight: bold; }
            .vait-status-message.mod-warning { color: var(--text-warning); font-weight: bold; }
            .vait-status-message.mod-cta { color: var(--interactive-accent); font-weight: bold; }
            .vait-alert-text.mod-warning { color: var(--text-warning); border: 1px solid var(--color-orange); padding: 5px; border-radius: 5px; }
        `; document.head.appendChild(style);
    }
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
                ul.createEl('li', { text: '`{TEXT_CONTENT}`: Массив JSON с содержимым файлов (для text_analyzer).' });
                ul.createEl('li', { text: '`{CONTENT_TYPES_DESC}`: Словарь типов контента.' });
                ul.createEl('li', { text: '`{QUALITY_CRITERIA}`: Критерии шкалы качества.' });
                ul.createEl('li', { text: '`{REAL_FOLDER_STRUCTURE}`: Структура рубрикатора.' });
                ul.createEl('li', { text: 'И другие переменные, специфичные для промпта (см. defaults.ts).' });
            });
        });

        new Setting(contentEl).addButton(btn => btn.setButtonText('Сохранить').setCta().onClick(async () => {
            await this.onSave(this.prompt);
            this.close();
        }));
    }
    onClose() { this.contentEl.empty(); }
}
