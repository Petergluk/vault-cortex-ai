// vault-cortex-ai/src/utils/AsyncLock.ts
// v1.0.0 @ 2025-11-17 23:00:00
/**
 * @description Implements an Asynchronous Mutex (lock) to ensure that critical sections
 * of asynchronous code are executed one at a time, preventing race conditions
 * in data manipulation (e.g., writing the index file).
 * @module utils/AsyncLock
 */

/**
 * @class AsyncLock
 * @description Простая асинхронная блокировка (Mutex)
 * @example
 * const lock = new AsyncLock();
 * async function criticalSection() {
 *     const release = await lock.acquire();
 *     try {
 *         // Критический код
 *     } finally {
 *         release();
 *     }
 * }
 */
export class AsyncLock {
    private isLocked = false;
    private queue: (() => void)[] = [];

    /**
     * @description Запрашивает блокировку. Если блокировка уже занята, промис ожидает
     * в очереди до тех пор, пока блокировка не будет освобождена.
     * @returns {Promise<() => void>} Функция `release`, которую необходимо вызвать
     * в блоке `finally` для освобождения блокировки.
     */
    public acquire(): Promise<() => void> {
        return new Promise((resolve) => {
            const release = () => {
                this.isLocked = false;
                const next = this.queue.shift();
                if (next) {
                    next();
                }
            };

            if (!this.isLocked) {
                this.isLocked = true;
                resolve(release);
            } else {
                this.queue.push(() => {
                    this.isLocked = true;
                    resolve(release);
                });
            }
        });
    }

    /**
     * @description Проверяет, заблокирован ли Mutex.
     * @returns {boolean}
     */
    public isLockedSync(): boolean {
        return this.isLocked;
    }
}
