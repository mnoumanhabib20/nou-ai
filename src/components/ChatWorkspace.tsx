import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AppWindow,
  Archive,
  ArrowUp,
  Brain,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Command,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  FileSpreadsheet,
  FileText,
  Film,
  FolderGit2,
  GitBranch,
  Globe,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  PanelLeftOpen,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sheet,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import {
  CORE_STUDY_COLLABORATOR_PROMPT,
  PROVIDERS,
  STARTER_PROMPTS,
  SYSTEM_PROMPT_PRESETS,
  TOOL_MODES,
} from '../constants/providers';
import {
  downloadBlob,
  exportWorkspaceBundleZip,
  type QuizResultSnapshot,
} from '../services/fileGenerator';
import {
  backupChatHistoryToDrive,
  fetchWorkspaceContextSummary,
  getInMemoryDriveToken,
  readGoogleDoc,
  readGoogleSheet,
  uploadFileToDriveFolder,
} from '../services/googleDriveService';
import {
  generateWorkspaceImage,
  generateWorkspaceVideo,
  refreshFreeProviderBalances,
  streamWithAutoFailover,
} from '../services/llmRouter';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type {
  Attachment,
  ChatMessage,
  GroundingSource,
  ProviderId,
  QuizPayload,
  ThinkingLevelOption,
  ToolModeId,
} from '../types';
import { buildShareableChatUrl } from '../utils/chatUrlRouter';
import { estimateTokens } from '../utils/contextGuard';
import { formatBytes, parseUploadedFile } from '../utils/fileParser';
import {
  buildQuizPromptInstruction,
  detectQuizIntent,
  extractRequestedQuestionCount,
  parseQuizFromContent,
  stripQuizJsonBlock,
} from '../utils/quizParser';
import { classifyQuotaError } from '../utils/quotaDisplay';
import { buildGlobalTrainingPromptBlock } from '../utils/crossChatMemory';
import {
  getProviderChoiceValue,
  parseSelectionMode,
} from '../utils/providerRouting';
import { detectAutoToolMode, shouldEnableWebSearch } from '../utils/toolRouter';
import { formatToolConnectionError } from '../utils/toolErrorHelpers';
import { ArtifactPanel } from './ArtifactPanel';
import { MarkdownRenderer } from './MarkdownRenderer';
import { QuizPanel } from './QuizPanel';
import { Sidebar } from './Sidebar';

interface ChatWorkspaceProps {
  onGoogleSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

function getToolIcon(id: ToolModeId) {
  switch (id) {
    case 'create-app':
      return AppWindow;
    case 'create-website':
      return Globe;
    case 'create-image':
      return ImageIcon;
    case 'create-video':
      return Film;
    case 'take-quiz':
      return ClipboardCheck;
    case 'analyze-files':
      return FileCode;
    case 'spreadsheet':
      return Sheet;
    case 'write-document':
      return FileText;
    default:
      return Sparkles;
  }
}

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  onGoogleSignIn,
  onSignOut,
}) => {
  const user = useWorkspaceStore((s) => s.user);
  const serverOwnerAuthorized = useWorkspaceStore((s) => s.serverOwnerAuthorized);
  const chats = useWorkspaceStore((s) => s.chats);
  const activeChatId = useWorkspaceStore((s) => s.activeChatId);
  const artifacts = useWorkspaceStore((s) => s.artifacts);
  const activeArtifactId = useWorkspaceStore((s) => s.activeArtifactId);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const isStreaming = useWorkspaceStore((s) => s.isStreaming);
  const priorityOrder = useWorkspaceStore((s) => s.priorityOrder);
  const decryptedKeys = useWorkspaceStore((s) => s.decryptedKeys);
  const storedKeys = useWorkspaceStore((s) => s.storedKeys);
  const customEndpoints = useWorkspaceStore((s) => s.customEndpoints);
  const decryptedCustomKeys = useWorkspaceStore((s) => s.decryptedCustomKeys);
  const selectedModelsByProvider = useWorkspaceStore((s) => s.selectedModelsByProvider);
  const driveFolders = useWorkspaceStore((s) => s.driveFolders);
  const integrations = useWorkspaceStore((s) => s.integrations);
  const customInstructions = useWorkspaceStore((s) => s.customInstructions);

  const setSidebarOpen = useWorkspaceStore((s) => s.setSidebarOpen);
  const setActiveArtifactId = useWorkspaceStore((s) => s.setActiveArtifactId);
  const setApiKeyModalOpen = useWorkspaceStore((s) => s.setApiKeyModalOpen);
  const setDriveModalOpen = useWorkspaceStore((s) => s.setDriveModalOpen);
  const setSettingsModalOpen = useWorkspaceStore((s) => s.setSettingsModalOpen);
  const createNewChat = useWorkspaceStore((s) => s.createNewChat);
  const selectChat = useWorkspaceStore((s) => s.selectChat);
  const updateChatDraft = useWorkspaceStore((s) => s.updateChatDraft);
  const updateChatPreset = useWorkspaceStore((s) => s.updateChatPreset);
  const updateChatToolMode = useWorkspaceStore((s) => s.updateChatToolMode);
  const updateChatThinkingLevel = useWorkspaceStore((s) => s.updateChatThinkingLevel);
  const updateChatMode = useWorkspaceStore((s) => s.updateChatMode);
  const setChatGenerationParams = useWorkspaceStore((s) => s.setChatGenerationParams);
  const forkChatAtMessage = useWorkspaceStore((s) => s.forkChatAtMessage);
  const truncateChatFromMessage = useWorkspaceStore((s) => s.truncateChatFromMessage);
  const editMessageBranch = useWorkspaceStore((s) => s.editMessageBranch);
  const switchMessageBranch = useWorkspaceStore((s) => s.switchMessageBranch);
  const appendMessage = useWorkspaceStore((s) => s.appendMessage);
  const updateMessageContent = useWorkspaceStore((s) => s.updateMessageContent);
  const syncArtifactsFromMessage = useWorkspaceStore((s) => s.syncArtifactsFromMessage);
  const updateChatDriveBackup = useWorkspaceStore((s) => s.updateChatDriveBackup);
  const setDriveSyncStatus = useWorkspaceStore((s) => s.setDriveSyncStatus);
  const setIsStreaming = useWorkspaceStore((s) => s.setIsStreaming);
  const recordProviderTokenUsage = useWorkspaceStore((s) => s.recordProviderTokenUsage);
  const updateProviderQuotaStatus = useWorkspaceStore((s) => s.updateProviderQuotaStatus);
  const learnInstructionsFromChat = useWorkspaceStore((s) => s.learnInstructionsFromChat);
  const deleteCustomInstruction = useWorkspaceStore((s) => s.deleteCustomInstruction);
  const adoptWorkingModel = useWorkspaceStore((s) => s.adoptWorkingModel);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) ?? chats[0],
    [chats, activeChatId]
  );

  const activePreset = useMemo(
    () =>
      SYSTEM_PROMPT_PRESETS.find((p) => p.id === activeChat.presetId) ??
      SYSTEM_PROMPT_PRESETS[0],
    [activeChat.presetId]
  );

  const activeToolMode = useMemo(
    () =>
      TOOL_MODES.find((t) => t.id === (activeChat.toolMode || 'general')) ??
      TOOL_MODES[0],
    [activeChat.toolMode]
  );

  const chatArtifacts = useMemo(
    () => Object.values(artifacts).filter((a) => a.chatId === activeChat.id),
    [artifacts, activeChat.id]
  );

  const activeArtifact = activeArtifactId ? artifacts[activeArtifactId] : null;

  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const [isParsingFiles, setIsParsingFiles] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Gemini-style '+' menu, Tools menu, Generation Params & Composer Menus state
  const [activePopover, setActivePopover] = useState<'attach' | 'tools' | 'params' | null>(null);
  const [openComposerMenu, setOpenComposerMenu] = useState<'thinking' | 'provider' | null>(null);
  const [copiedChatLink, setCopiedChatLink] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState('');
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [googleUrlInput, setGoogleUrlInput] = useState('');
  const [showGoogleImportRow, setShowGoogleImportRow] = useState<'doc' | 'sheet' | null>(null);
  const [githubRepoInput, setGithubRepoInput] = useState('');
  const [githubPathInput, setGithubPathInput] = useState('README.md');
  const [showGithubRow, setShowGithubRow] = useState(false);
  const [isImportingSource, setIsImportingSource] = useState(false);
  const [activeRightQuiz, setActiveRightQuiz] = useState<QuizPayload | null>(null);
  const [rightPanelFocus, setRightPanelFocus] = useState<'artifact' | 'quiz'>('artifact');
  const [splitRatio, setSplitRatio] = useState<number>(50);
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [quizResultsByTitle, setQuizResultsByTitle] = useState<
    Record<string, QuizResultSnapshot>
  >({});
  const [expandedFailoverIds, setExpandedFailoverIds] = useState<Record<string, boolean>>({});
  const [expandedMemoryIds, setExpandedMemoryIds] = useState<Record<string, boolean>>({});
  const [mobileViewportHeight, setMobileViewportHeight] = useState<number | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editMsgDraft, setEditMsgDraft] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (activeChat.messages.length > 0) {
      messagesEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
    }
  }, [activeChat.messages.length, isStreaming]);

  useEffect(() => {
    const updateViewport = () => {
      const desktop = window.innerWidth >= 1024;
      setIsDesktopViewport(desktop);
      if (!desktop) {
        const vv = window.visualViewport;
        if (vv && vv.height > 200 && vv.height < window.innerHeight - 50) {
          setMobileViewportHeight(Math.round(vv.height));
        } else {
          setMobileViewportHeight(null);
        }
        if (window.scrollX !== 0 || window.scrollY !== 0) {
          window.scrollTo(0, 0);
        }
      } else {
        setMobileViewportHeight(null);
      }
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('scroll', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('scroll', updateViewport);
    };
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxH = isDesktopViewport ? 160 : 108;
    const nextH = Math.max(40, Math.min(el.scrollHeight, maxH));
    el.style.height = `${nextH}px`;
  }, [activeChat.draft, isDesktopViewport]);

  useEffect(() => {
    if (activeArtifactId) {
      setRightPanelFocus('artifact');
    }
  }, [activeArtifactId]);

  useEffect(() => {
    setActiveRightQuiz(null);
    setQuizResultsByTitle({});
    setEditingMsgId(null);
    setEditMsgDraft('');
  }, [activeChat.id]);

  useEffect(() => {
    if (!isResizingSplit) return;
    const handlePointerMove = (e: PointerEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitRatio(Math.min(70, Math.max(30, Math.round(pct))));
    };
    const handlePointerUp = () => {
      setIsResizingSplit(false);
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [isResizingSplit]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setActivePopover(null);
        setOpenComposerMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActivePopover(null);
        setOpenComposerMenu(null);
        setIsCommandPaletteOpen(false);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActivePopover(null);
        setOpenComposerMenu(null);
        setIsCommandPaletteOpen((v) => !v);
        setCommandQuery('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const customList = useMemo(() => Object.values(customEndpoints), [customEndpoints]);
  const hasAnyConfiguredKey =
    serverOwnerAuthorized || Object.keys(storedKeys).length > 0 || customList.length > 0;

  // Auto-refresh free balance endpoints (OpenRouter / DeepSeek) once decrypted keys load
  const lastBalanceRefreshSigRef = useRef<string>('');
  useEffect(() => {
    const sig = [
      decryptedKeys.openrouter ? `or:${decryptedKeys.openrouter.slice(-4)}` : '',
      decryptedKeys.deepseek ? `ds:${decryptedKeys.deepseek.slice(-4)}` : '',
      ...customList
        .filter(
          (ep) =>
            decryptedCustomKeys[ep.id] &&
            (ep.resolvedBaseUrl.includes('openrouter.ai') ||
              ep.resolvedBaseUrl.includes('deepseek.com'))
        )
        .map((ep) => `${ep.id}:${decryptedCustomKeys[ep.id].slice(-4)}`),
    ]
      .filter(Boolean)
      .join('|');
    if (!sig || sig === lastBalanceRefreshSigRef.current) return;
    lastBalanceRefreshSigRef.current = sig;
    void refreshFreeProviderBalances({
      decryptedKeys,
      customEndpoints: customList,
      decryptedCustomKeys,
      onUpdate: (providerOrCustomId, update) => {
        updateProviderQuotaStatus(providerOrCustomId, update);
      },
    });
  }, [decryptedKeys, decryptedCustomKeys, customList, updateProviderQuotaStatus]);

  const availableModelChoices = useMemo(() => {
    const items: Array<{ value: string; label: string }> = [
      { value: 'auto', label: 'Auto (Smart Fallback)' },
    ];

    const hasByokGemini = Boolean(storedKeys.gemini);

    for (const providerId of priorityOrder) {
      const cfg = PROVIDERS[providerId];
      const hasAccess =
        providerId === 'gemini-server'
          ? serverOwnerAuthorized
          : Boolean(storedKeys[providerId]);
      if (!hasAccess) continue;
      const label =
        providerId === 'gemini-server'
          ? hasByokGemini
            ? 'Gemini (Workspace)'
            : 'Gemini'
          : cfg.shortName;
      items.push({
        value: `provider:${providerId}`,
        label,
      });
    }

    for (const ep of customList) {
      items.push({
        value: `custom:${ep.id}`,
        label: ep.name,
      });
    }

    return items;
  }, [priorityOrder, storedKeys, customList, serverOwnerAuthorized]);

  const validModeValues = useMemo(
    () => new Set(availableModelChoices.map((c) => c.value)),
    [availableModelChoices]
  );

  const resolvedSelectValue = getProviderChoiceValue(
    activeChat.selectedMode,
    validModeValues
  );

  const handleFilesSelected = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;

    setIsParsingFiles(true);
    setUploadError(null);
    const driveToken = getInMemoryDriveToken();

    try {
      const parsedList: Attachment[] = [];
      for (const file of list) {
        const attachment = await parseUploadedFile(file);

        // Auto-upload to Google Drive 01_User_Uploads if signed in
        if (driveToken && driveFolders) {
          try {
            setDriveSyncStatus('syncing');
            const uploaded = await uploadFileToDriveFolder({
              accessToken: driveToken,
              folderId: driveFolders.uploadsId,
              chatTopic: activeChat.title,
              cleanFileName: file.name,
              extension: file.name.split('.').pop() || 'bin',
              blob: file,
              mimeType: file.type || 'application/octet-stream',
            });
            attachment.driveFileId = uploaded.id;
            attachment.driveWebViewLink = uploaded.webViewLink;
            setDriveSyncStatus('synced');
          } catch {
            setDriveSyncStatus('error', 'Upload sync paused');
          }
        }

        parsedList.push(attachment);
      }
      setPendingAttachments((prev) => [...prev, ...parsedList]);
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : 'Unable to parse attached file.');
    } finally {
      setIsParsingFiles(false);
    }
  };

  const handleImportGoogleWorkspaceDocOrSheet = async () => {
    if (!showGoogleImportRow) return;
    const isSheet = showGoogleImportRow === 'sheet';
    const toolLabel = isSheet ? 'Google Sheets' : 'Google Docs';
    const intId = isSheet ? 'google-sheets' : 'google-docs';
    const token = getInMemoryDriveToken();
    if (!token || integrations[intId]?.enabled === false) {
      setShowGoogleImportRow(null);
      setActivePopover(null);
      setUploadError(`${toolLabel} not connected`);
      return;
    }
    const raw = googleUrlInput.trim();
    if (!raw) return;

    setIsImportingSource(true);
    setUploadError(null);
    try {
      if (isSheet) {
        const sheet = await readGoogleSheet(token, raw);
        const att: Attachment = {
          id: `att-gsheet-${Date.now()}`,
          name: `${sheet.title}.csv`,
          mimeType: 'text/csv',
          size: sheet.csv.length,
          kind: 'data',
          extractedText: sheet.csv,
        };
        setPendingAttachments((prev) => [...prev, att]);
      } else {
        const doc = await readGoogleDoc(token, raw);
        const att: Attachment = {
          id: `att-gdoc-${Date.now()}`,
          name: `${doc.title}.txt`,
          mimeType: 'text/plain',
          size: doc.text.length,
          kind: 'document',
          extractedText: doc.text,
        };
        setPendingAttachments((prev) => [...prev, att]);
      }
      setGoogleUrlInput('');
      setShowGoogleImportRow(null);
      setActivePopover(null);
    } catch (err: unknown) {
      setUploadError(formatToolConnectionError(toolLabel, err));
    } finally {
      setIsImportingSource(false);
    }
  };

  const handlePullWorkspaceSummary = async (kind: 'gmail' | 'calendar' | 'tasks') => {
    const toolNameMap = {
      gmail: 'Gmail',
      calendar: 'Google Calendar',
      tasks: 'Google Tasks',
    } as const;
    const integrationIdMap = {
      gmail: 'gmail',
      calendar: 'google-calendar',
      tasks: 'google-tasks',
    } as const;
    const toolLabel = toolNameMap[kind];
    const intId = integrationIdMap[kind];
    const token = getInMemoryDriveToken();
    if (!token || integrations[intId]?.enabled === false) {
      setActivePopover(null);
      setUploadError(`${toolLabel} not connected`);
      return;
    }
    setIsImportingSource(true);
    setUploadError(null);
    try {
      const summary = await fetchWorkspaceContextSummary(token, kind);
      const labelMap = {
        gmail: 'Gmail_Recent_Context.md',
        calendar: 'Calendar_Schedule_Context.md',
        tasks: 'Google_Tasks_Context.md',
      };
      setPendingAttachments((prev) => [
        ...prev,
        {
          id: `att-${kind}-${Date.now()}`,
          name: labelMap[kind],
          mimeType: 'text/markdown',
          size: summary.length,
          kind: 'document',
          extractedText: summary,
        },
      ]);
      setActivePopover(null);
    } catch (err: unknown) {
      setUploadError(formatToolConnectionError(toolLabel, err));
    } finally {
      setIsImportingSource(false);
    }
  };

  const handleImportGithubFile = async () => {
    const ghState = integrations.github;
    if (!ghState?.connected || ghState.enabled === false) {
      setShowGithubRow(false);
      setActivePopover(null);
      setUploadError('GitHub not connected');
      return;
    }
    const repo = githubRepoInput.trim();
    const path = githubPathInput.trim() || 'README.md';
    if (!repo.includes('/')) {
      setUploadError('Enter repository as owner/repo (e.g. vercel/next.js).');
      return;
    }
    const ghToken = ghState.token;
    setIsImportingSource(true);
    setUploadError(null);
    try {
      const res = await fetch(
        `https://api.github.com/repos/${repo}/contents/${path.replace(/^\/+/, '')}`,
        {
          headers: {
            Accept: 'application/vnd.github.raw+json',
            ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}),
          },
        }
      );
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(formatToolConnectionError('GitHub', errText, res.status));
      }
      const text = await res.text();
      setPendingAttachments((prev) => [
        ...prev,
        {
          id: `att-gh-${Date.now()}`,
          name: `${repo.split('/')[1]}-${path.split('/').pop() || 'file.txt'}`,
          mimeType: 'text/plain',
          size: text.length,
          kind: 'code',
          extractedText: text,
        },
      ]);
      setShowGithubRow(false);
      setActivePopover(null);
    } catch (err: unknown) {
      setUploadError(formatToolConnectionError('GitHub', err));
    } finally {
      setIsImportingSource(false);
    }
  };

  const handleStopGenerating = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    // Persist whatever partial assistant response was already streamed
    const latestChat = useWorkspaceStore
      .getState()
      .chats.find((c) => c.id === activeChat.id);
    const lastAssistant = latestChat
      ? [...latestChat.messages].reverse().find((m) => m.role === 'assistant')
      : null;
    if (lastAssistant) {
      updateMessageContent(activeChat.id, lastAssistant.id, (prev) => ({
        ...prev,
        content: prev.content.trim()
          ? prev.content
          : '*Generation stopped before output arrived.*',
        isError: prev.content.trim() ? prev.isError : true,
      }));
    }
  };

  const resolveByokGeminiKey = (): string | undefined => {
    if (decryptedKeys.gemini) return decryptedKeys.gemini;
    const customGemini = customList.find(
      (ep) => ep.protocol === 'gemini' && Boolean(decryptedCustomKeys[ep.id])
    );
    return customGemini ? decryptedCustomKeys[customGemini.id] : undefined;
  };

  const runStreamForHistory = async (
    historyForModel: ChatMessage[],
    overridePresetId?: string,
    overrideToolMode?: ToolModeId
  ) => {
    const effectivePreset =
      SYSTEM_PROMPT_PRESETS.find((p) => p.id === (overridePresetId ?? activeChat.presetId)) ??
      activePreset;
    const lastUserMessage = [...historyForModel]
      .reverse()
      .find((m) => m.role === 'user');
    const lastUserText = lastUserMessage?.content ?? '';

    const effectiveToolId =
      overrideToolMode ??
      detectAutoToolMode(lastUserText, activeChat.toolMode ?? 'general');
    const effectiveTool =
      TOOL_MODES.find((t) => t.id === effectiveToolId) ?? activeToolMode;

    const assistantId = `msg-${Date.now() + 1}-a`;
    const startedAt = performance.now();

    // Direct Image Generation Tool / Prompt (with multi-model, cross-provider & SVG fallback)
    if (effectiveToolId === 'create-image') {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsStreaming(true);
      appendMessage(activeChat.id, {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now() + 1,
        toolModeUsed: effectiveToolId,
      });
      try {
        const selection = parseSelectionMode(activeChat.selectedMode);
        const isLockedMode = selection.kind !== 'auto';

        const allowGeminiImage =
          selection.kind === 'auto' ||
          (selection.kind === 'builtin' &&
            (selection.providerId === 'gemini' || selection.providerId === 'gemini-server')) ||
          (selection.kind === 'custom' &&
            customEndpoints[selection.endpointId]?.protocol === 'gemini');

        const allowServerGeminiImage =
          allowGeminiImage &&
          serverOwnerAuthorized &&
          (selection.kind === 'auto' ||
            (selection.kind === 'builtin' && selection.providerId === 'gemini-server'));

        const byokGeminiKeyForImage = !allowGeminiImage
          ? undefined
          : selection.kind === 'custom'
          ? decryptedCustomKeys[selection.endpointId]
          : selection.kind === 'builtin' && selection.providerId === 'gemini'
          ? decryptedKeys.gemini
          : selection.kind === 'auto'
          ? resolveByokGeminiKey()
          : undefined;

        const openaiImageEndpoints = [
          ...(decryptedKeys.openai &&
          (selection.kind === 'auto' ||
            (selection.kind === 'builtin' && selection.providerId === 'openai'))
            ? [
                {
                  id: 'openai',
                  label: 'OpenAI',
                  baseUrl: 'https://api.openai.com/v1',
                  apiKey: decryptedKeys.openai,
                },
              ]
            : []),
          ...customList
            .filter(
              (ep) =>
                ep.protocol === 'openai-compatible' &&
                ep.resolvedBaseUrl.includes('openai.com') &&
                Boolean(decryptedCustomKeys[ep.id]) &&
                (selection.kind === 'auto' ||
                  (selection.kind === 'custom' && ep.id === selection.endpointId))
            )
            .map((ep) => ({
              id: ep.id,
              label: ep.name,
              baseUrl: ep.resolvedBaseUrl,
              apiKey: decryptedCustomKeys[ep.id]!,
            })),
        ];

        try {
          if (
            !allowServerGeminiImage &&
            !byokGeminiKeyForImage &&
            openaiImageEndpoints.length === 0
          ) {
            throw new Error('Selected provider uses vector SVG rendering.');
          }

          const res = await generateWorkspaceImage({
            prompt: lastUserText,
            byokGeminiKey: byokGeminiKeyForImage,
            allowServerOwnerGemini: allowServerGeminiImage,
            openaiEndpoints: openaiImageEndpoints,
            signal: controller.signal,
          });
          const latencyMs = Math.round(performance.now() - startedAt);
          const mediaItems = res.images.map((img, idx) => ({
            id: `media-img-${Date.now()}-${idx}`,
            kind: 'image' as const,
            dataUrl: img.dataUrl,
            mimeType: img.mimeType,
            prompt: lastUserText,
            createdAt: Date.now(),
          }));
          updateMessageContent(activeChat.id, assistantId, (prev) => ({
            ...prev,
            content: res.text || `Generated image for: "${lastUserText}"`,
            generatedMedia: mediaItems,
            groundingSources: res.groundingSources,
            providerUsed: res.providerUsed,
            modelUsed: res.modelUsed,
            failoverNotice: !isLockedMode ? res.failoverNotice ?? prev.failoverNotice : undefined,
            latencyMs,
          }));
        } catch (imgErr: unknown) {
          if ((imgErr as { name?: string })?.name === 'AbortError' || controller.signal.aborted) {
            throw imgErr;
          }

          // Raster image models unavailable or 0-quota: fall back within the locked provider
          // (or across all connected providers in Auto mode) to render a crisp vector SVG illustration.
          const svgFallback = await streamWithAutoFailover({
            messages: [
              {
                id: `svg-req-${Date.now()}`,
                role: 'user',
                createdAt: Date.now(),
                content: `Create a clean, detailed, colorful vector SVG illustration for: "${lastUserText}".`,
              },
            ],
            systemPrompt:
              'You are a vector illustrator. Output ONLY a single valid, self-contained <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">...</svg> artwork with rich shapes, clean sky/background gradients, and crisp composition. Do not output JSON, tool calls, or markdown explanations.',
            selectedMode: activeChat.selectedMode,
            priorityOrder,
            decryptedKeys,
            selectedModelsByProvider,
            allowServerOwnerGemini: serverOwnerAuthorized,
            customEndpoints: customList,
            decryptedCustomKeys,
            temperature: 0.5,
            maxOutputTokens: 4096,
            thinkingLevel: 'low',
            enableSearch: false,
            signal: controller.signal,
            onProviderQuotaUpdate: (providerOrCustomId, update) => {
              updateProviderQuotaStatus(providerOrCustomId, update);
            },
            onToken: () => {},
          });

          const svgMatch = svgFallback.fullText.match(/<svg\b[\s\S]*?<\/svg>/i);
          if (!svgMatch) {
            throw imgErr;
          }
          const cleanSvg = svgMatch[0].includes('xmlns=')
            ? svgMatch[0]
            : svgMatch[0].replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
          const encodedSvg = `data:image/svg+xml;base64,${btoa(
            unescape(encodeURIComponent(cleanSvg))
          )}`;
          const latencyMs = Math.round(performance.now() - startedAt);
          const imgErrMsg =
            imgErr instanceof Error ? imgErr.message : 'Raster image quota unavailable';

          updateMessageContent(activeChat.id, assistantId, (prev) => ({
            ...prev,
            content: `Generated vector illustration for: "${lastUserText}"`,
            generatedMedia: [
              {
                id: `media-svg-${Date.now()}`,
                kind: 'image',
                dataUrl: encodedSvg,
                mimeType: 'image/svg+xml',
                prompt: lastUserText,
                createdAt: Date.now(),
              },
            ],
            providerUsed: svgFallback.providerUsed,
            modelUsed: svgFallback.modelUsed,
            failoverNotice:
              !isLockedMode &&
              (allowServerGeminiImage || Boolean(byokGeminiKeyForImage) || openaiImageEndpoints.length > 0)
                ? {
                    fromProvider: serverOwnerAuthorized ? 'gemini-server' : 'gemini',
                    fromModel: 'gemini-image',
                    toProvider: svgFallback.providerUsed,
                    toModel: svgFallback.modelUsed,
                    reason: `${imgErrMsg} — rendered vector SVG illustration`,
                  }
                : undefined,
            latencyMs,
          }));
        }
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === 'AbortError') {
          updateMessageContent(activeChat.id, assistantId, (prev) => ({
            ...prev,
            content: prev.content || '*Image generation stopped.*',
          }));
        } else {
          const message = err instanceof Error ? err.message : 'Image generation failed.';
          const quotaErr = classifyQuotaError(0, message);
          const lockedSel = parseSelectionMode(activeChat.selectedMode);
          if (quotaErr.status !== 'unknown') {
            if (lockedSel.kind === 'builtin') {
              updateProviderQuotaStatus(lockedSel.providerId, {
                quotaStatus: quotaErr.status,
                quotaMessage: quotaErr.summary,
              });
            } else if (lockedSel.kind === 'custom') {
              updateProviderQuotaStatus(lockedSel.endpointId, {
                quotaStatus: quotaErr.status,
                quotaMessage: quotaErr.summary,
              });
            }
          }
          updateMessageContent(activeChat.id, assistantId, (prev) => ({
            ...prev,
            content: `Image generation failed: ${message}`,
            isError: true,
          }));
        }
      } finally {
        abortControllerRef.current = null;
        setIsStreaming(false);
      }
      return;
    }

    // Direct Video Generation Tool / Prompt
    if (effectiveToolId === 'create-video') {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsStreaming(true);
      appendMessage(activeChat.id, {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now() + 1,
        toolModeUsed: effectiveToolId,
      });
      try {
        const res = await generateWorkspaceVideo({
          prompt: lastUserText,
          byokGeminiKey: resolveByokGeminiKey(),
          signal: controller.signal,
        });
        const latencyMs = Math.round(performance.now() - startedAt);
        updateMessageContent(activeChat.id, assistantId, (prev) => ({
          ...prev,
          content: res.summary || `Generated video for: "${lastUserText}"`,
          generatedMedia: [
            {
              id: `media-vid-${Date.now()}`,
              kind: 'video',
              dataUrl: res.videoDataUrl,
              mimeType: res.mimeType,
              prompt: lastUserText,
              createdAt: Date.now(),
            },
          ],
          providerUsed: serverOwnerAuthorized ? 'gemini-server' : 'gemini',
          modelUsed: res.modelUsed,
          latencyMs,
        }));
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === 'AbortError') {
          updateMessageContent(activeChat.id, assistantId, (prev) => ({
            ...prev,
            content: prev.content || '*Video generation stopped.*',
          }));
        } else {
          const message = err instanceof Error ? err.message : 'Video generation failed.';
          updateMessageContent(activeChat.id, assistantId, (prev) => ({
            ...prev,
            content: `Video generation failed: ${message}`,
            isError: true,
          }));
        }
      } finally {
        abortControllerRef.current = null;
        setIsStreaming(false);
      }
      return;
    }

    const systemPromptParts = [CORE_STUDY_COLLABORATOR_PROMPT];
    if (effectivePreset.id !== 'general' && effectivePreset.prompt) {
      systemPromptParts.push(effectivePreset.prompt);
    }
    if (effectiveTool.systemAddendum) {
      systemPromptParts.push(effectiveTool.systemAddendum);
    }

    // Global Cross-Chat Trained Instructions & Settings Rules (always read latest store state)
    const latestTrainingRules = useWorkspaceStore.getState().customInstructions;
    const globalTrainingBlock = buildGlobalTrainingPromptBlock(latestTrainingRules);
    if (globalTrainingBlock) {
      systemPromptParts.push(globalTrainingBlock);
    }

    if (activeChat.generationParams?.customSystemInstructions?.trim()) {
      systemPromptParts.push(activeChat.generationParams.customSystemInstructions.trim());
    }

    // Interactive Quiz Detection (MCQ or Short Questions)
    const explicitQuizMode =
      effectiveToolId === 'take-quiz'
        ? /\bshort/i.test(lastUserText)
          ? 'short'
          : 'mcq'
        : detectQuizIntent(lastUserText);
    if (explicitQuizMode) {
      const requestedCount = extractRequestedQuestionCount(lastUserText, 10);
      systemPromptParts.push(buildQuizPromptInstruction(explicitQuizMode, requestedCount));
    }

    const effectiveThinkingLevel: ThinkingLevelOption =
      activeChat.thinkingLevel || 'low';
    const enableWebSearch =
      !explicitQuizMode &&
      shouldEnableWebSearch(lastUserText, effectiveThinkingLevel, effectiveToolId);

    const placeholderAssistant: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      createdAt: Date.now() + 1,
      thinkingLevelUsed: effectiveThinkingLevel,
      toolModeUsed: effectiveToolId,
    };

    setIsStreaming(true);
    appendMessage(activeChat.id, placeholderAssistant);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let accumulated = '';
    let latestGrounding: GroundingSource[] = [];
    try {
      const result = await streamWithAutoFailover({
        messages: historyForModel,
        systemPrompt: systemPromptParts.join('\n\n'),
        selectedMode: activeChat.selectedMode,
        priorityOrder,
        decryptedKeys,
        selectedModelsByProvider,
        allowServerOwnerGemini: serverOwnerAuthorized,
        customEndpoints: customList,
        decryptedCustomKeys,
        temperature: activeChat.generationParams?.temperature,
        maxOutputTokens: activeChat.generationParams?.maxOutputTokens,
        thinkingLevel: effectiveThinkingLevel,
        enableSearch: enableWebSearch,
        signal: controller.signal,
        onGroundingSources: (sources) => {
          latestGrounding = sources;
          updateMessageContent(
            activeChat.id,
            assistantId,
            (prev) => ({
              ...prev,
              groundingSources: sources,
            }),
            { skipPersist: true }
          );
        },
        onFailover: (notice) => {
          updateMessageContent(
            activeChat.id,
            assistantId,
            (prev) => ({
              ...prev,
              failoverNotice: notice,
            }),
            { skipPersist: true }
          );
        },
        onModelAdopted: (providerId, newModel) => {
          adoptWorkingModel(providerId, newModel);
        },
        onProviderQuotaUpdate: (providerOrCustomId, update) => {
          updateProviderQuotaStatus(providerOrCustomId, update);
        },
        onToken: (chunk, activeProvider, activeModel) => {
          accumulated += chunk;
          updateMessageContent(
            activeChat.id,
            assistantId,
            (prev) => ({
              ...prev,
              content: accumulated,
              providerUsed: activeProvider,
              modelUsed: activeModel,
            }),
            { skipPersist: true }
          );
          const fenceCount = (accumulated.match(/```/g) ?? []).length;
          if (
            fenceCount >= 2 &&
            fenceCount % 2 === 0 &&
            chunk.includes('`') &&
            !explicitQuizMode &&
            !accumulated.includes('"interactive_quiz"')
          ) {
            syncArtifactsFromMessage(activeChat.id, assistantId, accumulated, {
              forceDocument: effectiveToolId === 'write-document',
            });
          }
        },
      });

      const latencyMs = Math.round(performance.now() - startedAt);
      const finalText = (result.fullText || accumulated).trim();
      if (!finalText) {
        updateMessageContent(activeChat.id, assistantId, (prev) => ({
          ...prev,
          content:
            'The model finished without returning text output. Try again or switch model/provider.',
          isError: true,
          providerUsed: result.providerUsed,
          modelUsed: result.modelUsed,
          latencyMs,
        }));
        return;
      }

      const inputTokens = historyForModel.reduce(
        (sum, m) => sum + estimateTokens(m.content),
        0
      );
      const outputTokens = estimateTokens(finalText);

      recordProviderTokenUsage(result.providerUsed, inputTokens + outputTokens);

      const parsedQuiz = parseQuizFromContent(finalText);
      const finalSources =
        result.groundingSources && result.groundingSources.length > 0
          ? result.groundingSources
          : latestGrounding;

      updateMessageContent(activeChat.id, assistantId, (prev) => ({
        ...prev,
        content: finalText,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        thinkingLevelUsed: effectiveThinkingLevel,
        groundingSources: finalSources.length > 0 ? finalSources : prev.groundingSources,
        quizData: parsedQuiz ?? prev.quizData,
        latencyMs,
        failoverNotice: result.failoverNotice ?? prev.failoverNotice,
        tokenUsage: {
          inputTokens,
          outputTokens,
          estimatedCostUsd: (inputTokens * 0.1 + outputTokens * 0.4) / 1_000_000,
        },
      }));

      if (parsedQuiz) {
        setActiveRightQuiz(parsedQuiz);
        setRightPanelFocus('quiz');
      }

      const artifactScanSource = parsedQuiz ? stripQuizJsonBlock(finalText) : finalText;
      if (artifactScanSource) {
        syncArtifactsFromMessage(activeChat.id, assistantId, artifactScanSource, {
          forceDocument: effectiveToolId === 'write-document',
        });
      }

      // Auto-backup chat history to Google Drive if signed in
      const token = getInMemoryDriveToken();
      if (token && driveFolders) {
        const latestChat = useWorkspaceStore
          .getState()
          .chats.find((c) => c.id === activeChat.id);
        if (latestChat) {
          void backupChatHistoryToDrive({
            accessToken: token,
            folders: driveFolders,
            chat: latestChat,
          })
            .then((backup) => {
              updateChatDriveBackup(activeChat.id, backup.id, backup.webViewLink);
              setDriveSyncStatus('synced');
            })
            .catch(() => {
              // Non-blocking background backup
            });
        }
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') {
        updateMessageContent(activeChat.id, assistantId, (prev) => ({
          ...prev,
          content: accumulated || prev.content || '*Generation stopped before output arrived.*',
          isError: accumulated || prev.content ? prev.isError : true,
        }));
        if (accumulated) {
          syncArtifactsFromMessage(activeChat.id, assistantId, accumulated, {
            forceDocument: effectiveToolId === 'write-document',
          });
        }
      } else {
        const message = err instanceof Error ? err.message : 'Generation failed.';
        updateMessageContent(activeChat.id, assistantId, (prev) => ({
          ...prev,
          content: accumulated
            ? `${accumulated}\n\n---\n*Stream interrupted: ${message}*`
            : `Unable to complete request: ${message}`,
          isError: true,
        }));
      }
    } finally {
      abortControllerRef.current = null;
      setIsStreaming(false);
    }
  };

  const handleSendMessage = async (
    overridePrompt?: string,
    overridePresetId?: string,
    overrideToolMode?: ToolModeId
  ) => {
    const text = (overridePrompt ?? activeChat.draft).trim();
    if ((!text && pendingAttachments.length === 0) || isStreaming) return;

    if (!hasAnyConfiguredKey) {
      setUploadError(
        'Guest Mode protects the host API key. Click "Connect API Key / Link" to add your own provider link + key, or sign in with Google.'
      );
      setApiKeyModalOpen(true);
      return;
    }

    const currentTool = activeChat.toolMode || 'general';
    const resolvedToolMode =
      overrideToolMode ?? detectAutoToolMode(text, currentTool);
    if (!overrideToolMode && currentTool === 'general' && resolvedToolMode !== 'general') {
      updateChatToolMode(activeChat.id, resolvedToolMode);
    }

    const learnedChanges = text
      ? learnInstructionsFromChat(text, {
          chatId: activeChat.id,
          chatTitle: activeChat.title,
        })
      : [];

    const userMessage: ChatMessage = {
      id: `msg-${Date.now()}-u`,
      role: 'user',
      content: text || 'Please analyze the attached file(s).',
      createdAt: Date.now(),
      attachments: pendingAttachments.length > 0 ? [...pendingAttachments] : undefined,
      learnedMemoryChanges: learnedChanges.length > 0 ? learnedChanges : undefined,
    };

    const historyForModel = [...activeChat.messages, userMessage];

    appendMessage(activeChat.id, userMessage);
    if (!overridePrompt) {
      updateChatDraft(activeChat.id, '');
    }
    setPendingAttachments([]);
    setActivePopover(null);
    setUploadError(null);

    await runStreamForHistory(historyForModel, overridePresetId, resolvedToolMode);
  };

  const handleRegenerateAssistant = async (assistantMessageId: string) => {
    if (isStreaming) return;
    if (!hasAnyConfiguredKey) {
      setApiKeyModalOpen(true);
      return;
    }
    const historyBefore = truncateChatFromMessage(activeChat.id, assistantMessageId);
    if (historyBefore.length === 0) return;
    await runStreamForHistory(historyBefore);
  };

  const handleSaveEditedUserMessage = async (messageId: string) => {
    if (isStreaming) return;
    const trimmed = editMsgDraft.trim();
    if (!trimmed) return;
    if (!hasAnyConfiguredKey) {
      setUploadError(
        'Guest Mode protects the host API key. Click "Connect API Key / Link" to add your own provider link + key, or sign in with Google.'
      );
      setApiKeyModalOpen(true);
      return;
    }
    const historyForModel = editMessageBranch(activeChat.id, messageId, trimmed);
    setEditingMsgId(null);
    setEditMsgDraft('');
    if (historyForModel.length > 0) {
      await runStreamForHistory(historyForModel);
    }
  };

  const handleCopyMessage = async (msgId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMsgId(msgId);
      setTimeout(() => setCopiedMsgId(null), 1600);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleCopyChatLink = async () => {
    try {
      const shareUrl = buildShareableChatUrl(activeChat.id);
      await navigator.clipboard.writeText(shareUrl);
      setCopiedChatLink(true);
      setTimeout(() => setCopiedChatLink(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleOpenArtifactByCode = (code: string) => {
    const normalized = code.trim();
    const match = chatArtifacts.find((art) =>
      art.versions.some((v) => v.content.trim() === normalized)
    );
    if (match) {
      setActiveArtifactId(match.id);
      return;
    }
    const msgWithCode = activeChat.messages.find((m) =>
      m.content.includes(normalized.slice(0, 60))
    );
    if (msgWithCode) {
      syncArtifactsFromMessage(activeChat.id, msgWithCode.id, msgWithCode.content);
      return;
    }
    if (chatArtifacts.length > 0) {
      setActiveArtifactId(chatArtifacts[chatArtifacts.length - 1].id);
    }
  };

  const handleExportZipBundle = async () => {
    if (isExportingZip) return;
    setIsExportingZip(true);
    setUploadError(null);
    try {
      const versions = chatArtifacts
        .map((a) => a.versions[a.versions.length - 1])
        .filter((v): v is NonNullable<typeof v> => Boolean(v));
      const bundle = await exportWorkspaceBundleZip(activeChat, versions, quizResultsByTitle);
      downloadBlob(bundle.blob, bundle.filename);
    } catch (err: unknown) {
      setUploadError(
        err instanceof Error ? err.message : 'Unable to export ZIP bundle.'
      );
    } finally {
      setIsExportingZip(false);
    }
  };

  const ActiveToolIcon = getToolIcon(activeToolMode.id);
  const lastMessage = activeChat.messages[activeChat.messages.length - 1];
  const activeStreamingMessageId =
    isStreaming && lastMessage?.role === 'assistant' ? lastMessage.id : null;

  return (
    <div
      style={
        !isDesktopViewport && mobileViewportHeight
          ? { height: `${mobileViewportHeight}px` }
          : undefined
      }
      className="flex h-[100dvh] w-full max-w-full overflow-hidden bg-zinc-50 dark:bg-[#111113] text-zinc-900 dark:text-zinc-100"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files.length > 0) {
          void handleFilesSelected(e.dataTransfer.files);
        }
      }}
    >
      {/* Left Collapsible Sidebar */}
      {sidebarOpen && (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-30 bg-black/25 lg:hidden"
          />
          <div className="fixed inset-y-0 left-0 z-40 lg:static lg:z-auto">
            <Sidebar onGoogleSignIn={onGoogleSignIn} onSignOut={onSignOut} />
          </div>
        </>
      )}

      {/* Center + Right Split Workspace */}
      <div
        ref={splitContainerRef}
        className={`flex min-w-0 flex-1 overflow-hidden ${isResizingSplit ? 'select-none' : ''}`}
      >
        {/* Center Chat Stream Column */}
        <div
          style={
            isDesktopViewport &&
            ((rightPanelFocus === 'quiz' && activeRightQuiz) ||
              Boolean(activeArtifact) ||
              Boolean(activeRightQuiz))
              ? { width: `${splitRatio}%` }
              : undefined
          }
          className="flex min-w-0 flex-1 flex-col lg:flex-none lg:w-full"
        >
          {/* Top Workspace Header */}
          <header className="flex items-center justify-between gap-1.5 sm:gap-2 border-b border-zinc-200 dark:border-zinc-800 bg-white/80 dark:bg-[#141417]/80 backdrop-blur-sm px-2.5 py-2 sm:px-4 sm:py-2.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2 overflow-hidden">
              {!sidebarOpen && (
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  aria-label="Open sidebar"
                  className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 shrink-0"
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </button>
              )}

              <h1 className="truncate text-xs sm:text-sm font-semibold text-zinc-900 dark:text-zinc-100 min-w-0 flex-1 max-w-[260px]">
                {activeChat.title}
              </h1>

              {/* System Prompt Preset Selector */}
              <label htmlFor="preset-select" className="sr-only">
                System Prompt Preset
              </label>
              <select
                id="preset-select"
                value={activeChat.presetId}
                onChange={(e) => updateChatPreset(activeChat.id, e.target.value)}
                className="hidden sm:block min-w-0 max-w-[145px] shrink rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1 text-xs font-medium text-zinc-700 dark:text-zinc-200"
              >
                {SYSTEM_PROMPT_PRESETS.map((preset) => (
                  <option
                    key={preset.id}
                    value={preset.id}
                    className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                  >
                    {preset.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              {!(activeArtifact || activeRightQuiz) && (
                <button
                  type="button"
                  onClick={() => {
                    setIsCommandPaletteOpen(true);
                    setCommandQuery('');
                  }}
                  aria-label="Open quick command palette"
                  title="Quick Command Palette (Ctrl/Cmd + K)"
                  className="hidden xl:inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-xs text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 whitespace-nowrap shrink-0"
                >
                  <Command className="h-3 w-3" />
                  <span>K</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setSettingsModalOpen(true, 'integrations')}
                aria-label="Open Settings and Tool Integrations"
                title="Settings & Tool Integrations"
                className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-1.5 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors shrink-0"
              >
                <Settings className="h-4 w-4" />
              </button>

              {activeChat.messages.length > 0 && (
                <>
                  <button
                    type="button"
                    id="copy-chat-link-btn"
                    onClick={() => void handleCopyChatLink()}
                    aria-label="Copy direct chat sub-link"
                    title={`Copy direct link to this conversation (${buildShareableChatUrl(activeChat.id)})`}
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-[11px] sm:text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
                  >
                    {copiedChatLink ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Link2 className="h-3.5 w-3.5" />
                    )}
                    <span className="hidden md:inline">
                      {copiedChatLink ? 'Link Copied' : 'Link'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={isExportingZip}
                    onClick={() => void handleExportZipBundle()}
                    aria-label="Export full chat PDF and organized artifacts as ZIP"
                    title="Download Full Chat PDF + Organized Subfolders (.zip)"
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 sm:px-2.5 py-1 text-[11px] sm:text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {isExportingZip ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Archive className="h-3.5 w-3.5" />
                    )}
                    <span className="hidden sm:inline">
                      {isExportingZip ? 'Exporting...' : 'ZIP'}
                    </span>
                    <span className="sm:hidden">ZIP</span>
                  </button>
                </>
              )}

              {chatArtifacts.length > 0 && !activeArtifact && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveArtifactId(chatArtifacts[chatArtifacts.length - 1].id);
                    setRightPanelFocus('artifact');
                  }}
                  aria-label={`Open artifact preview (${chatArtifacts.length})`}
                  className="inline-flex items-center gap-1 sm:gap-1.5 rounded-lg bg-blue-600 px-2 sm:px-2.5 py-1 text-[11px] sm:text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
                >
                  <PanelRightOpen className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Preview</span>
                  <span>({chatArtifacts.length})</span>
                </button>
              )}
            </div>
          </header>

          {/* Messages Viewport */}
          <main className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-4 sm:px-6 sm:py-6">
            <div className="mx-auto max-w-3xl space-y-5 sm:space-y-6 min-w-0">
              {activeChat.messages.length === 0 ? (
                <div className="py-4 sm:py-16 space-y-6 sm:space-y-8">
                  <div className="space-y-2.5">
                    <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 text-balance">
                      What would you like to build or analyze?
                    </h2>
                    <p className="text-sm text-zinc-600 dark:text-zinc-400">
                      Preset:{' '}
                      <span className="font-medium text-zinc-800 dark:text-zinc-200">
                        {activePreset.name}
                      </span>{' '}
                      · Tool:{' '}
                      <span className="font-medium text-zinc-800 dark:text-zinc-200">
                        {activeToolMode.name}
                      </span>{' '}
                      — {activePreset.description}
                    </p>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    {STARTER_PROMPTS.map((starter) => (
                      <button
                        key={starter.title}
                        type="button"
                        onClick={() => {
                          updateChatPreset(activeChat.id, starter.presetId);
                          updateChatToolMode(activeChat.id, starter.toolMode);
                          void handleSendMessage(
                            starter.prompt,
                            starter.presetId,
                            starter.toolMode
                          );
                        }}
                        className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619] p-4 text-left hover:border-blue-500/60 dark:hover:border-blue-500/60 transition-colors flex flex-col justify-between gap-3"
                      >
                        <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 leading-snug">
                          {starter.title}
                        </span>
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-2">
                          {starter.prompt}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                activeChat.messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const msgArtifacts = (msg.artifactIds ?? [])
                    .map((id) => artifacts[id])
                    .filter(Boolean);

                  return (
                    <article
                      key={msg.id}
                      className={`flex flex-col min-w-0 max-w-full ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      {isUser ? (
                        <>
                        {editingMsgId === msg.id ? (
                          <div className="w-full max-w-[92%] sm:max-w-[85%] rounded-2xl border border-blue-600 bg-white dark:bg-zinc-900 p-3 shadow-sm space-y-2.5">
                            <label htmlFor={`edit-msg-${msg.id}`} className="sr-only">
                              Edit message
                            </label>
                            <textarea
                              id={`edit-msg-${msg.id}`}
                              autoFocus
                              rows={3}
                              value={editMsgDraft}
                              onChange={(e) => setEditMsgDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                  e.preventDefault();
                                  void handleSaveEditedUserMessage(msg.id);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingMsgId(null);
                                  setEditMsgDraft('');
                                }
                              }}
                              className="w-full resize-y rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950/60 px-3 py-2 text-base sm:text-sm leading-relaxed text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                            />
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMsgId(null);
                                  setEditMsgDraft('');
                                }}
                                className="rounded-lg border border-zinc-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={!editMsgDraft.trim() || isStreaming}
                                onClick={() => void handleSaveEditedUserMessage(msg.id)}
                                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40 transition-colors"
                              >
                                Save &amp; Send
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="max-w-[92%] sm:max-w-[85%] rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-800/80 px-3.5 py-2.5 sm:px-4 sm:py-3 text-[14px] sm:text-[15px] leading-relaxed text-zinc-900 dark:text-zinc-100 space-y-2.5 break-words overflow-hidden">
                              {msg.attachments && msg.attachments.length > 0 && (
                                <div className="flex flex-wrap gap-2">
                                  {msg.attachments.map((att) => (
                                    <div
                                      key={att.id}
                                      className="flex items-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                                    >
                                      {att.kind === 'image' && att.base64Data ? (
                                        <img
                                          src={att.base64Data}
                                          alt={att.name}
                                          className="h-7 w-7 rounded object-cover"
                                        />
                                      ) : att.kind === 'data' ? (
                                        <FileSpreadsheet className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                                      ) : att.kind === 'code' ? (
                                        <FileCode className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                                      ) : (
                                        <FileText className="h-4 w-4 text-zinc-500" />
                                      )}
                                      <span className="max-w-[140px] truncate font-medium">
                                        {att.name}
                                      </span>
                                      {att.driveWebViewLink && (
                                        <a
                                          href={att.driveWebViewLink}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          aria-label={`Open ${att.name} in Google Drive`}
                                          className="text-emerald-600 dark:text-emerald-400 hover:underline inline-flex items-center gap-0.5"
                                        >
                                          <Check className="h-3 w-3" />
                                          <ExternalLink className="h-3 w-3" />
                                        </a>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                              <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                            </div>

                            {/* User Message Actions & Saved Version Switcher (< 1 / 2 >) */}
                            {(() => {
                              const totalVersions = msg.branches?.length ?? 1;
                              const activeVersionIdx = Math.min(
                                Math.max(0, msg.activeBranchIndex ?? totalVersions - 1),
                                totalVersions - 1
                              );
                              return (
                                <div className="mt-1 flex flex-wrap items-center justify-end gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                                  {totalVersions > 1 && (
                                    <div className="inline-flex items-center gap-0.5 mr-1 rounded-md px-1 py-0.5">
                                      <button
                                        type="button"
                                        disabled={isStreaming || activeVersionIdx <= 0}
                                        onClick={() =>
                                          switchMessageBranch(
                                            activeChat.id,
                                            msg.id,
                                            activeVersionIdx - 1
                                          )
                                        }
                                        aria-label="Previous message version"
                                        className="rounded p-0.5 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 disabled:opacity-35 transition-colors"
                                      >
                                        <ChevronLeft className="h-3.5 w-3.5" />
                                      </button>
                                      <span
                                        data-branch-indicator={msg.id}
                                        className="px-1 font-medium tabular-nums text-zinc-600 dark:text-zinc-300"
                                      >
                                        {activeVersionIdx + 1} / {totalVersions}
                                      </span>
                                      <button
                                        type="button"
                                        disabled={
                                          isStreaming || activeVersionIdx >= totalVersions - 1
                                        }
                                        onClick={() =>
                                          switchMessageBranch(
                                            activeChat.id,
                                            msg.id,
                                            activeVersionIdx + 1
                                          )
                                        }
                                        aria-label="Next message version"
                                        className="rounded p-0.5 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 disabled:opacity-35 transition-colors"
                                      >
                                        <ChevronRight className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => void handleCopyMessage(msg.id, msg.content)}
                                    aria-label="Copy message"
                                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                                  >
                                    {copiedMsgId === msg.id ? (
                                      <>
                                        <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                                        <span>Copied</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="h-3 w-3" />
                                        <span>Copy</span>
                                      </>
                                    )}
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isStreaming}
                                    onClick={() => {
                                      setEditingMsgId(msg.id);
                                      setEditMsgDraft(msg.content);
                                    }}
                                    aria-label="Edit message"
                                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 disabled:opacity-40 transition-colors"
                                  >
                                    <Pencil className="h-3 w-3" />
                                    <span>Edit</span>
                                  </button>
                                </div>
                              );
                            })()}
                          </>
                        )}
                        {msg.learnedMemoryChanges && msg.learnedMemoryChanges.length > 0 && (() => {
                          const isMemoryExpanded = Boolean(expandedMemoryIds[msg.id]);
                          const firstChange = msg.learnedMemoryChanges[0];
                          const summaryText =
                            firstChange.action === 'removed'
                              ? `Removed memory · ${msg.learnedMemoryChanges.map((c) => c.title).join(', ')}`
                              : `Updated memory · ${msg.learnedMemoryChanges.map((c) => c.title).join(', ')}`;
                          return (
                            <div className="mt-1.5 flex max-w-[92%] sm:max-w-[85%] flex-col items-end">
                              <button
                                type="button"
                                aria-expanded={isMemoryExpanded}
                                onClick={() =>
                                  setExpandedMemoryIds((prev) => ({
                                    ...prev,
                                    [msg.id]: !prev[msg.id],
                                  }))
                                }
                                className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                              >
                                <Brain className="h-3 w-3 shrink-0 opacity-75" />
                                <span className="truncate">{summaryText}</span>
                                <ChevronRight
                                  className={`h-3 w-3 shrink-0 opacity-70 transition-transform duration-150 ${
                                    isMemoryExpanded ? 'rotate-90' : ''
                                  }`}
                                />
                              </button>
                              {isMemoryExpanded && (
                                <div className="mt-1 flex flex-col items-end gap-1 border-r border-zinc-200 dark:border-zinc-800 pr-2.5 py-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                                  {msg.learnedMemoryChanges.map((ch) => (
                                    <span key={`${ch.id}-${ch.action}`} className="text-right">
                                      {ch.action === 'removed'
                                        ? `Removed across all chats: ${ch.text}`
                                        : ch.action === 'updated'
                                        ? `Updated across all chats: ${ch.text}`
                                        : `Saved across all chats: ${ch.text}`}
                                    </span>
                                  ))}
                                  <div className="flex items-center gap-3 pt-0.5">
                                    {msg.learnedMemoryChanges.some((c) => c.action === 'added') && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          for (const ch of msg.learnedMemoryChanges ?? []) {
                                            if (ch.action === 'added') {
                                              deleteCustomInstruction(ch.id);
                                            }
                                          }
                                          updateMessageContent(activeChat.id, msg.id, (prev) => ({
                                            ...prev,
                                            learnedMemoryChanges: undefined,
                                          }));
                                        }}
                                        className="font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 underline underline-offset-2"
                                      >
                                        Undo
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => setSettingsModalOpen(true, 'instructions')}
                                      className="font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 underline underline-offset-2"
                                    >
                                      Manage
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </>
                      ) : (
                        <div className="w-full min-w-0 max-w-full space-y-2.5">
                          {/* Model indicator & Telemetry */}
                          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                              <span className="inline-flex h-5 w-6 items-center justify-center overflow-hidden rounded-md bg-white ring-1 ring-zinc-200/80 dark:ring-zinc-700/80 shrink-0">
                                <img
                                  src="./assets/aistudio/image_f2e4ccca.png"
                                  alt=""
                                  aria-hidden="true"
                                  className="h-full w-full object-contain object-top scale-[1.03]"
                                />
                              </span>
                              <span>Nou AI</span>
                            </span>
                            {msg.providerUsed && msg.modelUsed && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-[11px]">
                                  {PROVIDERS[msg.providerUsed as ProviderId]?.shortName ||
                                    customEndpoints[msg.providerUsed]?.name ||
                                    msg.providerUsed}{' '}
                                  ({msg.modelUsed})
                                </span>
                              </>
                            )}
                            {typeof msg.latencyMs === 'number' && msg.latencyMs > 0 && (
                              <span className="text-[11px] tabular-nums text-zinc-400">
                                · {(msg.latencyMs / 1000).toFixed(2)}s
                              </span>
                            )}
                            {msg.tokenUsage && (
                              <span className="text-[11px] tabular-nums text-zinc-400">
                                · {msg.tokenUsage.outputTokens} tok
                              </span>
                            )}
                          </div>

                          {msg.failoverNotice && (() => {
                            const isFailoverExpanded = Boolean(expandedFailoverIds[msg.id]);
                            const toProviderName =
                              PROVIDERS[msg.failoverNotice.toProvider as ProviderId]?.shortName ||
                              customEndpoints[msg.failoverNotice.toProvider]?.name ||
                              msg.failoverNotice.toProvider;
                            const fromProviderName =
                              PROVIDERS[msg.failoverNotice.fromProvider as ProviderId]?.shortName ||
                              customEndpoints[msg.failoverNotice.fromProvider]?.name ||
                              msg.failoverNotice.fromProvider;
                            return (
                              <div className="-mt-1">
                                <button
                                  type="button"
                                  aria-expanded={isFailoverExpanded}
                                  onClick={() =>
                                    setExpandedFailoverIds((prev) => ({
                                      ...prev,
                                      [msg.id]: !prev[msg.id],
                                    }))
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-md py-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                                >
                                  <RefreshCw className="h-3 w-3 shrink-0 opacity-75" />
                                  <span>Switched to {toProviderName}</span>
                                  <ChevronRight
                                    className={`h-3 w-3 shrink-0 opacity-70 transition-transform duration-150 ${
                                      isFailoverExpanded ? 'rotate-90' : ''
                                    }`}
                                  />
                                </button>
                                {isFailoverExpanded && (
                                  <div className="mt-1 ml-1 border-l border-zinc-200 dark:border-zinc-800 pl-2.5 py-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 space-y-0.5">
                                    <div>
                                      From {fromProviderName} ({msg.failoverNotice.fromModel}) →{' '}
                                      {toProviderName} ({msg.failoverNotice.toModel})
                                    </div>
                                    <div>Reason: {msg.failoverNotice.reason}</div>
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          {msg.isError ? (
                            <div className="flex items-start gap-2 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-3.5 text-sm text-rose-800 dark:text-rose-200 break-words">
                              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                              <span className="min-w-0 break-words">{msg.content}</span>
                            </div>
                          ) : msg.content ? (
                            <div className="font-editorial min-w-0 max-w-full overflow-x-hidden">
                              <MarkdownRenderer
                                content={
                                  msg.quizData
                                    ? stripQuizJsonBlock(msg.content) ||
                                      `**${msg.quizData.title}** — ${msg.quizData.questions.length} interactive questions ready below.`
                                    : msg.content
                                }
                                onOpenArtifactByCode={handleOpenArtifactByCode}
                                onUsePrompt={(promptText) => {
                                  updateChatDraft(activeChat.id, promptText);
                                  textareaRef.current?.focus();
                                }}
                              />
                            </div>
                          ) : msg.id === activeStreamingMessageId ? (
                            <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 py-2">
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600 dark:text-blue-400" />
                              <span>
                                {msg.toolModeUsed === 'create-image'
                                  ? 'Generating image...'
                                  : msg.toolModeUsed === 'create-video'
                                  ? 'Generating video clip...'
                                  : 'Streaming response...'}
                              </span>
                            </div>
                          ) : (
                            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-900/50 px-3.5 py-2.5 text-xs text-zinc-600 dark:text-zinc-400 italic">
                              No output was returned for this turn. Click Regenerate below to retry.
                            </div>
                          )}

                          {/* Generated Media (Images / Videos) */}
                          {msg.generatedMedia && msg.generatedMedia.length > 0 && (
                            <div className="grid gap-3 pt-1 sm:grid-cols-2">
                              {msg.generatedMedia.map((media, idx) => (
                                <div
                                  key={media.id}
                                  className="overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619]"
                                >
                                  {media.kind === 'image' ? (
                                    <img
                                      src={media.dataUrl}
                                      alt={media.prompt || `Generated image ${idx + 1}`}
                                      className="max-h-80 w-full object-contain bg-zinc-950/5 dark:bg-black/40"
                                    />
                                  ) : (
                                    <video
                                      src={media.dataUrl}
                                      controls
                                      playsInline
                                      className="max-h-80 w-full bg-black"
                                    />
                                  )}
                                  <div className="flex items-center justify-between gap-2 border-t border-zinc-200 dark:border-zinc-800 px-3 py-2 text-xs">
                                    <span className="truncate text-zinc-500 dark:text-zinc-400">
                                      {media.kind === 'image' ? 'AI Image' : 'AI Video'}
                                    </span>
                                    <a
                                      href={media.dataUrl}
                                      download={`nou-ai-${media.kind}-${idx + 1}.${
                                        media.mimeType.includes('mp4')
                                          ? 'mp4'
                                          : media.mimeType.includes('webm')
                                          ? 'webm'
                                          : media.mimeType.includes('svg')
                                          ? 'svg'
                                          : media.mimeType.includes('jpeg')
                                          ? 'jpg'
                                          : 'png'
                                      }`}
                                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                                    >
                                      <Download className="h-3 w-3" />
                                      <span>Download</span>
                                    </a>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Interactive Quiz Launcher Card */}
                          {msg.quizData && (
                            <div className="pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveRightQuiz(msg.quizData!);
                                  setRightPanelFocus('quiz');
                                }}
                                className="inline-flex items-center gap-2.5 rounded-xl border border-blue-600/40 bg-blue-50/80 dark:bg-blue-950/30 px-4 py-2.5 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950/60 transition-colors"
                              >
                                <ClipboardCheck className="h-4 w-4 shrink-0" />
                                <span>
                                  Open Interactive{' '}
                                  {msg.quizData.mode === 'short' ? 'Short-Answer Test' : 'MCQ Quiz'}{' '}
                                  ({msg.quizData.questions.length} Questions)
                                </span>
                              </button>
                            </div>
                          )}

                          {/* Google Search Grounded Reference Links */}
                          {msg.groundingSources && msg.groundingSources.length > 0 && (
                            <div className="space-y-1.5 pt-1">
                              <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                                Verified References
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {msg.groundingSources.map((src, sIdx) => (
                                  <a
                                    key={`${src.url}-${sIdx}`}
                                    href={src.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619] px-2.5 py-1 text-[11px] text-zinc-700 dark:text-zinc-300 hover:border-blue-500/60 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                                  >
                                    <Globe className="h-3 w-3 shrink-0 text-blue-500" />
                                    <span className="truncate">{src.title || src.url}</span>
                                    <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-60" />
                                  </a>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Artifact Quick Cards */}
                          {msgArtifacts.length > 0 && (
                            <div className="flex flex-wrap gap-2 pt-1">
                              {msgArtifacts.map((art) => (
                                <button
                                  key={art.id}
                                  type="button"
                                  onClick={() => setActiveArtifactId(art.id)}
                                  className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                                    activeArtifactId === art.id
                                      ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                                      : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619] text-zinc-800 dark:text-zinc-200 hover:border-zinc-300 dark:hover:border-zinc-700'
                                  }`}
                                >
                                  <PanelRightOpen className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                                  <span>{art.title}</span>
                                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                    v{art.activeVersion}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}

                          {/* Power Message Actions: Copy, Regenerate, Fork Chat */}
                          {msg.id !== activeStreamingMessageId && !isStreaming && (
                            <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                              {msg.content && (
                                <button
                                  type="button"
                                  onClick={() => void handleCopyMessage(msg.id, msg.content)}
                                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                                >
                                  {copiedMsgId === msg.id ? (
                                    <>
                                      <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3 w-3" />
                                      <span>Copy</span>
                                    </>
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleRegenerateAssistant(msg.id)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                              >
                                <RotateCcw className="h-3 w-3" />
                                <span>Regenerate</span>
                              </button>
                              {msg.content && (
                                <button
                                  type="button"
                                  onClick={() => forkChatAtMessage(activeChat.id, msg.id)}
                                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                                >
                                  <GitBranch className="h-3 w-3" />
                                  <span>Fork Chat</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>
          </main>

          {/* Bottom Composer with Gemini-style '+' Attach Menu, Tools Menu, Generation Params & Model Selector */}
          <div className="border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/90 dark:bg-[#111113]/90 px-2.5 py-2 sm:px-6 sm:py-3 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            <div ref={composerRef} className="relative mx-auto max-w-3xl space-y-2">
              {!hasAnyConfiguredKey && (
                <div
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/25 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Lock className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span>
                      {user?.isGuest
                        ? 'Guest Mode protects the host API key. Connect any provider link + key or sign in with Google to auto-load your keys.'
                        : 'Add your Google AI Studio link + API key (or any provider) to start chatting with your account.'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setApiKeyModalOpen(true)}
                      className="rounded-lg bg-zinc-900 dark:bg-zinc-100 px-2.5 py-1 text-[11px] font-semibold text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 whitespace-nowrap"
                    >
                      Connect API Key / Link
                    </button>
                    {user?.isGuest && (
                      <button
                        type="button"
                        onClick={() => void onGoogleSignIn()}
                        className="rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-800 dark:text-zinc-200 hover:bg-amber-100/60 dark:hover:bg-zinc-800 whitespace-nowrap"
                      >
                        Sign in with Google
                      </button>
                    )}
                  </div>
                </div>
              )}

              {uploadError && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3 py-1.5 text-xs text-rose-700 dark:text-rose-300">
                  <span>{uploadError}</span>
                  <button
                    type="button"
                    onClick={() => setUploadError(null)}
                    aria-label="Dismiss upload error"
                    className="rounded p-0.5 hover:bg-rose-100 dark:hover:bg-rose-900"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* File Preview Chips */}
              {pendingAttachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {pendingAttachments.map((att) => (
                    <div
                      key={att.id}
                      className="flex items-center gap-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                    >
                      {att.kind === 'image' && att.base64Data ? (
                        <img
                          src={att.base64Data}
                          alt={att.name}
                          className="h-6 w-6 rounded object-cover"
                        />
                      ) : att.kind === 'image' ? (
                        <ImageIcon className="h-4 w-4 text-blue-600" />
                      ) : att.kind === 'data' ? (
                        <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
                      ) : att.kind === 'code' ? (
                        <FileCode className="h-4 w-4 text-blue-600" />
                      ) : (
                        <FileText className="h-4 w-4 text-zinc-500" />
                      )}
                      <div className="min-w-0">
                        <div className="max-w-[150px] truncate font-medium text-zinc-800 dark:text-zinc-200">
                          {att.name}
                        </div>
                        <div className="text-[10px] text-zinc-500 tabular-nums">
                          {formatBytes(att.size)}
                          {att.driveWebViewLink ? ' · Synced to Drive' : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingAttachments((prev) =>
                            prev.filter((item) => item.id !== att.id)
                          )
                        }
                        aria-label={`Remove ${att.name}`}
                        className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Gemini-Style '+' Attach Menu Popover */}
              {activePopover === 'attach' && (
                <div
                  role="menu"
                  aria-label="Add files or connected sources"
                  className="absolute bottom-full left-0 z-30 mb-2 w-[min(calc(100vw-1.25rem),24rem)] max-h-[60dvh] overflow-y-auto rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#18181c] p-2 shadow-xl space-y-1"
                >
                  <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    Add to prompt
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActivePopover(null);
                      fileInputRef.current?.click();
                    }}
                    className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition-colors"
                  >
                    <Upload className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                    <div>
                      <div className="font-medium text-zinc-900 dark:text-zinc-100">
                        Upload from device
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        Images, PDF, Word, Excel, CSV, JSON, or code
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActivePopover(null);
                      setDriveModalOpen(true);
                    }}
                    className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition-colors"
                  >
                    <HardDrive className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <div>
                      <div className="font-medium text-zinc-900 dark:text-zinc-100">
                        Add from Google Drive
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        Browse AI_Workspace_App synced files
                      </div>
                    </div>
                  </button>

                  <div className="grid grid-cols-2 gap-1 px-1 py-1">
                    <button
                      type="button"
                      onClick={() =>
                        setShowGoogleImportRow((prev) => (prev === 'doc' ? null : 'doc'))
                      }
                      className="flex items-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <FileText className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      <span>Google Doc</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setShowGoogleImportRow((prev) => (prev === 'sheet' ? null : 'sheet'))
                      }
                      className="flex items-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <Sheet className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>Google Sheet</span>
                    </button>
                  </div>

                  {showGoogleImportRow && (
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-2 space-y-2">
                      <input
                        type="text"
                        value={googleUrlInput}
                        onChange={(e) => setGoogleUrlInput(e.target.value)}
                        placeholder={
                          showGoogleImportRow === 'sheet'
                            ? 'Paste Google Sheet URL or ID...'
                            : 'Paste Google Doc URL or ID...'
                        }
                        aria-label="Google Doc or Sheet URL or ID"
                        className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setShowGoogleImportRow(null)}
                          className="rounded-lg px-2 py-1 text-[11px] text-zinc-500 hover:text-zinc-800"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isImportingSource}
                          onClick={() => void handleImportGoogleWorkspaceDocOrSheet()}
                          className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          {isImportingSource ? 'Importing...' : 'Import'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Quick Workspace Pulls: Gmail, Calendar, Tasks */}
                  <div className="grid grid-cols-3 gap-1 px-1 py-1">
                    <button
                      type="button"
                      disabled={isImportingSource}
                      onClick={() => void handlePullWorkspaceSummary('gmail')}
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-2 py-1.5 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <Mail className="h-3 w-3 text-rose-500" />
                      <span>Gmail</span>
                    </button>
                    <button
                      type="button"
                      disabled={isImportingSource}
                      onClick={() => void handlePullWorkspaceSummary('calendar')}
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-2 py-1.5 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <Calendar className="h-3 w-3 text-blue-500" />
                      <span>Calendar</span>
                    </button>
                    <button
                      type="button"
                      disabled={isImportingSource}
                      onClick={() => void handlePullWorkspaceSummary('tasks')}
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-2 py-1.5 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <CheckSquare className="h-3 w-3 text-emerald-500" />
                      <span>Tasks</span>
                    </button>
                  </div>

                  {/* GitHub Import */}
                  <button
                    type="button"
                    onClick={() => setShowGithubRow((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      <FolderGit2 className="h-4 w-4 text-zinc-700 dark:text-zinc-300 shrink-0" />
                      <div>
                        <div className="font-medium text-zinc-900 dark:text-zinc-100">
                          Import from GitHub
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          Fetch any file from a GitHub repository
                        </div>
                      </div>
                    </div>
                  </button>

                  {showGithubRow && (
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-2 space-y-2">
                      <input
                        type="text"
                        value={githubRepoInput}
                        onChange={(e) => setGithubRepoInput(e.target.value)}
                        placeholder="owner/repo (e.g. facebook/react)"
                        aria-label="GitHub repository owner and name"
                        className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100"
                      />
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={githubPathInput}
                          onChange={(e) => setGithubPathInput(e.target.value)}
                          placeholder="File path (e.g. package.json)"
                          aria-label="GitHub file path"
                          className="min-w-0 flex-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100"
                        />
                        <button
                          type="button"
                          disabled={isImportingSource}
                          onClick={() => void handleImportGithubFile()}
                          className="rounded-lg bg-zinc-900 dark:bg-zinc-100 px-2.5 py-1.5 text-[11px] font-medium text-white dark:text-zinc-900 whitespace-nowrap"
                        >
                          Fetch
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="border-t border-zinc-200 dark:border-zinc-800 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setActivePopover(null);
                        setSettingsModalOpen(true, 'integrations');
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/80"
                    >
                      <span>Configure Canva, Notion, Figma & Slack...</span>
                      <Settings className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* Tools Selector Popover */}
              {activePopover === 'tools' && (
                <div
                  role="menu"
                  aria-label="Select AI creation tool"
                  className="absolute bottom-full left-0 sm:left-10 z-30 mb-2 w-[min(calc(100vw-1.25rem),21rem)] max-h-[60dvh] overflow-y-auto rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#18181c] p-2 shadow-xl space-y-1"
                >
                  <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    Creation & Analysis Tools
                  </div>

                  {TOOL_MODES.map((tool) => {
                    const Icon = getToolIcon(tool.id);
                    const isSelected = activeToolMode.id === tool.id;
                    return (
                      <button
                        key={tool.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        onClick={() => {
                          updateChatToolMode(activeChat.id, tool.id);
                          setActivePopover(null);
                        }}
                        className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                          isSelected
                            ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                            : 'hover:bg-zinc-100 dark:hover:bg-zinc-800/80 text-zinc-800 dark:text-zinc-200'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium">{tool.name}</div>
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                            {tool.description}
                          </div>
                        </div>
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0 mt-0.5" />}
                      </button>
                    );
                  })}

                  <div className="border-t border-zinc-200 dark:border-zinc-800 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setActivePopover(null);
                        setSettingsModalOpen(true, 'integrations');
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80"
                    >
                      <span>Manage Google & External Tool Connectors</span>
                      <Settings className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* Model Generation Parameters Popover */}
              {activePopover === 'params' && (
                <div
                  role="dialog"
                  aria-label="Model generation parameters"
                  className="absolute bottom-full left-0 sm:left-28 z-30 mb-2 w-[min(calc(100vw-1.25rem),24rem)] max-h-[60dvh] overflow-y-auto rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#18181c] p-4 shadow-xl space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Model Generation Parameters
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setChatGenerationParams(activeChat.id, {
                          temperature: 0.7,
                          maxOutputTokens: 4096,
                          customSystemInstructions: '',
                        })
                      }
                      className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      Reset defaults
                    </button>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <label
                        htmlFor="param-temperature"
                        className="text-zinc-700 dark:text-zinc-300 font-medium"
                      >
                        Temperature
                      </label>
                      <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                        {(activeChat.generationParams?.temperature ?? 0.7).toFixed(1)}
                      </span>
                    </div>
                    <input
                      id="param-temperature"
                      type="range"
                      min={0}
                      max={2}
                      step={0.1}
                      value={activeChat.generationParams?.temperature ?? 0.7}
                      onChange={(e) =>
                        setChatGenerationParams(activeChat.id, {
                          temperature: Number(e.target.value),
                        })
                      }
                      className="w-full accent-blue-600"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="param-max-tokens"
                      className="block text-xs text-zinc-700 dark:text-zinc-300 font-medium"
                    >
                      Max Output Tokens
                    </label>
                    <select
                      id="param-max-tokens"
                      value={activeChat.generationParams?.maxOutputTokens ?? 4096}
                      onChange={(e) =>
                        setChatGenerationParams(activeChat.id, {
                          maxOutputTokens: Number(e.target.value),
                        })
                      }
                      className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-800 dark:text-zinc-200"
                    >
                      <option value={1024} className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100">1,024 tokens (Concise)</option>
                      <option value={2048} className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100">2,048 tokens (Standard)</option>
                      <option value={4096} className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100">4,096 tokens (Balanced)</option>
                      <option value={8192} className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100">8,192 tokens (Long App/Doc)</option>
                      <option value={16384} className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100">16,384 tokens (Extended Codebase)</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="param-system-instructions"
                      className="block text-xs text-zinc-700 dark:text-zinc-300 font-medium"
                    >
                      Custom System Instructions (this chat)
                    </label>
                    <textarea
                      id="param-system-instructions"
                      rows={3}
                      value={activeChat.generationParams?.customSystemInstructions ?? ''}
                      onChange={(e) =>
                        setChatGenerationParams(activeChat.id, {
                          customSystemInstructions: e.target.value,
                        })
                      }
                      placeholder="e.g. Always respond with TypeScript strict types and Tailwind CSS v4..."
                      className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>
              )}

              {/* Unified Gemini/Claude Composer Container */}
              <div className="rounded-2xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#161619] px-2.5 sm:px-3.5 pt-2 sm:pt-2.5 pb-2 shadow-xs focus-within:border-blue-600 dark:focus-within:border-blue-500 transition-colors">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".png,.jpg,.jpeg,.webp,.pdf,.docx,.xlsx,.xls,.csv,.txt,.json,.js,.ts,.tsx,.jsx,.py,.html,.css,.md,.sql"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) {
                      void handleFilesSelected(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />

                <label htmlFor="chat-composer-input" className="sr-only">
                  Message Nou AI
                </label>
                <textarea
                  ref={textareaRef}
                  id="chat-composer-input"
                  rows={1}
                  value={activeChat.draft}
                  onChange={(e) => updateChatDraft(activeChat.id, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      if (!isStreaming) {
                        void handleSendMessage();
                      }
                    }
                  }}
                  placeholder={
                    activeToolMode.id === 'create-app'
                      ? 'Describe the interactive app you want Nou AI to build...'
                      : activeToolMode.id === 'create-website'
                      ? 'Describe the website layout, brand, and sections to design...'
                      : activeToolMode.id === 'create-image'
                      ? 'Describe the image you want to generate...'
                      : activeToolMode.id === 'create-video'
                      ? 'Describe the video scene, motion, and style to generate...'
                      : activeToolMode.id === 'take-quiz'
                      ? 'Topic for MCQs or short questions (default 10, or specify e.g. 5 or 20)...'
                      : 'Ask Nou AI anything, attach files (+), or pick a tool...'
                  }
                  className="max-h-28 sm:max-h-40 min-h-[40px] w-full resize-none bg-transparent py-1 text-base sm:text-sm leading-snug text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
                />

                {/* Bottom Input Bar Toolbar: '+' Attach Menu | Tools Selector | Params | Provider Selector | Send */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 pt-1.5 sm:pt-2 border-t border-zinc-100 dark:border-zinc-800/80">
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenComposerMenu(null);
                        setActivePopover((prev) => (prev === 'attach' ? null : 'attach'));
                      }}
                      disabled={isParsingFiles}
                      aria-label="Add attachment or connected source"
                      aria-expanded={activePopover === 'attach'}
                      title="Upload files, Google Drive, Docs, Sheets, GitHub, or Workspace"
                      className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors shrink-0 ${
                        activePopover === 'attach'
                          ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400'
                          : 'border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      {isParsingFiles ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Plus className="h-4 w-4" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setOpenComposerMenu(null);
                        setActivePopover((prev) => (prev === 'tools' ? null : 'tools'));
                      }}
                      aria-label="Select AI creation tool"
                      aria-expanded={activePopover === 'tools'}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        activeToolMode.id !== 'general' || activePopover === 'tools'
                          ? 'border-blue-600/60 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                          : 'border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      <span>
                        {activeToolMode.id === 'general' ? 'Tools' : activeToolMode.shortLabel}
                      </span>
                      <ChevronDown className="h-3 w-3 opacity-70" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setOpenComposerMenu(null);
                        setActivePopover((prev) => (prev === 'params' ? null : 'params'));
                      }}
                      aria-label="Model parameters and system instructions"
                      aria-expanded={activePopover === 'params'}
                      title="Temperature, max tokens & system instructions"
                      className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors shrink-0 ${
                        activePopover === 'params' ||
                        Boolean(activeChat.generationParams?.customSystemInstructions?.trim())
                          ? 'border-blue-600/60 bg-blue-50/70 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400'
                          : 'border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    </button>

                    {activeToolMode.id !== 'general' && (
                      <button
                        type="button"
                        onClick={() => updateChatToolMode(activeChat.id, 'general')}
                        aria-label={`Clear ${activeToolMode.shortLabel} tool mode`}
                        title="Reset to Standard Chat"
                        className="inline-flex h-7 items-center gap-1 rounded-md bg-zinc-100 dark:bg-zinc-800 px-2 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 whitespace-nowrap shrink-0"
                      >
                        <ActiveToolIcon className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 w-full sm:w-auto sm:flex-1 justify-end">
                    {/* Upward-opening Dark-Mode Readable Thinking Level Combobox */}
                    <div className="relative shrink-0">
                      <button
                        id="thinking-level-select"
                        type="button"
                        role="combobox"
                        aria-label="Model thinking level"
                        aria-expanded={openComposerMenu === 'thinking'}
                        aria-controls="thinking-level-listbox"
                        aria-haspopup="listbox"
                        onClick={() => {
                          setActivePopover(null);
                          setOpenComposerMenu((prev) =>
                            prev === 'thinking' ? null : 'thinking'
                          );
                        }}
                        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                          openComposerMenu === 'thinking'
                            ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-zinc-900 dark:text-zinc-100'
                            : 'border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                        }`}
                      >
                        <Brain className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                        <span>
                          {activeChat.thinkingLevel === 'astra'
                            ? 'Astra Mode'
                            : activeChat.thinkingLevel === 'high'
                            ? 'High'
                            : activeChat.thinkingLevel === 'medium'
                            ? 'Medium'
                            : 'Low'}
                        </span>
                        <ChevronDown className="h-3 w-3 opacity-70" />
                      </button>

                      {openComposerMenu === 'thinking' && (
                        <div
                          id="thinking-level-listbox"
                          role="listbox"
                          aria-label="Model thinking level"
                          className="absolute bottom-full left-0 sm:left-auto sm:right-0 z-30 mb-2 w-44 max-w-[calc(100vw-2rem)] rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#18181c] p-1.5 shadow-xl space-y-0.5 text-zinc-900 dark:text-zinc-100"
                        >
                          {(
                            [
                              { value: 'low', label: 'Low' },
                              { value: 'medium', label: 'Medium' },
                              { value: 'high', label: 'High' },
                              { value: 'astra', label: 'Astra Mode' },
                            ] as Array<{ value: ThinkingLevelOption; label: string }>
                          ).map((opt) => {
                            const isSelected = (activeChat.thinkingLevel || 'low') === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                onClick={() => {
                                  updateChatThinkingLevel(activeChat.id, opt.value);
                                  setOpenComposerMenu(null);
                                }}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                                  isSelected
                                    ? 'bg-blue-600 text-white font-medium'
                                    : 'text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                }`}
                              >
                                <span>{opt.label}</span>
                                {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Upward-opening Dark-Mode Readable Provider / Smart Fallback Combobox */}
                    <div className="relative min-w-0 flex-1 sm:flex-initial">
                      <button
                        id="model-mode-select"
                        type="button"
                        role="combobox"
                        aria-label="Provider or Auto-Fallback Selector"
                        aria-expanded={openComposerMenu === 'provider'}
                        aria-controls="model-mode-listbox"
                        aria-haspopup="listbox"
                        onClick={() => {
                          setActivePopover(null);
                          setOpenComposerMenu((prev) =>
                            prev === 'provider' ? null : 'provider'
                          );
                        }}
                        className={`flex h-8 w-full sm:w-auto sm:max-w-[220px] items-center justify-between gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                          openComposerMenu === 'provider'
                            ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-zinc-900 dark:text-zinc-100'
                            : 'border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                        }`}
                      >
                        <span className="truncate">
                          {availableModelChoices.find((c) => c.value === resolvedSelectValue)
                            ?.label ?? 'Auto (Smart Fallback)'}
                        </span>
                        <ChevronDown className="h-3 w-3 opacity-70 shrink-0" />
                      </button>

                      {openComposerMenu === 'provider' && (
                        <div
                          id="model-mode-listbox"
                          role="listbox"
                          aria-label="Provider or Auto-Fallback Selector"
                          className="absolute bottom-full right-0 z-30 mb-2 w-60 max-w-[calc(100vw-2rem)] max-h-64 overflow-y-auto rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#18181c] p-1.5 shadow-xl space-y-0.5 text-zinc-900 dark:text-zinc-100"
                        >
                          {availableModelChoices.map((choice) => {
                            const isSelected = resolvedSelectValue === choice.value;
                            return (
                              <button
                                key={choice.value}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                onClick={() => {
                                  updateChatMode(activeChat.id, choice.value);
                                  setOpenComposerMenu(null);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                                  isSelected
                                    ? 'bg-blue-600 text-white font-medium'
                                    : 'text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                }`}
                              >
                                <span className="truncate">{choice.label}</span>
                                {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {isStreaming ? (
                      <button
                        type="button"
                        onClick={handleStopGenerating}
                        aria-label="Stop generating"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-3 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        <span>Stop</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleSendMessage()}
                        disabled={!activeChat.draft.trim() && pendingAttachments.length === 0}
                        aria-label="Send message"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
                      >
                        <ArrowUp className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Draggable Split-Screen Divider + Right Preview Drawer (Artifacts & Interactive Quiz) */}
        {(activeArtifact || activeRightQuiz) && (
          <>
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label="Resize chat and preview panels"
              aria-valuemin={30}
              aria-valuemax={70}
              aria-valuenow={splitRatio}
              onPointerDown={(e) => {
                e.preventDefault();
                setIsResizingSplit(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  setSplitRatio((r) => Math.max(30, r - 4));
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  setSplitRatio((r) => Math.min(70, r + 4));
                }
              }}
              className={`hidden lg:flex w-1.5 cursor-col-resize items-center justify-center transition-colors shrink-0 ${
                isResizingSplit
                  ? 'bg-blue-600'
                  : 'bg-zinc-200/80 dark:bg-zinc-800 hover:bg-blue-500/70'
              }`}
              title="Drag to resize split screen"
            >
              <div className="h-8 w-0.5 rounded-full bg-zinc-400/80 dark:bg-zinc-600" />
            </div>

            <div
              style={isDesktopViewport ? { width: `${100 - splitRatio}%` } : undefined}
              className={`fixed inset-0 z-40 h-[100dvh] lg:h-auto lg:static lg:z-auto shrink-0 flex flex-col bg-white dark:bg-[#161619] ${
                isResizingSplit ? 'pointer-events-none' : ''
              }`}
            >
              {activeArtifact && activeRightQuiz && (
                <div className="flex items-center gap-1 border-b border-l border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 px-3 py-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setRightPanelFocus('artifact')}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      rightPanelFocus === 'artifact'
                        ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    Artifact Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightPanelFocus('quiz')}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      rightPanelFocus === 'quiz'
                        ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    Interactive Quiz
                  </button>
                </div>
              )}

              <div className="min-h-0 flex-1">
                {rightPanelFocus === 'quiz' && activeRightQuiz ? (
                  <QuizPanel
                    quiz={activeRightQuiz}
                    onResultsChange={(title, snapshot) =>
                      setQuizResultsByTitle((prev) => ({ ...prev, [title]: snapshot }))
                    }
                    onClose={() => {
                      setActiveRightQuiz(null);
                      if (activeArtifact) setRightPanelFocus('artifact');
                    }}
                  />
                ) : activeArtifact ? (
                  <ArtifactPanel
                    artifact={activeArtifact}
                    chatTitle={activeChat.title}
                    onClose={() => {
                      setActiveArtifactId(null);
                      if (activeRightQuiz) setRightPanelFocus('quiz');
                    }}
                  />
                ) : activeRightQuiz ? (
                  <QuizPanel
                    quiz={activeRightQuiz}
                    onResultsChange={(title, snapshot) =>
                      setQuizResultsByTitle((prev) => ({ ...prev, [title]: snapshot }))
                    }
                    onClose={() => setActiveRightQuiz(null)}
                  />
                ) : null}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Cmd/Ctrl + K Quick Command Palette */}
      {isCommandPaletteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Quick Command Palette"
          onClick={() => setIsCommandPaletteOpen(false)}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-20 backdrop-blur-[2px]"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619] shadow-2xl"
          >
            <div className="flex items-center gap-2 border-b border-zinc-200 dark:border-zinc-800 px-4 py-3">
              <Search className="h-4 w-4 text-zinc-400 shrink-0" />
              <input
                type="text"
                autoFocus
                value={commandQuery}
                onChange={(e) => setCommandQuery(e.target.value)}
                placeholder="Jump to chat, switch tool, or open API Keys & Connectors..."
                className="w-full bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setIsCommandPaletteOpen(false)}
                aria-label="Close command palette"
                className="rounded p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto p-2 space-y-2 text-xs">
              <div>
                <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Quick Actions
                </div>
                {[
                  {
                    id: 'act-new-chat',
                    label: 'New Conversation',
                    icon: Plus,
                    run: () => createNewChat(),
                  },
                  {
                    id: 'act-api-keys',
                    label: 'Connect Provider Link / Manage API Keys',
                    icon: KeyRound,
                    run: () => setApiKeyModalOpen(true),
                  },
                  {
                    id: 'act-settings',
                    label: 'Workspace Settings & Integrations (Drive, GitHub, Canva)',
                    icon: Settings,
                    run: () => setSettingsModalOpen(true, 'integrations'),
                  },
                  {
                    id: 'act-drive',
                    label: 'Browse Google Drive Workspace',
                    icon: HardDrive,
                    run: () => setDriveModalOpen(true),
                  },
                ]
                  .filter((a) =>
                    a.label.toLowerCase().includes(commandQuery.trim().toLowerCase())
                  )
                  .map((action) => {
                    const Icon = action.icon;
                    return (
                      <button
                        key={action.id}
                        type="button"
                        onClick={() => {
                          setIsCommandPaletteOpen(false);
                          action.run();
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        <Icon className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                        <span>{action.label}</span>
                      </button>
                    );
                  })}
              </div>

              <div>
                <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Switch Creation Tool
                </div>
                {TOOL_MODES.filter((t) =>
                  t.name.toLowerCase().includes(commandQuery.trim().toLowerCase())
                ).map((tool) => {
                  const Icon = getToolIcon(tool.id);
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => {
                        updateChatToolMode(activeChat.id, tool.id);
                        setIsCommandPaletteOpen(false);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <Icon className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                      <span>Tool: {tool.name}</span>
                    </button>
                  );
                })}
              </div>

              <div>
                <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Recent Conversations
                </div>
                {chats
                  .filter((c) =>
                    c.title.toLowerCase().includes(commandQuery.trim().toLowerCase())
                  )
                  .slice(0, 8)
                  .map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        selectChat(c.id);
                        setIsCommandPaletteOpen(false);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                      <span className="truncate">{c.title}</span>
                    </button>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Drag-and-drop full-screen overlay */}
      {isDragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-blue-600/10 backdrop-blur-[1px] border-2 border-dashed border-blue-600">
          <div className="rounded-xl bg-white dark:bg-zinc-900 px-5 py-3 text-sm font-medium text-zinc-900 dark:text-zinc-100 shadow-lg">
            Drop images, PDF, Word, Excel, CSV, or code files to attach
          </div>
        </div>
      )}
    </div>
  );
};
