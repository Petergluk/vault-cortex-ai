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

import { App, Modal, Notice, Setting, TFolder } from 'obsidian';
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

/**
 * @class FolderPickerModal
 * @description Modal dialog for choosing or creating a target folder for bulk move/copy operations.
 */
export class FolderPickerModal extends Modal {
    private targetFolder: string = '';

    constructor(
        app: App,
        private mode: 'move' | 'copy',
        private fileCount: number,
        private onConfirm: (folderPath: string) => void
    ) {
        super(app);
    }

    private normalizeFolderPath(raw: string): string {
        return raw.trim().replace(/\\/g, '/').replace(/\/+$/g, '');
    }

    private isValidFolderPath(folderPath: string): boolean {
        if (!folderPath) return false;
        if (folderPath.startsWith('/') || folderPath.includes('..') || folderPath.includes('\0')) {
            return false;
        }
        return true;
    }

    onOpen() {
        const { contentEl } = this;
        const isMove = this.mode === 'move';
        contentEl.createEl('h2', {
            text: isMove ? 'Переместить заметки в папку' : 'Скопировать заметки в папку',
        });
        contentEl.createEl('p', {
            text: isMove
                ? `Будет перемещено файлов: ${this.fileCount} (ссылки Obsidian обновятся автоматически).`
                : `Будет скопировано файлов: ${this.fileCount}.`,
            cls: 'setting-item-description',
        });

        const existingFolders = this.app.vault
            .getAllLoadedFiles()
            .filter((f): f is TFolder => f instanceof TFolder && f.path !== '/')
            .map(f => f.path)
            .sort((a, b) => a.localeCompare(b));

        let inputEl: HTMLInputElement | null = null;

        if (existingFolders.length > 0) {
            new Setting(contentEl)
                .setName('Существующая папка')
                .setDesc('Выберите папку из хранилища или введите новый путь ниже.')
                .addDropdown(dd => {
                    dd.addOption('', '— Выбрать папку —');
                    existingFolders.forEach(folderPath => dd.addOption(folderPath, folderPath));
                    dd.onChange(value => {
                        this.targetFolder = value;
                        if (inputEl) inputEl.value = value;
                    });
                });
        }

        new Setting(contentEl)
            .setName('Путь папки назначения')
            .setDesc('Относительный путь внутри хранилища (например: Archive/2025).')
            .addText(text => {
                inputEl = text.inputEl;
                text.setPlaceholder('Папка/Подпапка')
                    .setValue(this.targetFolder)
                    .onChange(value => {
                        this.targetFolder = value;
                    });
            });

        new Setting(contentEl)
            .addButton(btn => btn
                .setButtonText('Отмена')
                .onClick(() => this.close()))
            .addButton(btn => btn
                .setButtonText(isMove ? `Переместить (${this.fileCount})` : `Скопировать (${this.fileCount})`)
                .setCta()
                .onClick(() => {
                    const normalized = this.normalizeFolderPath(this.targetFolder);
                    if (!this.isValidFolderPath(normalized)) {
                        new Notice('Укажите корректный относительный путь папки (без ".." и начального "/").');
                        return;
                    }
                    this.onConfirm(normalized);
                    this.close();
                }));
    }

    onClose() {
        this.contentEl.empty();
    }
}
