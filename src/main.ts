// vault-ai-toolkit/src/main.ts

import { Plugin, addIcon, WorkspaceLeaf, TFile, Notice, MarkdownView } from 'obsidian';
import { VaultCortexSettingTab, VaultCortexSettings, DEFAULT_SETTINGS } from './settings';
import { VaultIndexer } from './indexer';
import { AIEnrichmentEngine } from './engine';
import { DataManager } from './DataManager';
import { CORTEX_ICON_NAME, CORTEX_ICON_SVG } from './icon';
import { VisualBrowserView, BROWSER_VIEW_TYPE } from './browser';
import { DuplicateSynthesizer } from './synthesizer';
import { ExactDeduplicator } from './deduplicator';

export default class VaultCortexAI extends Plugin {
    settings: VaultCortexSettings;
    indexer: VaultIndexer;
    engine: AIEnrichmentEngine;
    dataManager: DataManager;
    synthesizer: DuplicateSynthesizer;
    deduplicator: ExactDeduplicator;

    async onload() {
        await this.loadSettings();

        // Initialize components
        this.dataManager = new DataManager(this.app, this.settings);
        this.indexer = new VaultIndexer(this.app, this.settings);
        this.engine = new AIEnrichmentEngine(this.app, this.settings, this.dataManager, this.indexer);
        this.synthesizer = new DuplicateSynthesizer(this.app, this.settings, this.indexer);
        this.deduplicator = new ExactDeduplicator(this.app);

        // Add custom icon
        addIcon(CORTEX_ICON_NAME, CORTEX_ICON_SVG);

        // Add Ribbon Icon to open Visual Browser
        this.addRibbonIcon(CORTEX_ICON_NAME, 'Open Vault Cortex Browser', () => {
            this.activateView();
        });

        // Add Settings Tab
        this.addSettingTab(new VaultCortexSettingTab(this.app, this));

        // Register Custom View
        this.registerView(
            BROWSER_VIEW_TYPE,
            (leaf) => new VisualBrowserView(leaf, this.indexer, this.settings)
        );
        
        // Register Commands
        this.addCommands();

        // Register URI handler
        this.registerObsidianProtocolHandler("vault-cortex-ai", async (params) => {
            if (params.action === 'similar' && params.sense_id) {
                const similarFiles = await this.indexer.findSimilarFiles(params.sense_id);
                if (similarFiles.length > 0) {
                    const content = `# Similar Notes\n\nFound ${similarFiles.length} notes similar to ${params.sense_id}:\n\n` +
                        similarFiles.map(f => `- [[${f.file.path}]] (Similarity: ${(f.similarity * 100).toFixed(1)}%)`).join('\n');
                    const newFileName = `Similar to ${params.sense_id.replace('sid-', '').substring(0, 8)}.md`;
                    const newFile = await this.app.vault.create(newFileName, content);
                    this.app.workspace.getLeaf().openFile(newFile);
                } else {
                    new Notice('No similar notes found.');
                }
            }
        });
        
        // Register dynamic button click handlers for synthesizer reports
        this.registerMarkdownPostProcessor((element, context) => {
            element.findAll('code').forEach(code => {
                const text = code.innerText.trim();
                if (text.startsWith('button-synthesize-')) {
                    const id = text.replace('button-synthesize-', '');
                    const button = createEl('button', { text: 'Synthesize', cls: 'vcai-button' });
                    button.onClickEvent(() => this.synthesizer.synthesizeGroupById(id));
                    code.replaceWith(button);
                } else if (text.startsWith('button-keep-')) {
                    const id = text.replace('button-keep-', '');
                    const button = createEl('button', { text: 'Keep All', cls: 'vcai-button' });
                    button.onClickEvent(() => this.synthesizer.keepGroupById(id));
                    code.replaceWith(button);
                }
            });
        });

        console.log('Vault Cortex AI plugin loaded.');
    }

    onunload() {
        this.app.workspace.detachLeavesOfType(BROWSER_VIEW_TYPE);
        console.log('Vault Cortex AI plugin unloaded.');
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    addCommands() {
        this.addCommand({
            id: 'open-visual-browser',
            name: 'Open Visual Browser',
            callback: () => this.activateView(),
        });

        this.addCommand({
            id: 'reindex-vault',
            name: 'Re-index Vault',
            callback: async () => {
                new Notice('Starting full vault re-index...');
                await this.indexer.reindexVault();
                new Notice('Vault re-indexing complete.');
            },
        });
        
        this.addCommand({
            id: 'analyze-files-in-folder',
            name: 'AI: Analyze files in current folder',
            callback: () => {
                const activeFile = this.app.workspace.getActiveFile();
                if (!activeFile || !activeFile.parent) { new Notice('No active file to determine folder.'); return; }
                const folderPath = activeFile.parent.path;
                const filesInFolder = this.app.vault.getMarkdownFiles().filter(f => f.parent?.path === folderPath);
                if (filesInFolder.length > 0) {
                    this.engine.analyzeFiles(filesInFolder);
                } else {
                    new Notice('No markdown files found in the current folder.');
                }
            },
        });

        this.addCommand({
            id: 'analyze-selected-files',
            name: 'AI: Analyze selected file(s)',
            checkCallback: (checking: boolean) => {
                const fileExplorerLeaf = this.app.workspace.getLeavesOfType("file-explorer")[0];
                if (fileExplorerLeaf) {
                    const fileExplorer = fileExplorerLeaf.view as any;
                    const selectedFiles: TFile[] = Object.values(fileExplorer.fileItems)
                        .filter((item: any) => item.file instanceof TFile && item.file.extension === 'md')
                        .map((item: any) => item.file);

                    if (selectedFiles.length > 0) {
                        if (!checking) {
                           this.engine.analyzeFiles(selectedFiles);
                        }
                        return true;
                    }
                }
                
                const activeFile = this.app.workspace.getActiveFile();
                if (activeFile) {
                    if (!checking) {
                        this.engine.analyzeFiles([activeFile]);
                    }
                    return true;
                }
                
                return false;
            }
        });

        this.addCommand({
            id: 'categorize-selected-files',
            name: 'AI: Categorize selected file(s)',
            checkCallback: (checking: boolean) => {
                 const fileExplorerLeaf = this.app.workspace.getLeavesOfType("file-explorer")[0];
                if (fileExplorerLeaf) {
                    const fileExplorer = fileExplorerLeaf.view as any;
                    const selectedFiles: TFile[] = Object.values(fileExplorer.fileItems)
                        .filter((item: any) => item.file instanceof TFile && item.file.extension === 'md')
                        .map((item: any) => item.file);

                    if (selectedFiles.length > 0) {
                        if (!checking) {
                           this.engine.categorizeFiles(selectedFiles);
                        }
                        return true;
                    }
                }
                
                const activeFile = this.app.workspace.getActiveFile();
                if (activeFile) {
                    if (!checking) {
                        this.engine.categorizeFiles([activeFile]);
                    }
                    return true;
                }
                return false;
            }
        });
        
        this.addCommand({
            id: 'find-semantic-duplicates',
            name: 'Duplicates: Find similar notes (semantic)',
            callback: () => {
                this.synthesizer.findAndReportDuplicates(0.85);
            },
        });
        
        this.addCommand({
            id: 'find-exact-duplicates',
            name: 'Duplicates: Find exact duplicates in folder',
            callback: () => {
                const activeFile = this.app.workspace.getActiveFile();
                if (!activeFile || !activeFile.parent) { new Notice('No active file to determine folder.'); return; }
                const folderPath = activeFile.parent.path;
                this.deduplicator.findAndRemoveDuplicates(folderPath);
            },
        });
    }

    async activateView() {
        this.app.workspace.detachLeavesOfType(BROWSER_VIEW_TYPE);

        await this.app.workspace.getRightLeaf(false).setViewState({
            type: BROWSER_VIEW_TYPE,
            active: true,
        });

        this.app.workspace.revealLeaf(
            this.app.workspace.getLeavesOfType(BROWSER_VIEW_TYPE)[0]
        );
    }
}
