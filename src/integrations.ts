import { Notice, TFile, TFolder, MarkdownPostProcessorContext } from 'obsidian';
import { Logger } from './utils/logger';
import type VaultCortex from './main';

export function registerIntegrationEvents(plugin: VaultCortex) {
    plugin.registerEvent(
        plugin.app.workspace.on('file-menu', (menu, file) => {
            if (file instanceof TFile && file.extension === 'md') {
                menu.addItem((item) => {
                    item.setTitle('AI-Анализ: Таксономификация файла')
                        .setIcon('sparkles')
                        .onClick(async () => { await plugin.services.engine.analyzeFiles([file]); });
                });
                menu.addItem((item) => {
                    item.setTitle('AI-Поиск: Найти похожие (Смысловые векторы)')
                        .setIcon('search')
                        .onClick(() => plugin.findSimilarToCurrentFile());
                });
                menu.addItem((item) => {
                    item.setTitle('AI-Синтез: Создать мастер-текст')
                        .setIcon('combine')
                        .onClick(async () => {
                            const activeFile = plugin.app.workspace.getActiveFile();
                            if (activeFile) { await plugin.services.synthesizer.synthesizeSelectedNotes([activeFile]); }
                            else { new Notice('Нет активного файла для синтеза.'); }
                        });
                });
            }
            if (file instanceof TFolder) {
                menu.addItem((item) => {
                    item.setTitle('Открыть в Visual Note Browser')
                        .setIcon('layout-grid')
                        .onClick(() => plugin.openVisualBrowser(file.path, true));
                });
                menu.addSeparator();
                menu.addItem((item) => {
                    item.setTitle('AI-Анализ: Таксономификация папки')
                        .setIcon('sparkles')
                        .onClick(() => plugin.services.runAnalysisInFolder(file));
                });
                menu.addItem((item) => {
                    item.setTitle('AI-Заголовки: По метаданным')
                        .setIcon('type')
                        .onClick(() => plugin.services.generateTitlesFromMetadata(file, false));
                });
            }
        })
    );

    plugin.registerDomEvent(document, 'click', (evt: MouseEvent) => {
        if (evt.ctrlKey || evt.metaKey) {
            const target = evt.target as HTMLElement;
            const navFolder = target.closest('.nav-folder-title');
            if (navFolder) {
                const folderPath = navFolder.getAttribute('data-path');
                if (folderPath) {
                    evt.preventDefault();
                    plugin.openVisualBrowser(folderPath, true);
                }
            }
        }
    });

    plugin.registerObsidianProtocolHandler("vault-cortex-ai", async (params) => {
        // Obsidian reserves params.action for the handler name ("vault-cortex-ai") and overwrites ?action=similar.
        const requestedCmd = params.cmd || params.op || params.action;
        const isSimilarRequest = Boolean(params.sense_id) && (
            requestedCmd === 'similar' ||
            requestedCmd === 'vault-cortex-ai'
        );
        if (isSimilarRequest && params.sense_id) {
            const activeFile = plugin.app.workspace.getActiveFile();
            const sourceFileName = activeFile ? activeFile.basename : params.sense_id;
            await plugin.showSimilarFilesInBrowser(sourceFileName, params.sense_id);
        } else {
            new Notice(`Неизвестное действие для Vault Cortex AI: ${requestedCmd || 'не указано'}`);
        }
    });

    plugin.registerMarkdownPostProcessor(createButtonPostProcessor(plugin));
}

function createButtonPostProcessor(plugin: VaultCortex): (el: HTMLElement, ctx: MarkdownPostProcessorContext) => void {
    return (el, ctx) => {
        try {
            if (!plugin.synthesizer.isReportFile(ctx.sourcePath)) { return; }
            const placeholders = el.findAll('code');
            placeholders.forEach(placeholder => {
                const text = placeholder.innerText.trim();
                const match = text.match(/^button-(keep-best|keep|synthesize)-(.+)$/);
                if (match) {
                    const [, action, groupId] = match;
                    let button: HTMLButtonElement;
                    switch (action) {
                        case 'synthesize':
                            button = createButton('🔀 Синтезировать', 'vcai-report-btn mod-cta', () => plugin.services.synthesizer.synthesizeGroupById(groupId));
                            break;
                        case 'keep-best':
                            button = createButton('🗑 Оставить лучшую', 'vcai-report-btn mod-warning', () => plugin.services.synthesizer.keepBestInGroupById(groupId));
                            break;
                        case 'keep':
                            button = createButton('✅ Оставить все', 'vcai-report-btn', () => plugin.services.synthesizer.keepGroupById(groupId));
                            break;
                        default:
                            return;
                    }
                    placeholder.replaceWith(button);
                }
            });
        } catch (error) {
            Logger.error(`Post-processor error in ${ctx.sourcePath}:`, error);
        }
    };
}

function createButton(text: string, className: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.textContent = text;
    if (className) button.className = className;
    button.addEventListener('click', onClick);
    return button;
}
