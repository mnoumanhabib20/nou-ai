import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Attachment } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp']);
const SPREADSHEET_EXTENSIONS = new Set(['xlsx', 'xls', 'csv']);
const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'py',
  'go',
  'rs',
  'java',
  'cpp',
  'c',
  'css',
  'html',
  'sql',
  'yaml',
  'yml',
  'sh',
  'md',
]);

function getExtension(filename: string): string {
  return filename.split('.').pop()?.toLowerCase() ?? '';
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function extractPdfText(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const maxPages = Math.min(pdf.numPages, 25);
  const pages: string[] = [];

  for (let p = 1; p <= maxPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const strings = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .filter(Boolean);
    pages.push(`[Page ${p}]\n${strings.join(' ')}`);
  }

  if (pdf.numPages > maxPages) {
    pages.push(`\n[Truncated after ${maxPages} of ${pdf.numPages} pages]`);
  }

  return pages.join('\n\n');
}

async function extractDocxText(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer: buffer });
  return result.value.trim();
}

async function extractSpreadsheetData(
  file: File
): Promise<{ text: string; tablePreview?: { headers: string[]; rows: string[][] } }> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sections: string[] = [];
  let firstTable: { headers: string[]; rows: string[][] } | undefined;

  for (const sheetName of workbook.SheetNames.slice(0, 4)) {
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: '' });
    if (rows.length > 0 && !firstTable) {
      const headers = rows[0].map((cell) => String(cell ?? ''));
      const dataRows = rows.slice(1, 51).map((r) => headers.map((_, idx) => String(r[idx] ?? '')));
      if (headers.length > 0) {
        firstTable = { headers, rows: dataRows };
      }
    }
    const csv = XLSX.utils.sheet_to_csv(sheet);
    sections.push(`### Sheet: ${sheetName}\n\`\`\`csv\n${csv.slice(0, 12000)}\n\`\`\``);
  }

  return {
    text: sections.join('\n\n'),
    tablePreview: firstTable,
  };
}

export async function parseUploadedFile(file: File): Promise<Attachment> {
  const ext = getExtension(file.name);
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  if (file.type.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) {
    const base64Data = await readFileAsDataUrl(file);
    return {
      id,
      name: file.name,
      mimeType: file.type || `image/${ext === 'jpg' ? 'jpeg' : ext}`,
      size: file.size,
      kind: 'image',
      base64Data,
    };
  }

  if (ext === 'pdf' || file.type === 'application/pdf') {
    const extractedText = await extractPdfText(file);
    return {
      id,
      name: file.name,
      mimeType: 'application/pdf',
      size: file.size,
      kind: 'document',
      extractedText: extractedText.slice(0, 45000),
    };
  }

  if (ext === 'docx') {
    const extractedText = await extractDocxText(file);
    return {
      id,
      name: file.name,
      mimeType: file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: file.size,
      kind: 'document',
      extractedText: extractedText.slice(0, 45000),
    };
  }

  if (SPREADSHEET_EXTENSIONS.has(ext)) {
    const { text, tablePreview } = await extractSpreadsheetData(file);
    return {
      id,
      name: file.name,
      mimeType: file.type || 'text/csv',
      size: file.size,
      kind: 'data',
      extractedText: text.slice(0, 45000),
      tablePreview,
    };
  }

  const rawText = await file.text();
  const isCode = CODE_EXTENSIONS.has(ext) || ext === 'json';
  return {
    id,
    name: file.name,
    mimeType: file.type || 'text/plain',
    size: file.size,
    kind: isCode ? 'code' : 'document',
    extractedText: rawText.slice(0, 45000),
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
