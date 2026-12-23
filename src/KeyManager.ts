/**
 * @file KeyManager.ts
 * @description Smart API key lifecycle manager with health scoring, temporary cooldowns,
 * automatic disabling of chronically failing/invalid keys, and masked diagnostics.
 */

import { Logger } from './utils/logger';
import { VaultCortexSettings, ApiKeyEntry } from './settings';

export type KeyStatusKind = 'ok' | 'warn' | 'cooldown' | 'bad' | 'off';

export interface KeyStatusBadge {
    label: string;
    kind: KeyStatusKind;
}

export function maskApiKey(key: string): string {
    const trimmed = (key || '').trim();
    if (!trimmed) return 'Не задан';
    if (trimmed.length <= 10) return `${trimmed.slice(0, 3)}…`;
    return `${trimmed.slice(0, 5)}…${trimmed.slice(-4)}`;
}

/**
 * Returns true success rate (0..100) for display, or null when no calls were recorded yet.
 */
export function getKeyRawSuccessRate(entry: Pick<ApiKeyEntry, 'successCount' | 'failureCount'>): number | null {
    const total = (entry.successCount || 0) + (entry.failureCount || 0);
    if (total === 0) return null;
    return Math.round(((entry.successCount || 0) / total) * 100);
}

/**
 * Smoothed health score (0..1) used to rank keys fairly:
 * - New keys start neutral (0.50) so they get tried promptly.
 * - Proven healthy keys (e.g. 286/44 = 87%) outrank chronically failing keys (e.g. 9/317 = 3%).
 * - Consecutive failures apply an immediate temporary ranking penalty.
 */
export function getKeyHealthScore(entry: ApiKeyEntry): number {
    const successes = Math.max(0, entry.successCount || 0);
    const failures = Math.max(0, entry.failureCount || 0);
    const smoothedRate = (successes + 2) / (successes + failures + 4);
    const consecutivePenalty = Math.min(0.45, (entry.consecutiveFailures || 0) * 0.08);
    return Math.max(0.01, smoothedRate - consecutivePenalty);
}

export function getKeyStatusBadge(entry: ApiKeyEntry, now: number = Date.now()): KeyStatusBadge {
    if (!entry.enabled) {
        if (entry.autoDisabledReason) {
            return { label: 'Автоотключён', kind: 'bad' };
        }
        return { label: 'Выключен', kind: 'off' };
    }
    if (entry.cooldownUntil && entry.cooldownUntil > now) {
        const secs = Math.max(1, Math.ceil((entry.cooldownUntil - now) / 1000));
        return { label: `Пауза ${secs}с`, kind: 'cooldown' };
    }
    const rawRate = getKeyRawSuccessRate(entry);
    if (rawRate === null) {
        return { label: 'Новый', kind: 'ok' };
    }
    if (rawRate >= 70 && (entry.consecutiveFailures || 0) < 3) {
        return { label: `Отлично · ${rawRate}%`, kind: 'ok' };
    }
    if (rawRate >= 40 && (entry.consecutiveFailures || 0) < 5) {
        return { label: `Норм · ${rawRate}%`, kind: 'warn' };
    }
    return { label: `Сбоит · ${rawRate}%`, kind: 'bad' };
}

export function selectBestKey(keys: ApiKeyEntry[], now: number = Date.now()): ApiKeyEntry | null {
    const enabledKeys = keys.filter(k => k.enabled && Boolean(k.key && k.key.trim()));
    if (enabledKeys.length === 0) {
        const anyEnabled = keys.filter(k => k.enabled);
        if (anyEnabled.length === 0) return null;
        return [...anyEnabled].sort((a, b) => a.lastUsed - b.lastUsed)[0];
    }

    const readyKeys = enabledKeys.filter(k => !k.cooldownUntil || k.cooldownUntil <= now);
    const pool = readyKeys.length > 0 ? readyKeys : enabledKeys;

    if (readyKeys.length === 0) {
        // All enabled keys are cooling down: pick the one expiring soonest.
        return [...pool].sort((a, b) => (a.cooldownUntil || 0) - (b.cooldownUntil || 0))[0];
    }

    // Group healthy keys into tiers (rounded to 0.15) so strong keys rotate evenly via LRU
    // while weak/failing keys stay out of the main rotation unless stronger keys cool down.
    return [...pool].sort((a, b) => {
        const scoreA = getKeyHealthScore(a);
        const scoreB = getKeyHealthScore(b);
        const tierA = Math.floor(scoreA / 0.15);
        const tierB = Math.floor(scoreB / 0.15);
        if (tierA !== tierB) return tierB - tierA;
        return (a.lastUsed || 0) - (b.lastUsed || 0);
    })[0];
}

export function classifyKeyError(error: Error): 'invalid' | 'quota' | 'network' | 'transient' {
    const extra = error as Error & { status?: number | string };
    const msg = `${error?.name || ''} ${error?.message || ''} ${extra?.status || ''}`.toLowerCase();

    if (
        msg.includes('api_key_invalid') ||
        msg.includes('invalid api key') ||
        msg.includes('api key not valid') ||
        msg.includes('permission_denied')
    ) {
        return 'invalid';
    }
    if (
        msg.includes('429') ||
        msg.includes('quota') ||
        msg.includes('resource_exhausted') ||
        msg.includes('rate limit')
    ) {
        return 'quota';
    }
    if (
        msg.includes('failed to fetch') ||
        msg.includes('networkerror') ||
        msg.includes('econnreset') ||
        msg.includes('etimedout') ||
        msg.includes('aborterror') ||
        msg.includes('aborted') ||
        msg.includes('timeout') ||
        msg.includes('unavailable') ||
        msg.includes('high demand') ||
        msg.includes('overloaded') ||
        msg.includes('deadline') ||
        /\b(500|502|503|504)\b/.test(msg)
    ) {
        return 'network';
    }
    return 'transient';
}

export class KeyManager {
    private lastPoolSignature: string = '';
    private lastPoolLogAt: number = 0;

    constructor(
        private settings: VaultCortexSettings,
        private saveSettings: () => Promise<void>
    ) { }

    public async getNextKey(): Promise<ApiKeyEntry> {
        if (this.settings.debugModeEnabled) {
            const now = Date.now();
            const summary = this.settings.apiKeys.map(k => ({
                name: k.name,
                key: maskApiKey(k.key),
                enabled: k.enabled,
                ok: k.successCount,
                err: k.failureCount,
                streak: k.consecutiveFailures || 0,
                rate: getKeyRawSuccessRate(k),
                cooldownLeftSec: k.cooldownUntil && k.cooldownUntil > now
                    ? Math.ceil((k.cooldownUntil - now) / 1000)
                    : 0,
            }));
            const signature = JSON.stringify(summary.map(({ name, key, enabled, cooldownLeftSec }) => ({
                name,
                key,
                enabled,
                cooling: cooldownLeftSec > 0,
            })));
            if (signature !== this.lastPoolSignature || now - this.lastPoolLogAt >= 60_000) {
                this.lastPoolSignature = signature;
                this.lastPoolLogAt = now;
                Logger.info('[KeyManager] Keys pool:', JSON.stringify(summary));
            }
        }

        const keyToUse = selectBestKey(this.settings.apiKeys, Date.now());
        if (!keyToUse) {
            throw new Error('Нет доступных или ВКЛЮЧЕННЫХ API ключей. Пожалуйста, добавьте ключ и убедитесь, что он активирован в настройках.');
        }

        const keyInSettings = this.settings.apiKeys.find(k => k.id === keyToUse.id);
        if (keyInSettings) {
            keyInSettings.lastUsed = Date.now();
        }

        return keyToUse;
    }

    public async reportSuccess(keyId: string): Promise<void> {
        const key = this.settings.apiKeys.find(k => k.id === keyId);
        if (!key) return;

        key.successCount = (key.successCount || 0) + 1;
        key.consecutiveFailures = 0;
        delete key.cooldownUntil;
        delete key.autoDisabledReason;
        delete key.lastError;
        delete key.lastErrorAt;
        await this.saveSettings();
    }

    public async reportFailure(keyId: string, error: Error): Promise<void> {
        const key = this.settings.apiKeys.find(k => k.id === keyId);
        if (!key) return;

        const now = Date.now();
        const kind = classifyKeyError(error);
        if (kind === 'network') {
            const isUserAbort = error?.name === 'AbortError' || /\baborted\b/i.test(error?.message || '');
            if (!isUserAbort) {
                Logger.warn(`[KeyManager] Сетевой сбой / перегрузка сервера на ключе "${key.name}" — статистика и пауза не применяются.`);
            }
            return;
        }

        key.failureCount = (key.failureCount || 0) + 1;
        key.consecutiveFailures = (key.consecutiveFailures || 0) + 1;
        key.lastError = (error?.message || error?.name || String(error)).slice(0, 140);
        key.lastErrorAt = now;

        const otherEnabledCount = this.settings.apiKeys.filter(k => k.enabled && k.id !== key.id).length;

        if (kind === 'invalid') {
            key.enabled = false;
            key.autoDisabledReason = 'Недействительный API ключ';
            Logger.warn(`[KeyManager] Автоотключён недействительный ключ "${key.name}" (${maskApiKey(key.key)}).`);
        } else if (kind === 'quota') {
            const backoffMs = Math.min(10 * 60 * 1000, 60 * 1000 * Math.pow(2, Math.max(0, key.consecutiveFailures - 1)));
            key.cooldownUntil = now + backoffMs;
            Logger.warn(`[KeyManager] Ключ "${key.name}" отправлен в паузу на ${Math.round(backoffMs / 1000)}с (лимит/квота).`);
        } else {
            const backoffMs = Math.min(2 * 60 * 1000, 15 * 1000 * Math.pow(2, Math.min(3, Math.max(0, key.consecutiveFailures - 1))));
            key.cooldownUntil = now + backoffMs;

            const totalCalls = (key.successCount || 0) + (key.failureCount || 0);
            const rawRate = totalCalls > 0 ? (key.successCount || 0) / totalCalls : 0;
            // Auto-disable only chronically bad keys when at least one other enabled key remains.
            if (otherEnabledCount >= 1 && key.consecutiveFailures >= 8 && totalCalls >= 10 && rawRate < 0.15) {
                key.enabled = false;
                key.autoDisabledReason = `Низкая надёжность: ${Math.round(rawRate * 100)}% (${key.consecutiveFailures} ошибок подряд)`;
                Logger.warn(`[KeyManager] Автоотключён проблемный ключ "${key.name}" (${maskApiKey(key.key)}): ${key.autoDisabledReason}`);
            }
        }

        await this.saveSettings();
    }

    public async resetStats(keyId?: string): Promise<void> {
        const targets = keyId
            ? this.settings.apiKeys.filter(k => k.id === keyId)
            : this.settings.apiKeys;
        for (const k of targets) {
            k.successCount = 0;
            k.failureCount = 0;
            k.consecutiveFailures = 0;
            delete k.cooldownUntil;
            delete k.lastError;
            delete k.lastErrorAt;
            if (k.autoDisabledReason && k.autoDisabledReason.startsWith('Низкая надёжность')) {
                delete k.autoDisabledReason;
            }
        }
        await this.saveSettings();
    }

    public sortKeysByHealth(): void {
        this.settings.apiKeys.sort((a, b) => {
            if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
            const scoreDiff = getKeyHealthScore(b) - getKeyHealthScore(a);
            if (Math.abs(scoreDiff) > 0.001) return scoreDiff;
            return (b.successCount || 0) - (a.successCount || 0);
        });
    }
}
