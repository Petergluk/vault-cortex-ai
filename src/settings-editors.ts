// vault-cortex-ai/src/settings-editors.ts
// v2.1.0 @ 2025-11-21 16:00:00

/**
 * @file settings-editors.ts
 * @description Contains the rendering logic for complex UI editors within the settings tab, such as the Taxonomy and Rubricator managers.
 * @module settings-editors
 * 
 * @changelog
 * - 2.1.0 (2025-11-21): [UX/FEATURE] Added a contextual "Запустить AI-Унификацию" button directly within the taxonomy view to improve user workflow.
 * - 2.0.0 (2025-11-19): [REFACTOR/UX] Replaced all synchronous `confirm()` with asynchronous `UXDialogs.confirm()` for a non-blocking UI experience.
 * - 1.9.0 (2025-11-18): [FEATURE/UX] Replaced all synchronous `confirm()` with asynchronous `UXDialogs.confirm()` to improve UI responsiveness and maintain consistency.
 */

import { Logger } from './utils/logger';
import { App, Setting, Modal, Notice, parseYaml } from 'obsidian';
import { VaultCortexSettingTab, TaxonomyView } from './settings-ui';
import { DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS, DEFAULT_QUALITY_SCALE, DictionaryItem } from './defaults';
import { FilePatcher, PatchableField } from './FilePatcher';
import { UXDialogs } from './utils/UXDialogs';

export class TagMergeModeModal extends Modal {
    onSubmit: (config: { autoApply: boolean, passes: number, deleteSingletons: boolean }) => void;

    constructor(app: App, onSubmit: (config: { autoApply: boolean, passes: number, deleteSingletons: boolean }) => void) {
        super(app);
        this.onSubmit = onSubmit;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();

        let autopilotPasses = 2;
        let deleteSingletons = false;

        contentEl.createEl('h2', { text: 'Выберите режим слияния тегов' });
        contentEl.createEl('p', { text: 'Как Cortex AI должен поступить с найденными синонимами и опечатками?' });

        const manualBtn = contentEl.createEl('button', {
            text: '🧐 Ручной контроль',
            cls: 'mod-cta'
        });
        manualBtn.style.width = '100%';
        manualBtn.style.marginBottom = '10px';
        manualBtn.style.display = 'block';
        contentEl.createEl('p', {
            text: 'AI предложит группы синонимов в дашборде. Вы сможете вручную просмотреть каждую группу, удалить ошибочные теги и только потом подтвердить слияние. (1 проход AI)',
            cls: 'setting-item-description'
        });

        contentEl.createEl('hr');
        contentEl.createEl('h3', { text: 'Настройки Автопилота' });

        new Setting(contentEl)
            .setName('Количество проходов AI')
            .setDesc('Чем больше проходов, тем глубже поиск синонимов (AI "доучивается" на уплотненном списке).')
            .addSlider(slider => slider.setLimits(1, 4, 1).setValue(autopilotPasses).setDynamicTooltip().onChange(v => autopilotPasses = v));

        new Setting(contentEl)
            .setName('Удалять одиночные теги')
            .setDesc('ВНИМАНИЕ: После завершения всех проходов слияния безвозвратно удалить теги, которые встречаются только 1 раз.')
            .addToggle(toggle => toggle.setValue(deleteSingletons).onChange(v => deleteSingletons = v));

        const autoBtn = contentEl.createEl('button', {
            text: '🚀 Запустить Автопилот',
            cls: 'mod-warning'
        });
        autoBtn.style.width = '100%';
        autoBtn.style.marginTop = '15px';
        autoBtn.style.marginBottom = '10px';
        autoBtn.style.display = 'block';
        contentEl.createEl('p', {
            text: 'AI автоматически заменит дубликаты во всех файлах хранилища.',
            cls: 'setting-item-description'
        });

        manualBtn.onclick = () => {
            this.close();
            this.onSubmit({ autoApply: false, passes: 1, deleteSingletons: false });
        };

autoBtn.onclick = async () => {
  if (deleteSingletons) {
    const confirmed = await UXDialogs.confirm(this.app, 'Удаление одиночных тегов', 'Вы уверены, что хотите УДАЛИТЬ все одиночные теги после слияния? Это может затронуть множество уникальных тегов.', true);
    if (!confirmed) return;
  }
  this.close();
  this.onSubmit({ autoApply: true, passes: autopilotPasses, deleteSingletons: deleteSingletons });
};
    }

    onClose() {
        const { contentEl } = this;
        contentEl.empty();
    }
}

export async function discoverTerms(tab: VaultCortexSettingTab) {
    const frag = document.createDocumentFragment();
    const wrapper = frag.createEl('div', { cls: 'vcai-loading-notice' });
    wrapper.createEl('span', { cls: 'vcai-spinner' });
    wrapper.createEl('span', { text: 'Сканирую хранилище для поиска терминов и подсчета файлов...' });
    const notice = new Notice(frag, 0);

    try {
        const termCounts = await tab.plugin.indexer.getTaxonomyTermCounts();

        const discovered: Map<TaxonomyView, Map<string, number>> = new Map([
            ['contentTypes', new Map()], ['statuses', new Map()], ['projects', new Map()], ['tags', new Map()],
        ]);

        const settings = tab.plugin.settings;
        const acceptedContentTypes = new Set(settings.contentTypes.map(item => item.name));
        const acceptedStatuses = new Set(settings.statuses.map(item => item.name));
        const acceptedProjects = new Set(settings.projects.map(item => item.name));

        termCounts.get('contentTypes')?.forEach((count, term) => {
            if (!acceptedContentTypes.has(term)) {
                discovered.get('contentTypes')?.set(term, count);
            }
        });
        termCounts.get('statuses')?.forEach((count, term) => {
            if (!acceptedStatuses.has(term)) {
                discovered.get('statuses')?.set(term, count);
            }
        });
        termCounts.get('projects')?.forEach((count, term) => {
            if (!acceptedProjects.has(term)) {
                discovered.get('projects')?.set(term, count);
            }
        });

        termCounts.get('tags')?.forEach((count, term) => {
            discovered.get('tags')?.set(term, count);
        });

        tab.discoveredTerms.set('contentTypes', discovered.get('contentTypes')!);
        tab.discoveredTerms.set('statuses', discovered.get('statuses')!);
        tab.discoveredTerms.set('projects', discovered.get('projects')!);
        tab.discoveredTerms.set('tags', discovered.get('tags')!);

        const typesCount = discovered.get('contentTypes')!.size;
        const statsCount = discovered.get('statuses')!.size;
        const projCount = discovered.get('projects')!.size;
        const tagsCount = discovered.get('tags')!.size;

        new Notice(`Обновлено:\nТипы: ${typesCount}\nСтатусы: ${statsCount}\nПроекты: ${projCount}\nТеги: ${tagsCount}`);
    } catch (e) {
        Logger.error("Error in discoverTerms:", e);
        new Notice("Ошибка при сканировании хранилища.");
    } finally {
        notice.hide();
    }
}


export function renderTaxonomyView(tab: VaultCortexSettingTab, containerEl: HTMLElement) {
    const tabContainer = containerEl.createDiv('vait-settings-tabs');
    const tableContainer = containerEl.createDiv('vait-taxonomy-table-container');

    const tabs: Record<string, TaxonomyView> = {
        'Типы контента': 'contentTypes', 'Статусы': 'statuses', 'Проекты': 'projects', 'Теги (Слияние)': 'tags', 'Шкала качества': 'qualityScale'
    };

    Object.entries(tabs).forEach(([tabName, key]) => {
        const tabButton = tabContainer.createEl('button', { text: tabName, cls: 'vait-tab-button' });
        if (tab.activeTaxonomyTab === key) { tabButton.addClass('active'); }
        tabButton.onClickEvent(() => {
            tab.activeTaxonomyTab = key;
            renderTaxonomyTable(tab, tableContainer);
            tabContainer.findAll('.vait-tab-button').forEach(btn => btn.removeClass('active'));
            tabButton.addClass('active');
        });
    });

    renderTaxonomyTable(tab, tableContainer);
}

function renderTaxonomyTable(tab: VaultCortexSettingTab, container: HTMLElement) {
    container.empty();
    if (tab.activeTaxonomyTab === 'qualityScale') {
        renderQualityScaleTable(tab, container);
    } else if (tab.activeTaxonomyTab === 'tags') {
        renderTagsMergeTable(tab, container);
    } else {
        renderDictionaryTable(tab, container);
    }
}

function renderDictionaryTable(tab: VaultCortexSettingTab, container: HTMLElement) {
    const key = tab.activeTaxonomyTab as 'contentTypes' | 'statuses' | 'projects';
    const dictionary = tab.plugin.settings[key];
    const discovered = tab.discoveredTerms.get(key) || new Map<string, number>();
    const pendingReview = tab.plugin.settings.pendingTaxonomyReview?.[key] || [];
    const field: PatchableField = key === 'contentTypes' ? 'content_type' : key === 'statuses' ? 'status' : 'project';

    if (pendingReview.length > 0) {
        const pendingContainer = container.createDiv({ cls: 'vait-pending-review-section' });
        pendingContainer.style.border = '2px solid var(--interactive-accent)';
        pendingContainer.style.padding = '10px';
        pendingContainer.style.marginBottom = '20px';
        pendingContainer.style.borderRadius = '8px';

        pendingContainer.createEl('h3', { text: 'Шаг 2.1: Ожидает проверки (Слитые дубли)', cls: 'vait-pending-title' });
        pendingContainer.createEl('p', { text: 'Эти термины были очищены от мусора и опечаток. Вы можете отредактировать их названия или удалить лишние. Когда закончите, нажмите "Сгенерировать описания (Шаг 2.2)" внизу.' });

        const pt = pendingContainer.createEl('table', { cls: 'taxonomy-manager-table' });
        const pHead = pt.createTHead().createEl('tr');
        pHead.createEl('th', { text: 'Термин (Редактируемо)', cls: 'col-name' });
        pHead.createEl('th', { text: 'Вхождений', cls: 'col-desc' });
        pHead.createEl('th', { text: 'Действия', cls: 'col-actions' });

        const pBody = pt.createTBody();
        pendingReview.forEach((item, index) => {
            const row = pBody.createEl('tr');
            const nameCell = row.createEl('td', { cls: 'col-name' });
            const div = nameCell.createDiv({ text: item.name });
            div.contentEditable = "true";
            div.onblur = async () => { const newName = div.innerText.trim(); if (pendingReview[index].name !== newName) { pendingReview[index].name = newName; await tab.plugin.saveSettings(); } };

            row.createEl('td', { text: `${item.count} файлов`, cls: 'col-desc' });

            const actions = row.createEl('td', { cls: 'col-actions' });
            actions.createEl('button', { text: '🗑️ Удалить' }).onClickEvent(async () => {
                pendingReview.splice(index, 1);
                await tab.plugin.saveSettings();
                renderDictionaryTable(tab, container);
            });
        });

        const pFooter = pendingContainer.createDiv({ cls: 'taxonomy-manager-footer' });
        new Setting(pFooter)
            .setName('Сгенерировать описания')
            .setDesc('Отправить этот утвержденный список обратно в AI для генерации финальных описаний на основе контекста заметок.')
            .addButton(btn => btn.setButtonText('Запустить Шаг 2.2').setCta().onClick(async () => {
                await tab.plugin.services.runTaxonomyDescriptionGeneration(key);
                tab.display();
            }));
    }

    container.createEl('h3', { text: 'Текущий Словарь' });
    const table = container.createEl('table', { cls: 'taxonomy-manager-table' });
    const thead = table.createTHead();
    const headerRow = thead.createEl('tr');
    headerRow.createEl('th', { text: 'Название', cls: 'col-name' });
    headerRow.createEl('th', { text: 'Описание', cls: 'col-desc' });
    headerRow.createEl('th', { text: 'Действия', cls: 'col-actions' });

    const tbody = table.createTBody();

    dictionary.forEach((item, index) => {
        const row = tbody.createEl('tr');
        row.dataset.term = item.name;
        row.dataset.termType = 'accepted';

        row.addEventListener('dragover', (e) => { e.preventDefault(); row.addClass('drag-over'); });
        row.addEventListener('dragleave', () => row.removeClass('drag-over'));
        row.addEventListener('drop', async (e) => {
            e.preventDefault();
            row.removeClass('drag-over');
            const oldTerm = e.dataTransfer?.getData('text/plain');
            const newTerm = row.dataset.term;
            if (!oldTerm || !newTerm || oldTerm === newTerm) return;

            await tab.plugin.services.replaceTaxonomyTerm(field, oldTerm, newTerm);
            tab.discoveredTerms.get(key)?.delete(oldTerm);
            renderDictionaryTable(tab, container);
        });

        const createCell = (text: string, cellKey: 'name' | 'description') => {
            const cell = row.createEl('td', { cls: `col-${cellKey}` });
            const div = cell.createDiv({ text });
            div.contentEditable = "true";
            div.onblur = async () => { const newValue = div.innerText.trim(); if (dictionary[index][cellKey] !== newValue) { dictionary[index][cellKey] = newValue; await tab.plugin.saveSettings(); } };
        };
        createCell(item.name, 'name');
        createCell(item.description, 'description');

        const actionsCell = row.createEl('td', { cls: 'col-actions' });
        actionsCell.createEl('button', { text: '🗑️' }).onClickEvent(async () => {
            if (await UXDialogs.confirm(tab.app, 'Удаление элемента', `Вы уверены, что хотите удалить "${item.name}"? Это удалит термин из словаря, но не из файлов.`, true)) {
                dictionary.splice(index, 1);
                await tab.plugin.saveSettings();
                renderDictionaryTable(tab, container);
            }
        });
    });

    if (pendingReview.length === 0) {
        Array.from(discovered.entries()).sort((a, b) => a[0].localeCompare(b[0])).forEach(([term, count]) => {
            const row = tbody.createEl('tr', { cls: 'discovered-term' });
            row.draggable = true;
            row.addEventListener('dragstart', (e) => { if (e.dataTransfer) e.dataTransfer.setData('text/plain', term); });

            row.createEl('td', { text: term, cls: 'col-name' });
            row.createEl('td', { text: `Найден в ${count} файлах`, cls: 'col-desc' });

            const actionsCell = row.createEl('td', { cls: 'col-actions' });
            actionsCell.createEl('button', { text: '✅ Принять' }).onClickEvent(async () => {
                dictionary.push({ name: term, description: "Новый термин из хранилища" });
                discovered.delete(term);
                await tab.plugin.saveSettings();
                renderDictionaryTable(tab, container);
            });
        });
    }

    const footer = container.createDiv({ cls: 'taxonomy-manager-footer' });

    new Setting(footer)
        .setName('Загрузить сырые термины')
        .setDesc('Загрузить все уникальные термины из метаданных файлов для их дальнейшей обработки.')
        .addButton(btn => btn.setButtonText('Загрузить термины из хранилища')
            .onClick(async () => {
                await discoverTerms(tab);
                renderDictionaryTable(tab, container);
            })
        );

    if (discovered.size > 0 && pendingReview.length === 0) {
        new Setting(footer)
            .setName('AI-Слияние дублей (Шаг 2.1)')
            .setDesc('Отправить эти сырые термины в AI для автоматической слейки опечаток и регистра. Без создания описаний.')
            .addButton(btn => btn.setButtonText('Очистить дубли (Шаг 2.1)')
                .setCta()
                .onClick(async () => {
                    await tab.plugin.services.runTaxonomyDeduplication(key);
                    tab.display();
                })
            );
    }

    new Setting(footer).addButton(btn => btn.setButtonText('Добавить новый элемент').onClick(async () => {
        tab.plugin.settings[key].push({ name: 'Новый элемент', description: 'Новое описание' });
        await tab.plugin.saveSettings();
        renderDictionaryTable(tab, container);
    })
    );
    new Setting(footer).setName('Сброс словарей').setDesc('Восстановить все стандартные словари (типы, статусы, проекты) к значениям по умолчанию.')
        .addButton(btn => btn.setButtonText('Сбросить словари').setWarning().onClick(async () => {
            if (await UXDialogs.confirm(tab.app, 'Сброс словарей', 'Вы уверены, что хотите сбросить все словари к стандартным? ВАШИ ИЗМЕНЕНИЯ БУДУТ УТЕРЯНЫ.', true)) {
                tab.plugin.settings.contentTypes = DEFAULT_CONTENT_TYPES;
                tab.plugin.settings.statuses = DEFAULT_STATUSES;
                tab.plugin.settings.projects = DEFAULT_PROJECTS;
                await tab.plugin.saveSettings();
                new Notice('Словари таксономии сброшены.');
                renderDictionaryTable(tab, container);
            }
        }));
}

function renderTagsMergeTable(tab: VaultCortexSettingTab, container: HTMLElement) {
    const tagsContainer = container.createDiv();

    const topControls = tagsContainer.createDiv({ cls: 'taxonomy-manager-footer vcai-tags-top-controls' });

    const currentChunkSize = tab.plugin.settings.tagMergeChunkSize ?? 2000;
    let valueBadgeEl: HTMLElement | null = null;

    const tagAiSetting = new Setting(topControls)
        .setName('Управление тегами (AI-Склейка)')
        .setDesc('Размер пачки тегов для AI: чем больше тегов отправляется за 1 раз, тем точнее поиск кросс-языковых дублей и опечаток.')
        .addSlider(slider => {
            slider
                .setLimits(100, 15000, 100)
                .setValue(currentChunkSize)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    if (valueBadgeEl) valueBadgeEl.setText(`${value} тегов`);
                    tab.plugin.settings.tagMergeChunkSize = value;
                    await tab.plugin.saveSettings();
                });
        })
        .addButton(btn => btn.setButtonText('Найти дубликаты тегов')
            .setCta()
            .onClick(async () => {
                new TagMergeModeModal(tab.app, async (autoApply) => {
                    await tab.plugin.services.runTagMerging(autoApply);
                    tab.display();
                }).open();
            })
        );
    tagAiSetting.settingEl.addClass('vcai-setting-stacked');
    const sliderEl = tagAiSetting.controlEl.querySelector('.slider');
    if (sliderEl && sliderEl.parentElement) {
        valueBadgeEl = tagAiSetting.controlEl.createSpan({ cls: 'vcai-slider-value', text: `${currentChunkSize} тегов` });
        sliderEl.insertAdjacentElement('afterend', valueBadgeEl);
    }

    const titleWrap = tagsContainer.createDiv({ cls: 'vcai-flex-row', text: '' });
    titleWrap.style.display = 'flex';
    titleWrap.style.justifyContent = 'space-between';
    titleWrap.style.alignItems = 'center';

    const h4 = titleWrap.createEl('h4', { text: 'Слияние Тегов вручную' });
    h4.style.margin = '0';

    // ДОБАВЛЕНЫ КНОПКИ ДЛЯ ПРОКРУТКИ!
    const scrollControls = titleWrap.createDiv();
    scrollControls.createEl('button', { text: '⬇️ В самый низ' }).onClickEvent(() => {
        const tableScroll = tagsContainer.querySelector('.taxonomy-manager-table');
        if (tableScroll) tableScroll.scrollIntoView({ behavior: 'smooth', block: 'end' });
    });
    tagsContainer.createEl('p', { text: 'Перетащите (Drag-and-Drop) тег с опечаткой на правильный тег, чтобы унифицировать его во всех файлах. Здесь отображаются все уникальные теги, найденные в вашем хранилище.' });

    const table = tagsContainer.createEl('table', { cls: 'taxonomy-manager-table' });
    const thead = table.createTHead();
    const headerRow = thead.createEl('tr');
    headerRow.createEl('th', { text: 'Тег (Старый)', cls: 'col-name' });
    headerRow.createEl('th', { text: 'Количество Файлов', cls: 'col-desc' });
    headerRow.createEl('th', { text: 'Действия', cls: 'col-actions' });

    const tbody = table.createTBody();
    const discovered = tab.discoveredTerms.get('tags') || new Map<string, number>();

    if (discovered.size === 0) {
        const emptyRow = tbody.createEl('tr', { cls: 'vcai-empty-row' });
        const emptyCell = emptyRow.createEl('td', {
            text: 'Список тегов пока не загружен — нажмите «Обновить список тегов» ниже.',
        });
        emptyCell.colSpan = 3;
    }

    Array.from(discovered.entries()).sort((a, b) => a[0].localeCompare(b[0])).forEach(([term, count]) => {
        const row = tbody.createEl('tr', { cls: 'discovered-tag' });
        row.dataset.term = term;
        row.draggable = true;
        row.dataset.termType = 'tag';

        row.addEventListener('dragstart', (e) => { if (e.dataTransfer) e.dataTransfer.setData('text/plain', term); });
        row.addEventListener('dragover', (e) => { e.preventDefault(); row.addClass('drag-over'); });
        row.addEventListener('dragleave', () => row.removeClass('drag-over'));
        row.addEventListener('drop', async (e) => {
            e.preventDefault();
            row.removeClass('drag-over');
            const oldTerm = e.dataTransfer?.getData('text/plain');
            const newTerm = row.dataset.term;
            if (!oldTerm || !newTerm || oldTerm === newTerm) return;

            await tab.plugin.services.replaceTaxonomyTerm('tags', oldTerm, newTerm);

            tab.discoveredTerms.get('tags')?.delete(oldTerm);
            tab.discoveredTerms.get('tags')?.delete(newTerm);

            new Notice('Теги унифицированы. Обновляю список...', 5000);
            await discoverTerms(tab);
            renderTaxonomyTable(tab, container);
        });

        const nameCell = row.createEl('td', { cls: 'col-name' });
        const nameDiv = nameCell.createDiv({ text: `#${term}` });
        nameDiv.contentEditable = 'true';

        nameDiv.onblur = async () => {
            let newTerm = nameDiv.innerText.trim();
            if (newTerm.startsWith('#')) newTerm = newTerm.substring(1);

            if (newTerm === term || !newTerm) {
                nameDiv.innerText = `#${term}`; // revert on cancel or empty
                return;
            }

            if (await UXDialogs.confirm(tab.app, 'Переименование тега', `Вы уверены, что хотите переименовать тег "#${term}" в "#${newTerm}" во всех файлах?`, true)) {
                await tab.plugin.services.replaceTaxonomyTerm('tags', term, newTerm, true);
                tab.discoveredTerms.get('tags')?.delete(term);
                tab.discoveredTerms.get('tags')?.set(newTerm, count); // Optimistic UI update
                renderTaxonomyTable(tab, container);
            } else {
                nameDiv.innerText = `#${term}`; // revert on cancel
            }
        };

        row.createEl('td', { text: `${count} файлов`, cls: 'col-desc' });

        const actionsCell = row.createEl('td', { cls: 'col-actions' });
        actionsCell.createEl('button', { text: '❌ Удалить' }).onClickEvent(async () => {
            if (await UXDialogs.confirm(tab.app, 'Удаление тега', `Вы уверены, что хотите удалить тег "#${term}" из всех файлов?`, true)) {
                await tab.plugin.services.replaceTaxonomyTerm('tags', term, '', true);
                tab.discoveredTerms.get('tags')?.delete(term);
                renderTaxonomyTable(tab, container);
            }
        });
    });

    const footer = tagsContainer.createDiv({ cls: 'taxonomy-manager-footer' });

    const bottomScrollControls = footer.createDiv();
    bottomScrollControls.style.marginBottom = '10px';
    bottomScrollControls.createEl('button', { text: '⬆️ Наверх' }).onClickEvent(() => {
        h4.scrollIntoView({ behavior: 'smooth' });
    });

    new Setting(footer)
        .setName('Загрузить Теги')
        .setDesc('Обновить список тегов из хранилища. Запустите после массовых изменений.')
        .addButton(btn => btn.setButtonText('Обновить список тегов')
            .onClick(async () => {
                await discoverTerms(tab);
                renderTaxonomyTable(tab, container);
            })
        );

    const singleUseTags = Array.from(discovered.entries()).filter(([_, count]) => count === 1).map(([term, _]) => term);
    if (singleUseTags.length > 0) {
        new Setting(footer)
            .setName('Очистка "мусорных" тегов')
            .setDesc(`Удалить все теги, которые встречаются в хранилище только 1 раз (сейчас таких тегов: ${singleUseTags.length}).`)
            .addButton(btn => btn.setButtonText('Удалить одиночные теги')
                .setWarning()
                .onClick(async () => {
                    if (await UXDialogs.confirm(tab.app, 'Массовое удаление тегов', `Найдено ${singleUseTags.length} тегов, которые встречаются всего в 1 файле.\n\nУверены, что хотите удалить их все из хранилища безвозвратно? Это действие обновит ${singleUseTags.length} файлов.`, true)) {
                        await tab.plugin.services.batchDeleteTaxonomyTerms('tags', singleUseTags);
                        singleUseTags.forEach(term => tab.discoveredTerms.get('tags')?.delete(term));
                        renderTaxonomyTable(tab, container);
                    }
                })
            );
    }
}

function renderQualityScaleTable(tab: VaultCortexSettingTab, container: HTMLElement) {
    const table = container.createEl('table', { cls: 'taxonomy-manager-table' });
    const thead = table.createTHead();
    const headerRow = thead.createEl('tr');
    headerRow.createEl('th', { text: 'Уровень', cls: 'col-name' });
    headerRow.createEl('th', { text: 'Описание', cls: 'col-desc' });

    const tbody = table.createTBody();
    const qualityScaleItems: DictionaryItem[] = tab.plugin.settings.qualityScale;

    qualityScaleItems.forEach((item, index) => {
        const row = tbody.createEl('tr');

        const createCell = (text: string, key: 'name' | 'description') => {
            const cell = row.createEl('td', { cls: `col-${key}` });
            const div = cell.createDiv({ text });
            div.contentEditable = "true";
            div.onblur = async () => { const newValue = div.innerText.trim(); if (qualityScaleItems[index][key] !== newValue) { qualityScaleItems[index][key] = newValue; await tab.plugin.saveSettings(); } };
        };
        createCell(item.name, 'name');
        createCell(item.description, 'description');
    });

    const footer = container.createDiv({ cls: 'taxonomy-manager-footer' });
    new Setting(footer).setName('Сброс Шкалы Качества').setDesc('Восстановить стандартные критерии оценки качества.')
        .addButton(btn => btn.setButtonText('Сбросить к стандартной').setWarning()
            .onClick(async () => {
                if (await UXDialogs.confirm(tab.app, 'Сброс Шкалы Качества', 'Вы уверены, что хотите сбросить Шкалу Качества к стандартной?', true)) {
                    tab.plugin.settings.qualityScale = DEFAULT_QUALITY_SCALE;
                    await tab.plugin.saveSettings();
                    new Notice('Шкала Качества сброшена.');
                    renderQualityScaleTable(tab, container);
                }
            }));
}

export function renderRubricatorView(tab: VaultCortexSettingTab, containerEl: HTMLElement) {
    containerEl.createEl('h3', { text: 'Редактор Рубрикатора' });
    containerEl.createEl('p', { text: `Управляйте структурой папок, которую AI использует для предложений по категоризации. Текущая структура: "${tab.plugin.settings.rubricator?.name || 'Без имени'}"` });

    const treeContainer = containerEl.createDiv('vait-rubricator-tree');

    const render = () => {
        treeContainer.empty();
        const structure = tab.plugin.settings.rubricator?.structure;
        if (structure && Array.isArray(structure)) {
            structure.forEach((node: any, index: number) => {
                renderTreeItem(tab, treeContainer, node, structure, index, render);
            });
        }
    };

    render();

    const footer = containerEl.createDiv('vait-rubricator-footer');
    new Setting(footer)
        .setName('Предложить структуру по метаданным (AI)')
        .setDesc('Отправляет компактные метаданные всех заметок одним потоковым запросом и показывает дерево-предложение до сохранения.')
        .addButton(btn => btn.setButtonText('Сгенерировать структуру').setCta().onClick(async () => {
            await tab.plugin.services.generateRubricatorFromMetadata(() => tab.display());
        }));

    new Setting(footer)
        .setName('Импорт Рубрикатора')
        .setDesc('Заменить текущую структуру на эталонную из файла data/rubricator.yaml.')
        .addButton(btn => btn.setButtonText('Импортировать').onClick(async () => {
            const path = `${tab.plugin.manifest.dir}/data/rubricator.yaml`;
            if (!await tab.app.vault.adapter.exists(path)) { new Notice(`Файл не найден: ${path}.`); return; }
            try {
                const content = await tab.app.vault.adapter.read(path);
                const parsed = parseYaml(content);
                if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.structure)) {
                    throw new Error('Ожидается YAML-объект с массивом structure.');
                }
                tab.plugin.settings.rubricator = parsed;
                await tab.plugin.saveSettings();
                new Notice(`Структура "${parsed.name || 'Без имени'}" импортирована!`);
                tab.display();
            } catch (e) {
                const msg = (e as Error)?.message || String(e);
                new Notice(`Ошибка импорта rubricator.yaml: ${msg}`, 8000);
                Logger.error('Ошибка импорта rubricator.yaml:', e);
            }
        }));

    new Setting(footer)
        .setName('Сброс Рубрикатора')
        .setDesc('Очистить всю структуру рубрикатора.')
        .addButton(btn => btn.setButtonText('Сбросить').setWarning().onClick(async () => {
            if (await UXDialogs.confirm(tab.app, 'Сброс Рубрикатора', 'Вы уверены, что хотите полностью очистить структуру рубрикатора?', true)) {
                tab.plugin.settings.rubricator = { name: "Пустая структура", structure: [] };
                await tab.plugin.saveSettings();
                render();
            }
        }));
}

function renderTreeItem(tab: VaultCortexSettingTab, container: HTMLElement, node: any, parentArray: any[], index: number, renderCallback: () => void) {
    const itemEl = container.createDiv('vait-tree-item');
    if (index === parentArray.length - 1) {
        itemEl.addClass('is-last');
    }

    const contentEl = itemEl.createDiv('vait-tree-item-content');
    if (node.description) {
        contentEl.setAttribute('aria-label', node.description);
    }

    const hasChildren = node.subfolders && node.subfolders.length > 0;
    let childrenContainer: HTMLDivElement | null = null;

    const toggle = contentEl.createDiv({ cls: 'vait-tree-item-toggle' });
    if (hasChildren) {
        const isCollapsed = node.isCollapsed ?? false;
        toggle.addClass(isCollapsed ? 'is-collapsed' : 'is-expanded');
        toggle.onClickEvent(() => {
            node.isCollapsed = !node.isCollapsed;
            childrenContainer?.toggleClass('is-hidden', node.isCollapsed);
            toggle.toggleClass('is-expanded', !node.isCollapsed);
            toggle.toggleClass('is-collapsed', node.isCollapsed);
        });
    }

    const nameEl = contentEl.createSpan({ cls: 'vait-tree-item-name' });
    const nameText = nameEl.createSpan({ text: node.folder });
    nameText.contentEditable = "true";
    nameText.onblur = async () => { const newFolder = nameText.innerText.trim(); if (node.folder !== newFolder) { node.folder = newFolder; await tab.plugin.saveSettings(); } };

    if (node.description) {
        nameEl.createSpan({ text: `(${node.description})`, cls: 'vait-tree-item-description' });
    }

    const actionsEl = contentEl.createDiv('vait-tree-item-actions');

    actionsEl.createEl('button', { text: '+' }).onClickEvent(async () => {
        if (!node.subfolders) node.subfolders = [];
        node.subfolders.push({ folder: 'Новая папка', description: '' });
        await tab.plugin.saveSettings();
        renderCallback();
    });

    actionsEl.createEl('button', { text: '✏️' }).onClickEvent(() => {
        new RubricatorNodeEditModal(tab.app, node, async () => {
            await tab.plugin.saveSettings();
            renderCallback();
        }).open();
    });

    actionsEl.createEl('button', { text: '🗑️' }).onClickEvent(async () => {
        if (await UXDialogs.confirm(tab.app, 'Удаление папки', `Удалить папку "${node.folder}" и все вложенные?`, true)) {
            parentArray.splice(index, 1);
            await tab.plugin.saveSettings();
            renderCallback();
        }
    });

    if (hasChildren) {
        childrenContainer = itemEl.createDiv('vait-tree-children');
        if (node.isCollapsed) {
            childrenContainer.addClass('is-hidden');
        }
        node.subfolders.forEach((child: any, childIndex: number) => {
            renderTreeItem(tab, childrenContainer, child, node.subfolders, childIndex, renderCallback);
        });
    }
}

class RubricatorNodeEditModal extends Modal {
    constructor(app: App, private node: any, private onSave: () => Promise<void>) { super(app); }
    onOpen() {
        const { contentEl } = this;
        contentEl.createEl('h2', { text: `Редактировать: ${this.node.folder}` });

        new Setting(contentEl)
            .setName('Описание')
            .setClass('vait-textarea-full-width')
            .addTextArea(text => {
                text.setValue(this.node.description || '')
                    .setPlaceholder('Краткое описание назначения папки...')
                    .onChange(v => this.node.description = v);
                text.inputEl.rows = 4;
            });

        new Setting(contentEl).addButton(btn => btn.setButtonText('Сохранить').setCta().onClick(async () => {
            await this.onSave();
            this.close();
        }));
    }
    onClose() { this.contentEl.empty(); }
}
