// vault-cortex-ai/src/settings-editors.ts
// v1.8.1 @ 2025-11-16 06:10:00

/**
 * @file settings-editors.ts
 * @description Contains the rendering logic for complex UI editors within the settings tab, such as the Taxonomy and Rubricator managers.
 * @module settings-editors
 * 
 * @changelog
 * - 1.8.1 (2025-11-16): [ARCHITECTURE] Imported PatchableField type from FilePatcher for improved type safety in merge operations.
 * - 1.8.0 (2025-11-16): [FEATURE/UX] Added support for 'Tags' in the Taxonomic Workbench by updating `discoverTerms` and `renderTaxonomyView`. Implemented drag-and-drop for tag merging/deletion.
 * - 1.7.0 (2025-11-16): [FEATURE/CRITICAL] Updated `renderDictionaryTable` to display file count for discovered terms (Phase II UX).
 */

import { App, Setting, Modal, Notice, parseYaml } from 'obsidian';
import { VaultCortexSettingTab, TaxonomyView } from './settings-ui';
import { DEFAULT_CONTENT_TYPES, DEFAULT_STATUSES, DEFAULT_PROJECTS, DEFAULT_QUALITY_SCALE, DictionaryItem } from './defaults';
import { FilePatcher, PatchableField } from './FilePatcher';


export async function discoverTerms(tab: VaultCortexSettingTab) {
    const notice = new Notice('Сканирую хранилище для поиска терминов и подсчета файлов...', 0);
    const termCounts = await tab.plugin.indexer.getTaxonomyTermCounts();

    // Use Map<string, number> to store term and its count. Added 'tags'.
    const discovered: Map<TaxonomyView, Map<string, number>> = new Map([
        ['contentTypes', new Map()],
        ['statuses', new Map()],
        ['projects', new Map()],
        ['tags', new Map()], // NEW: Discovered tags
    ]);

    // Filter out terms that are already in the official dictionaries
    const settings = tab.plugin.settings;
    const acceptedContentTypes = new Set(settings.contentTypes.map(item => item.name));
    const acceptedStatuses = new Set(settings.statuses.map(item => item.name));
    const acceptedProjects = new Set(settings.projects.map(item => item.name));
    
    // Process Content Types, Statuses, Projects
    termCounts.get('contentTypes')?.forEach((count, term) => { 
        // Only add terms NOT in the accepted list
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

    // Process Tags
    // NOTE: Tags don't have an "accepted" list in settings, so we just collect all found tags for cleaning.
    termCounts.get('tags')?.forEach((count, term) => {
        discovered.get('tags')?.set(term, count); // Tags are already normalized strings
    });

    // Save the discovered terms with their counts to the tab state
    tab.discoveredTerms.set('contentTypes', discovered.get('contentTypes')!);
    tab.discoveredTerms.set('statuses', discovered.get('statuses')!);
    tab.discoveredTerms.set('projects', discovered.get('projects')!);
    tab.discoveredTerms.set('tags', discovered.get('tags')!); // Save tags to state
    
    notice.hide();
    const totalFound = discovered.get('contentTypes')!.size + discovered.get('statuses')!.size + discovered.get('projects')!.size + discovered.get('tags')!.size;
    new Notice(`Найдено ${totalFound} уникальных терминов и тегов, готовых к унификации.`);
}


export function renderTaxonomyView(tab: VaultCortexSettingTab, containerEl: HTMLElement) {
    const tabContainer = containerEl.createDiv('vait-settings-tabs');
    const tableContainer = containerEl.createDiv('vait-taxonomy-table-container');

    // Added 'tags' to the list of views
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

// Renders Content Types, Statuses, Projects (which have a definitive list in settings)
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
    // Discovered terms is now a Map<string, number>
    const discovered = tab.discoveredTerms.get(key) || new Map<string, number>();
    
    // Explicitly define field type for type safety check
    const field: PatchableField = key.slice(0, -1) as 'content_type' | 'status' | 'project';

    // Render accepted terms
    dictionary.forEach((item, index) => {
        const row = tbody.createEl('tr');
        row.dataset.term = item.name;
        row.dataset.termType = 'accepted';

        row.addEventListener('dragover', (e) => {
            e.preventDefault();
            row.addClass('drag-over');
        });
        row.addEventListener('dragleave', () => row.removeClass('drag-over'));
        row.addEventListener('drop', async (e) => {
            e.preventDefault();
            row.removeClass('drag-over');
            const oldTerm = e.dataTransfer?.getData('text/plain');
            const newTerm = row.dataset.term;
            if (!oldTerm || !newTerm || oldTerm === newTerm) return;

            if (confirm(`Объединить "${oldTerm}" в "${newTerm}"?\n\nЭто действие заменит "${oldTerm}" на "${newTerm}" во всех файлах хранилища. Отменить это будет невозможно. Продолжить?`)) {
                const patcher = new FilePatcher(tab.app);
                // The field is now correctly typed as PatchableField
                await patcher.replaceTerm(field, oldTerm, newTerm); 
                
                // Remove the term from the discovered list and re-render
                tab.discoveredTerms.get(key)?.delete(oldTerm);
                renderDictionaryTable(tab, container);
                tab.plugin.indexer.reindexVault(); // Trigger reindex to refresh counts later
            }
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
            if (confirm(`Выверены, что хотите удалить "${item.name}"?`)) { 
                dictionary.splice(index, 1); 
                await tab.plugin.saveSettings(); 
                renderDictionaryTable(tab, container); 
            }
        });
    });

    // Render discovered terms
    // Sort by count (descending) to show the most popular terms first
    Array.from(discovered.entries()).sort((a, b) => b[1] - a[1]).forEach(([term, count]) => {
        const row = tbody.createEl('tr', { cls: 'discovered-term' });
        row.draggable = true;
        row.addEventListener('dragstart', (e) => {
            e.dataTransfer?.setData('text/plain', term);
        });
        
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
        .setName('Таксономический верстак')
        .setDesc('Загрузить все уникальные термины из метаданных файлов вашего хранилища для их дальнейшей обработки и унификации (Фаза II).')
        .addButton(btn => btn.setButtonText('Загрузить термины из хранилища')
            .onClick(async () => {
                await discoverTerms(tab);
                renderDictionaryTable(tab, container);
            })
        );
    
    new Setting(footer).addButton(btn => btn.setButtonText('Добавить новый элемент').setCta()
        .onClick(async () => {
            tab.plugin.settings[key].push({ name: 'Новый элемент', description: 'Новое описание' });
            await tab.plugin.saveSettings();
            renderDictionaryTable(tab, container);
        })
    );
    new Setting(footer).setName('Сброс словарей').setDesc('Восстановить все стандартные словари (типы, статусы, проекты) к значениям по умолчанию.')
        .addButton(btn => btn.setButtonText('Сбросить словари').setWarning().onClick(async () => {
            if (confirm('Выверены, что хотите сбросить все словари к стандартным?')) {
                tab.plugin.settings.contentTypes = DEFAULT_CONTENT_TYPES;
                tab.plugin.settings.statuses = DEFAULT_STATUSES;
                tab.plugin.settings.projects = DEFAULT_PROJECTS;
                await tab.plugin.saveSettings();
                new Notice('Словари таксономии сброшены.');
                renderDictionaryTable(tab, container);
            }
        }));
}

// Renders the new Tags merge table (no official list in settings)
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

    // Render all discovered tags for merging
    Array.from(discovered.entries()).sort((a, b) => b[1] - a[1]).forEach(([term, count]) => {
        const row = tbody.createEl('tr', { cls: 'discovered-tag' });
        row.dataset.term = term;
        row.draggable = true;
        row.dataset.termType = 'tag';

        // Source for drag operation
        row.addEventListener('dragstart', (e) => {
            e.dataTransfer?.setData('text/plain', term);
        });

        // Target for drop operation
        row.addEventListener('dragover', (e) => {
            e.preventDefault();
            row.addClass('drag-over');
        });
        row.addEventListener('dragleave', () => row.removeClass('drag-over'));
        row.addEventListener('drop', async (e) => {
            e.preventDefault();
            row.removeClass('drag-over');
            const oldTerm = e.dataTransfer?.getData('text/plain');
            const newTerm = row.dataset.term;
            if (!oldTerm || !newTerm || oldTerm === newTerm) return;

            if (confirm(`Объединить тег "#${oldTerm}" в "#${newTerm}"?\n\nЭто действие заменит тег во всех файлах. Продолжить?`)) {
                const patcher = new FilePatcher(tab.app);
                await patcher.replaceTerm('tags', oldTerm, newTerm); // Use 'tags' field
                
                // After successful merge, remove both old and new (to force refresh, as the count of new will increase)
                tab.discoveredTerms.get('tags')?.delete(oldTerm);
                tab.discoveredTerms.get('tags')?.delete(newTerm);
                
                new Notice('Теги унифицированы. Обновляю список...', 5000);
                await tab.plugin.indexer.reindexVault(); // Re-index to get accurate new counts
                await discoverTerms(tab); // Re-discover terms
                renderTaxonomyTable(tab, container); // Re-render table
            }
        });
        
        // Old Tag
        row.createEl('td', { text: `#${term}`, cls: 'col-name' });
        
        // Count
        row.createEl('td', { text: `${count} файлов`, cls: 'col-desc' });
        
        // Actions
        const actionsCell = row.createEl('td', { cls: 'col-actions' });
        actionsCell.createEl('button', { text: '❌ Удалить' }).onClickEvent(async () => {
            if (confirm(`Выверены, что хотите удалить тег "#${term}" из всех файлов?`)) {
                const patcher = new FilePatcher(tab.app);
                // Replace oldTerm with an empty string to delete it
                await patcher.replaceTerm('tags', term, ''); 
                
                tab.discoveredTerms.get('tags')?.delete(term);
                renderTaxonomyTable(tab, container);
                tab.plugin.indexer.reindexVault(); // Re-index to ensure deletion is reflected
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
                if (confirm('Выверены, что хотите сбросить Шкалу Качества к стандартной?')) {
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
            if(confirm('Выверены, что хотите полностью очистить структуру рубрикатора?')) {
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
