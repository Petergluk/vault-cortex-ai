// vault-cortex-ai/src/KeyManager.ts
// v1.1.0 @ 2025-11-21 16:00:00
/**
 * @file KeyManager.ts
 * @description A service to manage a pool of API keys, providing round-robin rotation, failover, and statistics tracking.
 * @module KeyManager
 * 
 * @changelog
 * - 1.1.0 (2025-11-21): [FIX/UX] Improved error message when no keys are available to specifically mention checking the 'enabled' status.
 * - 1.0.0 (2025-11-19): Initial creation. Implements key rotation, success/failure reporting, and auto-disabling of invalid keys.
 */

import { VaultCortexSettings, ApiKeyEntry } from "./settings";
import { maskApiKey } from "./utils/pathUtils";

/**
 * @class KeyManager
 * @description Manages the lifecycle of API keys for reliability and load distribution.
 */
export class KeyManager {
    constructor(
        private settings: VaultCortexSettings,
        private saveSettings: () => Promise<void>
    ) {}

    /**
     * @description Selects the next available API key using a least-recently-used (LRU) strategy.
     * This ensures an even distribution of requests across all enabled keys.
     * @returns {Promise<ApiKeyEntry>} The selected key entry.
     * @throws {Error} If no enabled API keys are available.
     */
    public async getNextKey(): Promise<ApiKeyEntry> {
        if (this.settings.debugModeEnabled) {
            const safeKeys = this.settings.apiKeys.map(k => ({
                id: k.id,
                name: k.name,
                enabled: k.enabled,
                key: maskApiKey(k.key),
                successCount: k.successCount,
                failureCount: k.failureCount
            }));
            console.log('[KeyManager] Available keys in settings:', JSON.stringify(safeKeys, null, 2));
        }

        const availableKeys = this.settings.apiKeys.filter(k => k.enabled);

        if (availableKeys.length === 0) {
            throw new Error('Нет доступных или ВКЛЮЧЕННЫХ API ключей. Пожалуйста, добавьте ключ и убедитесь, что он активирован в настройках.');
        }

        // Sort by lastUsed timestamp, oldest first
        availableKeys.sort((a, b) => a.lastUsed - b.lastUsed);
        
        const keyToUse = availableKeys[0];
        
        // Update its lastUsed timestamp immediately to mark it as "in use"
        const keyInSettings = this.settings.apiKeys.find(k => k.id === keyToUse.id);
        if (keyInSettings) {
            keyInSettings.lastUsed = Date.now();
            // We don't need to await saveSettings here for performance. 
            // It will be saved after the API call result is known.
        }

        return keyToUse;
    }

    /**
     * @description Reports a successful API call for a given key, incrementing its success count.
     * @param keyId The unique ID of the key that was used.
     */
    public async reportSuccess(keyId: string): Promise<void> {
        const key = this.settings.apiKeys.find(k => k.id === keyId);
        if (key) {
            key.successCount++;
            await this.saveSettings();
        }
    }

    /**
     * @description Reports a failed API call, incrementing failure count and potentially disabling the key.
     * @param keyId The unique ID of the key that failed.
     * @param error The error object from the API call.
     */
    public async reportFailure(keyId: string, error: Error): Promise<void> {
        const key = this.settings.apiKeys.find(k => k.id === keyId);
        if (!key) return;

        key.failureCount++;
        
        const errorMessage = error.message.toLowerCase();
        // Automatically disable keys that are clearly invalid (e.g., auth errors)
        if (errorMessage.includes('401') || errorMessage.includes('403') || errorMessage.includes('permission denied') || errorMessage.includes('invalid api key')) {
            key.enabled = false;
        }
        
        await this.saveSettings();
    }
}
