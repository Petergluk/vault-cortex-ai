// vault-cortex-ai/src/settings-ui.ts
// v3.0.1 @ 2025-11-19 16:00:00
/**
 * @file settings-ui.ts
 * @description Renders the main settings UI, acting as a controller for different settings panes.
 * @module settings-ui
 *
 * @changelog
 * - 3.0.1 (2025-11-19): [FIX/REGRESSION] Restored full file content, fixing an omission of styles and the ApiKeysModal class.
 * - 3.0.0 (2025-11-19): [FEATURE/UX] Replaced single API key input with a button opening a modal for multi-key management. Created ApiKeysModal.
 * - 2.0.0 (2025-11-16): [REFACTOR] Major refactoring. Extracted Genesis Workbench and Prompts view logic into `settings-views.ts` to reduce file size and complexity.
 */

import { App, PluginSettingTab, Setting, Notice, SliderComponent, Modal, ButtonComponent } from 'obsidian';
import VaultCortex from './main';
import { GeminiModel, GEMINI_RATE_LIMITS, GEMINI_MODEL_OPTIONS, EMBEDDING_MODEL_OPTIONS, EmbeddingModel, ApiKeyEntry, ThinkingLevel, isElementalGeminiModel } from './settings';
import { getKeyRawSuccessRate, getKeyStatusBadge, maskApiKey } from './KeyManager';
import { renderTaxonomyView, renderRubricatorView } from './settings-editors';
import { renderMagicOrganizeView, renderPromptsView } from './settings-views';

export type TaxonomyView = 'contentTypes' | 'statuses' | 'projects' | 'qualityScale' | 'tags';

export class VaultCortexSettingTab extends PluginSettingTab {
    plugin: VaultCortex;
    activeTab: string = '✨ Magic Organize';

    public activeTaxonomyTab: TaxonomyView = 'contentTypes';
    public discoveredTerms: Map<TaxonomyView, Map<string, number>> = new Map([
        ['contentTypes', new Map()], ['statuses', new Map()], ['projects', new Map()], ['tags', new Map()],
    ]);

    constructor(app: App, plugin: VaultCortex) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();
        this.containerEl.closest('.modal')?.addClass('vait-settings-modal-wide');

        containerEl.createEl('h2', { text: 'Настройки Vault Cortex AI' });

        const tabContainer = containerEl.createDiv('vait-settings-tabs');
        const contentContainer = containerEl.createDiv('vait-settings-content');

        const mainTabs: Record<string, (el: HTMLElement) => void> = {
            '✨ Magic Organize': (el) => renderMagicOrganizeView(this, el),
            'Настройки': (el) => this.renderGeneralView(el),
            '⚙️ Таксономия (Advanced)': (el) => {
                const d1 = el.createEl('details'); d1.createEl('summary', { text: 'Словари (Теги, Классы)', cls: 'vait-adv-summary' }); renderTaxonomyView(this, d1);
                const d2 = el.createEl('details'); d2.createEl('summary', { text: 'Рубрикатор', cls: 'vait-adv-summary' }); renderRubricatorView(this, d2);
                const d3 = el.createEl('details'); d3.createEl('summary', { text: 'Промпты', cls: 'vait-adv-summary' }); renderPromptsView(this, d3);
            }
        };

        Object.keys(mainTabs).forEach(tabName => {
            const tabButton = tabContainer.createEl('button', { text: tabName, cls: 'vait-tab-button' });
            if (tabName === this.activeTab) { tabButton.addClass('active'); }
            tabButton.onClickEvent(() => { this.activeTab = tabName; this.display(); });
        });

        const activeContent = contentContainer.createDiv('vait-tab-content active');
        mainTabs[this.activeTab](activeContent);
    }

    onClose() {
        this.containerEl.closest('.modal')?.removeClass('vait-settings-modal-wide');
    }

    private renderGeneralView(containerEl: HTMLElement) {
        new Setting(containerEl)
            .setName('API Ключи (Gemini)')
            .setDesc('Управление ключами доступа к Google Gemini API')
            .addButton(button => {
                button.setButtonText('🔑 Управлять ключами').setCta().onClick(() => {
                    new ApiKeysModal(this.app, this.plugin, () => this.display()).open();
                });
            });

new Setting(containerEl)
    .setName('Модель для анализа')
    .setDesc('Массовый разбор заметок: теги, резюме, тип, статус, проект и оценка качества.')
    .addDropdown(dd => {
        const current = this.plugin.settings.modelRoles.enrichment;
        GEMINI_MODEL_OPTIONS.forEach(opt => dd.addOption(opt.id, opt.label));
        if (!GEMINI_MODEL_OPTIONS.some(opt => opt.id === current)) {
            dd.addOption(current, `${current} (Legacy)`);
        }
        dd.setValue(current)
            .onChange(async (value: GeminiModel) => {
                this.plugin.settings.modelRoles.enrichment = value;
                this.plugin.settings.requestsPerMinute = GEMINI_RATE_LIMITS[value] || 10;
                await this.plugin.saveSettings();
                this.display();
            });
    });

new Setting(containerEl)
    .setName('Модель для синтеза')
    .setDesc('Структура и обобщение: словари (Шаги 2.1/2.2), склейка тегов, названия кластеров и объединение заметок.')
    .addDropdown(dd => {
        const current = this.plugin.settings.modelRoles.synthesis;
        GEMINI_MODEL_OPTIONS.forEach(opt => dd.addOption(opt.id, opt.label));
        if (!GEMINI_MODEL_OPTIONS.some(opt => opt.id === current)) {
            dd.addOption(current, `${current} (Legacy)`);
        }
        dd.setValue(current)
            .onChange(async (value: GeminiModel) => {
                this.plugin.settings.modelRoles.synthesis = value;
                await this.plugin.saveSettings();
                this.display();
            });
    });

        new Setting(containerEl)
            .setName('✨ Автоматический Порядок (Auto-Pilot)')
            .setDesc('Плагин будет тихо и незаметно анализировать ваши заметки в фоне через 5 секунд после каждого редактирования. Забудьте про кнопки!')
            .addToggle(toggle => toggle.setValue(this.plugin.settings.autoOrganize).onChange(async (value) => {
                this.plugin.settings.autoOrganize = value;
                await this.plugin.saveSettings();
            }));

        const advancedDetails = containerEl.createEl('details', { cls: 'vait-advanced-settings' });
        advancedDetails.createEl('summary', { text: '⚙️ Продвинутые настройки (Данные, Токены, Лимиты)', cls: 'vait-adv-summary' });

        let rpmSetting: Setting;
        advancedDetails.createEl('h4', { text: 'Модели и лимиты' });
        rpmSetting = new Setting(advancedDetails).setName('Запросов в минуту (RPM)').addSlider(slider => slider.setLimits(1, 60, 1).setValue(this.plugin.settings.requestsPerMinute).setDynamicTooltip()
            .onChange(async (value) => { this.plugin.settings.requestsPerMinute = value; await this.plugin.saveSettings(); }));
        const showEnrichSampling = !isElementalGeminiModel(this.plugin.settings.modelRoles.enrichment);
        const showSynthSampling = !isElementalGeminiModel(this.plugin.settings.modelRoles.synthesis);

        new Setting(advancedDetails).setName('Макс. токенов ответа (анализ)').addText(text => text.setValue(String(this.plugin.settings.enrichmentGenerationConfig.maxOutputTokens))
            .onChange(async (value) => { this.plugin.settings.enrichmentGenerationConfig.maxOutputTokens = Number(value) || 8192; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails)
            .setName('Уровень размышлений (анализ)')
            .setDesc('«Авто» не отправляет thinking_level и убирает старое значение из data.json.')
            .addDropdown(dd => dd
                .addOption('', 'Авто (рекомендуется)')
                .addOption('low', 'Низкий (быстрее)')
                .addOption('medium', 'Средний')
                .addOption('high', 'Высокий (медленнее)')
                .setValue(this.plugin.settings.enrichmentGenerationConfig.thinking_level || '')
                .onChange(async (value: string) => {
                    if (!value) delete this.plugin.settings.enrichmentGenerationConfig.thinking_level;
                    else this.plugin.settings.enrichmentGenerationConfig.thinking_level = value as ThinkingLevel;
                    await this.plugin.saveSettings();
                }));
        if (showEnrichSampling) {
            new Setting(advancedDetails).setName('Температура (анализ)').setDesc('От 0 до 2. Меньше — точнее, больше — креативнее.').addSlider(slider => slider.setLimits(0, 2, 0.1).setValue(this.plugin.settings.enrichmentGenerationConfig.temperature ?? 0.5).setDynamicTooltip()
                .onChange(async (value) => { this.plugin.settings.enrichmentGenerationConfig.temperature = value; await this.plugin.saveSettings(); }));
            new Setting(advancedDetails).setName('Top P (анализ)').addSlider(slider => slider.setLimits(0, 1, 0.05).setValue(this.plugin.settings.enrichmentGenerationConfig.topP ?? 0.95).setDynamicTooltip()
                .onChange(async (value) => { this.plugin.settings.enrichmentGenerationConfig.topP = value; await this.plugin.saveSettings(); }));
        }

        new Setting(advancedDetails).setName('Макс. токенов ответа (синтез)').setDesc('Для дедупликации словарей ограничивается 16 384 токенами, чтобы снизить риск таймаутов.').addText(text => text.setValue(String(this.plugin.settings.synthesisGenerationConfig.maxOutputTokens))
            .onChange(async (value) => { this.plugin.settings.synthesisGenerationConfig.maxOutputTokens = Number(value) || 8192; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails)
            .setName('Уровень размышлений (синтез)')
            .setDesc('«Авто» не отправляет thinking_level и убирает старое значение из data.json.')
            .addDropdown(dd => dd
                .addOption('', 'Авто (рекомендуется)')
                .addOption('low', 'Низкий (быстрее)')
                .addOption('medium', 'Средний')
                .addOption('high', 'Высокий (медленнее)')
                .setValue(this.plugin.settings.synthesisGenerationConfig.thinking_level || '')
                .onChange(async (value: string) => {
                    if (!value) delete this.plugin.settings.synthesisGenerationConfig.thinking_level;
                    else this.plugin.settings.synthesisGenerationConfig.thinking_level = value as ThinkingLevel;
                    await this.plugin.saveSettings();
                }));
        if (showSynthSampling) {
            new Setting(advancedDetails).setName('Температура (синтез)').addSlider(slider => slider.setLimits(0, 2, 0.1).setValue(this.plugin.settings.synthesisGenerationConfig.temperature ?? 0.7).setDynamicTooltip()
                .onChange(async (value) => { this.plugin.settings.synthesisGenerationConfig.temperature = value; await this.plugin.saveSettings(); }));
            new Setting(advancedDetails).setName('Top P (синтез)').addSlider(slider => slider.setLimits(0, 1, 0.05).setValue(this.plugin.settings.synthesisGenerationConfig.topP ?? 0.95).setDynamicTooltip()
                .onChange(async (value) => { this.plugin.settings.synthesisGenerationConfig.topP = value; await this.plugin.saveSettings(); }));
        }
        new Setting(advancedDetails)
            .setName('Модель для эмбеддингов (Sense ID)')
            .setDesc('При смене модели пересчитайте Sense ID, чтобы векторы были в одном пространстве.')
            .addDropdown(dd => {
                EMBEDDING_MODEL_OPTIONS.forEach(opt => dd.addOption(opt.id, opt.label));
                dd.setValue(this.plugin.settings.embeddingModel)
                    .onChange(async (value: EmbeddingModel) => { this.plugin.settings.embeddingModel = value; await this.plugin.saveSettings(); });
            });
        const embStatusBox = advancedDetails.createDiv({ cls: 'vait-embedding-status-box', text: 'Загружаю статистику векторов...' });
        this.plugin.indexer.getEmbeddingStats().then((embStats) => {
            const warn = embStats.missingVectors > 0
                ? ` · ⚠️ Без вектора при наличии sense_id: ${embStats.missingVectors} (нажмите «Шаг 1.5» в Magic Organize)`
                : ' · Все ярлыки sense_id обеспечены векторами.';
            embStatusBox.setText(`Векторов в базе: ${embStats.withVector} из ${embStats.totalFiles} заметок${warn}`);
            if (embStats.missingVectors > 0) embStatusBox.addClass('is-warning');
        }).catch(() => { embStatusBox.setText('Не удалось прочитать статистику векторов.'); });

        advancedDetails.createEl('h4', { text: 'Обработка' });
        new Setting(advancedDetails).setName('Макс. размер пакета (символы)').addText(text => text.setValue(String(this.plugin.settings.maxBatchSizeInChars)).onChange(async (value) => { this.plugin.settings.maxBatchSizeInChars = Number(value) || 180000; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails).setName('Использовать словари при анализе').addToggle(toggle => toggle.setValue(this.plugin.settings.useTaxonomyInAnalysis).onChange(async (value) => { this.plugin.settings.useTaxonomyInAnalysis = value; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails).setName('Включать подпапки при анализе').addToggle(toggle => toggle.setValue(this.plugin.settings.analyzeSubfolders).onChange(async (value) => { this.plugin.settings.analyzeSubfolders = value; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails).setName('Пропускать обработанные файлы').addToggle(toggle => toggle.setValue(this.plugin.settings.skipProcessedFiles).onChange(async (value) => { this.plugin.settings.skipProcessedFiles = value; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails)
            .setName('Генерировать заголовки заметок')
            .setDesc('Для импорта (например, из Facebook), где вместо заголовка — первая строка. Заголовок приходит в том же запросе (0 лишних вызовов API), старое имя сохраняется в original_title, ссылки Obsidian обновляет сам.')
            .addToggle(toggle => toggle.setValue(Boolean(this.plugin.settings.generateAiTitles)).onChange(async (value) => {
                this.plugin.settings.generateAiTitles = value;
                await this.plugin.saveSettings();
            }));
        new Setting(advancedDetails).setName('Минимальный размер файла').addText(text => text.setValue(String(this.plugin.settings.minFileSize)).onChange(async (value) => { this.plugin.settings.minFileSize = Number(value) || 0; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails).setName('Исключенные папки').addTextArea(text => text.setValue(this.plugin.settings.excludeFolders.join(', ')).onChange(async (value) => { this.plugin.settings.excludeFolders = value.split(',').map(f => f.trim()).filter(Boolean); await this.plugin.saveSettings(); }));
        new Setting(containerEl)
            .setName('Очистка имён файлов (эмодзи и битые символы)')
            .setDesc('Безопасно убирает эмодзи и символы замены (\uFFFD) из имён заметок. При совпадении имён добавляется суффикс (2), внутренние ссылки Obsidian обновляет сам.')
            .addButton(btn => btn.setButtonText('🧹 Очистить имена файлов').onClick(async () => {
                await this.plugin.services.cleanFilenamesInVault();
            }));

        advancedDetails.createEl('h4', { text: 'Visual Note Browser' });
        new Setting(advancedDetails).setName('Заметок на странице').addSlider(slider => slider.setLimits(10, 200, 10).setValue(this.plugin.settings.browserNotesPerPage).setDynamicTooltip().onChange(async (value) => { this.plugin.settings.browserNotesPerPage = value; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails).setName('Сортировка по умолчанию').addDropdown(dropdown => dropdown
            .addOption('path', 'Путь файла').addOption('size', 'Размер').addOption('created', 'Дата создания')
            .addOption('modified', 'Дата изменения').addOption('quality_score', 'Качество')
            .setValue(this.plugin.settings.browserDefaultSortOrder).onChange(async (value: any) => { this.plugin.settings.browserDefaultSortOrder = value; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails).setName('Количество тематических столов (Кластеры)').addSlider(slider => slider.setLimits(5, 50, 1).setValue(this.plugin.settings.numberOfClusters).setDynamicTooltip().onChange(async (value) => { this.plugin.settings.numberOfClusters = value; await this.plugin.saveSettings(); }));

        advancedDetails.createEl('h4', { text: 'Отладка' });
        new Setting(advancedDetails).setName('Режим отладки (сохранять ответы ИИ)').addToggle(toggle => toggle.setValue(this.plugin.settings.debugModeEnabled).onChange(async (value) => { this.plugin.settings.debugModeEnabled = value; await this.plugin.saveSettings(); }));
        new Setting(advancedDetails)
            .setName('Хранить лог-файлы (дней)')
            .setDesc('Автоматически удалять лог-файлы старше указанного количества дней. 0 = хранить всегда.')
            .addSlider(slider => slider
                .setLimits(0, 30, 1)
                .setValue(this.plugin.settings.debugLogRetentionDays ?? 1)
                .setDynamicTooltip()
                .onChange(async (value) => { this.plugin.settings.debugLogRetentionDays = value; await this.plugin.saveSettings(); }));
    }
}


class ApiKeysModal extends Modal {
    constructor(app: App, private plugin: VaultCortex, private onSave: () => void) {
        super(app);
    }

    onOpen() {
        this.modalEl.addClass('vait-keys-modal');
        this.contentEl.empty();
        const { contentEl } = this;
        const now = Date.now();
        const keys = this.plugin.settings.apiKeys;
        const enabledKeys = keys.filter(k => k.enabled);
        const coolingCount = enabledKeys.filter(k => k.cooldownUntil && k.cooldownUntil > now).length;
        const bestKey = [...enabledKeys].sort((a, b) => (getKeyRawSuccessRate(b) ?? -1) - (getKeyRawSuccessRate(a) ?? -1))[0];
        const bestRate = bestKey ? getKeyRawSuccessRate(bestKey) : null;

        contentEl.createEl('h2', { text: 'Управление API ключами' });
        const summary = contentEl.createDiv({ cls: 'vait-keys-summary' });
        const bestText = bestKey && bestRate !== null ? ` · Лучший: ${bestKey.name} (${bestRate}%)` : '';
        const cooldownText = coolingCount > 0 ? ` · В паузе: ${coolingCount}` : '';
        summary.setText(`Активно: ${enabledKeys.length} из ${keys.length}${bestText}${cooldownText}. Плагин сам выбирает самые надёжные ключи, ставит сбойные на паузу и отключает нерабочие.`);

        const actions = contentEl.createDiv({ cls: 'vait-keys-toolbar' });
        new ButtonComponent(actions)
            .setButtonText('Добавить новый ключ')
            .setCta()
            .onClick(async () => {
                this.plugin.settings.apiKeys.push({
                    id: `key_${Date.now()}`,
                    name: `Ключ #${this.plugin.settings.apiKeys.length + 1}`,
                    key: '',
                    enabled: true,
                    successCount: 0,
                    failureCount: 0,
                    lastUsed: 0,
                });
                await this.plugin.saveSettings();
                this.onOpen();
            });

        new ButtonComponent(actions)
            .setButtonText('Сортировать по надёжности')
            .onClick(async () => {
                this.plugin.keyManager.sortKeysByHealth();
                await this.plugin.saveSettings();
                this.onOpen();
            });

        new ButtonComponent(actions)
            .setButtonText('Сбросить статистику')
            .onClick(async () => {
                await this.plugin.keyManager.resetStats();
                new Notice('Статистика и временные паузы ключей сброшены.');
                this.onOpen();
            });

        keys.forEach((apiKey, index) => {
            const card = contentEl.createDiv({ cls: 'vait-key-card' });
            const badge = getKeyStatusBadge(apiKey, now);

            const header = card.createDiv({ cls: 'vait-key-card-header' });
            const titleGroup = header.createDiv({ cls: 'vait-key-title-group' });
            titleGroup.createSpan({ text: apiKey.name || `Ключ #${index + 1}`, cls: 'vait-key-name' });
            titleGroup.createSpan({ text: maskApiKey(apiKey.key), cls: 'vait-key-mask' });
            titleGroup.createSpan({ text: badge.label, cls: `vait-key-badge is-${badge.kind}` });

            const toggleWrap = header.createDiv({ cls: 'vait-key-toggle' });
            new Setting(toggleWrap).addToggle(toggle => {
                toggle.setValue(apiKey.enabled)
                    .setTooltip('Включить/выключить ключ')
                    .onChange(async (value) => {
                        apiKey.enabled = value;
                        if (value) {
                            apiKey.consecutiveFailures = 0;
                            delete apiKey.cooldownUntil;
                            delete apiKey.autoDisabledReason;
                        }
                        await this.plugin.saveSettings();
                        this.onOpen();
                    });
            });

            const streak = apiKey.consecutiveFailures || 0;
            const rate = getKeyRawSuccessRate(apiKey);
            const rateLabel = rate !== null ? ` | Успешность: ${rate}%` : '';
            const statsText = `Успешно: ${apiKey.successCount || 0} | Ошибок: ${apiKey.failureCount || 0} | Подряд: ${streak}${rateLabel}`;
            card.createDiv({ text: statsText, cls: 'vait-key-stats' });

            if (apiKey.autoDisabledReason) {
                card.createDiv({ text: `Причина отключения: ${apiKey.autoDisabledReason}`, cls: 'vait-key-reason' });
            } else if (apiKey.lastError) {
                card.createDiv({ text: `Последняя ошибка: ${apiKey.lastError}`, cls: 'vait-key-last-error' });
            }

            const controls = card.createDiv({ cls: 'vait-key-controls' });
            const nameInput = controls.createEl('input', { type: 'text', cls: 'vait-key-name-input' });
            nameInput.placeholder = 'Название ключа';
            nameInput.value = apiKey.name;
            nameInput.onchange = async () => {
                apiKey.name = nameInput.value;
                await this.plugin.saveSettings();
                this.onOpen();
            };

            const keyWrapper = controls.createDiv('key-input-wrapper');
            const keyInput = keyWrapper.createEl('input', { type: 'password', cls: 'vait-key-secret-input' });
            keyInput.value = apiKey.key;
            keyInput.placeholder = 'AIza...';
            keyInput.onchange = async () => {
                apiKey.key = keyInput.value.trim();
                await this.plugin.saveSettings();
                this.onOpen();
            };

            const toggleVisibility = new ButtonComponent(keyWrapper);
            toggleVisibility.setIcon('eye').setTooltip('Показать/скрыть ключ')
                .onClick(() => {
                    if (keyInput.type === 'password') {
                        keyInput.type = 'text';
                        toggleVisibility.setIcon('eye-off');
                    } else {
                        keyInput.type = 'password';
                        toggleVisibility.setIcon('eye');
                    }
                });

            const deleteBtn = new ButtonComponent(controls);
            deleteBtn.setIcon('trash').setTooltip('Удалить ключ')
                .onClick(async () => {
                    this.plugin.settings.apiKeys.splice(index, 1);
                    await this.plugin.saveSettings();
                    this.onOpen();
                });
        });
    }

    onClose() {
        this.contentEl.empty();
        this.onSave();
    }
}
