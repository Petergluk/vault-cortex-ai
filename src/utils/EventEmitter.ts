// vault-cortex-ai/src/utils/EventEmitter.ts
// v1.0.1 @ 2025-11-18 14:00:00
/**
 * @description A simple, reliable Event Emitter implementation for internal plugin communication,
 * avoiding reliance on non-exported or internal Obsidian classes.
 * @module utils/EventEmitter
 */

/**
 * @interface Listener
 * @description Обобщенный тип для функции-слушателя события.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { Logger } from './logger';
export type Listener = (...args: any[]) => void;

/**
 * @class VaultCortexEventEmitter
 * @description Простой и надежный класс для управления событиями. Уникальное имя для избежания конфликтов при бандлинге.
 */
export class VaultCortexEventEmitter {
    private listeners: Map<string, Set<Listener>> = new Map();

    /**
     * @description Подписывает слушателя на событие.
     * @param eventName Имя события.
     * @param listener Функция-слушатель.
     */
    public on(eventName: string, listener: Listener): this {
        if (!this.listeners.has(eventName)) {
            this.listeners.set(eventName, new Set());
        }
        this.listeners.get(eventName)!.add(listener);
        return this;
    }

    /**
     * @description Удаляет подписку на событие.
     * @param eventName Имя события.
     * @param listener Функция-слушатель.
     */
    public off(eventName: string, listener: Listener): this {
        const eventListeners = this.listeners.get(eventName);
        if (eventListeners) {
            eventListeners.delete(listener);
            if (eventListeners.size === 0) {
                this.listeners.delete(eventName);
            }
        }
        return this;
    }

    /**
     * @description Удаляет все подписки на событие или все подписки вообще.
     * @param eventName Имя события (опционально).
     */
    public removeAllListeners(eventName?: string): this {
        if (eventName) {
            this.listeners.delete(eventName);
        } else {
            this.listeners.clear();
        }
        return this;
    }

    /**
     * @description Запускает событие, вызывая всех слушателей.
     * @param eventName Имя события.
     * @param args Аргументы, передаваемые слушателям.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    public emit(eventName: string, ...args: any[]): boolean {
        const eventListeners = this.listeners.get(eventName);
        if (eventListeners) {
            // Создаем копию Set для защиты от изменений во время итерации
            [...eventListeners].forEach(listener => {
                try {
                    listener(...args);
                } catch (e) {
                    Logger.error(`[Vault Cortex AI] Error executing listener for event ${eventName}:`, e);
                }
            });
            return true;
        }
        return false;
    }
}
