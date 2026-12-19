// vault-cortex-ai/src/utils/UXDialogs.ts
// v1.0.0 @ 2025-11-18 12:00:00
/**
 * @description Provides standardized, asynchronous dialogs (Modals) for user confirmation,
 * replacing the blocking native `confirm()` function.
 * @module utils/UXDialogs
 */

import { App, Modal, Setting } from 'obsidian';

/**
 * @class ConfirmModal
 * @description Асинхронное модальное окно для подтверждения действия.
 */
class ConfirmModal extends Modal {
    private resolve: (value: boolean) => void;
    private result: Promise<boolean>;

    constructor(app: App, private title: string, private message: string, private isWarning: boolean = false, private confirmText?: string) {
        super(app);
        this.result = new Promise(resolve => {
            this.resolve = resolve;
        });
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.createEl('h2', { text: this.title });
        contentEl.createEl('p', { text: this.message, cls: this.isWarning ? 'mod-warning' : '' });

        new Setting(contentEl)
            .addButton(btn => btn
                .setButtonText("Отмена")
                .onClick(() => {
                    this.resolve(false);
                    this.close();
                }))
            .addButton(btn => btn
                .setButtonText(this.confirmText || (this.isWarning ? "Продолжить и Удалить" : "Подтвердить"))
                .setCta()
                .setWarning(this.isWarning)
                .onClick(() => {
                    this.resolve(true);
                    this.close();
                }));
    }

    onClose() {
        // Убедимся, что Promise разрешен, если модальное окно закрыто пользователем (например, через Esc)
        if (!this.result.isResolved) {
            this.resolve(false);
        }
        this.contentEl.empty();
    }

    getResult(): Promise<boolean> {
        return this.result;
    }
}

/**
 * @class UXDialogs
 * @description Фасад для работы с унифицированными диалоговыми окнами.
 */
export class UXDialogs {
    /**
     * @description Показывает асинхронное модальное окно для подтверждения.
     * @param app Экземпляр App.
     * @param title Заголовок окна.
     * @param message Основное сообщение.
     * @param isWarning Если true, кнопки будут акцентированы как предупреждение.
     * @param confirmText Опциональный текст для кнопки подтверждения.
     * @returns Promise, который разрешается в true при подтверждении, false при отмене.
     */
    public static async confirm(app: App, title: string, message: string, isWarning: boolean = false, confirmText?: string): Promise<boolean> {
        const modal = new ConfirmModal(app, title, message, isWarning, confirmText);
        modal.open();
        return modal.getResult();
    }
}
