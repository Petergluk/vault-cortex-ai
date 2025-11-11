// vault-ai-toolkit/src/engine.ts
// v1.0.0 @ 2025-09-20 12:00:00

// FIX: Added necessary imports for Google GenAI SDK and types.
import { GoogleGenAI, GenerateContentResponse, GenerateContentParameters } from "@google/genai";
// FIX: Corrected type name from VaultCortexPluginSettings to VaultCortexSettings.
import { VaultCortexSettings } from './settings';
import { Notice } from 'obsidian';

export class AIEngine {
    // FIX: Corrected type name from VaultCortexPluginSettings to VaultCortexSettings.
    settings: VaultCortexSettings;
    private ai: GoogleGenAI | null = null;

    constructor(settings: VaultCortexSettings) {
        this.settings = settings;
        this.initialize();
    }
    
    private initialize() {
        // FIX: Use the correct settings property `geminiApiKey` instead of `apiKey`.
        if (this.settings.geminiApiKey) {
            // FIX: Always use new GoogleGenAI({apiKey: ...})
            this.ai = new GoogleGenAI({ apiKey: this.settings.geminiApiKey });
        } else {
            this.ai = null;
        }
    }

    updateSettings(newSettings: VaultCortexSettings) {
        this.settings = newSettings;
        this.initialize();
    }

    isReady(): boolean {
        return this.ai !== null;
    }

    async generate(contents: string, modelName: string, systemInstruction?: string): Promise<string> {
        if (!this.isReady() || !this.ai) {
            new Notice('AI Engine not initialized. Please set your API key in settings.');
            throw new Error('API key not set.');
        }

        try {
            const request: GenerateContentParameters = {
                model: modelName,
                contents: contents,
            };

            if (systemInstruction) {
                request.config = { systemInstruction: systemInstruction };
            }

            // FIX: Use ai.models.generateContent
            const response: GenerateContentResponse = await this.ai.models.generateContent(request);

            // FIX: Use response.text to get the text output.
            const text = response.text;
            if (text) {
                return text;
            } else {
                throw new Error('Empty response from AI.');
            }
        } catch (error) {
            console.error('Error calling Gemini API:', error);
            new Notice(`Gemini API Error: ${error.message}`);
            throw error;
        }
    }
}