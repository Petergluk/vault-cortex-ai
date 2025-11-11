// vault-ai-toolkit/src/settings.ts
// v3.5.0 @ 2025-09-20 12:00:00

/**
 * @file settings.ts
 * @description Defines the settings structure, default values, and the settings tab UI for the plugin.
 * @module settings
 * 
 * @changelog
 * - 3.5.0 (2025-09-20): [REFACTOR] Added standard file header and JSDoc comments.
 * - 3.4.0 (2025-09-19): [UX] Added a setting to toggle debug mode logging.
 * - 3.3.0 (2025-09-17): [FEATURE] Added RPM (requests per minute) setting.
 */

import { App, PluginSettingTab, Setting, TextAreaComponent } from 'obsidian';
import VaultCortex from './main';
import { DEFAULT_PROMPTS, DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS } from './defaults';

export type GeminiModel = 
    | 'gemini-1.5-pro-latest' 
    | 'gemini-1.5-flash-latest' 
    | 'gemini-pro';

export type EmbeddingModel = 
    | 'text-embedding-004'
    | 'text-embedding-preview-0409';

export interface PromptItem {
    id: string;
    name: string;
    model: string;
    system_prompt: string;
    user_prompt_template: string;
}

export interface DictionaryItem {
    id: string;
    name: string;
    description: string;
}

export interface GenerationConfig {
    temperature: number;
    topP: number;
    topK: number;
    maxOutputTokens: number;
}

export interface VaultCortexSettings {
    geminiApiKey: string;
    
    modelRoles: {
        enrichment: GeminiModel | string;
        synthesis: GeminiModel | string;
    };
    
    embeddingModel: EmbeddingModel;
    generationConfig: GenerationConfig;

    prompts: PromptItem[];
    contentTypes: DictionaryItem[];
    statuses: DictionaryItem[];
    projects: DictionaryItem[];
    coreTags: string;
    qualityScale: string;
    rubricator: any;

    excludeFolders: string[];
    minFileSize: number;
    maxBatchSizeInChars: number;
    requestsPerMinute: number;
    apiDelayMs: number;
    skipProcessedFiles: boolean;
    categorizeWithFullText: boolean;

    debugModeEnabled: boolean;
    browserNotesPerPage: number;
    browserDefaultSortOrder: 'path' | 'created' | 'modified' | 'size' | 'quality_score';

    yamlMigrationCompleted: boolean;
}

export const DEFAULT_SETTINGS: VaultCortexSettings = {
    geminiApiKey: '',
    
    modelRoles: {
        enrichment: 'gemini-1.5-flash-latest',
        synthesis: 'gemini-1.5-pro-latest'
    },
    
    embeddingModel: 'text-embedding-004',
    generationConfig: {
        temperature: 0.7,
        topP: 1,
        topK: 32,
        maxOutputTokens: 8192,
    },

    prompts: DEFAULT_PROMPTS,
    contentTypes: DEFAULT_CONTENT_TYPES,
    statuses: DEFAULT_STATUSES,
    projects: DEFAULT_PROJECTS,
    coreTags: 'осознанность, тело, дыхание, внимание, практика, смысл, психосоматика, терапия, коучинг, философия',
    qualityScale: `1 - Заметка имевшая смысл когда-то, или утратившая контекст.
10 - Глубокий и проработанный текст.`,
    rubricator: {
        "01_INBOX": {},
        "02_PROJECTS": {},
        "03_AREAS": {},
        "04_RESOURCES": {},
        "05_ARCHIVE": {}
    },

    excludeFolders: ['_VCAI_Debug_Logs', '_Templates'],
    minFileSize: 25,
    maxBatchSizeInChars: 30000,
    requestsPerMinute: 20,
    apiDelayMs: 3000,
    skipProcessedFiles: true,
    categorizeWithFullText: false,

    debugModeEnabled: false,
    browserNotesPerPage: 50,
    browserDefaultSortOrder: 'modified',

    yamlMigrationCompleted: false,
};

export class VaultCortexSettingTab extends PluginSettingTab {
	plugin: VaultCortex;

	constructor(app: App, plugin: VaultCortex) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl('h2', { text: 'Vault Cortex AI Settings' });

        new Setting(containerEl)
            .setName('Gemini API Key')
            .setDesc('Your API key for Google Gemini.')
            .addText(text => text
                .setPlaceholder('Enter your API key')
                .setValue(this.plugin.settings.geminiApiKey)
                .onChange(async (value) => {
                    this.plugin.settings.geminiApiKey = value;
                    await this.plugin.saveSettings();
                }));

        containerEl.createEl('h3', { text: 'Model Configuration' });
        new Setting(containerEl)
            .setName('Enrichment Model')
            .setDesc('Model for metadata analysis and categorization.')
            .addDropdown(dropdown => dropdown
                .addOption('gemini-1.5-flash-latest', 'Gemini 1.5 Flash (Latest)')
                .addOption('gemini-1.5-pro-latest', 'Gemini 1.5 Pro (Latest)')
                .addOption('gemini-pro', 'Gemini Pro')
                .setValue(this.plugin.settings.modelRoles.enrichment)
                .onChange(async (value) => {
                    this.plugin.settings.modelRoles.enrichment = value as GeminiModel;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Synthesis Model')
            .setDesc('Model for combining and synthesizing notes.')
            .addDropdown(dropdown => dropdown
                .addOption('gemini-1.5-pro-latest', 'Gemini 1.5 Pro (Latest)')
                .addOption('gemini-1.5-flash-latest', 'Gemini 1.5 Flash (Latest)')
                .addOption('gemini-pro', 'Gemini Pro')
                .setValue(this.plugin.settings.modelRoles.synthesis)
                .onChange(async (value) => {
                    this.plugin.settings.modelRoles.synthesis = value as GeminiModel;
                    await this.plugin.saveSettings();
                }));
        
        new Setting(containerEl)
            .setName('Embedding Model')
            .setDesc('Model for generating semantic embeddings.')
            .addDropdown(dropdown => dropdown
                .addOption('text-embedding-004', 'text-embedding-004 (Recommended)')
                .addOption('text-embedding-preview-0409', 'text-embedding-preview-0409')
                .setValue(this.plugin.settings.embeddingModel)
                .onChange(async (value) => {
                    this.plugin.settings.embeddingModel = value as EmbeddingModel;
                    await this.plugin.saveSettings();
                }));

        containerEl.createEl('h3', { text: 'Processing Settings' });
        new Setting(containerEl)
            .setName('Exclude Folders')
            .setDesc('Folders to exclude from AI processing, one per line.')
            .addTextArea(text => {
                text.setValue(this.plugin.settings.excludeFolders.join('\n'))
                    .onChange(async (value) => {
                        this.plugin.settings.excludeFolders = value.split('\n').map(x => x.trim()).filter(x => x);
                        await this.plugin.saveSettings();
                    });
                text.inputEl.setAttr('rows', 5);
            });

        new Setting(containerEl)
            .setName('Requests Per Minute (RPM)')
            .setDesc('Rate limit for API calls to avoid 429 errors. Default is 20.')
            .addText(text => text
                .setValue(String(this.plugin.settings.requestsPerMinute))
                .onChange(async (value) => {
                    this.plugin.settings.requestsPerMinute = parseInt(value, 10) || 20;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Max Batch Size (Characters)')
            .setDesc('Maximum total characters of files to send in a single API call.')
            .addText(text => text
                .setValue(String(this.plugin.settings.maxBatchSizeInChars))
                .onChange(async (value) => {
                    this.plugin.settings.maxBatchSizeInChars = parseInt(value, 10) || 30000;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Skip already processed files')
            .setDesc('If enabled, AI operations will skip files that already have `processed_date` or `sense_id` metadata.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.skipProcessedFiles)
                .onChange(async (value) => {
                    this.plugin.settings.skipProcessedFiles = value;
                    await this.plugin.saveSettings();
                }));
                
        containerEl.createEl('h3', { text: 'Browser Settings' });

        new Setting(containerEl)
            .setName('Notes Per Page')
            .setDesc('Number of notes to display per page in the Visual Note Browser.')
            .addText(text => text
                .setValue(String(this.plugin.settings.browserNotesPerPage))
                .onChange(async (value) => {
                    this.plugin.settings.browserNotesPerPage = parseInt(value, 10) || 50;
                    await this.plugin.saveSettings();
                }));
        
        new Setting(containerEl)
            .setName('Default Sort Order')
            .setDesc('Default sorting for the Visual Note Browser.')
            .addDropdown(dd => dd
                .addOption('modified', 'Date Modified')
                .addOption('created', 'Date Created')
                .addOption('path', 'File Path')
                .addOption('size', 'File Size')
                .addOption('quality_score', 'Quality Score')
                .setValue(this.plugin.settings.browserDefaultSortOrder)
                .onChange(async (value) => {
                    this.plugin.settings.browserDefaultSortOrder = value as VaultCortexSettings['browserDefaultSortOrder'];
                    await this.plugin.saveSettings();
                })
            );
            
        containerEl.createEl('h3', { text: 'Debugging' });

        new Setting(containerEl)
            .setName('Debug Mode')
            .setDesc('Enable to save raw API requests and responses to `_VCAI_Debug_Logs` folder.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.debugModeEnabled)
                .onChange(async (value) => {
                    this.plugin.settings.debugModeEnabled = value;
                    await this.plugin.saveSettings();
                }));
	}
}
