// vault-ai-toolkit/src/settings.ts

import { App, Plugin, PluginSettingTab, Setting } from 'obsidian';
// import VaultCortex from './main'; // REMOVED to break circular dependency
import { DEFAULT_PROMPTS, DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS } from './defaults';

// Structure for a single dictionary item (e.g., content type, status, project)
export interface DictionaryItem {
    id: string;
    name: string;
    description: string;
}

// Structure for a single AI prompt configuration
export interface PromptItem {
    id: string;
    name: string;
    model: string;
    system_prompt: string;
    user_prompt_template: string;
}

// Defines the roles for different AI models
export interface ModelRoles {
    enrichment: string;
    synthesis: string;
}

// The main settings structure for the plugin
export interface VaultCortexSettings {
    modelRoles: ModelRoles;
    prompts: PromptItem[];
    taxonomies: {
        contentTypes: DictionaryItem[];
        statuses: DictionaryItem[];
        projects: DictionaryItem[];
    };
    coreTags: string;
}

// Default settings for the plugin
export const DEFAULT_SETTINGS: VaultCortexSettings = {
    modelRoles: {
        enrichment: 'gemini-2.5-flash',
        synthesis: 'gemini-2.5-pro',
    },
    prompts: DEFAULT_PROMPTS,
    taxonomies: {
        contentTypes: DEFAULT_CONTENT_TYPES,
        statuses: DEFAULT_STATUSES,
        projects: DEFAULT_PROJECTS,
    },
    coreTags: 'осознанность, тело, внимание, дыхание, практика, философия, психология, смысл, поток, терапия',
};

// FIX: Define an interface for the plugin to avoid circular dependencies.
// This ensures that the plugin object has the necessary 'settings' and 'saveSettings' properties.
interface VaultCortexPlugin extends Plugin {
    settings: VaultCortexSettings;
    saveSettings(): Promise<void>;
}

// The settings tab for the plugin UI in Obsidian's settings
export class VaultCortexSettingTab extends PluginSettingTab {
    // FIX: Use the specific plugin interface to correctly type the plugin property.
    plugin: VaultCortexPlugin;

    constructor(app: App, plugin: VaultCortexPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;

        containerEl.empty();
        containerEl.createEl('h2', { text: 'Vault Cortex AI Settings' });
        
        // FIX: Per guidelines, API key is handled by environment variables.
        containerEl.createEl('p', { text: 'API key is configured via the API_KEY environment variable and cannot be changed here.' });

        // Example for model roles
        containerEl.createEl('h3', { text: 'Model Roles' });
        new Setting(containerEl)
            .setName('Enrichment Model')
            .setDesc('Model used for tasks like tagging and summarizing.')
            .addText(text => text
                .setValue(this.plugin.settings.modelRoles.enrichment)
                .onChange(async (value) => {
                    this.plugin.settings.modelRoles.enrichment = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Synthesis Model')
            .setDesc('Model used for combining notes and more complex tasks.')
            .addText(text => text
                .setValue(this.plugin.settings.modelRoles.synthesis)
                .onChange(async (value) => {
                    this.plugin.settings.modelRoles.synthesis = value;
                    await this.plugin.saveSettings();
                }));
    }
}
