// vault-ai-toolkit/src/settings.ts
// v1.0.0 @ 2025-09-20 12:00:00

import { App, Plugin, PluginSettingTab, Setting } from 'obsidian';
import { DEFAULT_PROMPTS, DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS } from './defaults';

/**
 * @interface DictionaryItem
 * @description Represents a single item in a user-configurable dictionary (e.g., for statuses, content types).
 */
export interface DictionaryItem {
    id: string;
    name: string;
    description: string;
}

/**
 * @interface PromptItem
 * @description Represents a configurable AI prompt.
 */
export interface PromptItem {
    id: string;
    name: string;
    model: string;
    system_prompt: string;
    user_prompt_template: string;
}

/**
 * @interface VaultCortexPluginSettings
 * @description Defines the settings for the Vault Cortex AI plugin.
 */
export interface VaultCortexPluginSettings {
    apiKey: string;
    enrichmentModel: string;
    synthesisModel: string;
    prompts: PromptItem[];
    contentTypes: DictionaryItem[];
    statuses: DictionaryItem[];
    projects: DictionaryItem[];
}

export const DEFAULT_SETTINGS: VaultCortexPluginSettings = {
    apiKey: '',
    enrichmentModel: 'gemini-2.5-flash',
    synthesisModel: 'gemini-2.5-pro',
    prompts: DEFAULT_PROMPTS,
    contentTypes: DEFAULT_CONTENT_TYPES,
    statuses: DEFAULT_STATUSES,
    projects: DEFAULT_PROJECTS,
};


// A type-safe way to define what the SettingTab needs from the plugin.
// This avoids a circular dependency with main.ts.
type SettingsProvider = Plugin & {
    settings: VaultCortexPluginSettings;
    saveSettings(): Promise<void>;
};
export class VaultCortexSettingTab extends PluginSettingTab {
    plugin: SettingsProvider;

    constructor(app: App, plugin: SettingsProvider) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;

        containerEl.empty();
        containerEl.createEl('h2', { text: 'Vault Cortex AI Settings' });

        new Setting(containerEl)
            .setName('Gemini API Key')
            .setDesc('Your API key for Google Gemini. This is stored locally and never shared.')
            .addText(text => text
                .setPlaceholder('Enter your API key')
                .setValue(this.plugin.settings.apiKey)
                .onChange(async (value) => {
                    this.plugin.settings.apiKey = value.trim();
                    await this.plugin.saveSettings();
                }));
        
        containerEl.createEl('h3', { text: 'Model Configuration' });

        new Setting(containerEl)
            .setName('Enrichment Model')
            .setDesc('Model for analysis, tagging, and categorization. Recommended: gemini-2.5-flash for speed and cost.')
            .addText(text => text
                .setPlaceholder('e.g., gemini-2.5-flash')
                .setValue(this.plugin.settings.enrichmentModel)
                .onChange(async (value) => {
                    this.plugin.settings.enrichmentModel = value.trim();
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Synthesis Model')
            .setDesc('Model for creative and complex tasks like merging notes. Recommended: gemini-2.5-pro for higher quality.')
            .addText(text => text
                .setPlaceholder('e.g., gemini-2.5-pro')
                .setValue(this.plugin.settings.synthesisModel)
                .onChange(async (value) => {
                    this.plugin.settings.synthesisModel = value.trim();
                    await this.plugin.saveSettings();
                }));
    }
}
