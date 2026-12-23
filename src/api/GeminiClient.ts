import { App, Notice, stringifyYaml } from 'obsidian';
import { Logger, formatLocalFileTimestamp, formatLogArg } from '../utils/logger';
import { KeyManager } from '../KeyManager';
import { VaultCortexSettings, GeminiModel, ApiKeyEntry } from '../settings';
import { GoogleGenAI, GenerationConfig } from '@google/genai';
import { sleep } from '../utils/helpers';

export interface GeminiRetryOptions {
    maxRetries?: number;
    baseDelayMs?: number;
    abortSignal?: AbortSignal;
    responseMimeType?: string;
    systemInstruction?: string;
    onRetry?: (attempt: number, maxRetries: number, delayMs: number, error: Error, isKeyError: boolean) => void;
}

export class GeminiClient {
    private app: App;
    private keyManager: KeyManager;
    private settings: VaultCortexSettings;

    constructor(app: App, keyManager: KeyManager, settings: VaultCortexSettings) {
        this.app = app;
        this.keyManager = keyManager;
        this.settings = settings;
    }

    public async callGeminiAPI(
        prompt: string,
        modelName: GeminiModel | string,
        batchFilePaths: string[],
        promptId: string,
        generationConfig: GenerationConfig,
        timeoutMs: number = 60000,
        retryOptions: GeminiRetryOptions = {}
    ): Promise<{ responseText: string, logFilePath: string | null }> {
        const maxRetries = Math.max(1, retryOptions.maxRetries ?? 5);
        const baseDelayMs = retryOptions.baseDelayMs ?? 2000;
        const externalSignal = retryOptions.abortSignal;

        if (externalSignal?.aborted) {
            const abortErr = new Error('Операция прервана пользователем.');
            abortErr.name = 'AbortError';
            throw abortErr;
        }

        const isElementalModel = modelName === 'gemini-helium' || modelName.startsWith('gemini-4-');
        const rawCfg = { ...generationConfig } as Record<string, unknown>;
        if (!rawCfg.thinking_level) {
            delete rawCfg.thinking_level;
        }
        if (isElementalModel) {
            delete rawCfg.temperature;
            delete rawCfg.topP;
        }
        const effectiveConfig = rawCfg;

        let logFilePath: string | null = null;
        if (this.settings.debugModeEnabled) {
            logFilePath = await this._logDebugData(prompt, "Pending...", modelName, batchFilePaths, promptId, effectiveConfig as GenerationConfig, retryOptions.systemInstruction, retryOptions.responseMimeType);
        }

        let lastError: Error | null = null;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            const apiKeyEntry = await this.keyManager.getNextKey();
            if (!apiKeyEntry) throw new Error('Нет доступных или ВКЛЮЧЕННЫХ API ключей.');

            const controller = new AbortController();
            const onExternalAbort = () => controller.abort();
            if (externalSignal) {
                if (externalSignal.aborted) {
                    const abortErr = new Error('Операция прервана пользователем.');
                    abortErr.name = 'AbortError';
                    throw abortErr;
                }
                externalSignal.addEventListener('abort', onExternalAbort, { once: true });
            }
            let timedOut = false;
            let timeoutId: ReturnType<typeof setTimeout> | null = null;
            const clearIdleTimeout = () => {
                if (timeoutId !== null) {
                    clearTimeout(timeoutId);
                    timeoutId = null;
                }
            };
            const resetIdleTimeout = () => {
                clearIdleTimeout();
                timeoutId = setTimeout(() => {
                    timedOut = true;
                    controller.abort();
                }, timeoutMs);
            };
            resetIdleTimeout();

            try {
                const ai = new GoogleGenAI({ apiKey: apiKeyEntry.key, dangerouslyAllowBrowser: true });
                const responseMimeType = retryOptions.responseMimeType ?? "application/json";
                const systemInstruction = retryOptions.systemInstruction?.trim() || undefined;
                const finalConfig: Record<string, unknown> = {
                    ...effectiveConfig,
                    responseMimeType,
                    abortSignal: controller.signal,
                    ...(systemInstruction ? { systemInstruction } : {}),
                };

                const stream = await ai.models.generateContentStream({
                    model: modelName,
                    contents: [{ role: "user", parts: [{ text: prompt }] }],
                    config: finalConfig
                });

                let responseText = "";
                let blockReason: string | undefined;
                let finishReason: string | undefined;

                for await (const chunk of stream) {
                    if (externalSignal?.aborted) break;
                    resetIdleTimeout();
                    if (chunk.promptFeedback?.blockReason) {
                        blockReason = chunk.promptFeedback.blockReason;
                    }
                    const chunkFinish = chunk.candidates?.[0]?.finishReason;
                    if (chunkFinish) {
                        finishReason = chunkFinish;
                    }
                    const chunkText = chunk.text;
                    if (chunkText) {
                        responseText += chunkText;
                    }
                }

                clearIdleTimeout();

                if (externalSignal?.aborted) {
                    const abortErr = new Error('Операция прервана пользователем.');
                    abortErr.name = 'AbortError';
                    throw abortErr;
                }

                if (this.settings.debugModeEnabled && logFilePath) { await this._appendToLogFile(logFilePath, responseText); }
                if (blockReason) throw new Error(`AI request blocked: ${blockReason}`);
                if (finishReason === 'MAX_TOKENS') throw new Error("Ответ от AI был обрезан из лимита токенов.");
                if (!responseText) throw new Error("Некорректный или пустой ответ от Gemini API.");

                await this.keyManager.reportSuccess(apiKeyEntry.id);
                return { responseText, logFilePath };

            } catch (error) {
                clearIdleTimeout();
                if (externalSignal?.aborted) {
                    const abortErr = new Error('Операция прервана пользователем.');
                    abortErr.name = 'AbortError';
                    throw abortErr;
                }
                const err = timedOut
                    ? new Error(`Таймаут ожидания ответа от Gemini API (${Math.round(timeoutMs / 1000)}с без данных).`)
                    : (error instanceof Error ? error : new Error(String(error)));
                const errorMessage = err.message || String(error);

                const isNonRetriable =
                    errorMessage.includes('AI request blocked') ||
                    errorMessage.includes('лимита токенов');

                if (!isNonRetriable) {
                    await this.keyManager.reportFailure(apiKeyEntry.id, err);
                }

                lastError = new Error(`Ошибка Gemini API: ${errorMessage}`);
                Logger.error(`Ошибка Gemini API (попытка ${attempt}/${maxRetries}, ключ "${apiKeyEntry.name}"): ${formatLogArg(error)}`);

                if (isNonRetriable || attempt >= maxRetries) {
                    throw lastError;
                }

                const isKeyError = errorMessage.includes('429') || errorMessage.includes('403') || errorMessage.includes('401') || errorMessage.includes('Quota');
                const delayMs = isKeyError
                    ? Math.min(1000, baseDelayMs)
                    : baseDelayMs * Math.pow(2, attempt - 1) + Math.random() * 1000;

                retryOptions.onRetry?.(attempt, maxRetries, delayMs, lastError, isKeyError);
                await sleep(delayMs, externalSignal);
                if (externalSignal?.aborted) {
                    const abortErr = new Error('Операция прервана пользователем.');
                    abortErr.name = 'AbortError';
                    throw abortErr;
                }
            } finally {
                externalSignal?.removeEventListener('abort', onExternalAbort);
            }
        }

        throw lastError ?? new Error('Не удалось выполнить запрос к API после всех попыток.');
    }

    public async getSemanticEmbedding(text: string): Promise<number[] | null> {
        let apiKeyEntry: ApiKeyEntry;
        try {
            const result = await this.keyManager.getNextKey();
            if (!result) throw new Error("No API keys");
            apiKeyEntry = result;
        } catch (e) {
            new Notice((e as Error).message);
            return null;
        }

        const modelName = this.settings.embeddingModel;
        const EMBEDDING_CHAR_LIMIT = 8000;
        let textToSend = text;
        if (text.length > EMBEDDING_CHAR_LIMIT) {
            const halfLimit = Math.floor(EMBEDDING_CHAR_LIMIT / 2);
            textToSend = `${text.substring(0, halfLimit)}\n\n... [TRUNCATED] ...\n\n${text.substring(text.length - halfLimit)}`;
        }

        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:embedContent?key=${apiKeyEntry.key}`;
            const body = JSON.stringify({
                content: { parts: [{ text: textToSend }] }
            });

            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body
            });

            if (!response.ok) {
                const errText = await response.text();
                throw new Error(`HTTP ${response.status}: ${errText.slice(0, 300)}`);
            }

            const data = await response.json() as { embedding?: { values?: number[] } };
            const embedding = data?.embedding?.values;

            if (embedding && embedding.length > 0) {
                await this.keyManager.reportSuccess(apiKeyEntry.id);
                return embedding;
            }

            Logger.warn(`Embedding API (${modelName}) вернул пустой результат.`);
            return null;

        } catch (error) {
            await this.keyManager.reportFailure(apiKeyEntry.id, error as Error);
            const err = error as Error;
            Logger.error(`Критическая ошибка Embedding API (${modelName}): name=${err?.name} msg=${err?.message} stack=${err?.stack?.slice(0, 200)}`);
            const errorMessage = err?.message || String(error);
            new Notice(`Ошибка API эмбеддингов: ${errorMessage.slice(0, 100)}`);
            return null;
        }
    }

    private async _logDebugData(prompt: string, response: string, modelUsed: string, batchFilePaths: string[], promptId: string, config: GenerationConfig, systemInstruction?: string, responseMimeType?: string): Promise<string | null> {
        const logFolderName = '_VCAI_Debug_Logs';
        try {
            if (!await this.app.vault.adapter.exists(logFolderName)) await this.app.vault.createFolder(logFolderName);
            const timestamp = formatLocalFileTimestamp(new Date());
            const randomChunk = Math.random().toString(36).slice(2, 6);
            const fileName = `${promptId}_${timestamp}_${randomChunk}__${batchFilePaths.length}-files.md`;
            const filePath = `${logFolderName}/${fileName}`;
            const fileList = batchFilePaths.map(f => `- \`${f}\``).join('\n');
            const sysBlock = systemInstruction?.trim() ? `## 🧠 System Instruction\n\`\`\`text\n${systemInstruction.trim()}\n\`\`\`\n\n---\n\n` : '';
            const respFence = responseMimeType && responseMimeType !== 'application/json' ? 'markdown' : 'json';
            const logContent = `# VCAI Debug Log\n\n- **Timestamp:** ${new Date().toLocaleString()}\n- **Prompt ID:** \`${promptId}\`\n- **Model:** \`${modelUsed}\`\n- **Files (${batchFilePaths.length}):**\n${fileList}\n\n## ⚙️ Config\n\`\`\`yaml\n${stringifyYaml(config)}\n\`\`\`\n\n---\n\n${sysBlock}## ➡️ Request\n\`\`\`text\n${prompt}\n\`\`\`\n\n---\n\n## ⬅️ Response\n\`\`\`${respFence}\n${response}\n\`\`\`\n`;

            if (!await this.app.vault.adapter.exists(filePath)) {
                await this.app.vault.create(filePath, logContent.trim());
            } else {
                await this.app.vault.adapter.append(filePath, `\n\n[APPENDED]\n${logContent.trim()}`);
            }
            return filePath;
        } catch (error) {
            Logger.error("VCAI Debug Log Error:", error);
            new Notice("Ошибка записи лога отладки.");
            return null;
        }
    }

    private async _appendToLogFile(filePath: string, responseText: string): Promise<void> {
        try {
            const content = await this.app.vault.adapter.read(filePath);
            const updatedContent = content.replace(/```(json|markdown)\nPending\.\.\.\n```/, (_m, lang) => "```" + lang + "\n" + (responseText || "EMPTY RESPONSE") + "\n```");
            await this.app.vault.adapter.write(filePath, updatedContent);
        } catch (error) { Logger.error(`Failed to append to log file ${filePath}:`, error); }
    }
}
