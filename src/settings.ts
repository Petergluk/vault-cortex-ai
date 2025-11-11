// vault-ai-toolkit/src/settings.ts
 // v9.10.0 @ 2025-09-21 15:00:00
 
 /**
  * @file settings.ts
  * @description Управляет UI настроек, определяет все типы данных и предоставляет стандартные значения.
  * @module settings
  * 
  * @changelog
  * - 9.10.0 (2025-09-21): [REFACTOR/CONFIG] Restored full settings file. Re-separated generationConfig and updated maxOutputTokens to 65536.
  * - 9.9.0 (2025-09-20): [UX/REFACTOR] Implemented real-time YAML validation for 'qualityScale'.
  * - 9.8.0 (2025-09-19): [UX/STABILITY] Added a configurable API delay setting.
  * - 9.7.0 (2025-09-18): [FEATURE] Added UI setting for embedding model selection.
  */
 
 import { App, PluginSettingTab, Setting, Modal, Notice, parseYaml, SliderComponent } from 'obsidian';
 import VaultCortex from './main';
 import { DEFAULT_PROMPTS, DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS } from './defaults';
 
 // Interfaces
 /**
  * @interface DictionaryItem
  * @description Represents a single item in a taxonomy dictionary (e.g., a content type or status).
  */
 export interface DictionaryItem { id: string; name: string; description: string; }
 
 /**
  * @interface PromptItem
  * @description Represents a complete AI prompt, including system instructions and a user template.
  */
 export interface PromptItem { id: string; name: string; model: string; system_prompt: string; user_prompt_template: string; }
 
 export type GeminiModel = 'gemini-2.5-pro' | 'gemini-2.5-flash' | 'gemini-2.5-flash-latest' | 'gemini-2.5-flash-preview' | 'gemini-2.5-flash-lite' | 'gemini-2.5-flash-lite-preview';
 export type EmbeddingModel = 'gemini-embedding-001' | 'gemini-embedding-exp-03-07';
 
 export const GEMINI_RATE_LIMITS: Record<GeminiModel, number> = {
     'gemini-2.5-pro': 2,
     'gemini-2.5-flash': 10,
     'gemini-2.5-flash-latest': 10,
     'gemini-2.5-flash-preview': 10,
     'gemini-2.5-flash-lite': 15,
     'gemini-2.5-flash-lite-preview': 15,
 };
 
 /**
  * @interface GenerationConfig
  * @description Configuration options for the Gemini API text generation.
  */
 export interface GenerationConfig {
     temperature: number;
     topP: number;
     maxOutputTokens: number;
 }
 
 /**
  * @interface VaultCortexSettings
  * @description Defines the shape of the entire settings object for the plugin.
  */
 export interface VaultCortexSettings {
     geminiApiKey: string;
     ollamaEnabled: boolean;
     ollamaEndpoint: string;
     excludeFolders: string[];
     contentTypes: DictionaryItem[];
     statuses: DictionaryItem[];
     projects: DictionaryItem[];
     coreTags: string;
     qualityScale: string;
     rubricator: any;
     prompts: PromptItem[];
     maxBatchSizeInChars: number;
     skipProcessedFiles: boolean;
     minFileSize: number;
     categorizeWithFullText: boolean;
     requestsPerMinute: number;
     modelRoles: {
         enrichment: GeminiModel;
         synthesis: GeminiModel;
         local: string;
     };
     embeddingModel: EmbeddingModel;
     enrichmentGenerationConfig: GenerationConfig;
     synthesisGenerationConfig: GenerationConfig;
     browserNotesPerPage: number;
     browserDefaultSortOrder: 'path' | 'size' | 'created' | 'modified' | 'quality_score';
     backupEnabled: boolean;
     backupLocation: string;
     backupKeepDays: number;
     usageStatistics: {
         date: string;
         geminiRequests: number;
         tokensUsed: number;
         filesProcessedLocally: number;
     };
     yamlMigrationCompleted: boolean;
     debugModeEnabled: boolean;
     [key: string]: any;
 }
 
 export const DEFAULT_SETTINGS: VaultCortexSettings = {
     geminiApiKey: '',
     ollamaEnabled: false,
     ollamaEndpoint: 'http://localhost:11434',
     excludeFolders: ['.obsidian', '.trash', '_archive', '_VCAI_Debug_Logs'],
     
     contentTypes: DEFAULT_CONTENT_TYPES,
     statuses: DEFAULT_STATUSES,
     projects: DEFAULT_PROJECTS,
     coreTags: 'осознанность, смысл, поток, состояние, сознание, восприятие, внимание, эго, ценности, потребности, выбор, воля, свобода, любовь, жизнь, смерть, время, реальность, пустота, ответственность, баланс, ритм, энергия, практика, медитация, дыхание, движение, танец, массаж, коучинг, терапия, психология, философия, духовность, дзен, даосизм, буддизм, нно, випассана, нейропоинг, процессуальный_подход, нарративная_практика, сказкотерапия, тело, телесность, соматика, эмбодимент, психосоматика, эмоции, чувства, травма, отношения, семья, дети, сообщество, деньги, творчество, музыка, маркетинг, коммуникация, конфликт, успех, питание, зависимость',
     qualityScale: `
 levels:
   1:
     level_name: "Неактуальное"
     description: "Заметка имевшая смысл когда-то, или утратившая контекст, подпись к видео в фб, поздравление, сообщение о том что я приезжаю в мск, etc."
   2:
     level_name: "Фрагмент"
     description: "Сырая мысль, цитата, техническая заметка. Не несет самостоятельной ценности вне контекста."
   3:
     level_name: "Сиюминутное"
     description: "Личные заметки, бытовые наблюдения, технические списки. Ценность в основном для автора в момент времени (например, список вариантов для нейминга)."
   4:
     level_name: "Набросок"
     description: "Неструктурированная мысль, черновик, личный опыт, дневниковая запись. Полезна для автора, но требует доработки для аудитории."
   5:
     level_name: "Рефлексия"
     description: "Личная рефлексия или история, имеющая эмоциональную или ситуативную ценность. Интересно, но сильно привязано к контексту автора."
   6:
     level_name: "Рабочий материал"
     description: "Структурированный черновик, текст с четкой идеей, но неоконченный, требующий редактуры и стилистической доработки."
   7:
     level_name: "Статья"
     description: "Хорошо написанный, структурированный и ясный текст, который несет ценность для читателя. Готов к использованию."
   8:
     level_name: "Инсайт"
     description: "Текст, содержащий глубокое прозрение, синтез идей, уникальную модель или мощную практику. Обладает высокой ценностью для аудитории."
   9:
     level_name: "Ключевой текст"
     description: "Глубокий и проработанный текст, являющийся ядром проекта или важной самостоятельной работой."
   10:
     level_name: "Нетленное"
     description: "Фундаментальная работа, которая лежит в основе мировоззрения автора. Сохраняет актуальность вне времени и контекста."
 `,
     rubricator: { name: "Не импортирован", structure: [] },
     prompts: DEFAULT_PROMPTS,
     
     maxBatchSizeInChars: 180000,
     skipProcessedFiles: true,
     minFileSize: 50,
     categorizeWithFullText: false,
     requestsPerMinute: GEMINI_RATE_LIMITS['gemini-2.5-flash'],
 
     modelRoles: {
         enrichment: 'gemini-2.5-flash',
         synthesis: 'gemini-2.5-pro',
         local: 'llama3'
     },
     embeddingModel: 'gemini-embedding-001',
 
     enrichmentGenerationConfig: {
         temperature: 0.5,
         topP: 0.95,
         maxOutputTokens: 65536,
     },
     synthesisGenerationConfig: {
         temperature: 0.7,
         topP: 0.9,
         maxOutputTokens: 65536,
     },
 
     browserNotesPerPage: 50,
     browserDefaultSortOrder: 'path',
 
     backupEnabled: true,
     backupLocation: '.backups/vault-ai-toolkit',
     backupKeepDays: 7,
 
     usageStatistics: {
         date: new Date().toISOString().slice(0, 10),
         geminiRequests: 0,
         tokensUsed: 0,
         filesProcessedLocally: 0,
     },
     yamlMigrationCompleted: false,
     debugModeEnabled: false,
 };
 
 /**
  * @class VaultCortexSettingTab
  * @description Renders the plugin's settings page with multiple tabs.
  */
 export class VaultCortexSettingTab extends PluginSettingTab {
 	plugin: VaultCortex;
 
 	constructor(app: App, plugin: VaultCortex) {
 		super(app, plugin);
 		this.plugin = plugin;
 	}
 
 	display(): void {
 		const { containerEl } = this;
 		containerEl.empty();
 		containerEl.createEl('h2', { text: 'Настройки Vault AI Toolkit' });
         
         const tabContainer = containerEl.createDiv('vait-settings-tabs');
         const contentContainer = containerEl.createDiv('vait-settings-content');
 
         const tabs: Record<string, (el: HTMLElement) => void> = {
             'Общие и API': (el) => this.renderGeneralTab(el),
             'Таксономия': (el) => this.renderTaxonomyTab(el),
             'Промпты': (el) => this.renderPromptsTab(el),
         };
         
         let firstTab = true;
         for (const tabName in tabs) {
             const tabButton = tabContainer.createEl('button', { text: tabName, cls: 'vait-tab-button' });
             const tabContent = contentContainer.createDiv({ cls: `vait-tab-content` });
             if (firstTab) {
                 tabButton.addClass('active');
                 tabContent.addClass('active');
                 firstTab = false;
             }
             tabButton.onClickEvent(() => {
                 tabContainer.findAll('.vait-tab-button').forEach(btn => btn.removeClass('active'));
                 contentContainer.findAll('.vait-tab-content').forEach(content => content.removeClass('active'));
                 tabButton.addClass('active');
                 tabContent.addClass('active');
             });
             tabs[tabName](tabContent);
         }
         this.addTabStyles();
 	}
 
     private addTooltip(setting: Setting, text: string) {
         setting.nameEl.createEl('div', { text: '?', cls: 'vait-tooltip-icon' }).setAttribute('aria-label', text);
     }
 
     private renderGeneralTab(containerEl: HTMLElement) {
         containerEl.createEl('h3', { text: 'Cloud AI (Gemini)' });
         new Setting(containerEl).setName('Ключ Gemini API').setDesc('Ваш ключ Google Gemini API').addText(text => text.setPlaceholder('Введите ваш API ключ').setValue(this.plugin.settings.geminiApiKey).onChange(async (value) => { this.plugin.settings.geminiApiKey = value; await this.plugin.saveSettings(); }));
         
         containerEl.createEl('h4', { text: 'Назначение моделей по ролям' });
         let rpmSetting: Setting;
         const enrichmentSetting = new Setting(containerEl).setName('Модель для анализа').setDesc('Быстрая и дешевая модель для массовой обработки.').addDropdown(dd => dd
             .addOption('gemini-2.5-flash', 'Gemini 2.5 Flash')
             .addOption('gemini-2.5-pro', 'Gemini 2.5 Pro')
             .setValue(this.plugin.settings.modelRoles.enrichment)
             .onChange(async (value: GeminiModel) => { 
                 this.plugin.settings.modelRoles.enrichment = value; 
                 const newRpm = GEMINI_RATE_LIMITS[value] || 10;
                 this.plugin.settings.requestsPerMinute = newRpm;
                 await this.plugin.saveSettings();
                 if (rpmSetting && rpmSetting.components[0]) {
                     (rpmSetting.components[0] as SliderComponent).setValue(newRpm);
                 }
             }));
         this.addTooltip(enrichmentSetting, 'Эта модель будет использоваться по умолчанию для анализа и добавления метаданных в ваши заметки.');
 
         const synthesisSetting = new Setting(containerEl).setName('Модель для синтеза').setDesc('Мощная модель для качественного объединения текстов.').addDropdown(dd => dd
             .addOption('gemini-2.5-pro', 'Gemini 2.5 Pro')
             .addOption('gemini-2.5-flash', 'Gemini 2.5 Flash')
             .setValue(this.plugin.settings.modelRoles.synthesis)
             .onChange(async (value: GeminiModel) => { this.plugin.settings.modelRoles.synthesis = value; await this.plugin.saveSettings(); }));
         this.addTooltip(synthesisSetting, 'Эта модель будет использоваться для сложных задач, таких как слияние нескольких похожих заметок в одну.');
 
         const embeddingSetting = new Setting(containerEl)
             .setName('Модель для эмбеддингов (Sense_ID)')
             .setDesc('Модель для создания "смыслового отпечатка" файла.')
             .addDropdown(dd => dd
                 .addOption('gemini-embedding-001', 'gemini-embedding-001 (Stable)')
                 .setValue(this.plugin.settings.embeddingModel)
                 .onChange(async (value: EmbeddingModel) => {
                     this.plugin.settings.embeddingModel = value;
                     await this.plugin.saveSettings();
                 }));
         this.addTooltip(embeddingSetting, 'Stable - надежная и проверенная модель.');
  
         containerEl.createEl('h3', { text: 'Обработка и API' });
         
         rpmSetting = new Setting(containerEl)
             .setName('Запросов в минуту (RPM)')
             .setDesc('Автоматически подстраивается под выбранную "Модель для анализа". Задержка = 60 / RPM секунд.')
             .addSlider(slider => slider
                 .setLimits(1, 60, 1)
                 .setValue(this.plugin.settings.requestsPerMinute)
                 .setDynamicTooltip()
                 .onChange(async (value) => {
                     this.plugin.settings.requestsPerMinute = value;
                     await this.plugin.saveSettings();
                 }));
 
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
             .addOption('path', 'Путь файла')
             .addOption('size', 'Размер')
             .addOption('created', 'Дата создания')
             .addOption('modified', 'Дата изменения')
             .addOption('quality_score', 'Качество')
             .setValue(this.plugin.settings.browserDefaultSortOrder)
             .onChange(async (value: any) => { this.plugin.settings.browserDefaultSortOrder = value; await this.plugin.saveSettings(); }));
 
         containerEl.createEl('h3', { text: 'Отладка' });
         new Setting(containerEl)
             .setName('Режим отладки')
             .setDesc('Логировать все запросы и ответы к AI в файл debug.log.md в папке плагина.')
             .addToggle(toggle => toggle
                 .setValue(this.plugin.settings.debugModeEnabled)
                 .onChange(async (value) => {
                     this.plugin.settings.debugModeEnabled = value;
                     await this.plugin.saveSettings();
                 }));
     }
 
     private renderTaxonomyTab(containerEl: HTMLElement) {
         this.renderDictionarySection(containerEl, 'Типы контента', 'contentTypes');
         this.renderDictionarySection(containerEl, 'Статусы', 'statuses');
         this.renderDictionarySection(containerEl, 'Проекты', 'projects');
         
         containerEl.createEl('h3', { text: 'Ядро Тегов' });
         new Setting(containerEl).setDesc('Введите основные теги через запятую.').addTextArea(text => text.setValue(this.plugin.settings.coreTags).onChange(async (value) => { this.plugin.settings.coreTags = value; await this.plugin.saveSettings(); }));
 
         containerEl.createEl('h3', { text: 'Шкала Качества' });
         const qualitySetting = new Setting(containerEl).setDesc('Опишите критерии оценки в формате YAML.').addTextArea(text => {
             text.setValue(this.plugin.settings.qualityScale).onChange(async (value) => {
                 this.plugin.settings.qualityScale = value;
                 try {
                     parseYaml(value);
                     text.inputEl.removeClass('vait-yaml-error');
                     qualitySetting.descEl.setText('Опишите критерии оценки в формате YAML.');
                 } catch (e) {
                     text.inputEl.addClass('vait-yaml-error');
                     qualitySetting.descEl.setText(`Ошибка синтаксиса YAML: ${e.message}`);
                 }
                 await this.plugin.saveSettings();
             });
             text.inputEl.style.height = '150px';
             text.inputEl.style.fontFamily = 'monospace';
         });
 
         containerEl.createEl('h3', { text: 'Рубрикатор' });
         const rubricatorName = this.plugin.settings.rubricator?.name || 'Не импортирован';
         new Setting(containerEl)
             .setName('Структура папок для AI')
             .setDesc(`Текущая активная структура: ${rubricatorName}`)
             .addButton(btn => btn.setButtonText('Импортировать из data/rubricator.yaml').onClick(async () => {
                 const path = `${this.plugin.manifest.dir}/data/rubricator.yaml`;
                 if (!await this.app.vault.adapter.exists(path)) {
                     new Notice(`Файл не найден: ${path}. Убедитесь, что он существует.`);
                     return;
                 }
                 try {
                     const content = await this.app.vault.adapter.read(path);
                     this.plugin.settings.rubricator = parseYaml(content);
                     await this.plugin.saveSettings();
                     new Notice(`Структура "${this.plugin.settings.rubricator.name}" импортирована!`);
                     this.display();
                 } catch (e) {
                     new Notice('Ошибка парсинга rubricator.yaml. Проверьте консоль.');
                     console.error('Ошибка парсинга rubricator.yaml:', e);
                 }
             }));
 
         new Setting(containerEl)
             .setName('Сброс таксономии')
             .setDesc('Восстановить все словари (типы, статусы, проекты), теги и шкалу качества к стандартным значениям. Ваши личные изменения будут утеряны.')
             .addButton(btn => btn
                 .setButtonText('Сбросить таксономию к стандартной')
                 .setWarning()
                 .onClick(async () => {
                     if (confirm('Вы уверены, что хотите сбросить всю таксономию к стандартной? Ваши изменения будут утеряны.')) {
                         this.plugin.settings.contentTypes = DEFAULT_CONTENT_TYPES;
                         this.plugin.settings.statuses = DEFAULT_STATUSES;
                         this.plugin.settings.projects = DEFAULT_PROJECTS;
                         this.plugin.settings.coreTags = DEFAULT_SETTINGS.coreTags;
                         this.plugin.settings.qualityScale = DEFAULT_SETTINGS.qualityScale;
                         await this.plugin.saveSettings();
                         new Notice('Таксономия сброшена к стандартной.');
                         this.display();
                     }
                 }));
     }
     
     private renderDictionarySection(containerEl: HTMLElement, title: string, settingKey: 'contentTypes' | 'statuses' | 'projects') {
         containerEl.createEl('h3', { text: title });
         
         this.plugin.settings[settingKey].forEach((item, index) => {
             new Setting(containerEl)
                 .addText(text => {
                     text.setPlaceholder('ID (нередактируемый)')
                         .setValue(item.id)
                         .setDisabled(true);
                 })
                 .addText(text => text.setPlaceholder('Название').setValue(item.name).onChange(async (value) => { this.plugin.settings[settingKey][index].name = value; await this.plugin.saveSettings(); }))
                 .addText(text => text.setPlaceholder('Описание').setValue(item.description).onChange(async (value) => { this.plugin.settings[settingKey][index].description = value; await this.plugin.saveSettings(); }))
                 .addButton(btn => btn.setIcon('trash').setTooltip('Удалить').setWarning().onClick(async () => { this.plugin.settings[settingKey].splice(index, 1); await this.plugin.saveSettings(); this.display(); }));
         });
 
         new Setting(containerEl).addButton(btn => btn.setButtonText(`Добавить ${title.toLowerCase()}`).onClick(async () => { 
             const newId = `new_${settingKey.slice(0, -1)}_${Date.now()}`;
             this.plugin.settings[settingKey].push({ id: newId, name: 'Новый элемент', description: '' }); 
             await this.plugin.saveSettings(); 
             this.display(); 
         }));
     }
 
     private renderPromptsTab(containerEl: HTMLElement) {
         containerEl.createEl('h3', { text: 'Промпты для AI' });
         
         this.plugin.settings.prompts.forEach((prompt, index) => {
             new Setting(containerEl)
                 .setName(prompt.name)
                 .setDesc(`ID: ${prompt.id} (нередактируемый)`)
                 .addButton(btn => btn.setButtonText('Редактировать').onClick(() => {
                         new PromptEditModal(this.app, prompt, async (updatedPrompt) => {
                             this.plugin.settings.prompts[index] = updatedPrompt;
                             await this.plugin.saveSettings();
                             this.display();
                         }).open();
                     }));
         });
 
         new Setting(containerEl)
             .setName('Сброс промптов')
             .setDesc('Восстановить все промпты к стандартным значениям, поставляемым с плагином. Ваши личные изменения будут утеряны.')
             .addButton(btn => btn
                 .setButtonText('Сбросить промпты к стандартным')
                 .setWarning()
                 .onClick(async () => {
                     if (confirm('Вы уверены, что хотите сбросить все промпты к стандартным? Ваши изменения будут утеряны.')) {
                         this.plugin.settings.prompts = DEFAULT_PROMPTS;
                         await this.plugin.saveSettings();
                         new Notice('Промпты сброшены к стандартным.');
                         this.display();
                     }
                 }));
     }
 
     private addTabStyles() {
         const styleId = 'vait-settings-styles'; if (document.getElementById(styleId)) return;
         const style = document.createElement('style'); style.id = styleId;
         style.textContent = `
             .vait-settings-tabs { display: flex; border-bottom: 1px solid var(--background-modifier-border); margin-bottom: 20px; }
             .vait-tab-button { background: none; border: none; padding: 10px 15px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; }
             .vait-tab-button:hover { color: var(--text-normal); }
             .vait-tab-button.active { color: var(--text-accent); border-bottom-color: var(--text-accent); }
             .vait-tab-content { display: none; }
             .vait-tab-content.active { display: block; }
             .vait-prompt-modal .setting-item { flex-direction: column; align-items: flex-start; }
             .vait-prompt-modal textarea { width: 100%; min-height: 150px; }
             .setting-item-description { width: 100%; }
             .vait-tooltip-icon {
                 position: relative;
                 display: inline-block;
                 width: 16px;
                 height: 16px;
                 border-radius: 50%;
                 background-color: var(--text-muted);
                 color: var(--background-primary);
                 text-align: center;
                 font-size: 12px;
                 line-height: 16px;
                 cursor: help;
                 margin-left: 8px;
                 font-weight: bold;
             }
             .vait-tooltip-icon:hover::after {
                 content: attr(aria-label);
                 position: absolute;
                 bottom: 125%;
                 left: 50%;
                 transform: translateX(-50%);
                 background-color: var(--background-secondary);
                 color: var(--text-normal);
                 border: 1px solid var(--background-modifier-border);
                 border-radius: 4px;
                 padding: 8px;
                 font-size: 12px;
                 white-space: pre-wrap;
                 z-index: 10;
                 width: 250px;
                 text-align: left;
                 pointer-events: none;
             }
             .vait-yaml-error {
                 border-color: var(--text-error) !important;
             }
             .setting-item-description { color: var(--text-muted); }
             .vait-yaml-error + .setting-item-description { color: var(--text-error); }
         `; document.head.appendChild(style);
     }
 }
 
 class PromptEditModal extends Modal {
     constructor(app: App, private prompt: PromptItem, private onSave: (prompt: PromptItem) => Promise<void>) { super(app); }
     onOpen() {
         const { contentEl } = this;
         contentEl.addClass('vait-prompt-modal');
         contentEl.createEl('h2', { text: 'Редактировать промпт' });
         new Setting(contentEl).setName('Название').addText(text => text.setValue(this.prompt.name).onChange(v => this.prompt.name = v));
         new Setting(contentEl).setName('ID (нередактируемый)').addText(text => text.setValue(this.prompt.id).setDisabled(true));
         contentEl.createEl('h4', { text: 'Системный промпт' });
         const systemPromptEl = contentEl.createEl('textarea', { text: this.prompt.system_prompt });
         contentEl.createEl('h4', { text: 'Шаблон пользовательского промпта' });
         const userPromptEl = contentEl.createEl('textarea', { text: this.prompt.user_prompt_template });
         new Setting(contentEl).addButton(btn => btn.setButtonText('Сохранить').setCta().onClick(async () => {
             this.prompt.system_prompt = systemPromptEl.value;
             this.prompt.user_prompt_template = userPromptEl.value;
             await this.onSave(this.prompt);
             this.close();
         }));
     }
     onClose() { this.contentEl.empty(); }
 }