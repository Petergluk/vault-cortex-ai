// vault-ai-toolkit/src/synthesizer.ts
// v1.0.0 @ 2025-09-20 12:00:00

import { App, TFile, Notice } from 'obsidian';
import { AIEngine } from './engine';

export class NoteSynthesizer {
    constructor(private app: App, private aiEngine: AIEngine) {}

    async synthesizeNotes(files: TFile[]) {
        if (files.length < 2) {
            new Notice('Please select at least two notes to synthesize.');
            return;
        }

        if (!this.aiEngine.isReady()) {
            new Notice('AI Engine not ready. Please check your API key.');
            return;
        }

        const notice = new Notice(`Synthesizing ${files.length} notes...`, 0);
        try {
            const contents = await Promise.all(
                files.map(file => this.app.vault.cachedRead(file))
            );
            
            const texts = contents.map((content, i) => `--- FILE: ${files[i].path} ---\n${content}`).join('\n\n');

            const promptItem = this.aiEngine.settings.prompts.find(p => p.id === 'note_synthesizer');
            if (!promptItem) {
                throw new Error('Note synthesizer prompt not found in settings.');
            }

            let userPrompt = promptItem.user_prompt_template
                .replace('{count}', files.length.toString())
                .replace('{texts}', texts);

            const model = this.aiEngine.settings.modelRoles.synthesis;
            
            const synthesizedContent = await this.aiEngine.generate(
                userPrompt,
                model,
                promptItem.system_prompt
            );

            const newFileName = `Synthesized Note - ${new Date().toISOString().replace(/:/g, '-')}.md`;
            const newFile = await this.app.vault.create(newFileName, synthesizedContent);
            
            this.app.workspace.getLeaf(true).openFile(newFile);

            new Notice(`Successfully synthesized notes into "${newFileName}".`);

        } catch (error) {
            new Notice(`Error synthesizing notes: ${error.message}`);
            console.error(error);
        } finally {
            notice.hide();
        }
    }
}