import type { ArtifactKind } from '../types';

export interface ArtifactCandidate {
  key: string;
  title: string;
  kind: ArtifactKind;
  language: string;
  content: string;
  tableData?: {
    headers: string[];
    rows: string[][];
  };
}

/**
 * Parses Markdown GFM tables into structured headers + rows for interactive
 * table preview and Excel/CSV generation.
 */
export function parseMarkdownTables(
  markdown: string
): Array<{ headers: string[]; rows: string[][] }> {
  const lines = markdown.split(/\r?\n/);
  const tables: Array<{ headers: string[]; rows: string[][] }> = [];

  let i = 0;
  while (i < lines.length - 1) {
    const headerLine = lines[i].trim();
    const separatorLine = lines[i + 1]?.trim() ?? '';

    const isHeaderRow = headerLine.includes('|');
    const isSeparatorRow = /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(separatorLine);

    if (isHeaderRow && isSeparatorRow) {
      const cleanCell = (cell: string) =>
        cell
          .trim()
          .replace(/\*\*(.*?)\*\*/g, '$1')
          .replace(/__(.*?)__/g, '$1')
          .replace(/`([^`]+)`/g, '$1');

      const splitCells = (row: string) =>
        row
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map(cleanCell);

      const headers = splitCells(headerLine);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length) {
        const rowLine = lines[j].trim();
        if (!rowLine || !rowLine.includes('|')) break;
        const cells = splitCells(rowLine);
        if (cells.length > 0) {
          rows.push(
            headers.map((_, idx) => cells[idx] ?? '')
          );
        }
        j++;
      }

      if (headers.length >= 2 && rows.length >= 1) {
        tables.push({ headers, rows });
      }
      i = j;
    } else {
      i++;
    }
  }

  return tables;
}

/**
 * Extracts CSV strings into table headers + rows (supports basic quoted cells).
 */
export function parseCsvToTable(csvText: string): { headers: string[]; rows: string[][] } | null {
  const lines = csvText
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return null;

  const parseLine = (line: string): string[] => {
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  };

  const headers = parseLine(lines[0]);
  if (headers.length < 2) return null;

  const rows = lines.slice(1).map((line) => {
    const row = parseLine(line);
    return headers.map((_, idx) => row[idx] ?? '');
  });

  return { headers, rows };
}

function inferTitleFromCode(code: string, language: string, index: number): string {
  const htmlTitle = code.match(/<title>(.*?)<\/title>/i)?.[1]?.trim();
  if (htmlTitle) return htmlTitle;

  const firstHeading = code.match(/^#\s+(.+)$/m)?.[1]?.trim();
  if (firstHeading) return firstHeading;

  const fnMatch = code.match(/(?:export\s+default\s+)?(?:function|class|const)\s+([A-Za-z0-9_]+)/);
  if (fnMatch?.[1]) return `${fnMatch[1]}.${language || 'txt'}`;

  if (language === 'html') return `Interactive Preview ${index + 1}`;
  if (language === 'svg') return `Vector Graphic ${index + 1}`;
  if (language === 'csv') return `Dataset Table ${index + 1}`;
  if (language === 'json') return `Structured Data ${index + 1}`;
  return `Code Artifact ${index + 1} (${language || 'text'})`;
}

/**
 * Inspects an assistant Markdown message and returns all substantial artifacts
 * suitable for the right-hand Split-Screen Artifact & Preview Panel.
 */
export function detectArtifactsFromContent(
  content: string,
  options?: { forceDocument?: boolean }
): ArtifactCandidate[] {
  const minLength = options?.forceDocument ? 60 : 40;
  if (!content || content.trim().length < minLength) return [];

  const candidates: ArtifactCandidate[] = [];
  const codeBlockRegex = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g;

  let match: RegExpExecArray | null;
  let blockIndex = 0;

  while ((match = codeBlockRegex.exec(content)) !== null) {
    const rawLang = (match[1] || '').toLowerCase().trim();
    const code = match[2].trim();
    const lineCount = code.split('\n').length;

    if (!code) continue;

    if (
      rawLang === 'prompt' ||
      rawLang === 'prompt-text' ||
      rawLang === 'system-prompt' ||
      rawLang === 'image-prompt' ||
      rawLang === 'video-prompt'
    ) {
      blockIndex++;
      continue;
    }

    if (rawLang === 'html' || (code.startsWith('<!DOCTYPE') || code.startsWith('<html'))) {
      candidates.push({
        key: `code-${blockIndex}-${rawLang}`,
        title: inferTitleFromCode(code, 'html', blockIndex),
        kind: 'html',
        language: 'html',
        content: code,
      });
    } else if (rawLang === 'svg' || code.startsWith('<svg')) {
      candidates.push({
        key: `code-${blockIndex}-svg`,
        title: inferTitleFromCode(code, 'svg', blockIndex),
        kind: 'svg',
        language: 'svg',
        content: code,
      });
    } else if (rawLang === 'csv') {
      const tableData = parseCsvToTable(code) ?? undefined;
      candidates.push({
        key: `code-${blockIndex}-csv`,
        title: inferTitleFromCode(code, 'csv', blockIndex),
        kind: 'table',
        language: 'csv',
        content: code,
        tableData,
      });
    } else if (rawLang === 'json' && lineCount >= 5) {
      candidates.push({
        key: `code-${blockIndex}-json`,
        title: inferTitleFromCode(code, 'json', blockIndex),
        kind: 'json',
        language: 'json',
        content: code,
      });
    } else if (lineCount >= 6 || code.length >= 220) {
      candidates.push({
        key: `code-${blockIndex}-${rawLang || 'txt'}`,
        title: inferTitleFromCode(code, rawLang || 'txt', blockIndex),
        kind: 'code',
        language: rawLang || 'text',
        content: code,
      });
    }

    blockIndex++;
  }

  // Detect Markdown tables even outside code blocks
  const tables = parseMarkdownTables(content);
  tables.forEach((table, idx) => {
    const csvLines = [
      table.headers.map((h) => `"${h.replace(/"/g, '""')}"`).join(','),
      ...table.rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')),
    ];
    candidates.push({
      key: `table-${idx}`,
      title: `Spreadsheet Table ${idx + 1}`,
      kind: 'table',
      language: 'csv',
      content: csvLines.join('\n'),
      tableData: table,
    });
  });

  // Detect structured long-form document responses when no code/table artifact exists (or forced by Write Document tool)
  if (candidates.length === 0) {
    const headingMatches = content.match(/^#{1,3}\s+.+$/gm) ?? [];
    if (
      (options?.forceDocument && content.trim().length >= 80) ||
      (headingMatches.length >= 2 && content.length >= 450)
    ) {
      const docTitle = (headingMatches[0] ?? '').replace(/^#{1,3}\s+/, '').trim();
      candidates.push({
        key: 'doc-0',
        title: docTitle || 'Formatted Document',
        kind: 'document',
        language: 'markdown',
        content: content.trim(),
      });
    }
  }

  return candidates;
}
