// vault-ai-toolkit/src/browser.ts

import { ItemView, WorkspaceLeaf } from 'obsidian';

export const CORTEX_BROWSER_VIEW_TYPE = 'cortex-browser-view';

export class CortexBrowserView extends ItemView {
    constructor(leaf: WorkspaceLeaf) {
        super(leaf);
    }

    getViewType() {
        return CORTEX_BROWSER_VIEW_TYPE;
    }

    getDisplayText() {
        return 'Cortex Browser';
    }

    async onOpen() {
        const container = this.containerEl.children[1];
        container.empty();
        container.createEl('h2', { text: 'Vault Cortex AI Browser' });
        container.createEl('p', { text: 'This view can be used to display AI insights, browse indexed data, or manage tasks.' });
    }

    async onClose() {
        // Nothing to clean up.
    }
}
