// vault-cortex-ai/src/browser/modals.ts
// v9.0.0 @ 2025-11-15 09:00:00
/**
 * @file modals.ts
 * @description Contains modal window components used within the Visual Note Browser.
 * @module browser/modals
 * 
 * @changelog
 * - 9.0.0 (2025-11-15): [REFACTOR] Initial creation. Extracted from the monolithic browser.ts to improve modularity.
 */

import { App, Modal, Setting } from 'obsidian';
import { IndexedFile } from '../indexer';

/**
 * @class QualityScoreEditModal
 * @description A modal for editing the quality score of a file using a slider.
 */
export class QualityScoreEditModal extends Modal {
    private newScore: number;

    /**
     * @param app The Obsidian App instance.
     * @param file The file whose score is being edited.
     * @param onSave Callback function to execute when the new score is saved.
     */
    constructor(app: App, private file: IndexedFile, private onSave: (newScore: number) => void) {
        super(app);
        this.newScore = file.metadata?.quality_score ?? 5;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.createEl("h2", { text: `Оценка качества для "${this.file.path.split('/').pop()}"` });

        let scoreValueEl: HTMLElement;
        new Setting(contentEl)
            .setName("Качество")
            .setDesc("Выберите оценку от 1 до 10.")
            .addSlider(slider => {
                slider
                    .setLimits(1, 10, 1)
                    .setValue(this.newScore)
                    .setDynamicTooltip()
                    .onChange(value => {
                        this.newScore = value;
                        scoreValueEl.setText(`${value} / 10`);
                    });
            })
            .settingEl.createDiv('', (el) => {
                scoreValueEl = el;
                el.addClass('vcai-quality-score-value');
                el.setText(`${this.newScore} / 10`);
            });

        new Setting(contentEl)
            .addButton(btn => btn
                .setButtonText("Сохранить")
                .setCta()
                .onClick(() => {
                    this.onSave(this.newScore);
                    this.close();
                }));
    }

    onClose() {
        this.contentEl.empty();
    }
}
