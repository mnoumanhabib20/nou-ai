import * as XLSX from 'xlsx';
import { Document, Packer, Paragraph, HeadingLevel, TextRun } from 'docx';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import type { ArtifactVersion, ChatSession } from '../types';
import { parseCsvToTable, parseMarkdownTables } from '../utils/artifactDetector';
import { sanitizeFilenamePart } from '../utils/contextGuard';

export type ExportFormat = 'xlsx' | 'docx' | 'pdf' | 'csv' | 'json' | 'html' | 'source';

export interface GeneratedFileBlob {
  blob: Blob;
  filename: string;
  mimeType: string;
  extension: string;
}

/**
 * Generates an Excel (.xlsx) workbook client-side from an artifact's table data
 * or structured Markdown/CSV content.
 */
export function generateExcelBlob(artifact: ArtifactVersion, baseName: string): GeneratedFileBlob {
  const table =
    artifact.tableData ||
    parseCsvToTable(artifact.content) ||
    parseMarkdownTables(artifact.content)[0];

  const rows: string[][] = table
    ? [table.headers, ...table.rows]
    : artifact.content
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => [line]);

  const worksheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Nou_AI_Export');

  const arrayBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const blob = new Blob([arrayBuffer], { type: mimeType });

  return {
    blob,
    filename: `${baseName}.xlsx`,
    mimeType,
    extension: 'xlsx',
  };
}

/**
 * Generates a Word (.docx) document client-side with headings and clean paragraphs.
 */
export async function generateDocxBlob(
  artifact: ArtifactVersion,
  baseName: string
): Promise<GeneratedFileBlob> {
  const lines = artifact.content.split(/\r?\n/);
  const children: Paragraph[] = [
    new Paragraph({
      text: artifact.title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 200 },
    }),
  ];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      children.push(new Paragraph({ text: '' }));
      continue;
    }

    if (line.startsWith('### ')) {
      children.push(
        new Paragraph({
          text: line.slice(4),
          heading: HeadingLevel.HEADING_3,
          spacing: { before: 160, after: 80 },
        })
      );
    } else if (line.startsWith('## ')) {
      children.push(
        new Paragraph({
          text: line.slice(3),
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 200, after: 100 },
        })
      );
    } else if (line.startsWith('# ')) {
      children.push(
        new Paragraph({
          text: line.slice(2),
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 240, after: 120 },
        })
      );
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      children.push(
        new Paragraph({
          children: [new TextRun(line.slice(2).replace(/\*\*/g, ''))],
          bullet: { level: 0 },
          spacing: { after: 60 },
        })
      );
    } else {
      children.push(
        new Paragraph({
          children: [new TextRun(line.replace(/\*\*/g, ''))],
          spacing: { after: 100 },
        })
      );
    }
  }

  const doc = new Document({
    sections: [{ children }],
  });

  const blob = await Packer.toBlob(doc);
  const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return {
    blob,
    filename: `${baseName}.docx`,
    mimeType,
    extension: 'docx',
  };
}

/**
 * Generates a paginated PDF (.pdf) client-side via jsPDF.
 */
export function generatePdfBlob(artifact: ArtifactVersion, baseName: string): GeneratedFileBlob {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 48;
  const maxWidth = pageWidth - margin * 2;

  let y = margin;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  const titleLines = doc.splitTextToSize(artifact.title, maxWidth) as string[];
  doc.text(titleLines, margin, y);
  y += titleLines.length * 20 + 12;

  doc.setDrawColor(220, 220, 225);
  doc.line(margin, y, pageWidth - margin, y);
  y += 18;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);

  const rawLines = artifact.content.replace(/\*\*/g, '').split(/\r?\n/);
  for (const rawLine of rawLines) {
    const cleanLine = rawLine.replace(/^#{1,6}\s+/, '');
    const wrapped = doc.splitTextToSize(cleanLine || ' ', maxWidth) as string[];

    for (const segment of wrapped) {
      if (y > pageHeight - margin) {
        doc.addPage();
        y = margin;
      }
      doc.text(segment, margin, y);
      y += 15;
    }
  }

  const blob = doc.output('blob');
  return {
    blob,
    filename: `${baseName}.pdf`,
    mimeType: 'application/pdf',
    extension: 'pdf',
  };
}

/**
 * Generates CSV, JSON, HTML, or raw source file blobs.
 */
export async function generateArtifactBlob(
  artifact: ArtifactVersion,
  format: ExportFormat
): Promise<GeneratedFileBlob> {
  const baseName = sanitizeFilenamePart(artifact.title, 'Nou_AI_Artifact');

  if (format === 'xlsx') {
    return generateExcelBlob(artifact, baseName);
  }
  if (format === 'docx') {
    return generateDocxBlob(artifact, baseName);
  }
  if (format === 'pdf') {
    return generatePdfBlob(artifact, baseName);
  }
  if (format === 'csv') {
    const csvContent = artifact.tableData
      ? [
          artifact.tableData.headers.map((h) => `"${h.replace(/"/g, '""')}"`).join(','),
          ...artifact.tableData.rows.map((r) =>
            r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')
          ),
        ].join('\n')
      : artifact.content;
    return {
      blob: new Blob([csvContent], { type: 'text/csv;charset=utf-8' }),
      filename: `${baseName}.csv`,
      mimeType: 'text/csv',
      extension: 'csv',
    };
  }

  const ext =
    format === 'source'
      ? artifact.language === 'markdown'
        ? 'md'
        : artifact.language === 'text'
        ? 'txt'
        : artifact.language || 'txt'
      : format;

  const mimeMap: Record<string, string> = {
    html: 'text/html;charset=utf-8',
    svg: 'image/svg+xml;charset=utf-8',
    json: 'application/json;charset=utf-8',
    md: 'text/markdown;charset=utf-8',
    txt: 'text/plain;charset=utf-8',
  };

  const mimeType = mimeMap[ext] ?? 'text/plain;charset=utf-8';
  return {
    blob: new Blob([artifact.content], { type: mimeType }),
    filename: `${baseName}.${ext}`,
    mimeType,
    extension: ext,
  };
}

/**
 * Triggers a clean browser download for a generated Blob without window.open.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Bundles the active chat history and all generated artifacts into a .zip archive.
 */
export async function exportWorkspaceBundleZip(
  chat: ChatSession,
  artifacts: ArtifactVersion[]
): Promise<GeneratedFileBlob> {
  const zip = new JSZip();
  const folder = zip.folder('Nou_AI_Workspace') ?? zip;

  folder.file(
    'chat_history.json',
    JSON.stringify(
      {
        id: chat.id,
        title: chat.title,
        exportedAt: new Date().toISOString(),
        messages: chat.messages,
      },
      null,
      2
    )
  );

  const artifactsFolder = folder.folder('artifacts') ?? folder;
  for (let i = 0; i < artifacts.length; i++) {
    const art = artifacts[i];
    const generated = await generateArtifactBlob(art, 'source');
    artifactsFolder.file(`${i + 1}_${generated.filename}`, generated.blob);
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const cleanTitle = sanitizeFilenamePart(chat.title, 'Nou_AI_Chat');
  return {
    blob: zipBlob,
    filename: `${cleanTitle}_NouAI_Bundle.zip`,
    mimeType: 'application/zip',
    extension: 'zip',
  };
}
