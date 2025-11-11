// vault-ai-toolkit/src/settings.ts
// v1.0.0 @ 2025-09-20 12:00:00

// FIX: Implemented settings file to resolve module not found error and define necessary types.
import { App, PluginSettingTab, Setting } from 'obsidian';
import VaultCortexPlugin from './main';
import { DEFAULT_PROMPTS, DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS } from './defaults';

export interface DictionaryItem {
    id: string;
    name: string;
    description: string;
}

export interface PromptItem {
    id: string;
    name:string;
    model: string;
    system_prompt: string;
    user_prompt_template: string;
}

export interface VaultCortexPluginSettings {
    apiKey: string;
    enrichmentModel: string;
    synthesisModel: string;
    prompts: PromptItem[];
    contentTypes: DictionaryItem[];
    statuses: DictionaryItem[];
    projects: DictionaryItem[];
    coreTags: string;
    processingBatchSize: number;
    debugMode: boolean;
}

export const DEFAULT_SETTINGS: VaultCortexPluginSettings = {
    apiKey: process.env.API_KEY || '',
    enrichmentModel: 'gemini-2.5-flash',
    synthesisModel: 'gemini-2.5-pro',
    prompts: DEFAULT_PROMPTS,
    contentTypes: DEFAULT_CONTENT_TYPES,
    statuses: DEFAULT_STATUSES,
    projects: DEFAULT_PROJECTS,
    coreTags: 'осознанность, тело, сознание, психология, философия, практика, терапия, коучинг, смысл, внимание',
    processingBatchSize: 5,
    debugMode: false,
};

export class VaultCortexSettingTab extends PluginSettingTab {
    plugin: VaultCortexPlugin;

    constructor(app: App, plugin: VaultCortexPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'Vault Cortex AI Settings' });

        new Setting(containerEl)
            .setName('Gemini API Key')
            .setDesc('Your API key for Google Gemini. This is stored locally and securely.')
            .addText(text => text
                .setPlaceholder('Enter your API key')
                .setValue(this.plugin.settings.apiKey)
                .onChange(async (value) => {
                    this.plugin.settings.apiKey = value;
                    await this.plugin.saveSettings();
                }));
        
        // A full implementation would allow editing prompts, dictionaries, etc.
    }
}
