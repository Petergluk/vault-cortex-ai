import { App } from 'obsidian';

function pad2(n: number): string {
    return String(n).padStart(2, '0');
}

export function formatLocalDate(date: Date = new Date()): string {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatLocalTime(date: Date = new Date(), separator: string = ':'): string {
    return `${pad2(date.getHours())}${separator}${pad2(date.getMinutes())}${separator}${pad2(date.getSeconds())}`;
}

export function formatLocalFileTimestamp(date: Date = new Date()): string {
    return `${formatLocalDate(date)}_${formatLocalTime(date, '-')}`;
}

export function formatLogArg(arg: unknown): string {
    if (arg instanceof Error) {
        const extra = arg as Error & { status?: number | string; code?: number | string };
        const details: Record<string, unknown> = {
            name: arg.name,
            message: arg.message || '(empty error message)',
        };
        if (extra.status !== undefined) details.status = extra.status;
        if (extra.code !== undefined) details.code = extra.code;
        return JSON.stringify(details);
    }
    if (typeof arg === 'object' && arg !== null) {
        try {
            return JSON.stringify(arg);
        } catch {
            return String(arg);
        }
    }
    return String(arg);
}

export class Logger {
    private static app: App | null = null;
    private static debugModeEnabled = false;
    private static consoleLogFilePath: string | null = null;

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
            const now = new Date();
            const dateStr = formatLocalDate(now);
            this.consoleLogFilePath = `${logFolder}/vcai_console_${formatLocalFileTimestamp(now)}.md`;

            await this.app.vault.create(this.consoleLogFilePath, `# VCAI Console Log: ${dateStr}\n\n`);
            this.log('[Logger]', `Started writing logs to ${this.consoleLogFilePath}`);
        } catch (e) {
            console.error("VCAI Logger: Failed to create log file:", e);
        }
    }

    private static async writeToDisk(level: string, args: unknown[]) {
        if (!this.app || !this.consoleLogFilePath || !this.debugModeEnabled) return;

        try {
            const timestamp = formatLocalTime(new Date(), ':');
            const message = args.map(formatLogArg).join(' ');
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
                if (file.includes('vcai_console_') || file.includes('__')) {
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
