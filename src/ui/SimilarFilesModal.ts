import { App, Modal, TFile } from 'obsidian';
import { IndexedFile } from '../indexer';

export class SimilarFilesModal extends Modal {
    constructor(
        app: App,
        private sourceFileName: string,
        private similarFiles: Array<{ file: IndexedFile, similarity: number }>,
        private searchType: 'похожие по терминам' | 'семантически похожие' = 'семантически похожие'
    ) {
        super(app);
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.createEl('h2', { text: `Файлы, ${this.searchType} на "${this.sourceFileName}"` });
        if (this.similarFiles.length === 0) {
            contentEl.createEl('p', { text: 'Похожие файлы не найдены.' });
            return;
        }

        const list = contentEl.createEl('ul', { cls: 'similar-files-list' });

        this.similarFiles.forEach(item => {
            const listItem = list.createEl('li');
            const similarityPercentage = (item.similarity * 100).toFixed(1);
            listItem.createEl('a', { text: item.file.path, href: '#' }).onClickEvent(async (e) => {
                e.preventDefault();
                const targetFile = this.app.vault.getAbstractFileByPath(item.file.path);
                if (targetFile instanceof TFile) {
                    this.close();
                    await this.app.workspace.getLeaf().openFile(targetFile);
                }
            });
            listItem.createEl('span', { text: ` - ${similarityPercentage}% сходства` });
        });
    }

    onClose() {
        this.contentEl.empty();
    }
}
