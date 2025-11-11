// vault-ai-toolkit/src/main.ts

import { Plugin, WorkspaceLeaf } from 'obsidian';
import { VaultCortexSettings, DEFAULT_SETTINGS, VaultCortexSettingTab } from './settings';
import { CortexBrowserView, CORTEX_BROWSER_VIEW_TYPE } from './browser';
import { AIEngine } from './engine';
import { DataManager } from './DataManager';

export default class VaultCortex extends Plugin {
    settings: VaultCortexSettings;
    aiEngine: AIEngine;
    dataManager: DataManager;

    async onload() {
        console.log('Loading Vault Cortex AI Plugin...');

        await this.loadSettings();

        this.registerView(
            CORTEX_BROWSER_VIEW_TYPE,
            (leaf) => new CortexBrowserView(leaf)
        );

        this.addSettingTab(new VaultCortexSettingTab(this.app, this));

        // Initialize components
        try {
            this.dataManager = new DataManager(this.app.vault);
            this.aiEngine = new AIEngine(this.settings);
        } catch (e) {
            console.error("Failed to initialize Vault Cortex components", e);
            // In a real plugin, we would show a notice to the user.
            return;
        }

        this.addCommand({
            id: 'cortex-analyze-current-note',
            name: 'Cortex: Analyze Current Note',
            callback: () => {
                console.log('Analyze command triggered!');
            }
        });
        
        this.addCommand({
            id: 'cortex-open-browser',
            name: 'Cortex: Open Browser',
            callback: () => {
                this.activateView();
            }
        });

        const ribbonIconEl = this.addRibbonIcon('brain-circuit', 'Vault Cortex AI', (evt: MouseEvent) => {
            this.activateView();
        });
        ribbonIconEl.addClass('vault-cortex-ribbon-class');

        console.log('Vault Cortex AI Plugin loaded.');
    }

    onunload() {
        console.log('Unloading Vault Cortex AI Plugin.');
        this.app.workspace.detachLeavesOfType(CORTEX_BROWSER_VIEW_TYPE);
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    async activateView() {
        this.app.workspace.detachLeavesOfType(CORTEX_BROWSER_VIEW_TYPE);

        await this.app.workspace.getRightLeaf(false).setViewState({
            type: CORTEX_BROWSER_VIEW_TYPE,
            active: true,
        });

        this.app.workspace.revealLeaf(
            this.app.workspace.getLeavesOfType(CORTEX_BROWSER_VIEW_TYPE)[0]
        );
    }
}
