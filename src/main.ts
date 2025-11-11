// vault-ai-toolkit/src/main.ts
// v1.0.0 @ 2025-09-20 12:00:00

import { Plugin } from 'obsidian';
// FIX: Corrected type name from VaultCortexPluginSettings to VaultCortexSettings.
import { VaultCortexSettings, DEFAULT_SETTINGS, VaultCortexSettingTab } from './settings';
import { DataManager } from './DataManager';
import { AIEngine } from './engine';
import { Indexer } from './indexer';
import { ExactDeduplicator } from './deduplicator';
import { NoteSynthesizer } from './synthesizer';

export default class VaultCortexPlugin extends Plugin {
    // FIX: Corrected type name from VaultCortexPluginSettings to VaultCortexSettings.
    settings: VaultCortexSettings;
    dataManager: DataManager;
    aiEngine: AIEngine;
    indexer: Indexer;
    deduplicator: ExactDeduplicator;
    synthesizer: NoteSynthesizer;

    async onload() {
        await this.loadSettings();

        this.dataManager = new DataManager(this.app.vault, this.settings);
        this.aiEngine = new AIEngine(this.settings);
        this.indexer = new Indexer(this.app.vault, this.dataManager);
        this.deduplicator = new ExactDeduplicator(this.app);
        this.synthesizer = new NoteSynthesizer(this.app, this.aiEngine);

        this.addSettingTab(new VaultCortexSettingTab(this.app, this));

        this.addCommand({
            id: 'run-text-analyzer',
            name: 'Analyze text properties for notes in folder',
            callback: () => {
                // Command logic will go here
                console.log('Running text analyzer...');
            }
        });
        
        this.addCommand({
            id: 'find-exact-duplicates',
            name: 'Find exact duplicate notes in folder',
            callback: () => {
                // This would open a modal to select a folder
                // For now, we'll just scan the whole vault.
                this.deduplicator.findAndRemoveDuplicates('/');
            }
        });

        console.log('Vault Cortex AI plugin loaded.');
    }

    onunload() {
        console.log('Vault Cortex AI plugin unloaded.');
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
        // Re-initialize AI engine if API key changes
        if (this.aiEngine) {
            this.aiEngine.updateSettings(this.settings);
        }
    }
}