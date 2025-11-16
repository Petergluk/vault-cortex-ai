// vault-cortex-ai/src/DataManager.ts
// v2.6.0 @ 2025-11-15 09:30:00

/**
 * @file DataManager.ts
 * @description Предоставляет централизованный и типизированный доступ к словарям и промптам, хранящимся в `settings`.
 * @module DataManager
 * 
 * @changelog
 * - 2.6.0 (2025-11-15): [REFACTOR/PARADIGM] Updated all methods to work with the new `name`-based `DictionaryItem` structure, removing all dependencies on the `id` field.
 * - 2.5.0 (2025-11-14): [FIX] Updated `getQualityScaleCriteria` to format the `DictionaryItem[]` array into a YAML string for AI consumption, aligning with the new data structure.
 * - 2.4.0 (2025-11-14): [REFACTOR] Removed `getCoreTags`. Changed dictionary getters to return formatted strings with descriptions for better AI context.
 */

import { App } from 'obsidian';
import { VaultCortexSettings } from './settings';
import { PromptItem, DictionaryItem } from './defaults';

/**
 * @class DataManager
 * @description A service class that acts as an interface to the plugin's settings,
 * providing convenient, memoized access to taxonomies and prompts.
 */
export class DataManager {
    private settings: VaultCortexSettings;

    /**
     * @param app The Obsidian App instance.
     * @param settings The plugin's settings object.
     */
    constructor(app: App, settings: VaultCortexSettings) {
        this.settings = settings;
    }

    /**
     * Formats a dictionary into a string of "name: description".
     * @param items The dictionary items to format.
     * @returns A string with each item on a new line.
     */
    private getFormattedDictionary(items: DictionaryItem[]): string {
        return items.map(item => `${item.name}: ${item.description}`).join('\n');
    }

    /**
     * @returns A formatted string of content types with their descriptions.
     * @example "Эссе: Авторский текст...\nСтатья: Завершенный, структурированный текст..."
     */
    public getFormattedContentTypes(): string {
        return this.getFormattedDictionary(this.settings.contentTypes);
    }

    /**
     * @returns A formatted string of statuses with their descriptions.
     */
    public getFormattedStatuses(): string {
        return this.getFormattedDictionary(this.settings.statuses);
    }

    /**
     * @returns A formatted string of projects with their descriptions.
     */
    public getFormattedProjects(): string {
        return this.getFormattedDictionary(this.settings.projects);
    }
    
    /**
     * @returns The quality scale criteria as a YAML string, formatted for AI consumption.
     */
    public getQualityScaleCriteria(): string {
        let yamlString = 'levels:\n';
        this.settings.qualityScale.forEach(item => {
            // Here 'name' acts as the level identifier (e.g., "1", "2")
            yamlString += `  ${item.name}:\n`;
            yamlString += `    description: "${item.description}"\n`;
        });
        return yamlString;
    }
    
    /**
     * @returns The rubricator structure object.
     */
    public getRubricator(): any { return this.settings.rubricator; }

    /**
     * Retrieves a specific prompt configuration by its unique ID.
     * @param id The ID of the prompt to find.
     * @returns The found `PromptItem` or `undefined`.
     */
    public getPromptById(id: string): PromptItem | undefined { return this.settings.prompts.find(p => p.id === id); }
}
