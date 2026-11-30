import React, { useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  HardDriveUpload,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  Search,
  Sheet,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import type { ArtifactItem } from '../types';
import {
  downloadBlob,
  generateArtifactBlob,
  type ExportFormat,
} from '../services/fileGenerator';
import {
  createGoogleDocFromContent,
  createGoogleSheetFromTable,
  getInMemoryDriveToken,
  uploadFileToDriveFolder,
} from '../services/googleDriveService';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { formatToolConnectionError } from '../utils/toolErrorHelpers';
import { MarkdownRenderer } from './MarkdownRenderer';

interface ArtifactPanelProps {
  artifact: ArtifactItem;
  chatTitle: string;
  onClose: () => void;
}

export const ArtifactPanel: React.FC<ArtifactPanelProps> = ({
  artifact,
  chatTitle,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'preview' | 'split' | 'code'>('preview');
  const [viewportWidth, setViewportWidth] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState<number>(artifact.activeVersion);
  const [copied, setCopied] = useState(false);
  const [tableSearch, setTableSearch] = useState('');
  const [isDownloading, setIsDownloading] = useState<ExportFormat | null>(null);
  const [isSavingDrive, setIsSavingDrive] = useState(false);
  const [isExportingGoogle, setIsExportingGoogle] = useState<'sheets' | 'docs' | null>(null);
  const [googleExportLink, setGoogleExportLink] = useState<{
    label: string;
    url: string;
  } | null>(null);
  const [driveStatusMsg, setDriveStatusMsg] = useState<string | null>(null);

  const driveFolders = useWorkspaceStore((s) => s.driveFolders);
  const integrations = useWorkspaceStore((s) => s.integrations);
  const markArtifactSyncedToDrive = useWorkspaceStore((s) => s.markArtifactSyncedToDrive);
  const setDriveSyncStatus = useWorkspaceStore((s) => s.setDriveSyncStatus);

  const versionData = useMemo(() => {
    return (
      artifact.versions.find((v) => v.version === selectedVersion) ??
      artifact.versions[artifact.versions.length - 1]
    );
  }, [artifact.versions, selectedVersion]);

  const filteredTableRows = useMemo(() => {
    if (!versionData?.tableData) return [];
    const q = tableSearch.trim().toLowerCase();
    if (!q) return versionData.tableData.rows;
    return versionData.tableData.rows.filter((row) =>
      row.some((cell) => cell.toLowerCase().includes(q))
    );
  }, [versionData?.tableData, tableSearch]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(versionData.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleDownload = async (format: ExportFormat) => {
    setIsDownloading(format);
    try {
      const generated = await generateArtifactBlob(versionData, format);
      downloadBlob(generated.blob, generated.filename);
    } finally {
      setIsDownloading(null);
    }
  };

  const handleSaveToDrive = async (format: ExportFormat = 'source') => {
    const token = getInMemoryDriveToken();
    if (!token || !driveFolders || integrations['google-drive']?.enabled === false) {
      setGoogleExportLink(null);
      setDriveStatusMsg('Google Drive not connected');
      return;
    }

    setIsSavingDrive(true);
    setDriveSyncStatus('syncing');
    setDriveStatusMsg(null);
    try {
      const resolvedFormat: ExportFormat =
        versionData.kind === 'table' && format === 'source' ? 'xlsx' : format;
      const generated = await generateArtifactBlob(versionData, resolvedFormat);
      const uploaded = await uploadFileToDriveFolder({
        accessToken: token,
        folderId: driveFolders.generatedId,
        chatTopic: chatTitle,
        cleanFileName: versionData.title,
        extension: generated.extension,
        blob: generated.blob,
        mimeType: generated.mimeType,
      });
      markArtifactSyncedToDrive(
        artifact.id,
        versionData.version,
        uploaded.id,
        uploaded.webViewLink
      );
      setDriveSyncStatus('synced');
    } catch (err: unknown) {
      const msg = formatToolConnectionError('Google Drive', err);
      setGoogleExportLink(null);
      setDriveStatusMsg(msg);
      setDriveSyncStatus('error', msg);
    } finally {
      setIsSavingDrive(false);
    }
  };

  const handleExportToGoogleSheets = async () => {
    if (!versionData.tableData) return;
    const token = getInMemoryDriveToken();
    if (!token || integrations['google-sheets']?.enabled === false) {
      setGoogleExportLink(null);
      setDriveStatusMsg('Google Sheets not connected');
      return;
    }
    setIsExportingGoogle('sheets');
    setDriveStatusMsg(null);
    try {
      const res = await createGoogleSheetFromTable({
        accessToken: token,
        title: `${chatTitle} - ${versionData.title}`,
        headers: versionData.tableData.headers,
        rows: versionData.tableData.rows,
      });
      setGoogleExportLink({ label: 'Open in Google Sheets', url: res.spreadsheetUrl });
    } catch (err: unknown) {
      setGoogleExportLink(null);
      setDriveStatusMsg(formatToolConnectionError('Google Sheets', err));
    } finally {
      setIsExportingGoogle(null);
    }
  };

  const handleExportToGoogleDocs = async () => {
    const token = getInMemoryDriveToken();
    if (!token || integrations['google-docs']?.enabled === false) {
      setGoogleExportLink(null);
      setDriveStatusMsg('Google Docs not connected');
      return;
    }
    setIsExportingGoogle('docs');
    setDriveStatusMsg(null);
    try {
      const res = await createGoogleDocFromContent({
        accessToken: token,
        title: `${chatTitle} - ${versionData.title}`,
        content: versionData.content,
      });
      setGoogleExportLink({ label: 'Open in Google Docs', url: res.documentUrl });
    } catch (err: unknown) {
      setGoogleExportLink(null);
      setDriveStatusMsg(formatToolConnectionError('Google Docs', err));
    } finally {
      setIsExportingGoogle(null);
    }
  };

  const sandboxedHtmlDoc = useMemo(() => {
    if (versionData.kind === 'svg') {
      return `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#ffffff;">${versionData.content}</body></html>`;
    }
    return versionData.content;
  }, [versionData.content, versionData.kind]);

  const codeLines = useMemo(() => versionData.content.split('\n'), [versionData.content]);

  return (
    <aside
      aria-label="Artifact and File Preview Panel"
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 flex h-[100dvh] w-screen flex-col bg-white dark:bg-[#161619]'
          : 'flex h-full w-full flex-col border-l border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619]'
      }
      data-testid="artifact-panel"
    >
      {/* Header */}
      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-3 border-b border-zinc-200 dark:border-zinc-800 px-3 py-2.5 sm:px-4 sm:py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {versionData.title}
            </h2>
            {artifact.versions.length > 1 && (
              <label className="sr-only" htmlFor="artifact-version-select">
                Artifact Version
              </label>
            )}
            {artifact.versions.length > 1 && (
              <select
                id="artifact-version-select"
                value={versionData.version}
                onChange={(e) => setSelectedVersion(Number(e.target.value))}
                className="rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-0.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 tabular-nums"
              >
                {artifact.versions.map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version}
                  </option>
                ))}
              </select>
            )}
          </div>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {versionData.kind.toUpperCase()} · {versionData.language} · {codeLines.length} lines
          </p>
        </div>

        {/* Preview / Split / Code Tab Switcher & Viewport Controls */}
        <div className="flex items-center gap-2 shrink-0">
          {(versionData.kind === 'html' || versionData.kind === 'svg') && activeTab !== 'code' && (
            <div
              role="group"
              aria-label="Preview device width"
              className="hidden sm:flex items-center gap-0.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewportWidth('desktop')}
                aria-label="Desktop preview width"
                title="Desktop (100%)"
                className={`rounded p-1 transition-colors ${
                  viewportWidth === 'desktop'
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewportWidth('tablet')}
                aria-label="Tablet preview width"
                title="Tablet (768px)"
                className={`rounded p-1 transition-colors ${
                  viewportWidth === 'tablet'
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                <Tablet className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewportWidth('mobile')}
                aria-label="Mobile preview width"
                title="Mobile (390px)"
                className={`rounded p-1 transition-colors ${
                  viewportWidth === 'mobile'
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div
            role="tablist"
            aria-label="Artifact view mode"
            className="flex items-center gap-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 p-1 shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'preview'}
              onClick={() => setActiveTab('preview')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'preview'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
              }`}
            >
              <Eye className="h-3.5 w-3.5" />
              <span>Preview</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'split'}
              onClick={() => setActiveTab('split')}
              className={`hidden md:inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'split'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
              <span>Split</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'code'}
              onClick={() => setActiveTab('code')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'code'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
              }`}
            >
              <Code2 className="h-3.5 w-3.5" />
              <span>Code</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            aria-label={isFullscreen ? 'Exit fullscreen preview' : 'Expand fullscreen preview'}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Workbench'}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors shrink-0"
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Artifact panel"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-900/50 px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleDownload('xlsx')}
            disabled={isDownloading !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{isDownloading === 'xlsx' ? 'Exporting...' : '.xlsx'}</span>
          </button>
          <button
            type="button"
            onClick={() => handleDownload('docx')}
            disabled={isDownloading !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            <FileText className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <span>{isDownloading === 'docx' ? 'Exporting...' : '.docx'}</span>
          </button>
          <button
            type="button"
            onClick={() => handleDownload('pdf')}
            disabled={isDownloading !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
            <span>{isDownloading === 'pdf' ? 'Exporting...' : '.pdf'}</span>
          </button>
          <button
            type="button"
            onClick={() => handleDownload(versionData.kind === 'table' ? 'csv' : 'source')}
            disabled={isDownloading !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>
              {versionData.kind === 'table' ? '.csv' : `.${versionData.language || 'txt'}`}
            </span>
          </button>

          {versionData.kind === 'table' && versionData.tableData && (
            <button
              type="button"
              onClick={() => void handleExportToGoogleSheets()}
              disabled={isExportingGoogle !== null}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 transition-colors whitespace-nowrap shrink-0"
            >
              {isExportingGoogle === 'sheets' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sheet className="h-3.5 w-3.5" />
              )}
              <span>Google Sheets</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleExportToGoogleDocs()}
            disabled={isExportingGoogle !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-800/60 bg-blue-50/70 dark:bg-blue-950/30 px-2.5 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950/50 transition-colors whitespace-nowrap shrink-0"
          >
            {isExportingGoogle === 'docs' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileText className="h-3.5 w-3.5" />
            )}
            <span>Google Docs</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => handleSaveToDrive('source')}
            disabled={isSavingDrive}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            {isSavingDrive ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <HardDriveUpload className="h-3.5 w-3.5" />
            )}
            <span>Save to Drive</span>
          </button>
        </div>
      </div>

      {/* Drive / Google Docs / Sheets Sync Banner */}
      {(versionData.driveWebViewLink || googleExportLink || driveStatusMsg) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 px-4 py-1.5 text-xs">
          {googleExportLink ? (
            <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>Exported to Google Workspace</span>
              <a
                href={googleExportLink.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                <span>{googleExportLink.label}</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          ) : versionData.driveWebViewLink ? (
            <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>Synced to Drive (02_Generated_Files)</span>
              <a
                href={versionData.driveWebViewLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                <span>Open in Drive</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          ) : (
            <span className="text-amber-700 dark:text-amber-400">{driveStatusMsg}</span>
          )}
        </div>
      )}

      {/* Viewport */}
      <div className="flex-1 overflow-hidden flex">
        {(activeTab === 'preview' || activeTab === 'split') && (
          <div
            className={`flex-1 overflow-auto ${
              activeTab === 'split'
                ? 'border-r border-zinc-200 dark:border-zinc-800'
                : ''
            }`}
          >
            {versionData.kind === 'html' || versionData.kind === 'svg' ? (
              <div className="flex h-full w-full justify-center bg-zinc-100/70 dark:bg-zinc-950/60 overflow-auto">
                <iframe
                  title={versionData.title}
                  srcDoc={sandboxedHtmlDoc}
                  sandbox="allow-scripts"
                  style={{
                    width:
                      viewportWidth === 'mobile'
                        ? '390px'
                        : viewportWidth === 'tablet'
                        ? '768px'
                        : '100%',
                  }}
                  className={`h-full border-0 bg-white transition-all duration-200 ${
                    viewportWidth !== 'desktop'
                      ? 'shadow-lg border-x border-zinc-200 dark:border-zinc-800'
                      : ''
                  }`}
                />
              </div>
            ) : versionData.kind === 'table' && versionData.tableData ? (
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-xs">
                    <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" />
                    <input
                      type="text"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      placeholder="Filter table rows..."
                      aria-label="Filter table rows"
                      className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 pl-8 pr-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                  <span className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {filteredTableRows.length} of {versionData.tableData.rows.length} rows
                  </span>
                </div>

                <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
                  <table className="w-full border-collapse text-left text-xs tabular-nums">
                    <thead className="bg-zinc-100 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300">
                      <tr>
                        {versionData.tableData.headers.map((header, idx) => (
                          <th
                            key={idx}
                            className="border-b border-zinc-200 dark:border-zinc-800 px-3 py-2.5 font-semibold whitespace-nowrap"
                          >
                            {header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
                      {filteredTableRows.map((row, rIdx) => (
                        <tr
                          key={rIdx}
                          className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50 transition-colors"
                        >
                          {row.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className="px-3 py-2 text-zinc-800 dark:text-zinc-200 whitespace-nowrap"
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="p-3 sm:p-6 max-w-2xl mx-auto">
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/40 p-3.5 sm:p-6 font-editorial">
                  <MarkdownRenderer content={versionData.content} />
                </div>
              </div>
            )}
          </div>
        )}

        {(activeTab === 'code' || activeTab === 'split') && (
          <div className="flex-1 flex min-h-full overflow-auto bg-zinc-50 dark:bg-[#121215] font-mono text-[13px] leading-6">
            <div
              aria-hidden="true"
              className="select-none border-r border-zinc-200 dark:border-zinc-800 bg-zinc-100/60 dark:bg-zinc-900/50 px-3 py-4 text-right text-zinc-400 dark:text-zinc-600 tabular-nums shrink-0"
            >
              {codeLines.map((_, idx) => (
                <div key={idx}>{idx + 1}</div>
              ))}
            </div>
            <pre className="flex-1 p-4 text-zinc-800 dark:text-zinc-200 overflow-x-auto">
              <code>{versionData.content}</code>
            </pre>
          </div>
        )}
      </div>
    </aside>
  );
};
