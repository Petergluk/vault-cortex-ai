// vault-ai-toolkit/src/engine.ts
import { GoogleGenAI, GenerateContentResponse } from "@google/genai";
import { VaultCortexSettings, PromptItem } from './settings';

export class AIEngine {
    private ai: GoogleGenAI;
    private settings: VaultCortexSettings;

    constructor(settings: VaultCortexSettings) {
        // FIX: As per guidelines, API_KEY must come from process.env
        if (!process.env.API_KEY) {
            console.error("API_KEY environment variable not set.");
            throw new Error("API_KEY environment variable not set. The plugin cannot function.");
        }
        this.ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
        this.settings = settings;
    }

    private getModelForPrompt(prompt: PromptItem): string {
        if (prompt.model) {
            return prompt.model;
        }
        // Fallback to role-based model from settings
        if (prompt.id.includes('synthesizer')) {
            return this.settings.modelRoles.synthesis;
        }
        return this.settings.modelRoles.enrichment;
    }

    async generate(prompt: PromptItem, context: Record<string, string>): Promise<string> {
        const modelName = this.getModelForPrompt(prompt);
        if (!modelName) {
            throw new Error(`No model specified for prompt "${prompt.name}" and no default role model found.`);
        }
        
        let userPrompt = prompt.user_prompt_template;
        for (const key in context) {
            userPrompt = userPrompt.replace(new RegExp(`{${key}}`, 'g'), context[key]);
        }

        try {
            // FIX: Use ai.models.generateContent and correct payload structure
            const response: GenerateContentResponse = await this.ai.models.generateContent({
                model: modelName,
                contents: userPrompt,
                config: {
                    systemInstruction: prompt.system_prompt,
                }
            });
            
            // FIX: Access response text directly from response.text property
            const text = response.text;
            if (!text) {
                throw new Error("Received empty response from AI.");
            }
            return text;

        } catch (error) {
            console.error("Error generating content with Gemini API:", error);
            throw error;
        }
    }
}
