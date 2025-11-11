// vault-ai-toolkit/src/main.ts
// v1.0.0 @ 2025-09-20 12:00:00

/**
 * @file main.ts
 * @description The main entry point for the Vault Cortex AI Obsidian plugin.
 * @module main
 */

import { Plugin, TFile, WorkspaceLeaf, addIcon, Notice } from 'obsidian';
import { VaultCortexSettings, DEFAULT_SETTINGS, VaultCortexSettingTab } from './settings';
import { AIEnrichmentEngine } from './engine';
import { VaultIndexer } from './indexer';
import { DataManager } from './DataManager';
import { ExactDeduplicator } from './deduplicator';
import { DuplicateSynthesizer } from './synthesizer';
import { VCAI_ICON } from './icon';
import { BrowserView, VIEW_TYPE_BROWSER } from './browser';

/**
 * @class VaultCortexAIPlugin
 * @extends Plugin
 * @description The main class that manages the plugin's lifecycle and components.
 */
export default class VaultCortexAIPlugin extends Plugin {
    settings: VaultCortexSettings;
    engine: AIEnrichmentEngine;
    indexer: VaultIndexer;
    dataManager: DataManager;
    deduplicator: ExactDeduplicator;
    synthesizer: DuplicateSynthesizer;

    async onload() {
        await this.loadSettings();

        addIcon('vcai-icon', VCAI_ICON);

        this.dataManager = new DataManager(this.app, this.settings);
        this.indexer = new VaultIndexer(this.app, this.settings);
        this.engine = new AIEnrichmentEngine(this.app, this.settings, this.dataManager, this.indexer);
        this.deduplicator = new ExactDeduplicator(this.app);
        this.synthesizer = new DuplicateSynthesizer(this.app, this.settings, this.indexer);

        this.addSettingTab(new VaultCortexSettingTab(this.app, this));

        this.registerView(
            VIEW_TYPE_BROWSER,
            (leaf) => new BrowserView(leaf, this)
        );

        this.addRibbonIcon('vcai-icon', 'Vault Cortex AI Browser', () => {
            this.activateView();
        });

        this.registerObsidianProtocolHandler();
        this.addCommands();
    }

    onunload() {}

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    async activateView() {
        this.app.workspace.detachLeavesOfType(VIEW_TYPE_BROWSER);

        await this.app.workspace.getRightLeaf(false)?.setViewState({
            type: VIEW_TYPE_BROWSER,
            active: true,
        });

        this.app.workspace.revealLeaf(
            this.app.workspace.getLeavesOfType(VIEW_TYPE_BROWSER)[0]
        );
    }

    private registerObsidianProtocolHandler() {
        this.registerObsidianProtocolHandler("vault-cortex-ai", async (params) => {
            const action = params.action;
            const id = params.id;
            const senseId = params.sense_id;

            switch (action) {
                case "similar":
                    if (senseId) {
                        new Notice(`Finding files similar to ${senseId}...`);
                        const similarFiles = await this.indexer.findSimilarFiles(senseId);
                        if (similarFiles.length > 0) {
                            new Notice(`Found ${similarFiles.length} similar files. See console for details.`);
                            console.log("Similar files:", similarFiles);
                        } else {
                            new Notice(`No files similar to ${senseId} found.`);
                        }
                    }
                    break;
                case "synthesize":
                    if (id) this.synthesizer.synthesizeGroupById(id);
                    break;
                case "keep":
                    if (id) this.synthesizer.keepGroupById(id);
                    break;
                default:
                    new Notice(`Unknown Vault Cortex AI action: ${action}`);
            }
        });
    }

    private addCommands() {
        this.addCommand({
            id: 'open-visual-browser',
            name: 'Open Visual Browser',
            callback: () => this.activateView(),
        });

        this.addCommand({
            id: 'reindex-vault',
            name: 'Re-index vault',
            callback: async () => {
                new Notice('Re-indexing vault...');
                await this.indexer.reindexVault();
                new Notice('Vault re-indexed successfully.');
            },
        });
        
        this.addCommand({
            id: 'ai-analyze-active-file',
            name: 'AI: Analyze and add coordinates to active file',
            checkCallback: (checking) => {
                const file = this.app.workspace.getActiveFile();
                if (file) {
                    if (!checking) this.engine.analyzeFiles([file]);
                    return true;
                }
                return false;
            },
        });
        
        this.addCommand({
            id: 'ai-analyze-folder',
            name: 'AI: Analyze and add coordinates to all files in active folder',
            callback: () => {
                const activeFile = this.app.workspace.getActiveFile();
                if (activeFile && activeFile.parent) {
                    const files = this.app.vault.getMarkdownFiles().filter(f => f.path.startsWith(activeFile.parent.path));
                    this.engine.analyzeFiles(files);
                } else {
                    new Notice('Please open a file in the target folder first.');
                }
            },
        });

        this.addCommand({
            id: 'ai-categorize-active-file',
            name: 'AI: Suggest category for active file',
            checkCallback: (checking) => {
                const file = this.app.workspace.getActiveFile();
                if (file) {
                    if (!checking) this.engine.categorizeFiles([file]);
                    return true;
                }
                return false;
            },
        });

        this.addCommand({
            id: 'ai-categorize-folder',
            name: 'AI: Suggest category for all files in active folder',
            callback: () => {
                const activeFile = this.app.workspace.getActiveFile();
                if (activeFile && activeFile.parent) {
                    const files = this.app.vault.getMarkdownFiles().filter(f => f.path.startsWith(activeFile.parent.path));
                    this.engine.categorizeFiles(files);
                } else {
                    new Notice('Please open a file in the target folder first.');
                }
            },
        });

        this.addCommand({
            id: 'deduplicate-exact-folder',
            name: 'Deduplication: Find EXACT duplicates in active folder',
            callback: () => {
                const activeFile = this.app.workspace.getActiveFile();
                if (activeFile && activeFile.parent) {
                    this.deduplicator.findAndRemoveDuplicates(activeFile.parent.path);
                } else {
                    new Notice('Please open a file in the target folder first.');
                }
            },
        });

        this.addCommand({
            id: 'deduplicate-semantic-vault',
            name: 'Deduplication: Find SEMANTIC duplicates in vault',
            callback: () => {
                this.synthesizer.findAndReportDuplicates();
            },
        });
    }
}
