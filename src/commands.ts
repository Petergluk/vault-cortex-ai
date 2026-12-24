import { Notice } from 'obsidian';
import type VaultCortex from './main';
import { UXDialogs } from './utils/UXDialogs';
import { DEFAULT_SETTINGS } from './settings';

export function registerPluginCommands(plugin: VaultCortex) {
    plugin.addCommand({ id: 'open-visual-browser', name: 'Открыть Visual Note Browser', callback: () => plugin.openVisualBrowser(null, true) });
    plugin.addCommand({ id: 'open-ai-sidebar', name: 'Открыть AI Cortex Sidebar', callback: () => plugin.openAISidebar() });
    plugin.addCommand({ id: 'magic-organize', name: '✨ Навести Порядок (Magic Organize)', callback: () => plugin.services.runMagicOrganize() });
    plugin.addCommand({ id: 'run-taxonomic-analysis-in-folder', name: 'AI-Анализ: Таксономификация папки', callback: () => plugin.services.runAnalysisInFolder() });
    plugin.addCommand({ id: 'run-taxonomic-analysis-in-vault', name: 'AI-Анализ: Первичная Таксономификация хранилища', callback: () => plugin.services.runScoutingAnalysisInVault() });
    plugin.addCommand({ id: 'categorize-folder', name: 'AI-Рубрикация: Предложить папки для файлов', callback: () => plugin.services.runFileCategorization() });
    plugin.addCommand({
        id: 'clean-metadata',
        name: 'Обслуживание: Очистить метаданные Cortex AI в папке',
        callback: () => plugin.services.cleanPluginMetadata()
    });
    plugin.addCommand({ id: 'find-semantic-similar-to-current', name: 'AI-Поиск: Найти похожие (Смысловые векторы)', callback: () => plugin.findSimilarToCurrentFile() });
    plugin.addCommand({
        id: 'rename-clusters',
        name: 'AI-Анализ: Дать названия тематическим столам (AI)',
        callback: () => plugin.services.renameExistingClusters(false)
    });
    plugin.addCommand({ id: 'reindex-vault', name: 'Обслуживание: Принудительная переиндексация и кластеризация', callback: async () => { await plugin.services.runFullReindexAndClustering(true); } });
    plugin.addCommand({ id: 'find-semantic-duplicates-report', name: 'AI-Поиск: Найти семантические дубликаты (Отчет)', callback: () => plugin.services.synthesizer.findAndReportDuplicates(0.85) });
    plugin.addCommand({
        id: 'generate-titles-folder',
        name: 'AI-Заголовки: Сгенерировать по метаданным (текущая папка)',
        callback: () => plugin.services.generateTitlesFromMetadata(undefined, false)
    });
    plugin.addCommand({
        id: 'generate-titles-vault',
        name: 'AI-Заголовки: Сгенерировать по метаданным (всё хранилище)',
        callback: () => plugin.services.generateTitlesFromMetadata(undefined, true)
    });
    plugin.addCommand({
        id: 'generate-rubricator-from-metadata',
        name: 'AI-Рубрикатор: Предложить структуру папок по метаданным',
        callback: () => plugin.services.generateRubricatorFromMetadata()
    });
    plugin.addCommand({
        id: 'clean-emoji-filenames',
        name: 'Обслуживание: Очистить имена файлов от эмодзи и битых символов',
        callback: () => plugin.services.cleanFilenamesInVault()
    });
    plugin.addCommand({
        id: 'clean-old-embeddings',
        name: "Обслуживание: Очистить хранилище от старого поля 'embedding'",
        callback: () => plugin.services.cleanOldEmbeddings()
    });
    plugin.addCommand({ id: 'synthesize-notes', name: "AI-Синтез: Создать мастер-текст из выбранных заметок", callback: () => { new Notice('Пожалуйста, используйте Visual Note Browser для выбора заметок и запуска синтеза.'); } });
    plugin.addCommand({
        id: 'recalculate-all-embeddings',
        name: 'AI-Анализ: Пересчитать все смысловые векторы (sense_id)',
        callback: () => plugin.services.runSemanticRecalculation()
    });
    plugin.addCommand({
        id: 'generate-missing-embeddings',
        name: 'AI-Анализ: Сгенерировать недостающие эмбеддинги (Sense_ID)',
        callback: () => plugin.services.generateMissingEmbeddings()
    });
    plugin.addCommand({
        id: 'reset-all-settings',
        name: 'Обслуживание: Полный сброс всех настроек плагина',
        callback: async () => {
            const confirmed = await UXDialogs.confirm(
                plugin.app,
                'Полный Сброс Настроек',
                'Вы уверены, что хотите полностью сбросить ВСЕ настройки Vault Cortex AI? Это действие необратимо.',
                true
            );
            if (confirmed) {
                plugin.settings = DEFAULT_SETTINGS;
                await plugin.saveSettings();
                new Notice('Все настройки плагина сброшены к стандартным.');
            }
        }
    });
}
