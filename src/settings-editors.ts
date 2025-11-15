// vault-cortex-ai/src/settings-editors.ts
// v1.2.2 @ 2025-11-14 23:00:00

/**
 * @file settings-editors.ts
 * @description Contains the rendering logic for complex UI editors within the settings tab, such as the Taxonomy and Rubricator managers.
 * @module settings-editors
 * 
 * @changelog
 * - 1.2.2 (2025-11-14): [UX] Reworked Rubricator editor to display as a classic, collapsible folder tree with connector lines for a more intuitive user experience.
 * - 1.2.1 (2025-11-14): [UX/FIX] Added a specific CSS class to the textarea setting in the Rubricator edit modal to ensure it expands to full width, correcting the narrow layout bug.
 * - 1.2.0 (2025-11-14): [UX] Removed icon rendering/editing from Rubricator. Added visible descriptions next to folder names with a tooltip for long text. Improved text area size in the edit modal.
 */

import { App, Setting, Modal, Notice, parseYaml, stringifyYaml } from 'obsidian';
import { VaultCortexSettingTab } from './settings-ui';
import { DEFAULT_SETTINGS } from './settings';
import { DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS, DEFAULT_QUALITY_SCALE, DictionaryItem } from './defaults';

type TaxonomyView = 'contentTypes' | 'statuses' | 'projects' | 'qualityScale';

export function renderTaxonomyView(tab: VaultCortexSettingTab, containerEl: HTMLElement) {
    const tabContainer = containerEl.createDiv('vait-settings-tabs');
    const tableContainer = containerEl.createDiv('vait-taxonomy-table-container');

    const tabs: Record<string, TaxonomyView> = {
        'Типы контента': 'contentTypes', 'Статусы': 'statuses', 'Проекты': 'projects', 'Качество': 'qualityScale'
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
    } else {
        renderDictionaryTable(tab, container);
    }
}

function renderDictionaryTable(tab: VaultCortexSettingTab, container: HTMLElement) {
    const table = container.createEl('table', { cls: 'taxonomy-manager-table' });
    const thead = table.createTHead();
    const headerRow = thead.createEl('tr');
    headerRow.createEl('th', { text: 'ID', cls: 'col-id' });
    headerRow.createEl('th', { text: 'Название', cls: 'col-name' });
    headerRow.createEl('th', { text: 'Описание', cls: 'col-desc' });
    headerRow.createEl('th', { text: 'Действия', cls: 'col-actions' });

    const tbody = table.createTBody();
    const dictionary = tab.plugin.settings[tab.activeTaxonomyTab as 'contentTypes' | 'statuses' | 'projects'];

    dictionary.forEach((item, index) => {
        const row = tbody.createEl('tr');
        row.createEl('td', { text: item.id, cls: 'col-id' });
        const createCell = (text: string, key: 'name' | 'description') => {
            const cell = row.createEl('td', { cls: `col-${key}` });
            const div = cell.createDiv({ text });
            div.contentEditable = "true";
            div.onblur = async () => { if (dictionary[index][key] !== div.innerText) { dictionary[index][key] = div.innerText; await tab.plugin.saveSettings(); }};
        };
        createCell(item.name, 'name');
        createCell(item.description, 'description');

        const actionsCell = row.createEl('td', { cls: 'col-actions' });
        actionsCell.createEl('button', { text: '🗑️' }).onClickEvent(async () => {
            if (confirm(`Вы уверены, что хотите удалить "${item.name}"?`)) { dictionary.splice(index, 1); await tab.plugin.saveSettings(); renderDictionaryTable(tab, container); }
        });
    });
    
    const footer = container.createDiv({cls: 'taxonomy-manager-footer'});
    new Setting(footer).addButton(btn => btn.setButtonText('Добавить новый элемент').setCta()
        .onClick(async () => {
            const key = tab.activeTaxonomyTab as 'contentTypes' | 'statuses' | 'projects';
            const newId = `new_${key.slice(0, -1)}_${Date.now()}`;
            tab.plugin.settings[key].push({ id: newId, name: 'Новый элемент', description: 'Новое описание' });
            await tab.plugin.saveSettings();
            renderDictionaryTable(tab, container);
        })
    );
    new Setting(footer).setName('Сброс словарей').setDesc('Восстановить все стандартные словари (типы, статусы, проекты) к значениям по умолчанию.')
        .addButton(btn => btn.setButtonText('Сбросить словари').setWarning().onClick(async () => {
            if (confirm('Вы уверены, что хотите сбросить все словари к стандартным?')) {
                tab.plugin.settings.contentTypes = DEFAULT_CONTENT_TYPES;
                tab.plugin.settings.statuses = DEFAULT_STATUSES;
                tab.plugin.settings.projects = DEFAULT_PROJECTS;
                await tab.plugin.saveSettings();
                new Notice('Словари таксономии сброшены.');
                renderDictionaryTable(tab, container);
            }
        }));
}

function renderQualityScaleTable(tab: VaultCortexSettingTab, container: HTMLElement) {
    const table = container.createEl('table', { cls: 'taxonomy-manager-table' });
    const thead = table.createTHead();
    const headerRow = thead.createEl('tr');
    headerRow.createEl('th', { text: 'Уровень', cls: 'col-id' });
    headerRow.createEl('th', { text: 'Название', cls: 'col-name' });
    headerRow.createEl('th', { text: 'Описание', cls: 'col-desc' });

    const tbody = table.createTBody();
    const qualityScaleItems: DictionaryItem[] = tab.plugin.settings.qualityScale;

    qualityScaleItems.forEach((item, index) => {
        const row = tbody.createEl('tr');
        row.createEl('td', { text: item.id, cls: 'col-id' });

        const createCell = (text: string, key: 'name' | 'description') => {
            const cell = row.createEl('td', { cls: `col-${key}` });
            const div = cell.createDiv({ text });
            div.contentEditable = "true";
            div.onblur = async () => {
                if (qualityScaleItems[index][key] !== div.innerText) {
                    qualityScaleItems[index][key] = div.innerText;
                    await tab.plugin.saveSettings();
                }
            };
        };
        createCell(item.name, 'name');
        createCell(item.description, 'description');
    });
    
    const footer = container.createDiv({cls: 'taxonomy-manager-footer'});
    new Setting(footer).setName('Сброс Шкалы Качества').setDesc('Восстановить стандартные критерии оценки качества.')
        .addButton(btn => btn.setButtonText('Сбросить к стандартной').setWarning()
            .onClick(async () => {
                if (confirm('Вы уверены, что хотите сбросить Шкалу Качества к стандартной?')) {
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
            if(confirm('Вы уверены, что хотите полностью очистить структуру рубрикатора?')) {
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
        if (confirm(`Удалить папку "${node.folder}" и все вложенные?`)) {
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
            .setClass('vait-textarea-full-width') // Add class for CSS targeting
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
