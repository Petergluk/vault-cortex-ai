import { App, Notice } from 'obsidian';

export class Logger {
    private static app: App | null = null;
    private static debugModeEnabled = false;
    private static consoleLogFilePath: string | null = null;

    // Initialize the logger with Obsidian App distance
    public static initialize(app: App, debugEnabled: boolean) {
        this.app = app;
        this.debugModeEnabled = debugEnabled;
        if (this.debugModeEnabled) {
            this.setupLogFile();
        }
    }

    public static updateSettings(debugEnabled: boolean) {
        this.debugModeEnabled = debugEnabled;
        if (this.debugModeEnabled && !this.consoleLogFilePath) {
            this.setupLogFile();
        }
    }

    private static async setupLogFile() {
        if (!this.app) return;
        const logFolder = '_VCAI_Debug_Logs';

        try {
            if (!await this.app.vault.adapter.exists(logFolder)) {
                await this.app.vault.createFolder(logFolder);
            }
            const dateStr = new Date().toISOString().split('T')[0];
            const timeStr = new Date().toISOString().split('T')[1].replace(/:/g, '-').split('.')[0];
            this.consoleLogFilePath = `${logFolder}/vcai_console_${dateStr}_${timeStr}.md`;

            await this.app.vault.create(this.consoleLogFilePath, `# VCAI Console Log: ${dateStr}\n\n`);
            this.log('[Logger]', `Started writing logs to ${this.consoleLogFilePath}`);
        } catch (e) {
            console.error("VCAI Logger: Failed to create log file:", e);
        }
    }

    private static async writeToDisk(level: string, args: unknown[]) {
        if (!this.app || !this.consoleLogFilePath || !this.debugModeEnabled) return;

        try {
            const timestamp = new Date().toISOString().split('T')[1].slice(0, 8);
            const message = args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ');
            const logEntry = `\`[${timestamp}] [${level}]\` ${message}\n`;

            await this.app.vault.adapter.append(this.consoleLogFilePath, logEntry);
        } catch (e) {
            console.error("VCAI Logger: Failed to write to disk", e);
        }
    }

    public static log(...args: unknown[]) {
        console.log(...args);
        this.writeToDisk('LOG', args);
    }

    public static info(...args: unknown[]) {
        console.info(...args);
        this.writeToDisk('INFO', args);
    }

    public static warn(...args: unknown[]) {
        console.warn(...args);
        this.writeToDisk('WARN', args);
    }

    public static error(...args: unknown[]) {
        console.error(...args);
        this.writeToDisk('ERROR', args);
    }

    public static async cleanupOldLogs(retentionDays: number) {
        if (!this.app || retentionDays <= 0) return;
        const logFolder = '_VCAI_Debug_Logs';
        try {
            if (!await this.app.vault.adapter.exists(logFolder)) return;
            const thresholdTime = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
            const files = await this.app.vault.adapter.list(logFolder);
            let deleted = 0;

            for (const file of files.files) {
                if (file.includes('vcai_console_') || file.includes('__')) { // covers both console logs and request logs
                    const stat = await this.app.vault.adapter.stat(file);
                    if (stat && stat.mtime < thresholdTime) {
                        await this.app.vault.adapter.remove(file);
                        deleted++;
                    }
                }
            }
            if (deleted > 0) {
                this.log(`[Logger] Cleaned up ${deleted} old log files.`);
            }
        } catch (e) {
            console.error("VCAI Logger: Failed to cleanup logs", e);
        }
    }
}
