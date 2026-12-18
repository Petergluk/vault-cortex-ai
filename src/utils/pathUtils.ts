// vault-cortex-ai/src/utils/pathUtils.ts
/**
 * @file pathUtils.ts
 * @description Security & path validation utilities for Obsidian vault operations and URI handlers.
 */

const INVALID_FOLDER_CHARS = /[<>:"|?*\x00-\x1f]/;
const SENSE_ID_REGEX = /^sid-[a-zA-Z0-9_-]{1,64}$/;

/**
 * Validates and normalizes a relative Obsidian vault folder path.
 * Blocks path traversal ("..", "."), leading/trailing slashes, backslashes,
 * Windows drive letters ("C:\"), and illegal filename characters.
 * Returns normalized path string or null if invalid/empty.
 */
export function sanitizeVaultFolderPath(rawPath: string | null | undefined): string | null {
    if (typeof rawPath !== 'string') return null;
    const trimmed = rawPath.trim();
    if (!trimmed) return null;

    if (trimmed.includes('\\') || /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/')) {
        return null;
    }

    if (INVALID_FOLDER_CHARS.test(trimmed)) {
        return null;
    }

    const segments = trimmed.split('/').filter(Boolean);
    if (segments.length === 0) return null;

    for (const seg of segments) {
        if (seg === '.' || seg === '..' || seg.includes('..')) {
            return null;
        }
        if (seg.endsWith('.') || seg.endsWith(' ')) {
            return null;
        }
    }

    return segments.join('/');
}

/**
 * Validates that a sense_id parameter from obsidian:// protocol links matches expected format.
 */
export function isValidSenseId(senseId: string | null | undefined): boolean {
    if (typeof senseId !== 'string') return false;
    return SENSE_ID_REGEX.test(senseId.trim());
}

/**
 * Masks an API key for safe debug logging (e.g. "AIza...1234").
 */
export function maskApiKey(key: string | null | undefined): string {
    if (!key || typeof key !== 'string') return '***';
    const trimmed = key.trim();
    if (trimmed.length <= 8) return '***';
    return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}
