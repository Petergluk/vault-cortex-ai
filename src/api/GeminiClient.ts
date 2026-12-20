import { App, Notice, stringifyYaml } from 'obsidian';
import { Logger } from '../utils/logger';
import { KeyManager } from '../KeyManager';
import { VaultCortexSettings, GeminiModel, ApiKeyEntry } from '../settings';
import { GoogleGenAI, GenerationConfig } from '@google/genai';

export class GeminiClient {
    private app: App;
    private keyManager: KeyManager;
    private settings: VaultCortexSettings;

    constructor(app: App, keyManager: KeyManager, settings: VaultCortexSettings) {
        this.app = app;
        this.keyManager = keyManager;
        this.settings = settings;
    }

    public async callGeminiAPI(prompt: string, modelName: GeminiModel | string, batchFilePaths: string[], promptId: string, generationConfig: GenerationConfig, timeoutMs: number = 60000): Promise<{ responseText: string, logFilePath: string | null }> {
        const apiKeyEntry = await this.keyManager.getNextKey();
        if (!apiKeyEntry) throw new Error('Нет доступных или ВКЛЮЧЕННЫХ API ключей.');

        let logFilePath: string | null = null;
        if (this.settings.debugModeEnabled) {
            logFilePath = await this._logDebugData(prompt, "Pending...", modelName, batchFilePaths, promptId, generationConfig);
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const ai = new GoogleGenAI({ apiKey: apiKeyEntry.key, dangerouslyAllowBrowser: true });
            const finalConfig = { ...generationConfig, responseMimeType: "application/json", abortSignal: controller.signal };

            const response = await ai.models.generateContent({ model: modelName, contents: [{ role: "user", parts: [{ text: prompt }] }], config: finalConfig });

            clearTimeout(timeoutId);

            const responseText = response.text || "";

            if (this.settings.debugModeEnabled && logFilePath) { await this._appendToLogFile(logFilePath, responseText); }
            if (response.promptFeedback?.blockReason) throw new Error(`AI request blocked: ${response.promptFeedback.blockReason}`);
            if (response.candidates?.[0]?.finishReason === 'MAX_TOKENS') throw new Error("Ответ от AI был обрезан из-за лимита токенов.");
            if (!responseText) throw new Error("Некорректный или пустой ответ от Gemini API.");

            await this.keyManager.reportSuccess(apiKeyEntry.id);
            return { responseText, logFilePath };

        } catch (error) {
            clearTimeout(timeoutId);
            await this.keyManager.reportFailure(apiKeyEntry.id, error as Error);
            const errorMessage = (error as Error).message || String(error);
            Logger.error("Ошибка Gemini API:", error);
            throw new Error(`Ошибка Gemini API: ${errorMessage}`);
        }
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

    private async _logDebugData(prompt: string, response: string, modelUsed: string, batchFilePaths: string[], promptId: string, config: GenerationConfig): Promise<string | null> {
        const logFolderName = '_VCAI_Debug_Logs';
        try {
            if (!await this.app.vault.adapter.exists(logFolderName)) await this.app.vault.createFolder(logFolderName);
            const timestamp = new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
            const randomChunk = Math.random().toString(36).slice(2, 6);
            const fileName = `${promptId}_${timestamp}_${randomChunk}__${batchFilePaths.length}-files.md`;
            const filePath = `${logFolderName}/${fileName}`;
            const fileList = batchFilePaths.map(f => `- \`${f}\``).join('\n');
            const logContent = `# VCAI Debug Log\n\n- **Timestamp:** ${new Date().toLocaleString()}\n- **Prompt ID:** \`${promptId}\`\n- **Model:** \`${modelUsed}\`\n- **Files (${batchFilePaths.length}):**\n${fileList}\n\n## ⚙️ Config\n\`\`\`yaml\n${stringifyYaml(config)}\n\`\`\`\n\n---\n\n## ➡️ Request\n\`\`\`text\n${prompt}\n\`\`\`\n\n---\n\n## ⬅️ Response\n\`\`\`json\n${response}\n\`\`\`\n`;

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
            const updatedContent = content.replace("\`\`\`json\nPending...\n\`\`\`", `\`\`\`json\n${responseText || "EMPTY RESPONSE"}\n\`\`\``);
            await this.app.vault.adapter.write(filePath, updatedContent);
        } catch (error) { Logger.error(`Failed to append to log file ${filePath}:`, error); }
    }
}
