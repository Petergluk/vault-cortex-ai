/**
 * @file utils/filenameCleaner.ts
 * @description Pure helpers for stripping emojis, broken replacement chars (U+FFFD),
 * and noisy symbols from Markdown filenames without overwriting existing notes.
 */

const EMOJI_AND_GARBAGE_RE = /(?:\uFFFD+|[\uFE0E\uFE0F\u200D\u20E3]|[\u{1F1E6}-\u{1F1FF}]|\p{Extended_Pictographic}|[\u2600-\u27BF]|[\u{1F000}-\u{1FAFF}]|[\u0000-\u001F\u007F])/gu;

const FORBIDDEN_FS_CHARS_RE = /[\\/:*?"<>|]+/g;

export function stripEmojisAndBrokenChars(text: string): string {
    return text
        .normalize('NFC')
        .replace(EMOJI_AND_GARBAGE_RE, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function cleanFilenameStem(stem: string): string {
    const cleaned = stripEmojisAndBrokenChars(stem)
        .replace(FORBIDDEN_FS_CHARS_RE, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s._-]+/, '')
        .replace(/[\s._-]+$/, '')
        .trim();
    return cleaned.length > 0 ? cleaned : 'note';
}

export interface RenamePlanItem {
    oldPath: string;
    newPath: string;
    hadCollision: boolean;
}

export function planEmojiFilenameCleanup(paths: string[], excludeFolders: string[] = []): RenamePlanItem[] {
    const isExcluded = (p: string) =>
        excludeFolders.some(folder => folder && (p === folder || p.startsWith(folder + '/')));

    const occupied = new Set<string>(paths.map(p => p.normalize('NFC').toLowerCase()));
    const plan: RenamePlanItem[] = [];

    for (const oldPath of paths) {
        if (!oldPath.toLowerCase().endsWith('.md') || isExcluded(oldPath)) continue;

        const lastSlash = oldPath.lastIndexOf('/');
        const dir = lastSlash >= 0 ? oldPath.slice(0, lastSlash + 1) : '';
        const fileName = lastSlash >= 0 ? oldPath.slice(lastSlash + 1) : oldPath;
        const oldStem = fileName.slice(0, -3);
        const cleanedStem = cleanFilenameStem(oldStem);

        if (cleanedStem === oldStem) continue;

        const oldKey = oldPath.normalize('NFC').toLowerCase();
        let candidateStem = cleanedStem;
        let candidatePath = `${dir}${candidateStem}.md`;
        let candidateKey = candidatePath.normalize('NFC').toLowerCase();
        let hadCollision = false;

        if (candidateKey !== oldKey && occupied.has(candidateKey)) {
            hadCollision = true;
            let suffix = 2;
            while (occupied.has(`${dir}${cleanedStem} (${suffix}).md`.normalize('NFC').toLowerCase())) {
                suffix++;
            }
            candidateStem = `${cleanedStem} (${suffix})`;
            candidatePath = `${dir}${candidateStem}.md`;
            candidateKey = candidatePath.normalize('NFC').toLowerCase();
        }

        occupied.delete(oldKey);
        occupied.add(candidateKey);
        plan.push({ oldPath, newPath: candidatePath, hadCollision });
    }

    return plan;
}
