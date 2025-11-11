// vault-ai-toolkit/src/synthesizer.ts

import { TFile } from 'obsidian';
import { DataManager } from './DataManager';
import { AIEngine } from './engine';
import { VaultCortexSettings } from './settings';

export class Synthesizer {
    private dataManager: DataManager;
    private aiEngine: AIEngine;
    private settings: VaultCortexSettings;

    constructor(dataManager: DataManager, aiEngine: AIEngine, settings: VaultCortexSettings) {
        this.dataManager = dataManager;
        this.aiEngine = aiEngine;
        this.settings = settings;
    }

    async synthesizeNotes(files: TFile[], newNotePath: string): Promise<void> {
        if (files.length < 2) {
            console.warn("Synthesizer requires at least two notes to combine.");
            return;
        }

        const prompt = this.settings.prompts.find(p => p.id === 'note_synthesizer');
        if (!prompt) {
            throw new Error("Note Synthesizer prompt not found in settings.");
        }

        let combinedText = '';
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const content = await this.dataManager.getFileContent(file.path);
            combinedText += `--- START OF FILE: ${file.path} ---\n${content}\n--- END OF FILE ---\n\n`;
        }

        const context = {
            count: files.length.toString(),
            texts: combinedText,
        };

        console.log(`Synthesizing ${files.length} notes into ${newNotePath}...`);
        const synthesizedContent = await this.aiEngine.generate(prompt, context);

        const sourcePaths = files.map(f => `- [[${f.basename}]]`).join('\n');
        const finalContent = `${synthesizedContent}\n\n## Источники\n${sourcePaths}`;

        await this.dataManager.createFile(newNotePath, finalContent);
        console.log(`Successfully created synthesized note at ${newNotePath}.`);
    }
}
