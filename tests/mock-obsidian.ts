import * as fs from 'fs';
import * as path from 'path';

export class App {
    vault = new Vault();
    metadataCache = new MetadataCache();
    workspace = new Workspace();
}

export class Vault {
    files: TFile[] = [];
    configDir = '/tmp/mock-vault/.obsidian';
    adapter = {
        exists: async (p: string) => fs.existsSync(p),
        read: async (p: string) => fs.readFileSync(p, 'utf8'),
        write: async (p: string, content: string) => {
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, content);
        }
    };
    cachedRead = async (file: TFile) => {
        if (fs.existsSync(file.path)) return fs.readFileSync(file.path, 'utf8');
        return "Mock content for testing";
    };
    getMarkdownFiles(): TFile[] {
        return this.files.filter(f => f.extension === 'md');
    }
    getAbstractFileByPath(p: string) {
        return this.files.find(f => f.path === p);
    }
}

export class MetadataCache {
    getFileCache(file: TFile) {
        return { frontmatter: {} };
    }
}

export class Workspace {
    getActiveFile() { return null; }
}

export class TFolder {
    path: string;
    name: string;
    parent: TFolder | null = null;
    children: any[] = [];

    constructor(p: string) {
        this.path = p;
        const parts = p.split('/');
        this.name = parts[parts.length - 1];
    }
    isRoot() { return this.path === '/'; }
}

export class TFile {
    stat = { ctime: 0, mtime: 0, size: 0 };
    basename: string;
    extension: string;
    name: string;
    path: string;
    parent: TFolder | null = null;
    deleted = false;

    constructor(p: string) {
        this.path = p;
        const parts = p.split('/');
        this.name = parts[parts.length - 1];
        const nameParts = this.name.split('.');
        this.extension = nameParts.length > 1 ? nameParts.pop()! : '';
        this.basename = nameParts.join('.');
    }
}

export class Notice {
    constructor(public message: string, public timeout?: number) {
        console.log(`[Notice]: ${message}`);
    }
    hide() { }
}

export function stringifyYaml(obj: any): string {
    return JSON.stringify(obj, null, 2);
}

export function parseYaml(text: string): any {
    return JSON.parse(text);
}

export function debounce(fn: any, wait: number) {
    return fn;
}

export class Plugin {
    app: App;
    constructor(app: App) {
        this.app = app;
    }
    registerView() { }
    addRibbonIcon() { }
    registerCommands() { }
}

export class Modal {
    constructor(app: App) { }
}

export class ItemView {
    constructor(leaf: any) { }
    getViewType() { return 'mock-view'; }
    getDisplayText() { return 'Mock View'; }
    async onOpen() { }
    async onClose() { }
}

export class WorkspaceLeaf { }
export class Menu {
    addItem(cb: any) { }
    showAtMouseEvent() { }
    addSeparator() { }
}
export class Setting {
    constructor(containerEl: any) { }
    setName() { return this; }
    setDesc() { return this; }
    addToggle() { return this; }
    addDropdown() { return this; }
    addText() { return this; }
    addButton() { return this; }
    addSlider() { return this; }
}
export class PluginSettingTab {
    constructor(app: App, plugin: any) { }
}
export class MarkdownPostProcessorContext {
    sourcePath: string = '';
}
