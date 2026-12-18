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

import { App, Setting, Modal, Notice, parseYaml } from 'obsidian';
import { VaultCortexSettingTab, TaxonomyView } from './settings-ui';
import { DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS, DEFAULT_QUALITY_SCALE, DictionaryItem } from './defaults';
import { FilePatcher, PatchableField } from './FilePatcher';
import { UXDialogs } from './utils/UXDialogs';


export async function discoverTerms(tab: VaultCortexSettingTab) {
    const notice = new Notice('Сканирую хранилище для поиска терминов и подсчета файлов...', 0);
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
    
    notice.hide();
    const totalFound = discovered.get('contentTypes')!.size + discovered.get('statuses')!.size + discovered.get('projects')!.size + discovered.get('tags')!.size;
    new Notice(`Найдено ${totalFound} уникальных терминов и тегов, готовых к унификации.`);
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
    const table = container.createEl('table', { cls: 'taxonomy-manager-table' });
    const thead = table.createTHead();
    const headerRow = thead.createEl('tr');
    headerRow.createEl('th', { text: 'Название', cls: 'col-name' });
    headerRow.createEl('th', { text: 'Описание', cls: 'col-desc' });
    headerRow.createEl('th', { text: 'Действия', cls: 'col-actions' });

    const tbody = table.createTBody();
    const key = tab.activeTaxonomyTab as 'contentTypes' | 'statuses' | 'projects';
    const dictionary = tab.plugin.settings[key];
    const discovered = tab.discoveredTerms.get(key) || new Map<string, number>();
    
    const field: PatchableField = key === 'contentTypes' ? 'content_type' : key === 'statuses' ? 'status' : 'project';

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
            div.onblur = async () => { if (dictionary[index][cellKey] !== div.innerText) { dictionary[index][cellKey] = div.innerText; await tab.plugin.saveSettings(); }};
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

    Array.from(discovered.entries()).sort((a, b) => b[1] - a[1]).forEach(([term, count]) => {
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
    
    const footer = container.createDiv({cls: 'taxonomy-manager-footer'});

    new Setting(footer)
        .setName('Загрузить сырые термины')
        .setDesc('Загрузить все уникальные термины из метаданных файлов для их дальнейшей обработки.')
        .addButton(btn => btn.setButtonText('Загрузить термины из хранилища')
            .onClick(async () => {
                await discoverTerms(tab);
                renderDictionaryTable(tab, container);
            })
        );
    
    if (discovered.size > 0) {
        new Setting(footer)
            .setName('AI-Унификация')
            .setDesc('Отправить эти сырые термины в AI для автоматической группировки, очистки и создания унифицированных словарей.')
            .addButton(btn => btn.setButtonText('Запустить AI-Унификацию (Шаг 2)')
                .setCta()
                .onClick(async () => {
                    await tab.plugin.services.runTaxonomyUnification();
                    tab.discoveredTerms.get(key)?.clear();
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
    tagsContainer.createEl('h4', { text: 'Слияние Тегов' });
    tagsContainer.createEl('p', { text: 'Перетащите (Drag-and-Drop) тег с опечаткой на правильный тег, чтобы унифицировать его во всех файлах. Здесь отображаются все уникальные теги, найденные в вашем хранилище.' });

    const table = tagsContainer.createEl('table', { cls: 'taxonomy-manager-table' });
    const thead = table.createTHead();
    const headerRow = thead.createEl('tr');
    headerRow.createEl('th', { text: 'Тег (Старый)', cls: 'col-name' });
    headerRow.createEl('th', { text: 'Количество Файлов', cls: 'col-desc' });
    headerRow.createEl('th', { text: 'Действия', cls: 'col-actions' });

    const tbody = table.createTBody();
    const discovered = tab.discoveredTerms.get('tags') || new Map<string, number>();

    Array.from(discovered.entries()).sort((a, b) => b[1] - a[1]).forEach(([term, count]) => {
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
        
        row.createEl('td', { text: `#${term}`, cls: 'col-name' });
        row.createEl('td', { text: `${count} файлов`, cls: 'col-desc' });
        
        const actionsCell = row.createEl('td', { cls: 'col-actions' });
        actionsCell.createEl('button', { text: '❌ Удалить' }).onClickEvent(async () => {
            if (await UXDialogs.confirm(tab.app, 'Удаление тега', `Вы уверены, что хотите удалить тег "#${term}" из всех файлов?`, true)) {
                await tab.plugin.services.replaceTaxonomyTerm('tags', term, ''); 
                tab.discoveredTerms.get('tags')?.delete(term);
                renderTaxonomyTable(tab, container);
            }
        });
    });

    const footer = tagsContainer.createDiv({cls: 'taxonomy-manager-footer'});
    new Setting(footer)
        .setName('Загрузить Теги')
        .setDesc('Обновить список тегов из хранилища. Запустите после массовых изменений.')
        .addButton(btn => btn.setButtonText('Обновить список тегов')
            .onClick(async () => {
                await discoverTerms(tab);
                renderTaxonomyTable(tab, container);
            })
        );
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
            div.onblur = async () => { if (qualityScaleItems[index][key] !== div.innerText) { qualityScaleItems[index][key] = div.innerText; await tab.plugin.saveSettings(); }};
        };
        createCell(item.name, 'name');
        createCell(item.description, 'description');
    });
    
    const footer = container.createDiv({cls: 'taxonomy-manager-footer'});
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
        .setName('Импорт Рубрикатора')
        .setDesc('Заменить текущую структуру на эталонную из файла data/rubricator.yaml.')
        .addButton(btn => btn.setButtonText('Импортировать').onClick(async () => {
             const path = `${tab.plugin.manifest.dir}/data/rubricator.yaml`;
             if (!await tab.app.vault.adapter.exists(path)) { new Notice(`Файл не найден: ${path}.`); return; }
             try {
                 const content = await tab.app.vault.adapter.read(path);
                 tab.plugin.settings.rubricator = parseYaml(content);
                 await tab.plugin.saveSettings();
                 new Notice(`Структура "${tab.plugin.settings.rubricator.name}" импортирована!`);
                 tab.display();
             } catch (e) { new Notice('Ошибка парсинга rubricator.yaml.'); console.error(e); }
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
    nameText.onblur = async () => { if (node.folder !== nameText.innerText) { node.folder = nameText.innerText; await tab.plugin.saveSettings(); }};
    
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
        const subContainer = itemEl.createDiv('vait-tree-children');
        childrenContainer = subContainer;
        if (node.isCollapsed) {
            subContainer.addClass('is-hidden');
        }
        node.subfolders.forEach((child: any, childIndex: number) => {
            renderTreeItem(tab, subContainer, child, node.subfolders, childIndex, renderCallback);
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
