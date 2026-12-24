/**
 * @file utils/rubricatorHelpers.ts
 * @description Pure helpers for generating, validating, and formatting a folder rubricator
 * structure using compact metadata from all indexed vault notes in one streamed request.
 */

export interface RubricatorNode {
    folder: string;
    description?: string;
    subfolders?: RubricatorNode[];
}

export interface RubricatorProposal {
    name: string;
    description: string;
    structure: RubricatorNode[];
}

export interface RubricatorFileInput {
    path: string;
    summary?: string;
    tags?: string[];
    content_type?: string;
    status?: string;
    project?: string;
    quality_score?: number;
}

export interface RubricatorPromptResult {
    prompt: string;
    includedCount: number;
    totalCount: number;
    approxTokens: number;
}

export interface RubricatorTreeLine {
    depth: number;
    folder: string;
    description: string;
}

const DEFAULT_MAX_METADATA_CHARS = 700_000;
const MAX_SUMMARY_CHARS = 180;
const MAX_TAGS_PER_NOTE = 8;
const MAX_TREE_DEPTH = 3;

function formatTopCounts(counts: Map<string, number>, limit: number): string {
    if (counts.size === 0) return 'нет данных';
    return Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, limit)
        .map(([key, count]) => `${key} (${count})`)
        .join(', ');
}

function increment(map: Map<string, number>, raw: string | undefined) {
    const val = (raw || '').trim();
    if (!val) return;
    map.set(val, (map.get(val) || 0) + 1);
}

function cleanFolderName(raw: string): string {
    return raw
        .replace(/[\\/:*?"<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 64);
}

export function buildRubricatorMetadataPrompt(
    files: RubricatorFileInput[],
    maxMetadataChars: number = DEFAULT_MAX_METADATA_CHARS
): RubricatorPromptResult {
    const typeCounts = new Map<string, number>();
    const statusCounts = new Map<string, number>();
    const projectCounts = new Map<string, number>();
    const tagCounts = new Map<string, number>();

    for (const f of files) {
        increment(typeCounts, f.content_type);
        increment(statusCounts, f.status);
        increment(projectCounts, f.project);
        for (const tag of f.tags || []) {
            increment(tagCounts, tag.replace(/^#/, ''));
        }
    }

    // Prioritize higher-quality notes with summaries if vault exceeds character budget
    const sorted = [...files].sort((a, b) => {
        const hasSumA = a.summary?.trim() ? 1 : 0;
        const hasSumB = b.summary?.trim() ? 1 : 0;
        if (hasSumB !== hasSumA) return hasSumB - hasSumA;
        const qa = typeof a.quality_score === 'number' && Number.isFinite(a.quality_score) ? a.quality_score : 0;
        const qb = typeof b.quality_score === 'number' && Number.isFinite(b.quality_score) ? b.quality_score : 0;
        if (qb !== qa) return qb - qa;
        return a.path.localeCompare(b.path);
    });

    const lines: string[] = [];
    let usedChars = 0;

    for (const f of sorted) {
        const parts: string[] = [];
        if (typeof f.quality_score === 'number' && Number.isFinite(f.quality_score)) {
            parts.push(`${f.quality_score}/10`);
        }
        if (f.content_type?.trim()) parts.push(f.content_type.trim());
        if (f.status?.trim()) parts.push(f.status.trim());
        if (f.project?.trim()) parts.push(f.project.trim());
        const cleanTags = (f.tags || [])
            .map(t => t.replace(/^#/, '').trim())
            .filter(Boolean)
            .slice(0, MAX_TAGS_PER_NOTE);
        if (cleanTags.length > 0) parts.push(`теги: ${cleanTags.join(', ')}`);

        const summary = (f.summary || '').replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY_CHARS);
        const header = parts.length > 0 ? `[${parts.join(' | ')}]` : '[]';
        const line = summary ? `${header} ${summary}` : header;
        if (usedChars + line.length + 1 > maxMetadataChars && lines.length > 0) {
            break;
        }
        lines.push(line);
        usedChars += line.length + 1;
    }

    const headerBlock = [
        'Ты — архитектор личных баз знаний в Obsidian.',
        'Перед тобой компактные метаданные ВСЕГО архива заметок пользователя (тип, статус, проект, теги, оценка качества, краткое резюме).',
        'Задача: предложи практичную, понятную и живую структуру папок именно под ЭТОТ реальный архив — НЕ копируй шаблонные абстрактные разделы, если в данных их нет.',
        '',
        'Требования к структуре:',
        '- 5–9 понятных папок верхнего уровня (можно с числовыми префиксами вроде 01_, 02_ для удобного порядка).',
        '- Глубина: до 2–3 уровней максимум (без лишней дробности).',
        '- Короткие ясные названия на русском языке, без символов \\ / : * ? " < > |.',
        '- Для каждой папки дай короткое описание (1 фраза): какие именно заметки из архива туда попадут.',
        '- Обязательно учти реальные крупные темы, типы и частые теги из сводки ниже.',
        '- Верни СТРОГО JSON-объект вида:',
        '  {"name": "Название структуры", "description": "Краткое объяснение логики (2 предложения)", "structure": [{"folder": "01_...", "description": "...", "subfolders": [{"folder": "...", "description": "..."}]}]}',
        '',
        `СВОДКА ПО АРХИВУ (${files.length} заметок, в выборке ниже: ${lines.length}):`,
        `- Типы контента: ${formatTopCounts(typeCounts, 25)}`,
        `- Статусы: ${formatTopCounts(statusCounts, 20)}`,
        `- Проекты: ${formatTopCounts(projectCounts, 30)}`,
        `- Топ-100 тегов: ${formatTopCounts(tagCounts, 100)}`,
        '',
        'МЕТАДАННЫЕ ЗАМЕТОК:',
        lines.join('\n'),
    ].join('\n');

    return {
        prompt: headerBlock,
        includedCount: lines.length,
        totalCount: files.length,
        approxTokens: Math.max(1, Math.round(headerBlock.length / 3.5)),
    };
}

function sanitizeNodes(raw: unknown, depth: number): RubricatorNode[] {
    if (!Array.isArray(raw) || depth > MAX_TREE_DEPTH) return [];
    const seen = new Set<string>();
    const out: RubricatorNode[] = [];

    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const rawFolder = typeof rec.folder === 'string'
            ? rec.folder
            : (typeof rec.name === 'string' ? rec.name : '');
        const folder = cleanFolderName(rawFolder);
        if (!folder) continue;
        const key = folder.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);

        const description = typeof rec.description === 'string' ? rec.description.trim() : '';
        const node: RubricatorNode = description ? { folder, description } : { folder };
        if (depth < MAX_TREE_DEPTH && Array.isArray(rec.subfolders)) {
            const subs = sanitizeNodes(rec.subfolders, depth + 1);
            if (subs.length > 0) {
                node.subfolders = subs;
            }
        }
        out.push(node);
    }

    return out;
}

export function parseRubricatorProposal(rawText: string): RubricatorProposal | null {
    if (!rawText || !rawText.trim()) return null;
    const stripped = rawText
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();

    let parsed: unknown = null;
    try {
        parsed = JSON.parse(stripped);
    } catch {
        const start = stripped.indexOf('{');
        const end = stripped.lastIndexOf('}');
        if (start >= 0 && end > start) {
            try {
                parsed = JSON.parse(stripped.slice(start, end + 1));
            } catch {
                return null;
            }
        } else {
            return null;
        }
    }

    if (!parsed || typeof parsed !== 'object') return null;
    const rec = parsed as Record<string, unknown>;
    const structure = sanitizeNodes(rec.structure, 1);
    if (structure.length === 0) return null;

    const name = typeof rec.name === 'string' && rec.name.trim()
        ? rec.name.trim().slice(0, 100)
        : 'AI-Структура архива';
    const description = typeof rec.description === 'string' ? rec.description.trim() : '';

    return { name, description, structure };
}

export function renderRubricatorTreeLines(structure: RubricatorNode[], depth: number = 0): RubricatorTreeLine[] {
    const out: RubricatorTreeLine[] = [];
    for (const node of structure) {
        out.push({
            depth,
            folder: node.folder,
            description: node.description || '',
        });
        if (node.subfolders && node.subfolders.length > 0) {
            out.push(...renderRubricatorTreeLines(node.subfolders, depth + 1));
        }
    }
    return out;
}

export function formatRubricatorTreeMarkdown(
    proposal: RubricatorProposal,
    meta: { includedCount: number; totalCount: number; approxTokens: number }
): string {
    const treeLines = renderRubricatorTreeLines(proposal.structure).map((line) => {
        const indent = '  '.repeat(line.depth);
        const desc = line.description ? ` — ${line.description}` : '';
        return `${indent}- **${line.folder}**${desc}`;
    });

    const lines = [
        `# ${proposal.name}`,
        '',
        `- **Проанализировано заметок:** ${meta.includedCount} из ${meta.totalCount}`,
        `- **Примерный объём запроса:** ~${Math.round(meta.approxTokens / 1000)} тыс. токенов`,
        '',
    ];
    if (proposal.description) {
        lines.push('## Логика структуры', '', proposal.description, '');
    }
    lines.push('## Предложенное дерево папок', '', ...treeLines, '');
    return lines.join('\n');
}
