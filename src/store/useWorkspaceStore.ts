import { create } from 'zustand';
import { INTEGRATIONS_CATALOG, PROVIDERS } from '../constants/providers';
import {
  getInMemoryDriveToken,
  loadAccountKeyringFromCloud,
  loadAccountKeyringFromDrive,
  saveAccountKeyringToCloud,
  saveAccountKeyringToDrive,
} from '../services/googleDriveService';
import type {
  ArtifactItem,
  ChatMessage,
  ChatSession,
  CustomEndpointConfig,
  CustomInstructionItem,
  DriveFolderMap,
  DriveSyncedFile,
  EndpointProtocol,
  GenerationParams,
  IntegrationId,
  IntegrationState,
  ProviderId,
  QuotaStatus,
  StoredProviderKey,
  ThemePreference,
  ThinkingLevelOption,
  ToolModeId,
  UserProfile,
} from '../types';
import { detectArtifactsFromContent } from '../utils/artifactDetector';
import {
  parseChatRouteFromLocation,
  syncBrowserChatHash,
} from '../utils/chatUrlRouter';
import { PROVIDER_FAILOVER_ORDER_DEFAULT } from '../utils/contextGuard';
import {
  applyCrossChatDirectives,
  extractCrossChatInstructions,
  type AppliedCrossChatMemoryChange,
} from '../utils/crossChatMemory';
import { decryptApiKey, encryptApiKey } from '../utils/cryptoVault';
import {
  isNonChatModel,
  MAX_MODELS_PER_CONNECTOR,
  rankAndFilterModels,
  upgradeDeprecatedModel,
  type ModelFamilyKind,
} from '../utils/modelResolver';
import type { QuotaTelemetry } from '../utils/quotaDisplay';
import {
  deleteChatFromFirestore,
  loadChatFromFirestore,
  loadUserChatsFromFirestore,
  loadWorkspaceKeyringFromFirestore,
  saveChatToFirestore,
  saveWorkspaceKeyringToFirestore,
  type SyncedWorkspaceKeyringData,
} from '../services/firestoreSyncService';
import {
  mergeSyncedChats,
  normalizeChatRenameTitle,
  type SyncedChatWithMeta,
} from '../utils/chatSyncHelpers';
import {
  editUserMessageWithBranch,
  switchUserMessageBranch,
} from '../utils/messageBranching';

const STORAGE_KEYS = {
  CHATS: 'nou_ai_chats_v1',
  ARTIFACTS: 'nou_ai_artifacts_v1',
  ACTIVE_CHAT_ID: 'nou_ai_active_chat_v1',
  THEME_PREF: 'nou_ai_theme_pref_v2',
  GUEST_MODE: 'nou_ai_guest_mode_v1',
  INTEGRATIONS: 'nou_ai_integrations_v1',
  CUSTOM_INSTRUCTIONS: 'nou_ai_custom_instructions_v1',
  AUTO_LEARN_INSTRUCTIONS: 'nou_ai_auto_learn_instructions_v1',
  WORKSPACE_TOKEN_ALLOWANCE: 'nou_ai_ws_token_allowance_v1',
  WORKSPACE_TOKENS_USED: 'nou_ai_ws_tokens_used_v1',
};

function vaultKey(namespace: string, field: string): string {
  const safeNs = namespace.replace(/[^a-zA-Z0-9_-]/g, '_') || 'guest';
  return `nou_ai_vault_${safeNs}_${field}_v2`;
}

interface AccountKeyringPayload {
  priorityOrder: ProviderId[];
  storedKeys: Partial<Record<ProviderId, StoredProviderKey>>;
  customEndpoints: Record<string, CustomEndpointConfig>;
  selectedModelsByProvider: Partial<Record<ProviderId, string>>;
  pinProtected?: boolean;
  customInstructions?: CustomInstructionItem[];
  autoLearnInstructions?: boolean;
  updatedAt?: number;
}

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota overflow gracefully
  }
}

function inferCustomKind(ep: CustomEndpointConfig): ModelFamilyKind {
  if (ep.protocol === 'gemini') return 'gemini';
  if (ep.protocol === 'anthropic') return 'anthropic';
  const combined = `${ep.sourceUrl} ${ep.resolvedBaseUrl} ${ep.name}`.toLowerCase();
  if (combined.includes('openai.com')) return 'openai';
  if (combined.includes('groq.com')) return 'groq';
  if (combined.includes('openrouter.ai')) return 'openrouter';
  if (combined.includes('deepseek.com')) return 'deepseek';
  return 'openai-compatible';
}

function sanitizeVaultPayload(payload: AccountKeyringPayload): AccountKeyringPayload {
  const nextSelectedModels: Partial<Record<ProviderId, string>> = {};
  for (const [k, v] of Object.entries(payload.selectedModelsByProvider || {}) as Array<
    [ProviderId, string | undefined]
  >) {
    if (v && PROVIDERS[k]) {
      nextSelectedModels[k] = upgradeDeprecatedModel(k, v);
    }
  }

  const nextStoredKeys: Partial<Record<ProviderId, StoredProviderKey>> = {};
  for (const [k, entry] of Object.entries(payload.storedKeys || {}) as Array<
    [ProviderId, StoredProviderKey | undefined]
  >) {
    if (!entry || !PROVIDERS[k]) continue;
    const cleanedFetched = entry.fetchedModels
      ? rankAndFilterModels(k, entry.fetchedModels, MAX_MODELS_PER_CONNECTOR)
      : undefined;
    const cleanedSelected = entry.selectedModel
      ? upgradeDeprecatedModel(k, entry.selectedModel)
      : undefined;
    nextStoredKeys[k] = {
      ...entry,
      fetchedModels: cleanedFetched,
      selectedModel: cleanedSelected,
    };
  }

  const nextCustomEndpoints: Record<string, CustomEndpointConfig> = {};
  for (const [id, ep] of Object.entries(payload.customEndpoints || {})) {
    if (!ep) continue;
    const kind = inferCustomKind(ep);
    const upgradedDefault = upgradeDeprecatedModel(kind, ep.defaultModel);
    const rankedAvailable = rankAndFilterModels(
      kind,
      ep.availableModels || [],
      MAX_MODELS_PER_CONNECTOR
    );
    nextCustomEndpoints[id] = {
      ...ep,
      defaultModel: upgradedDefault,
      availableModels:
        rankedAvailable.length > 0 ? rankedAvailable : [upgradedDefault],
    };
  }

  return {
    ...payload,
    storedKeys: nextStoredKeys,
    selectedModelsByProvider: nextSelectedModels,
    customEndpoints: nextCustomEndpoints,
  };
}

function readVaultNamespace(namespace: string): AccountKeyringPayload {
  return sanitizeVaultPayload({
    priorityOrder: safeReadJson<ProviderId[]>(
      vaultKey(namespace, 'priority'),
      PROVIDER_FAILOVER_ORDER_DEFAULT
    ),
    storedKeys: safeReadJson<Partial<Record<ProviderId, StoredProviderKey>>>(
      vaultKey(namespace, 'keys'),
      {}
    ),
    customEndpoints: safeReadJson<Record<string, CustomEndpointConfig>>(
      vaultKey(namespace, 'custom_endpoints'),
      {}
    ),
    selectedModelsByProvider: safeReadJson<Partial<Record<ProviderId, string>>>(
      vaultKey(namespace, 'selected_models'),
      {}
    ),
    pinProtected: safeReadJson<boolean>(vaultKey(namespace, 'pin_enabled'), false),
    updatedAt: safeReadJson<number>(vaultKey(namespace, 'updated_at'), 0),
  });
}

function writeVaultNamespace(namespace: string, data: AccountKeyringPayload): void {
  safeWriteJson(vaultKey(namespace, 'priority'), data.priorityOrder);
  safeWriteJson(vaultKey(namespace, 'keys'), data.storedKeys);
  safeWriteJson(vaultKey(namespace, 'custom_endpoints'), data.customEndpoints);
  safeWriteJson(vaultKey(namespace, 'selected_models'), data.selectedModelsByProvider);
  if (typeof data.pinProtected === 'boolean') {
    safeWriteJson(vaultKey(namespace, 'pin_enabled'), data.pinProtected);
  }
  if (typeof data.updatedAt === 'number') {
    safeWriteJson(vaultKey(namespace, 'updated_at'), data.updatedAt);
  }
}

export function resolveSystemTheme(pref: ThemePreference): 'light' | 'dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function applyThemeToDocument(pref: ThemePreference): 'light' | 'dark' {
  const resolved = resolveSystemTheme(pref);
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', resolved === 'dark');
  }
  return resolved;
}

const DEFAULT_GENERATION_PARAMS: GenerationParams = {
  temperature: 0.7,
  maxOutputTokens: 4096,
  customSystemInstructions: '',
};

function createEmptyChat(
  presetId = 'general',
  toolMode: ToolModeId = 'general',
  thinkingLevel: ThinkingLevelOption = 'low'
): ChatSession {
  const now = Date.now();
  return {
    id: `chat-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: 'New Conversation',
    createdAt: now,
    updatedAt: now,
    pinned: false,
    presetId,
    toolMode,
    thinkingLevel,
    selectedMode: 'auto',
    generationParams: { ...DEFAULT_GENERATION_PARAMS },
    messages: [],
    draft: '',
  };
}

function createDefaultIntegrations(): Record<IntegrationId, IntegrationState> {
  const map = {} as Record<IntegrationId, IntegrationState>;
  for (const item of INTEGRATIONS_CATALOG) {
    map[item.id] = {
      id: item.id,
      enabled: item.category === 'google-workspace',
      connected: false,
    };
  }
  return map;
}

export type DriveSyncStatus = 'disconnected' | 'initializing' | 'synced' | 'syncing' | 'error';

interface WorkspaceState {
  // Auth & Profile
  user: UserProfile | null;
  hasEnteredWorkspace: boolean;
  needsDriveReauth: boolean;
  serverOwnerAuthorized: boolean;
  activeVaultNamespace: string;
  keyringSyncStatus: 'idle' | 'loading' | 'synced' | 'error';
  driveFolders: DriveFolderMap | null;
  driveFiles: DriveSyncedFile[];
  driveSyncStatus: DriveSyncStatus;
  driveError: string | null;

  // Theme & Layout
  themePreference: ThemePreference;
  theme: 'light' | 'dark';
  sidebarOpen: boolean;
  activeArtifactId: string | null;
  isApiKeyModalOpen: boolean;
  isDriveModalOpen: boolean;
  isSettingsModalOpen: boolean;
  settingsTab: 'integrations' | 'instructions' | 'api-keys' | 'appearance';

  // Chats & Artifacts
  chats: ChatSession[];
  activeChatId: string;
  pendingRouteChatId: string | null;
  artifacts: Record<string, ArtifactItem>;
  isStreaming: boolean;

  // Integrations & Persistent Training Instructions
  integrations: Record<IntegrationId, IntegrationState>;
  customInstructions: CustomInstructionItem[];
  autoLearnInstructions: boolean;

  // Multi-Provider Keys, Custom Endpoints, Priority Queue & Live Quota Accounting
  priorityOrder: ProviderId[];
  storedKeys: Partial<Record<ProviderId, StoredProviderKey>>;
  decryptedKeys: Partial<Record<ProviderId, string>>;
  customEndpoints: Record<string, CustomEndpointConfig>;
  decryptedCustomKeys: Record<string, string>;
  selectedModelsByProvider: Partial<Record<ProviderId, string>>;
  workspaceTokenAllowance: number;
  workspaceTokensUsed: number;
  workspaceQuotaStatus: QuotaStatus;
  workspaceQuotaMessage?: string;
  workspaceRateLimitRemainingTokens?: number;
  workspaceRateLimitLimitTokens?: number;
  workspaceRateLimitRemainingRequests?: number;
  workspaceRateLimitLimitRequests?: number;
  pinProtected: boolean;
  vaultUnlocked: boolean;
  activePin: string;
  suppressCloudPush: boolean;

  // Actions
  setThemePreference: (pref: ThemePreference) => void;
  setTheme: (theme: 'light' | 'dark') => void;
  toggleTheme: () => void;
  syncSystemTheme: () => void;
  setSidebarOpen: (open: boolean) => void;
  setApiKeyModalOpen: (open: boolean) => void;
  setDriveModalOpen: (open: boolean) => void;
  setSettingsModalOpen: (
    open: boolean,
    tab?: 'integrations' | 'instructions' | 'api-keys' | 'appearance'
  ) => void;
  setActiveArtifactId: (id: string | null) => void;

  enterGuestWorkspace: () => void;
  setServerOwnerAuthorized: (authorized: boolean) => void;
  setAuthenticatedUser: (user: UserProfile, folders?: DriveFolderMap) => void;
  setNeedsDriveReauth: (needs: boolean, existingUser?: UserProfile | null) => void;
  setDriveFolders: (folders: DriveFolderMap | null) => void;
  setDriveFiles: (files: DriveSyncedFile[]) => void;
  setDriveSyncStatus: (status: DriveSyncStatus, error?: string | null) => void;
  resetAuthToLanding: () => void;

  toggleIntegrationEnabled: (id: IntegrationId) => void;
  connectIntegration: (id: IntegrationId, data: { accountLabel?: string; token?: string }) => void;
  disconnectIntegration: (id: IntegrationId) => void;

  addCustomInstruction: (text: string, title?: string) => void;
  toggleCustomInstruction: (id: string) => void;
  deleteCustomInstruction: (id: string) => void;
  setAutoLearnInstructions: (enabled: boolean) => void;
  learnInstructionsFromChat: (
    userText: string,
    meta: { chatId: string; chatTitle: string }
  ) => AppliedCrossChatMemoryChange[];
  clearAutoLearnedInstructions: () => void;

  createNewChat: (presetId?: string, toolMode?: ToolModeId) => string;
  selectChat: (chatId: string) => void;
  renameChat: (chatId: string, title: string) => void;
  deleteChat: (chatId: string) => void;
  togglePinChat: (chatId: string) => void;
  updateChatDraft: (chatId: string, draft: string) => void;
  updateChatPreset: (chatId: string, presetId: string) => void;
  updateChatToolMode: (chatId: string, toolMode: ToolModeId) => void;
  updateChatThinkingLevel: (chatId: string, thinkingLevel: ThinkingLevelOption) => void;
  updateChatMode: (chatId: string, mode: string) => void;
  setChatGenerationParams: (chatId: string, params: Partial<GenerationParams>) => void;
  forkChatAtMessage: (chatId: string, messageId: string) => string;
  truncateChatFromMessage: (chatId: string, messageId: string) => ChatMessage[];
  editMessageBranch: (chatId: string, messageId: string, newContent: string) => ChatMessage[];
  switchMessageBranch: (chatId: string, messageId: string, targetIndex: number) => void;
  updateChatDriveBackup: (chatId: string, fileId: string, link: string) => void;

  appendMessage: (chatId: string, message: ChatMessage) => void;
  updateMessageContent: (
    chatId: string,
    messageId: string,
    updater: (prev: ChatMessage) => ChatMessage,
    options?: { skipPersist?: boolean }
  ) => void;
  syncArtifactsFromMessage: (
    chatId: string,
    messageId: string,
    content: string,
    options?: { forceDocument?: boolean }
  ) => void;
  markArtifactSyncedToDrive: (
    artifactId: string,
    versionNumber: number,
    driveFileId: string,
    driveWebViewLink: string
  ) => void;
  setIsStreaming: (streaming: boolean) => void;

  setPriorityOrder: (order: ProviderId[]) => void;
  setSelectedModelForProvider: (provider: ProviderId, modelId: string) => void;
  adoptWorkingModel: (providerOrCustomId: string, modelId: string) => void;
  setProviderTokenAllowance: (provider: ProviderId, allowance: number) => void;
  addTokensToProvider: (provider: ProviderId, extraTokens: number) => void;
  recordProviderTokenUsage: (providerOrCustomId: string, usedTokens: number) => void;
  updateProviderQuotaStatus: (
    providerOrCustomId: string,
    update: Partial<QuotaTelemetry> & { exhaustedModel?: string }
  ) => void;
  saveProviderKey: (
    provider: ProviderId,
    rawKey: string,
    meta?: {
      isValid?: boolean;
      latencyMs?: number;
      fetchedModels?: string[];
      selectedModel?: string;
      tokenAllowance?: number;
      quota?: Partial<QuotaTelemetry>;
    }
  ) => Promise<void>;
  removeProviderKey: (provider: ProviderId) => void;

  saveCustomEndpoint: (input: {
    id?: string;
    name: string;
    sourceUrl: string;
    resolvedBaseUrl: string;
    protocol: EndpointProtocol;
    defaultModel: string;
    availableModels: string[];
    rawKey: string;
    isValid?: boolean;
    latencyMs?: number;
    tokenAllowance?: number;
    quota?: Partial<QuotaTelemetry>;
  }) => Promise<string>;
  removeCustomEndpoint: (id: string) => void;
  setCustomEndpointModel: (id: string, modelId: string) => void;
  setCustomEndpointTokenAllowance: (id: string, allowance: number) => void;
  addTokensToCustomEndpoint: (id: string, extraTokens: number) => void;

  unlockVaultWithPin: (pin: string) => Promise<boolean>;
  enablePinProtection: (newPin: string) => Promise<void>;
  disablePinProtection: () => Promise<void>;
  hydrateVaultWithoutPin: () => Promise<void>;
  switchVaultNamespace: (namespace: string) => Promise<void>;
  syncRouteFromHash: () => void;
  syncAccountKeyringToDrive: () => Promise<void>;
  applyRemoteFirestoreKeyring: (remote: SyncedWorkspaceKeyringData | null) => Promise<void>;
  applyRemoteFirestoreChats: (
    remoteChats: SyncedChatWithMeta[],
    options?: { isAuthoritativeSnapshot?: boolean }
  ) => void;
  hydrateAccountFromCloud: (profile: UserProfile) => Promise<void>;
  hydrateAccountFromDrive: (
    accessToken: string,
    folders: DriveFolderMap,
    profile: UserProfile
  ) => Promise<void>;
}

const initialChatsRaw = safeReadJson<ChatSession[]>(STORAGE_KEYS.CHATS, []);
const normalizedSavedChats: ChatSession[] = initialChatsRaw.map((c) => ({
  ...c,
  toolMode: c.toolMode || 'general',
  thinkingLevel: c.thinkingLevel || 'low',
  generationParams: c.generationParams ?? { ...DEFAULT_GENERATION_PARAMS },
}));

const initialRoute =
  typeof window !== 'undefined'
    ? parseChatRouteFromLocation(window.location)
    : ({ kind: 'new-chat' } as const);

let initialChats: ChatSession[];
let resolvedActiveChatId: string;
let initialPendingRouteChatId: string | null = null;

if (initialRoute.kind === 'chat') {
  const matched = normalizedSavedChats.find((c) => c.id === initialRoute.chatId);
  if (matched) {
    initialChats = normalizedSavedChats;
    resolvedActiveChatId = matched.id;
    syncBrowserChatHash({ kind: 'chat', chatId: matched.id }, { replace: true });
  } else {
    const fresh = createEmptyChat();
    initialChats = [fresh, ...normalizedSavedChats];
    resolvedActiveChatId = fresh.id;
    initialPendingRouteChatId = initialRoute.chatId;
  }
} else {
  const reusableEmpty = normalizedSavedChats.find(
    (c) => c.messages.length === 0 && !c.draft?.trim() && !c.pinned
  );
  if (reusableEmpty) {
    initialChats = normalizedSavedChats;
    resolvedActiveChatId = reusableEmpty.id;
  } else {
    const fresh = createEmptyChat();
    initialChats = [fresh, ...normalizedSavedChats];
    resolvedActiveChatId = fresh.id;
  }
  syncBrowserChatHash({ kind: 'new-chat' }, { replace: true });
}

const initialThemePreference = safeReadJson<ThemePreference>(STORAGE_KEYS.THEME_PREF, 'system');
const initialResolvedTheme = applyThemeToDocument(initialThemePreference);

const initialGuestEntered =
  safeReadJson<boolean>(STORAGE_KEYS.GUEST_MODE, false) ||
  (typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('autostart') === '1');

const initialVault = readVaultNamespace('guest');
const savedIntegrations = safeReadJson<Partial<Record<IntegrationId, IntegrationState>>>(
  STORAGE_KEYS.INTEGRATIONS,
  {}
);
const mergedIntegrations = {
  ...createDefaultIntegrations(),
  ...savedIntegrations,
};

function resolveAccountUid(state: WorkspaceState): string | undefined {
  if (state.user && !state.user.isGuest) return state.user.uid;
  if (state.activeVaultNamespace && state.activeVaultNamespace !== 'guest') {
    return state.activeVaultNamespace;
  }
  return undefined;
}

function persistStateVault(state: WorkspaceState, touchTimestamp = true): void {
  const prevTs = safeReadJson<number>(vaultKey(state.activeVaultNamespace, 'updated_at'), 0);
  writeVaultNamespace(state.activeVaultNamespace, {
    priorityOrder: state.priorityOrder,
    storedKeys: state.storedKeys,
    customEndpoints: state.customEndpoints,
    selectedModelsByProvider: state.selectedModelsByProvider,
    pinProtected: state.pinProtected,
    updatedAt: touchTimestamp ? Date.now() : prevTs,
  });
}

const firestoreChatSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
const knownCloudChatIds = new Set<string>();
const inFlightCloudHydrations = new Map<string, Promise<void>>();

function scheduleFirestoreChatSync(
  getState: () => WorkspaceState,
  chatId: string,
  immediate = false
): void {
  const current = getState();
  if (current.suppressCloudPush || !current.user || current.user.isGuest) return;
  const uid = current.user.uid;
  const chat = current.chats.find((c) => c.id === chatId);
  if (!chat || (chat.messages.length === 0 && !chat.pinned)) return;
  const lastMsg = chat.messages[chat.messages.length - 1];
  if (
    current.isStreaming &&
    lastMsg?.role === 'assistant' &&
    !lastMsg.content &&
    !(lastMsg.generatedMedia && lastMsg.generatedMedia.length > 0) &&
    !lastMsg.isError
  ) {
    return;
  }

  const existingTimer = firestoreChatSyncTimers.get(chatId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    firestoreChatSyncTimers.delete(chatId);
  }

  if (immediate) {
    void saveChatToFirestore(uid, chat).catch(() => {});
    return;
  }

  const timer = setTimeout(() => {
    firestoreChatSyncTimers.delete(chatId);
    const latest = getState();
    if (latest.suppressCloudPush || !latest.user || latest.user.isGuest || latest.user.uid !== uid) {
      return;
    }
    const latestChat = latest.chats.find((c) => c.id === chatId);
    if (!latestChat || (latestChat.messages.length === 0 && !latestChat.pinned)) return;
    void saveChatToFirestore(uid, latestChat).catch(() => {});
  }, 800);
  firestoreChatSyncTimers.set(chatId, timer);
}

function flushPendingFirestoreChatSyncs(): void {
  if (firestoreChatSyncTimers.size === 0) return;
  const latest = useWorkspaceStore.getState();
  if (latest.suppressCloudPush || !latest.user || latest.user.isGuest) return;
  const uid = latest.user.uid;
  for (const [chatId, timer] of Array.from(firestoreChatSyncTimers.entries())) {
    clearTimeout(timer);
    firestoreChatSyncTimers.delete(chatId);
    const chat = latest.chats.find((c) => c.id === chatId);
    if (chat && (chat.messages.length > 0 || chat.pinned)) {
      void saveChatToFirestore(uid, chat).catch(() => {});
    }
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('pagehide', flushPendingFirestoreChatSyncs);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingFirestoreChatSyncs();
    }
  });
}

function mergeInstructionsById(
  localList: CustomInstructionItem[],
  remoteList: CustomInstructionItem[]
): CustomInstructionItem[] {
  const byId = new Map<string, CustomInstructionItem>();
  for (const item of remoteList) {
    if (item && item.id) {
      byId.set(item.id, item);
    }
  }
  for (const item of localList) {
    if (!item || !item.id) continue;
    const existing = byId.get(item.id);
    if (!existing || (item.updatedAt ?? item.createdAt ?? 0) >= (existing.updatedAt ?? existing.createdAt ?? 0)) {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)
  );
}

function applyRemoteIntegrationsMeta(
  current: Record<IntegrationId, IntegrationState>,
  remoteMeta?: SyncedWorkspaceKeyringData['integrationsMeta']
): Record<IntegrationId, IntegrationState> {
  if (!remoteMeta) return current;
  const next = { ...current };
  for (const [id, meta] of Object.entries(remoteMeta)) {
    const intId = id as IntegrationId;
    const prev = next[intId];
    if (!prev || !meta) continue;
    next[intId] = {
      ...prev,
      enabled: typeof meta.enabled === 'boolean' ? meta.enabled : prev.enabled,
      connected: typeof meta.connected === 'boolean' ? meta.connected : prev.connected,
      accountLabel: meta.accountLabel ?? prev.accountLabel,
      lastSyncedAt: meta.lastSyncedAt ?? prev.lastSyncedAt,
    };
  }
  return next;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  user: initialGuestEntered
    ? { uid: 'guest', name: 'Guest Mode (Local)', email: 'local@nou.ai', isGuest: true }
    : null,
  hasEnteredWorkspace: initialGuestEntered,
  needsDriveReauth: false,
  serverOwnerAuthorized: false,
  activeVaultNamespace: 'guest',
  keyringSyncStatus: 'idle',
  driveFolders: null,
  driveFiles: [],
  driveSyncStatus: 'disconnected',
  driveError: null,

  themePreference: initialThemePreference,
  theme: initialResolvedTheme,
  sidebarOpen: typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  activeArtifactId: null,
  isApiKeyModalOpen: false,
  isDriveModalOpen: false,
  isSettingsModalOpen: false,
  settingsTab: 'integrations',

  chats: initialChats,
  activeChatId: resolvedActiveChatId,
  pendingRouteChatId: initialPendingRouteChatId,
  artifacts: safeReadJson<Record<string, ArtifactItem>>(STORAGE_KEYS.ARTIFACTS, {}),
  isStreaming: false,

  integrations: mergedIntegrations,
  customInstructions: safeReadJson<CustomInstructionItem[]>(
    STORAGE_KEYS.CUSTOM_INSTRUCTIONS,
    []
  ),
  autoLearnInstructions: safeReadJson<boolean>(
    STORAGE_KEYS.AUTO_LEARN_INSTRUCTIONS,
    true
  ),

  priorityOrder: initialVault.priorityOrder,
  storedKeys: initialVault.storedKeys,
  decryptedKeys: {},
  customEndpoints: initialVault.customEndpoints,
  decryptedCustomKeys: {},
  selectedModelsByProvider: initialVault.selectedModelsByProvider,
  workspaceTokenAllowance: safeReadJson<number>(
    STORAGE_KEYS.WORKSPACE_TOKEN_ALLOWANCE,
    PROVIDERS['gemini-server'].defaultTokenAllowance
  ),
  workspaceTokensUsed: safeReadJson<number>(STORAGE_KEYS.WORKSPACE_TOKENS_USED, 0),
  workspaceQuotaStatus: 'unknown',
  workspaceQuotaMessage: undefined,
  workspaceRateLimitRemainingTokens: undefined,
  workspaceRateLimitLimitTokens: undefined,
  workspaceRateLimitRemainingRequests: undefined,
  workspaceRateLimitLimitRequests: undefined,
  pinProtected: Boolean(initialVault.pinProtected),
  vaultUnlocked: !initialVault.pinProtected,
  activePin: '',
  suppressCloudPush: false,

  setThemePreference: (themePreference) => {
    const resolved = applyThemeToDocument(themePreference);
    safeWriteJson(STORAGE_KEYS.THEME_PREF, themePreference);
    set({ themePreference, theme: resolved });
    if (!get().suppressCloudPush) {
      void get().syncAccountKeyringToDrive();
    }
  },

  setTheme: (theme) => {
    get().setThemePreference(theme);
  },

  toggleTheme: () => {
    const next = get().theme === 'light' ? 'dark' : 'light';
    get().setThemePreference(next);
  },

  syncSystemTheme: () => {
    if (get().themePreference === 'system') {
      const resolved = applyThemeToDocument('system');
      set({ theme: resolved });
    }
  },

  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setApiKeyModalOpen: (isApiKeyModalOpen) => set({ isApiKeyModalOpen }),
  setDriveModalOpen: (isDriveModalOpen) => set({ isDriveModalOpen }),
  setSettingsModalOpen: (isSettingsModalOpen, tab) =>
    set((state) => ({
      isSettingsModalOpen,
      settingsTab: tab ?? state.settingsTab,
    })),
  setActiveArtifactId: (activeArtifactId) => set({ activeArtifactId }),

  enterGuestWorkspace: () => {
    safeWriteJson(STORAGE_KEYS.GUEST_MODE, true);
    set({
      user: { uid: 'guest', name: 'Guest Mode (Local)', email: 'local@nou.ai', isGuest: true },
      hasEnteredWorkspace: true,
      needsDriveReauth: false,
      serverOwnerAuthorized: false,
      driveSyncStatus: 'disconnected',
      keyringSyncStatus: 'idle',
    });
    void get().switchVaultNamespace('guest');
  },

  setServerOwnerAuthorized: (serverOwnerAuthorized) => set({ serverOwnerAuthorized }),

  setAuthenticatedUser: (user, folders) => {
    safeWriteJson(STORAGE_KEYS.GUEST_MODE, false);
    const updatedIntegrations = { ...get().integrations };
    if (!user.isGuest) {
      for (const item of INTEGRATIONS_CATALOG) {
        if (item.category === 'google-workspace') {
          updatedIntegrations[item.id] = {
            ...updatedIntegrations[item.id],
            connected: true,
            accountLabel: user.email,
            lastSyncedAt: Date.now(),
          };
        }
      }
      safeWriteJson(STORAGE_KEYS.INTEGRATIONS, updatedIntegrations);
    }

    const nsChanged = !user.isGuest && get().activeVaultNamespace !== user.uid;

    set({
      user,
      hasEnteredWorkspace: true,
      needsDriveReauth: false,
      driveFolders: folders ?? get().driveFolders,
      driveSyncStatus: folders ? 'synced' : get().driveSyncStatus,
      integrations: updatedIntegrations,
    });

    if (nsChanged) {
      void get().switchVaultNamespace(user.uid);
    }
  },

  setNeedsDriveReauth: (needs, existingUser) => {
    set((state) => ({
      needsDriveReauth: needs,
      user: existingUser ?? state.user,
      driveSyncStatus: needs ? 'disconnected' : state.driveSyncStatus,
    }));
  },

  setDriveFolders: (driveFolders) => set({ driveFolders }),
  setDriveFiles: (driveFiles) => set({ driveFiles }),
  setDriveSyncStatus: (driveSyncStatus, driveError = null) =>
    set({ driveSyncStatus, driveError }),

  resetAuthToLanding: () => {
    for (const timer of firestoreChatSyncTimers.values()) {
      clearTimeout(timer);
    }
    firestoreChatSyncTimers.clear();
    knownCloudChatIds.clear();
    safeWriteJson(STORAGE_KEYS.GUEST_MODE, false);
    const freshGuestChat = createEmptyChat();
    safeWriteJson(STORAGE_KEYS.CHATS, [freshGuestChat]);
    safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, freshGuestChat.id);
    safeWriteJson(STORAGE_KEYS.ARTIFACTS, {});
    const updatedIntegrations = { ...get().integrations };
    for (const item of INTEGRATIONS_CATALOG) {
      if (item.category === 'google-workspace') {
        updatedIntegrations[item.id] = {
          ...updatedIntegrations[item.id],
          connected: false,
          accountLabel: undefined,
        };
      }
    }
    safeWriteJson(STORAGE_KEYS.INTEGRATIONS, updatedIntegrations);
    set({
      user: null,
      hasEnteredWorkspace: false,
      needsDriveReauth: false,
      serverOwnerAuthorized: false,
      keyringSyncStatus: 'idle',
      driveFolders: null,
      driveFiles: [],
      driveSyncStatus: 'disconnected',
      driveError: null,
      integrations: updatedIntegrations,
      chats: [freshGuestChat],
      activeChatId: freshGuestChat.id,
      pendingRouteChatId: null,
      artifacts: {},
      activeArtifactId: null,
      decryptedKeys: {},
      decryptedCustomKeys: {},
    });
    void get().switchVaultNamespace('guest');
  },

  toggleIntegrationEnabled: (id) => {
    const current = get().integrations[id];
    const next = {
      ...get().integrations,
      [id]: { ...current, enabled: !current.enabled },
    };
    safeWriteJson(STORAGE_KEYS.INTEGRATIONS, next);
    set({ integrations: next });
    if (!get().suppressCloudPush) {
      void get().syncAccountKeyringToDrive();
    }
  },

  connectIntegration: (id, data) => {
    const current = get().integrations[id];
    const next = {
      ...get().integrations,
      [id]: {
        ...current,
        enabled: true,
        connected: true,
        accountLabel: data.accountLabel ?? current.accountLabel,
        token: data.token ?? current.token,
        lastSyncedAt: Date.now(),
      },
    };
    safeWriteJson(STORAGE_KEYS.INTEGRATIONS, next);
    set({ integrations: next });
    if (!get().suppressCloudPush) {
      void get().syncAccountKeyringToDrive();
    }
  },

  disconnectIntegration: (id) => {
    const current = get().integrations[id];
    const next = {
      ...get().integrations,
      [id]: {
        ...current,
        connected: false,
        accountLabel: undefined,
        token: undefined,
      },
    };
    safeWriteJson(STORAGE_KEYS.INTEGRATIONS, next);
    set({ integrations: next });
    if (!get().suppressCloudPush) {
      void get().syncAccountKeyringToDrive();
    }
  },

  addCustomInstruction: (text, title) => {
    const cleanText = text.trim();
    if (!cleanText) return;
    const now = Date.now();
    const item: CustomInstructionItem = {
      id: `inst-${now}-${Math.random().toString(36).slice(2, 6)}`,
      title: title?.trim() || cleanText.slice(0, 40),
      text: cleanText,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      source: 'manual',
    };
    const next = [item, ...get().customInstructions];
    safeWriteJson(STORAGE_KEYS.CUSTOM_INSTRUCTIONS, next);
    set({ customInstructions: next });
    void get().syncAccountKeyringToDrive();
  },

  toggleCustomInstruction: (id) => {
    const next = get().customInstructions.map((item) =>
      item.id === id ? { ...item, enabled: !item.enabled, updatedAt: Date.now() } : item
    );
    safeWriteJson(STORAGE_KEYS.CUSTOM_INSTRUCTIONS, next);
    set({ customInstructions: next });
    void get().syncAccountKeyringToDrive();
  },

  deleteCustomInstruction: (id) => {
    const next = get().customInstructions.filter((item) => item.id !== id);
    safeWriteJson(STORAGE_KEYS.CUSTOM_INSTRUCTIONS, next);
    set({ customInstructions: next });
    void get().syncAccountKeyringToDrive();
  },

  setAutoLearnInstructions: (enabled) => {
    safeWriteJson(STORAGE_KEYS.AUTO_LEARN_INSTRUCTIONS, enabled);
    set({ autoLearnInstructions: enabled });
    void get().syncAccountKeyringToDrive();
  },

  learnInstructionsFromChat: (userText, meta) => {
    if (!get().autoLearnInstructions) return [];
    const extraction = extractCrossChatInstructions(userText);
    if (extraction.directives.length === 0 && extraction.forgetQueries.length === 0) {
      return [];
    }
    const { nextInstructions, changes } = applyCrossChatDirectives(
      get().customInstructions,
      extraction,
      meta
    );
    if (changes.length === 0) return [];
    safeWriteJson(STORAGE_KEYS.CUSTOM_INSTRUCTIONS, nextInstructions);
    set({ customInstructions: nextInstructions });
    void get().syncAccountKeyringToDrive();
    return changes;
  },

  clearAutoLearnedInstructions: () => {
    const next = get().customInstructions.filter((item) => item.source !== 'auto-chat');
    safeWriteJson(STORAGE_KEYS.CUSTOM_INSTRUCTIONS, next);
    set({ customInstructions: next });
    void get().syncAccountKeyringToDrive();
  },

  createNewChat: (presetId = 'general', toolMode = 'general') => {
    const chat = createEmptyChat(presetId, toolMode);
    const chats = [chat, ...get().chats];
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, chat.id);
    set({ chats, activeChatId: chat.id, pendingRouteChatId: null, activeArtifactId: null });
    syncBrowserChatHash({ kind: 'new-chat' });
    return chat.id;
  },

  selectChat: (chatId) => {
    safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, chatId);
    const selected = get().chats.find((c) => c.id === chatId);
    const artifacts = Object.values(get().artifacts).filter((a) => a.chatId === chatId);
    set({
      activeChatId: chatId,
      pendingRouteChatId: null,
      activeArtifactId: artifacts.length > 0 ? artifacts[artifacts.length - 1].id : null,
    });
    if (selected && (selected.messages.length > 0 || selected.pinned)) {
      syncBrowserChatHash({ kind: 'chat', chatId });
    } else {
      syncBrowserChatHash({ kind: 'new-chat' });
    }

    const user = get().user;
    if (user && !user.isGuest && (!selected || selected.messages.length <= 1)) {
      void loadChatFromFirestore(user.uid, chatId)
        .then((remoteChat) => {
          if (remoteChat) {
            get().applyRemoteFirestoreChats([remoteChat], { isAuthoritativeSnapshot: false });
          }
        })
        .catch(() => {});
    }
  },

  deleteChat: (chatId) => {
    const existingTimer = firestoreChatSyncTimers.get(chatId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      firestoreChatSyncTimers.delete(chatId);
    }
    knownCloudChatIds.delete(chatId);
    const user = get().user;
    if (user && !user.isGuest) {
      void deleteChatFromFirestore(user.uid, chatId).catch(() => {});
    }
    const remaining = get().chats.filter((c) => c.id !== chatId);
    const nextChats = remaining.length > 0 ? remaining : [createEmptyChat()];
    const nextActiveId =
      get().activeChatId === chatId ? nextChats[0].id : get().activeChatId;
    safeWriteJson(STORAGE_KEYS.CHATS, nextChats);
    safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, nextActiveId);
    const nextActive = nextChats.find((c) => c.id === nextActiveId);
    set({ chats: nextChats, activeChatId: nextActiveId, pendingRouteChatId: null });
    if (nextActive && (nextActive.messages.length > 0 || nextActive.pinned)) {
      syncBrowserChatHash({ kind: 'chat', chatId: nextActive.id });
    } else {
      syncBrowserChatHash({ kind: 'new-chat' });
    }
  },

  renameChat: (chatId, title) => {
    let changed = false;
    const chats = get().chats.map((c) => {
      if (c.id !== chatId) return c;
      const safeTitle = normalizeChatRenameTitle(c.title, title);
      if (safeTitle === c.title) return c;
      changed = true;
      return { ...c, title: safeTitle, updatedAt: Date.now() };
    });
    if (!changed) return;
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
    scheduleFirestoreChatSync(get, chatId, true);
  },

  togglePinChat: (chatId) => {
    const chats = get().chats.map((c) =>
      c.id === chatId ? { ...c, pinned: !c.pinned, updatedAt: Date.now() } : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
    scheduleFirestoreChatSync(get, chatId, true);
  },

  updateChatDraft: (chatId, draft) => {
    const chats = get().chats.map((c) => (c.id === chatId ? { ...c, draft } : c));
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
  },

  updateChatPreset: (chatId, presetId) => {
    const chats = get().chats.map((c) =>
      c.id === chatId ? { ...c, presetId, updatedAt: Date.now() } : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
    scheduleFirestoreChatSync(get, chatId);
  },

  updateChatToolMode: (chatId, toolMode) => {
    const chats = get().chats.map((c) =>
      c.id === chatId ? { ...c, toolMode, updatedAt: Date.now() } : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
    scheduleFirestoreChatSync(get, chatId);
  },

  updateChatThinkingLevel: (chatId, thinkingLevel) => {
    const chats = get().chats.map((c) =>
      c.id === chatId ? { ...c, thinkingLevel, updatedAt: Date.now() } : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
    scheduleFirestoreChatSync(get, chatId);
  },

  updateChatMode: (chatId, selectedMode) => {
    const chats = get().chats.map((c) =>
      c.id === chatId ? { ...c, selectedMode, updatedAt: Date.now() } : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
    scheduleFirestoreChatSync(get, chatId);
  },

  setChatGenerationParams: (chatId, params) => {
    const chats = get().chats.map((c) =>
      c.id === chatId
        ? {
            ...c,
            updatedAt: Date.now(),
            generationParams: {
              ...(c.generationParams ?? DEFAULT_GENERATION_PARAMS),
              ...params,
            },
          }
        : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
    scheduleFirestoreChatSync(get, chatId);
  },

  forkChatAtMessage: (chatId, messageId) => {
    const source = get().chats.find((c) => c.id === chatId);
    if (!source) return chatId;
    const idx = source.messages.findIndex((m) => m.id === messageId);
    const slicedMessages = idx >= 0 ? source.messages.slice(0, idx + 1) : [...source.messages];
    const now = Date.now();
    const forkedChat: ChatSession = {
      ...source,
      id: `chat-${now}-${Math.random().toString(36).slice(2, 7)}`,
      title: `${source.title.replace(/\s+\(Fork\)$/, '')} (Fork)`,
      createdAt: now,
      updatedAt: now,
      pinned: false,
      driveBackupFileId: undefined,
      driveBackupLink: undefined,
      messages: slicedMessages.map((m) => ({ ...m })),
      draft: '',
    };
    const chats = [forkedChat, ...get().chats];
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, forkedChat.id);
    set({
      chats,
      activeChatId: forkedChat.id,
      pendingRouteChatId: null,
      activeArtifactId: null,
    });
    syncBrowserChatHash({ kind: 'chat', chatId: forkedChat.id });
    scheduleFirestoreChatSync(get, forkedChat.id, true);
    return forkedChat.id;
  },

  truncateChatFromMessage: (chatId, messageId) => {
    let remainingBefore: ChatMessage[] = [];
    const chats = get().chats.map((c) => {
      if (c.id !== chatId) return c;
      const idx = c.messages.findIndex((m) => m.id === messageId);
      if (idx < 0) {
        remainingBefore = c.messages;
        return c;
      }
      remainingBefore = c.messages.slice(0, idx);
      return {
        ...c,
        updatedAt: Date.now(),
        messages: remainingBefore,
      };
    });
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
    scheduleFirestoreChatSync(get, chatId, true);
    return remainingBefore;
  },

  editMessageBranch: (chatId, messageId, newContent) => {
    const targetChat = get().chats.find((c) => c.id === chatId);
    if (!targetChat) return [];

    const trimmed = newContent.trim();
    if (!trimmed) return targetChat.messages;

    const learnedChanges = get().learnInstructionsFromChat(trimmed, {
      chatId: targetChat.id,
      chatTitle: targetChat.title,
    });

    const { updatedMessages, historyForModel, didChange } = editUserMessageWithBranch({
      messages: targetChat.messages,
      messageId,
      newContent: trimmed,
      learnedMemoryChanges: learnedChanges.length > 0 ? learnedChanges : undefined,
    });
    if (!didChange) return targetChat.messages;

    const chats = get().chats.map((c) =>
      c.id === chatId
        ? {
            ...c,
            updatedAt: Date.now(),
            messages: updatedMessages,
          }
        : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats, activeArtifactId: null });
    scheduleFirestoreChatSync(get, chatId, true);
    return historyForModel;
  },

  switchMessageBranch: (chatId, messageId, targetIndex) => {
    const targetChat = get().chats.find((c) => c.id === chatId);
    if (!targetChat) return;

    const { updatedMessages, didSwitch } = switchUserMessageBranch({
      messages: targetChat.messages,
      messageId,
      targetIndex,
    });
    if (!didSwitch) return;

    let nextArtifacts = get().artifacts;
    let artifactsChanged = false;
    for (const msg of updatedMessages) {
      if (msg.role !== 'assistant' || !msg.content) continue;
      if (msg.content.includes('```') || msg.content.includes('| ---')) {
        const candidates = detectArtifactsFromContent(msg.content);
        for (const cand of candidates) {
          const artId = `art-${msg.id}-${cand.key}`;
          if (!nextArtifacts[artId]) {
            if (!artifactsChanged) {
              nextArtifacts = { ...nextArtifacts };
              artifactsChanged = true;
            }
            nextArtifacts[artId] = {
              id: artId,
              chatId,
              messageId: msg.id,
              title: cand.title,
              kind: cand.kind,
              language: cand.language,
              versions: [
                {
                  version: 1,
                  title: cand.title,
                  kind: cand.kind,
                  language: cand.language,
                  content: cand.content,
                  tableData: cand.tableData,
                  createdAt: msg.createdAt || Date.now(),
                },
              ],
              activeVersion: 1,
            };
          }
        }
      }
    }

    const branchArtifactIds = new Set(updatedMessages.flatMap((m) => m.artifactIds ?? []));
    const matchingArtifacts = Object.values(nextArtifacts).filter(
      (a) => a.chatId === chatId && (branchArtifactIds.size === 0 || branchArtifactIds.has(a.id))
    );

    const chats = get().chats.map((c) =>
      c.id === chatId
        ? {
            ...c,
            updatedAt: Date.now(),
            messages: updatedMessages,
          }
        : c
    );

    if (artifactsChanged) {
      safeWriteJson(STORAGE_KEYS.ARTIFACTS, nextArtifacts);
    }
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({
      chats,
      ...(artifactsChanged ? { artifacts: nextArtifacts } : {}),
      activeArtifactId:
        matchingArtifacts.length > 0
          ? matchingArtifacts[matchingArtifacts.length - 1].id
          : null,
    });
    scheduleFirestoreChatSync(get, chatId, true);
  },

  updateChatDriveBackup: (chatId, fileId, link) => {
    const chats = get().chats.map((c) =>
      c.id === chatId
        ? {
            ...c,
            driveBackupFileId: fileId,
            driveBackupLink: link,
            lastSyncedAt: Date.now(),
          }
        : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
  },

  appendMessage: (chatId, message) => {
    const prevLength =
      get().chats.find((c) => c.id === chatId)?.messages.length ?? 0;
    const chats = get().chats.map((c) => {
      if (c.id !== chatId) return c;
      const isFirstUserMsg = c.messages.length === 0 && message.role === 'user';
      const nextTitle = isFirstUserMsg
        ? message.content.trim().slice(0, 48) ||
          message.attachments?.[0]?.name ||
          'New Conversation'
        : c.title;
      return {
        ...c,
        title: nextTitle,
        updatedAt: Date.now(),
        messages: [...c.messages, message],
      };
    });
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({ chats });
    if (get().activeChatId === chatId && prevLength === 0) {
      syncBrowserChatHash({ kind: 'chat', chatId });
    }
    scheduleFirestoreChatSync(get, chatId, true);
  },

  updateMessageContent: (chatId, messageId, updater, options) => {
    const chats = get().chats.map((c) => {
      if (c.id !== chatId) return c;
      return {
        ...c,
        updatedAt: Date.now(),
        messages: c.messages.map((m) => (m.id === messageId ? updater(m) : m)),
      };
    });
    if (!options?.skipPersist) {
      safeWriteJson(STORAGE_KEYS.CHATS, chats);
    }
    set({ chats });
    if (!options?.skipPersist) {
      scheduleFirestoreChatSync(get, chatId, true);
    }
  },

  syncArtifactsFromMessage: (chatId, messageId, content, options) => {
    const candidates = detectArtifactsFromContent(content, options);
    if (candidates.length === 0) return;

    const existingArtifacts = { ...get().artifacts };
    const messageArtifactIds: string[] = [];
    let lastUpdatedArtifactId: string | null = null;

    for (const candidate of candidates) {
      const matchingExisting = Object.values(existingArtifacts).find(
        (a) =>
          a.chatId === chatId &&
          a.messageId !== messageId &&
          a.kind === candidate.kind &&
          a.title.toLowerCase() === candidate.title.toLowerCase()
      );

      if (matchingExisting) {
        const nextVersionNum = matchingExisting.versions.length + 1;
        const alreadySameContent =
          matchingExisting.versions[matchingExisting.versions.length - 1]?.content ===
          candidate.content;
        if (!alreadySameContent) {
          existingArtifacts[matchingExisting.id] = {
            ...matchingExisting,
            versions: [
              ...matchingExisting.versions,
              {
                version: nextVersionNum,
                title: candidate.title,
                kind: candidate.kind,
                language: candidate.language,
                content: candidate.content,
                tableData: candidate.tableData,
                createdAt: Date.now(),
              },
            ],
            activeVersion: nextVersionNum,
          };
        }
        messageArtifactIds.push(matchingExisting.id);
        lastUpdatedArtifactId = matchingExisting.id;
      } else {
        const artifactId = `art-${messageId}-${candidate.key}`;
        existingArtifacts[artifactId] = {
          id: artifactId,
          chatId,
          messageId,
          title: candidate.title,
          kind: candidate.kind,
          language: candidate.language,
          versions: [
            {
              version: 1,
              title: candidate.title,
              kind: candidate.kind,
              language: candidate.language,
              content: candidate.content,
              tableData: candidate.tableData,
              createdAt: Date.now(),
            },
          ],
          activeVersion: 1,
        };
        messageArtifactIds.push(artifactId);
        lastUpdatedArtifactId = artifactId;
      }
    }

    const chats = get().chats.map((c) =>
      c.id === chatId
        ? {
            ...c,
            messages: c.messages.map((m) =>
              m.id === messageId ? { ...m, artifactIds: messageArtifactIds } : m
            ),
          }
        : c
    );

    safeWriteJson(STORAGE_KEYS.ARTIFACTS, existingArtifacts);
    safeWriteJson(STORAGE_KEYS.CHATS, chats);
    set({
      artifacts: existingArtifacts,
      chats,
      activeArtifactId: lastUpdatedArtifactId ?? get().activeArtifactId,
    });
    scheduleFirestoreChatSync(get, chatId);
  },

  markArtifactSyncedToDrive: (artifactId, versionNumber, driveFileId, driveWebViewLink) => {
    const existing = get().artifacts[artifactId];
    if (!existing) return;
    const updated: ArtifactItem = {
      ...existing,
      versions: existing.versions.map((v) =>
        v.version === versionNumber ? { ...v, driveFileId, driveWebViewLink } : v
      ),
    };
    const nextArtifacts = { ...get().artifacts, [artifactId]: updated };
    safeWriteJson(STORAGE_KEYS.ARTIFACTS, nextArtifacts);
    set({ artifacts: nextArtifacts });
  },

  setIsStreaming: (isStreaming) => set({ isStreaming }),

  setPriorityOrder: (priorityOrder) => {
    set({ priorityOrder });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  setSelectedModelForProvider: (provider, modelId) => {
    const next = { ...get().selectedModelsByProvider, [provider]: modelId };
    set({ selectedModelsByProvider: next });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  adoptWorkingModel: (providerOrCustomId, modelId) => {
    const cleanModel = modelId.trim();
    if (!cleanModel) return;
    const customEp = get().customEndpoints[providerOrCustomId];
    if (customEp) {
      if (customEp.defaultModel === cleanModel) return;
      const nextAvailable = customEp.availableModels.includes(cleanModel)
        ? customEp.availableModels
        : [cleanModel, ...customEp.availableModels];
      const nextCustom = {
        ...get().customEndpoints,
        [providerOrCustomId]: {
          ...customEp,
          defaultModel: cleanModel,
          availableModels: nextAvailable,
        },
      };
      set({ customEndpoints: nextCustom });
      persistStateVault(get());
      void get().syncAccountKeyringToDrive();
      return;
    }

    const pid = providerOrCustomId as ProviderId;
    if (PROVIDERS[pid]) {
      if (get().selectedModelsByProvider[pid] === cleanModel) return;
      const next = { ...get().selectedModelsByProvider, [pid]: cleanModel };
      set({ selectedModelsByProvider: next });
      persistStateVault(get());
      void get().syncAccountKeyringToDrive();
    }
  },

  setProviderTokenAllowance: (provider, allowance) => {
    const clean = Math.max(0, Math.round(allowance));
    if (provider === 'gemini-server') {
      safeWriteJson(STORAGE_KEYS.WORKSPACE_TOKEN_ALLOWANCE, clean);
      set({ workspaceTokenAllowance: clean });
      return;
    }
    const existing = get().storedKeys[provider];
    if (!existing) return;
    const nextStored = {
      ...get().storedKeys,
      [provider]: { ...existing, tokenAllowance: clean },
    };
    set({ storedKeys: nextStored });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  addTokensToProvider: (provider, extraTokens) => {
    if (provider === 'gemini-server') {
      const next = get().workspaceTokenAllowance + extraTokens;
      safeWriteJson(STORAGE_KEYS.WORKSPACE_TOKEN_ALLOWANCE, next);
      set({ workspaceTokenAllowance: next });
      return;
    }
    const existing = get().storedKeys[provider];
    if (!existing) return;
    const currentAllowance =
      existing.tokenAllowance ?? PROVIDERS[provider].defaultTokenAllowance;
    const nextStored = {
      ...get().storedKeys,
      [provider]: { ...existing, tokenAllowance: currentAllowance + extraTokens },
    };
    set({ storedKeys: nextStored });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  recordProviderTokenUsage: (providerOrCustomId, usedTokens) => {
    if (usedTokens <= 0) return;
    if (providerOrCustomId === 'gemini-server') {
      const next = get().workspaceTokensUsed + usedTokens;
      safeWriteJson(STORAGE_KEYS.WORKSPACE_TOKENS_USED, next);
      set({ workspaceTokensUsed: next });
      return;
    }

    const customEp = get().customEndpoints[providerOrCustomId];
    if (customEp) {
      const nextCustom = {
        ...get().customEndpoints,
        [providerOrCustomId]: {
          ...customEp,
          tokensUsed: (customEp.tokensUsed ?? 0) + usedTokens,
        },
      };
      set({ customEndpoints: nextCustom });
      persistStateVault(get());
      return;
    }

    const pid = providerOrCustomId as ProviderId;
    const existing = get().storedKeys[pid];
    if (!existing) return;
    const nextStored = {
      ...get().storedKeys,
      [pid]: {
        ...existing,
        tokensUsed: (existing.tokensUsed ?? 0) + usedTokens,
      },
    };
    set({ storedKeys: nextStored });
    persistStateVault(get());
  },

  updateProviderQuotaStatus: (providerOrCustomId, update) => {
    if (providerOrCustomId === 'gemini-server') {
      set((state) => ({
        workspaceQuotaStatus: update.quotaStatus ?? state.workspaceQuotaStatus,
        workspaceQuotaMessage:
          update.quotaMessage !== undefined
            ? update.quotaMessage
            : update.quotaStatus === 'active'
            ? undefined
            : state.workspaceQuotaMessage,
        workspaceRateLimitRemainingTokens:
          update.realRateLimitRemainingTokens ?? state.workspaceRateLimitRemainingTokens,
        workspaceRateLimitLimitTokens:
          update.realRateLimitLimitTokens ?? state.workspaceRateLimitLimitTokens,
        workspaceRateLimitRemainingRequests:
          update.realRateLimitRemainingRequests ?? state.workspaceRateLimitRemainingRequests,
        workspaceRateLimitLimitRequests:
          update.realRateLimitLimitRequests ?? state.workspaceRateLimitLimitRequests,
      }));
      return;
    }

    const customEp = get().customEndpoints[providerOrCustomId];
    if (customEp) {
      const prevExhausted = customEp.exhaustedModels ?? [];
      let nextExhausted = prevExhausted;
      if (update.exhaustedModel) {
        if (update.quotaStatus === 'exhausted' || update.quotaStatus === 'rate_limited') {
          if (!prevExhausted.includes(update.exhaustedModel)) {
            nextExhausted = [...prevExhausted, update.exhaustedModel];
          }
        } else if (update.quotaStatus === 'active') {
          nextExhausted = prevExhausted.filter((m) => m !== update.exhaustedModel);
        }
      }
      const nextCustom = {
        ...get().customEndpoints,
        [providerOrCustomId]: {
          ...customEp,
          quotaStatus: update.quotaStatus ?? customEp.quotaStatus,
          quotaMessage:
            update.quotaMessage !== undefined
              ? update.quotaMessage
              : update.quotaStatus === 'active'
              ? undefined
              : customEp.quotaMessage,
          realCreditsUsd: update.realCreditsUsd ?? customEp.realCreditsUsd,
          realRateLimitRemainingTokens:
            update.realRateLimitRemainingTokens ?? customEp.realRateLimitRemainingTokens,
          realRateLimitLimitTokens:
            update.realRateLimitLimitTokens ?? customEp.realRateLimitLimitTokens,
          realRateLimitRemainingRequests:
            update.realRateLimitRemainingRequests ?? customEp.realRateLimitRemainingRequests,
          realRateLimitLimitRequests:
            update.realRateLimitLimitRequests ?? customEp.realRateLimitLimitRequests,
          quotaUpdatedAt: update.quotaUpdatedAt ?? Date.now(),
          exhaustedModels: nextExhausted.length > 0 ? nextExhausted : undefined,
        },
      };
      set({ customEndpoints: nextCustom });
      persistStateVault(get());
      return;
    }

    const pid = providerOrCustomId as ProviderId;
    const existing = get().storedKeys[pid];
    if (!existing) return;
    const prevExhausted = existing.exhaustedModels ?? [];
    let nextExhausted = prevExhausted;
    if (update.exhaustedModel) {
      if (update.quotaStatus === 'exhausted' || update.quotaStatus === 'rate_limited') {
        if (!prevExhausted.includes(update.exhaustedModel)) {
          nextExhausted = [...prevExhausted, update.exhaustedModel];
        }
      } else if (update.quotaStatus === 'active') {
        nextExhausted = prevExhausted.filter((m) => m !== update.exhaustedModel);
      }
    }

    const nextStored = {
      ...get().storedKeys,
      [pid]: {
        ...existing,
        quotaStatus: update.quotaStatus ?? existing.quotaStatus,
        quotaMessage:
          update.quotaMessage !== undefined
            ? update.quotaMessage
            : update.quotaStatus === 'active'
            ? undefined
            : existing.quotaMessage,
        realCreditsUsd: update.realCreditsUsd ?? existing.realCreditsUsd,
        realRateLimitRemainingTokens:
          update.realRateLimitRemainingTokens ?? existing.realRateLimitRemainingTokens,
        realRateLimitLimitTokens:
          update.realRateLimitLimitTokens ?? existing.realRateLimitLimitTokens,
        realRateLimitRemainingRequests:
          update.realRateLimitRemainingRequests ?? existing.realRateLimitRemainingRequests,
        realRateLimitLimitRequests:
          update.realRateLimitLimitRequests ?? existing.realRateLimitLimitRequests,
        quotaUpdatedAt: update.quotaUpdatedAt ?? Date.now(),
        exhaustedModels: nextExhausted.length > 0 ? nextExhausted : undefined,
      },
    };
    set({ storedKeys: nextStored });
    persistStateVault(get());
  },

  saveProviderKey: async (provider, rawKey, meta) => {
    const pin = get().pinProtected ? get().activePin : undefined;
    const accountUid = resolveAccountUid(get());
    const encrypted = await encryptApiKey(rawKey.trim(), pin, accountUid);
    const prevEntry = get().storedKeys[provider];
    const sanitizedFetchedModels = meta?.fetchedModels
      ? rankAndFilterModels(provider, meta.fetchedModels, MAX_MODELS_PER_CONNECTOR)
      : prevEntry?.fetchedModels
      ? rankAndFilterModels(provider, prevEntry.fetchedModels, MAX_MODELS_PER_CONNECTOR)
      : undefined;
    const rawSelectedModel = meta?.selectedModel ?? prevEntry?.selectedModel;
    const sanitizedSelectedModel = rawSelectedModel
      ? upgradeDeprecatedModel(provider, rawSelectedModel)
      : undefined;

    const storedEntry: StoredProviderKey = {
      provider,
      ...encrypted,
      isValid: meta?.isValid ?? prevEntry?.isValid,
      lastTestedAt: meta?.isValid ? Date.now() : prevEntry?.lastTestedAt,
      lastLatencyMs: meta?.latencyMs ?? prevEntry?.lastLatencyMs,
      fetchedModels: sanitizedFetchedModels,
      selectedModel: sanitizedSelectedModel,
      tokenAllowance:
        meta?.tokenAllowance ??
        prevEntry?.tokenAllowance ??
        PROVIDERS[provider].defaultTokenAllowance,
      tokensUsed: prevEntry?.tokensUsed ?? 0,
      quotaStatus: meta?.quota?.quotaStatus ?? (meta?.isValid ? 'active' : prevEntry?.quotaStatus),
      quotaMessage:
        meta?.quota?.quotaMessage !== undefined
          ? meta.quota.quotaMessage
          : meta?.isValid
          ? undefined
          : prevEntry?.quotaMessage,
      realCreditsUsd: meta?.quota?.realCreditsUsd ?? prevEntry?.realCreditsUsd,
      realRateLimitRemainingTokens:
        meta?.quota?.realRateLimitRemainingTokens ?? prevEntry?.realRateLimitRemainingTokens,
      realRateLimitLimitTokens:
        meta?.quota?.realRateLimitLimitTokens ?? prevEntry?.realRateLimitLimitTokens,
      realRateLimitRemainingRequests:
        meta?.quota?.realRateLimitRemainingRequests ?? prevEntry?.realRateLimitRemainingRequests,
      realRateLimitLimitRequests:
        meta?.quota?.realRateLimitLimitRequests ?? prevEntry?.realRateLimitLimitRequests,
      quotaUpdatedAt: meta?.quota?.quotaUpdatedAt ?? (meta?.isValid ? Date.now() : prevEntry?.quotaUpdatedAt),
      exhaustedModels: meta?.isValid ? undefined : prevEntry?.exhaustedModels,
    };

    const nextStored = { ...get().storedKeys, [provider]: storedEntry };
    const nextDecrypted = { ...get().decryptedKeys, [provider]: rawKey.trim() };

    set({ storedKeys: nextStored, decryptedKeys: nextDecrypted });
    if (sanitizedSelectedModel) {
      const nextModels = {
        ...get().selectedModelsByProvider,
        [provider]: sanitizedSelectedModel,
      };
      set({ selectedModelsByProvider: nextModels });
    }
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  removeProviderKey: (provider) => {
    const nextStored = { ...get().storedKeys };
    const nextDecrypted = { ...get().decryptedKeys };
    const nextSelectedModels = { ...get().selectedModelsByProvider };
    delete nextStored[provider];
    delete nextDecrypted[provider];
    delete nextSelectedModels[provider];

    const chats = get().chats.map((c) =>
      c.selectedMode === `provider:${provider}` || c.selectedMode.startsWith(`${provider}:`)
        ? { ...c, selectedMode: 'auto' }
        : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);

    set({
      storedKeys: nextStored,
      decryptedKeys: nextDecrypted,
      selectedModelsByProvider: nextSelectedModels,
      chats,
    });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  saveCustomEndpoint: async (input) => {
    const id = input.id || `ep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const pin = get().pinProtected ? get().activePin : undefined;
    const accountUid = resolveAccountUid(get());
    const encrypted = await encryptApiKey(input.rawKey.trim(), pin, accountUid);
    const prev = get().customEndpoints[id];

    const familyKind: ModelFamilyKind =
      input.protocol === 'gemini'
        ? 'gemini'
        : input.protocol === 'anthropic'
        ? 'anthropic'
        : input.resolvedBaseUrl.includes('openai.com')
        ? 'openai'
        : input.resolvedBaseUrl.includes('groq.com')
        ? 'groq'
        : input.resolvedBaseUrl.includes('openrouter.ai')
        ? 'openrouter'
        : input.resolvedBaseUrl.includes('deepseek.com')
        ? 'deepseek'
        : 'openai-compatible';

    const rankedInputModels = rankAndFilterModels(familyKind, input.availableModels);
    const rawDefault = input.defaultModel.trim();
    const safeDefaultModel =
      rawDefault && !isNonChatModel(rawDefault)
        ? upgradeDeprecatedModel(familyKind, rawDefault)
        : rankedInputModels[0] || upgradeDeprecatedModel(familyKind, rawDefault || 'gpt-4o-mini');

    const safeAvailableModels =
      rankedInputModels.length > 0
        ? rankedInputModels
        : [safeDefaultModel];

    const entry: CustomEndpointConfig = {
      id,
      name: input.name.trim() || 'Custom Provider',
      sourceUrl: input.sourceUrl.trim(),
      resolvedBaseUrl: input.resolvedBaseUrl.trim(),
      protocol: input.protocol,
      defaultModel: safeDefaultModel,
      availableModels: safeAvailableModels,
      ...encrypted,
      isValid: input.isValid ?? prev?.isValid,
      lastTestedAt: input.isValid ? Date.now() : prev?.lastTestedAt,
      lastLatencyMs: input.latencyMs ?? prev?.lastLatencyMs,
      tokenAllowance: input.tokenAllowance ?? prev?.tokenAllowance ?? 500_000,
      tokensUsed: prev?.tokensUsed ?? 0,
      quotaStatus: input.quota?.quotaStatus ?? (input.isValid ? 'active' : prev?.quotaStatus),
      quotaMessage:
        input.quota?.quotaMessage !== undefined
          ? input.quota.quotaMessage
          : input.isValid
          ? undefined
          : prev?.quotaMessage,
      realCreditsUsd: input.quota?.realCreditsUsd ?? prev?.realCreditsUsd,
      realRateLimitRemainingTokens:
        input.quota?.realRateLimitRemainingTokens ?? prev?.realRateLimitRemainingTokens,
      realRateLimitLimitTokens:
        input.quota?.realRateLimitLimitTokens ?? prev?.realRateLimitLimitTokens,
      realRateLimitRemainingRequests:
        input.quota?.realRateLimitRemainingRequests ?? prev?.realRateLimitRemainingRequests,
      realRateLimitLimitRequests:
        input.quota?.realRateLimitLimitRequests ?? prev?.realRateLimitLimitRequests,
      quotaUpdatedAt: input.quota?.quotaUpdatedAt ?? (input.isValid ? Date.now() : prev?.quotaUpdatedAt),
      exhaustedModels: input.isValid ? undefined : prev?.exhaustedModels,
    };

    const nextCustom = { ...get().customEndpoints, [id]: entry };
    const nextDecryptedCustom = { ...get().decryptedCustomKeys, [id]: input.rawKey.trim() };
    set({ customEndpoints: nextCustom, decryptedCustomKeys: nextDecryptedCustom });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
    return id;
  },

  removeCustomEndpoint: (id) => {
    const nextCustom = { ...get().customEndpoints };
    const nextDecryptedCustom = { ...get().decryptedCustomKeys };
    delete nextCustom[id];
    delete nextDecryptedCustom[id];

    const chats = get().chats.map((c) =>
      c.selectedMode === `custom:${id}` || c.selectedMode.startsWith(`custom:${id}:`)
        ? { ...c, selectedMode: 'auto' }
        : c
    );
    safeWriteJson(STORAGE_KEYS.CHATS, chats);

    set({
      customEndpoints: nextCustom,
      decryptedCustomKeys: nextDecryptedCustom,
      chats,
    });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  setCustomEndpointModel: (id, modelId) => {
    const existing = get().customEndpoints[id];
    if (!existing) return;
    const familyKind: ModelFamilyKind =
      existing.protocol === 'gemini'
        ? 'gemini'
        : existing.protocol === 'anthropic'
        ? 'anthropic'
        : 'openai-compatible';
    const nextModel = isNonChatModel(modelId)
      ? existing.availableModels.find((m) => !isNonChatModel(m)) ||
        upgradeDeprecatedModel(familyKind, modelId)
      : modelId;
    const nextCustom = {
      ...get().customEndpoints,
      [id]: { ...existing, defaultModel: nextModel },
    };
    set({ customEndpoints: nextCustom });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  setCustomEndpointTokenAllowance: (id, allowance) => {
    const existing = get().customEndpoints[id];
    if (!existing) return;
    const nextCustom = {
      ...get().customEndpoints,
      [id]: { ...existing, tokenAllowance: Math.max(0, Math.round(allowance)) },
    };
    set({ customEndpoints: nextCustom });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  addTokensToCustomEndpoint: (id, extraTokens) => {
    const existing = get().customEndpoints[id];
    if (!existing) return;
    const nextCustom = {
      ...get().customEndpoints,
      [id]: {
        ...existing,
        tokenAllowance: (existing.tokenAllowance ?? 500_000) + extraTokens,
      },
    };
    set({ customEndpoints: nextCustom });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  unlockVaultWithPin: async (pin) => {
    const stored = get().storedKeys;
    const customStored = get().customEndpoints;
    const accountUid = resolveAccountUid(get());
    const decrypted: Partial<Record<ProviderId, string>> = {};
    const decryptedCustom: Record<string, string> = {};

    try {
      for (const [provider, payload] of Object.entries(stored) as Array<
        [ProviderId, StoredProviderKey]
      >) {
        if (payload) {
          decrypted[provider] = await decryptApiKey(payload, pin, accountUid);
        }
      }
      for (const [id, ep] of Object.entries(customStored)) {
        if (ep) {
          decryptedCustom[id] = await decryptApiKey(ep, pin, accountUid);
        }
      }
      set({
        decryptedKeys: decrypted,
        decryptedCustomKeys: decryptedCustom,
        vaultUnlocked: true,
        activePin: pin,
      });
      return true;
    } catch {
      return false;
    }
  },

  enablePinProtection: async (newPin) => {
    const decrypted = get().decryptedKeys;
    const accountUid = resolveAccountUid(get());
    const nextStored: Partial<Record<ProviderId, StoredProviderKey>> = {};
    for (const [provider, raw] of Object.entries(decrypted) as Array<[ProviderId, string]>) {
      if (raw) {
        const enc = await encryptApiKey(raw, newPin, accountUid);
        const existingMeta = get().storedKeys[provider];
        nextStored[provider] = {
          ...existingMeta,
          provider,
          ...enc,
        };
      }
    }

    const decryptedCustom = get().decryptedCustomKeys;
    const nextCustom: Record<string, CustomEndpointConfig> = {};
    for (const [id, ep] of Object.entries(get().customEndpoints)) {
      const raw = decryptedCustom[id];
      if (ep && raw) {
        const enc = await encryptApiKey(raw, newPin, accountUid);
        nextCustom[id] = { ...ep, ...enc };
      } else if (ep) {
        nextCustom[id] = ep;
      }
    }

    set({
      storedKeys: nextStored,
      customEndpoints: nextCustom,
      pinProtected: true,
      vaultUnlocked: true,
      activePin: newPin,
    });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  disablePinProtection: async () => {
    const decrypted = get().decryptedKeys;
    const accountUid = resolveAccountUid(get());
    const nextStored: Partial<Record<ProviderId, StoredProviderKey>> = {};
    for (const [provider, raw] of Object.entries(decrypted) as Array<[ProviderId, string]>) {
      if (raw) {
        const enc = await encryptApiKey(raw, undefined, accountUid);
        const existingMeta = get().storedKeys[provider];
        nextStored[provider] = {
          ...existingMeta,
          provider,
          ...enc,
        };
      }
    }

    const decryptedCustom = get().decryptedCustomKeys;
    const nextCustom: Record<string, CustomEndpointConfig> = {};
    for (const [id, ep] of Object.entries(get().customEndpoints)) {
      const raw = decryptedCustom[id];
      if (ep && raw) {
        const enc = await encryptApiKey(raw, undefined, accountUid);
        nextCustom[id] = { ...ep, ...enc };
      } else if (ep) {
        nextCustom[id] = ep;
      }
    }

    set({
      storedKeys: nextStored,
      customEndpoints: nextCustom,
      pinProtected: false,
      vaultUnlocked: true,
      activePin: '',
    });
    persistStateVault(get());
    void get().syncAccountKeyringToDrive();
  },

  hydrateVaultWithoutPin: async () => {
    if (get().pinProtected) return;
    const accountUid = resolveAccountUid(get());
    const stored = get().storedKeys;
    const decrypted: Partial<Record<ProviderId, string>> = {};
    const upgradedStored: Partial<Record<ProviderId, StoredProviderKey>> = { ...stored };
    let upgradedAny = false;

    for (const [provider, payload] of Object.entries(stored) as Array<
      [ProviderId, StoredProviderKey]
    >) {
      if (payload) {
        try {
          const raw = await decryptApiKey(payload, undefined, accountUid);
          decrypted[provider] = raw;
          if (accountUid) {
            try {
              await decryptApiKey(payload, undefined, accountUid);
            } catch {
              // Ignored
            }
          }
        } catch {
          // Skip corrupted key
        }
      }
    }

    const customEndpoints = get().customEndpoints;
    const decryptedCustom: Record<string, string> = {};
    const upgradedCustom: Record<string, CustomEndpointConfig> = { ...customEndpoints };
    for (const [id, ep] of Object.entries(customEndpoints)) {
      if (ep?.encryptedKey) {
        try {
          decryptedCustom[id] = await decryptApiKey(ep, undefined, accountUid);
        } catch {
          // Skip corrupted custom key
        }
      }
    }

    set({
      ...(upgradedAny ? { storedKeys: upgradedStored, customEndpoints: upgradedCustom } : {}),
      decryptedKeys: decrypted,
      decryptedCustomKeys: decryptedCustom,
      vaultUnlocked: true,
    });
  },

  switchVaultNamespace: async (namespace) => {
    const payload = readVaultNamespace(namespace);
    set({
      activeVaultNamespace: namespace,
      priorityOrder: payload.priorityOrder,
      storedKeys: payload.storedKeys,
      customEndpoints: payload.customEndpoints,
      selectedModelsByProvider: payload.selectedModelsByProvider,
      decryptedKeys: {},
      decryptedCustomKeys: {},
      pinProtected: Boolean(payload.pinProtected),
      vaultUnlocked: !payload.pinProtected,
      activePin: '',
    });
    await get().hydrateVaultWithoutPin();
  },

  syncRouteFromHash: () => {
    if (typeof window === 'undefined') return;
    const target = parseChatRouteFromLocation(window.location);
    if (target.kind === 'chat') {
      const matched = get().chats.find((c) => c.id === target.chatId);
      if (matched) {
        const artifacts = Object.values(get().artifacts).filter(
          (a) => a.chatId === matched.id
        );
        safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, matched.id);
        set({
          activeChatId: matched.id,
          pendingRouteChatId: null,
          activeArtifactId:
            artifacts.length > 0 ? artifacts[artifacts.length - 1].id : null,
        });
      } else {
        set({ pendingRouteChatId: target.chatId });
      }
      return;
    }

    const reusableEmpty = get().chats.find(
      (c) => c.messages.length === 0 && !c.draft?.trim() && !c.pinned
    );
    if (reusableEmpty) {
      safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, reusableEmpty.id);
      set({
        activeChatId: reusableEmpty.id,
        pendingRouteChatId: null,
        activeArtifactId: null,
      });
    } else {
      const fresh = createEmptyChat();
      const chats = [fresh, ...get().chats];
      safeWriteJson(STORAGE_KEYS.CHATS, chats);
      safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, fresh.id);
      set({
        chats,
        activeChatId: fresh.id,
        pendingRouteChatId: null,
        activeArtifactId: null,
      });
    }
  },

  syncAccountKeyringToDrive: async () => {
    if (get().suppressCloudPush) return;
    const { user, driveFolders, decryptedKeys, decryptedCustomKeys, storedKeys, customEndpoints } =
      get();
    if (!user || user.isGuest) return;

    // Ensure every stored key pushed to cloud is portable-encrypted under user.uid
    const pin = get().pinProtected ? get().activePin : undefined;
    const portableStoredKeys: Partial<Record<ProviderId, StoredProviderKey>> = { ...storedKeys };
    for (const [pid, raw] of Object.entries(decryptedKeys) as Array<[ProviderId, string | undefined]>) {
      if (raw && portableStoredKeys[pid]) {
        const enc = await encryptApiKey(raw, pin, user.uid);
        portableStoredKeys[pid] = { ...portableStoredKeys[pid]!, ...enc };
      }
    }
    const portableCustomEndpoints: Record<string, CustomEndpointConfig> = { ...customEndpoints };
    for (const [epId, raw] of Object.entries(decryptedCustomKeys)) {
      if (raw && portableCustomEndpoints[epId]) {
        const enc = await encryptApiKey(raw, pin, user.uid);
        portableCustomEndpoints[epId] = { ...portableCustomEndpoints[epId], ...enc };
      }
    }

    const updatedAt = Date.now();
    const payload: AccountKeyringPayload = {
      priorityOrder: get().priorityOrder,
      storedKeys: portableStoredKeys,
      customEndpoints: portableCustomEndpoints,
      selectedModelsByProvider: get().selectedModelsByProvider,
      pinProtected: get().pinProtected,
      customInstructions: get().customInstructions,
      autoLearnInstructions: get().autoLearnInstructions,
      updatedAt,
    };

    const tasks: Array<Promise<unknown>> = [
      saveAccountKeyringToCloud(payload),
      saveWorkspaceKeyringToFirestore(user.uid, {
        priorityOrder: payload.priorityOrder,
        storedKeys: payload.storedKeys,
        customEndpoints: payload.customEndpoints,
        selectedModelsByProvider: payload.selectedModelsByProvider,
        customInstructions: payload.customInstructions ?? [],
        autoLearnInstructions: Boolean(payload.autoLearnInstructions),
        pinProtected: Boolean(payload.pinProtected),
        themePreference: get().themePreference,
        integrations: get().integrations,
        workspaceTokenAllowance: get().workspaceTokenAllowance,
        clientUpdatedAt: updatedAt,
      }).catch(() => false),
    ];
    const token = getInMemoryDriveToken();
    if (token && driveFolders) {
      tasks.push(
        saveAccountKeyringToDrive({
          accessToken: token,
          folders: driveFolders,
          accountEmail: user.email,
          payload,
        })
      );
    }

    try {
      const results = await Promise.allSettled(tasks);
      const anySucceeded = results.some((r) => r.status === 'fulfilled' && r.value !== false);
      set({ keyringSyncStatus: anySucceeded ? 'synced' : 'error' });
    } catch {
      set({ keyringSyncStatus: 'error' });
    }
  },

  applyRemoteFirestoreKeyring: async (remote) => {
    const user = get().user;
    if (!user || user.isGuest) return;

    if (!remote) {
      const hasLocalData =
        Object.keys(get().storedKeys).length > 0 ||
        Object.keys(get().customEndpoints).length > 0 ||
        get().customInstructions.length > 0 ||
        get().themePreference !== 'system';
      if (hasLocalData && !get().suppressCloudPush) {
        await get().syncAccountKeyringToDrive();
      } else {
        set({ keyringSyncStatus: 'synced' });
      }
      return;
    }

    const localUpdatedAt = safeReadJson<number>(vaultKey(user.uid, 'updated_at'), 0);
    const remoteUpdatedAt = remote.clientUpdatedAt ?? 0;
    const remoteIsNewer = remoteUpdatedAt >= localUpdatedAt || localUpdatedAt === 0;

    const sanitized = sanitizeVaultPayload({
      priorityOrder: remote.priorityOrder?.length ? remote.priorityOrder : get().priorityOrder,
      storedKeys: remoteIsNewer
        ? { ...get().storedKeys, ...(remote.storedKeys || {}) }
        : { ...(remote.storedKeys || {}), ...get().storedKeys },
      customEndpoints: remoteIsNewer
        ? { ...get().customEndpoints, ...(remote.customEndpoints || {}) }
        : { ...(remote.customEndpoints || {}), ...get().customEndpoints },
      selectedModelsByProvider: remoteIsNewer
        ? { ...get().selectedModelsByProvider, ...(remote.selectedModelsByProvider || {}) }
        : { ...(remote.selectedModelsByProvider || {}), ...get().selectedModelsByProvider },
      pinProtected:
        typeof remote.pinProtected === 'boolean' ? remote.pinProtected : get().pinProtected,
      updatedAt: Math.max(localUpdatedAt, remoteUpdatedAt),
    });

    const mergedInstructions = mergeInstructionsById(
      get().customInstructions,
      remote.customInstructions || []
    );
    safeWriteJson(STORAGE_KEYS.CUSTOM_INSTRUCTIONS, mergedInstructions);

    const mergedAutoLearn =
      typeof remote.autoLearnInstructions === 'boolean'
        ? remote.autoLearnInstructions
        : get().autoLearnInstructions;
    safeWriteJson(STORAGE_KEYS.AUTO_LEARN_INSTRUCTIONS, mergedAutoLearn);

    const nextThemePref =
      remoteIsNewer && remote.themePreference
        ? remote.themePreference
        : get().themePreference;
    const nextResolvedTheme = applyThemeToDocument(nextThemePref);
    safeWriteJson(STORAGE_KEYS.THEME_PREF, nextThemePref);

    const nextIntegrations = applyRemoteIntegrationsMeta(
      get().integrations,
      remote.integrationsMeta
    );
    safeWriteJson(STORAGE_KEYS.INTEGRATIONS, nextIntegrations);

    const nextAllowance =
      remoteIsNewer && typeof remote.workspaceTokenAllowance === 'number'
        ? remote.workspaceTokenAllowance
        : get().workspaceTokenAllowance;
    safeWriteJson(STORAGE_KEYS.WORKSPACE_TOKEN_ALLOWANCE, nextAllowance);

    const pinProtected = Boolean(sanitized.pinProtected);
    set({
      suppressCloudPush: true,
      activeVaultNamespace: user.uid,
      priorityOrder: sanitized.priorityOrder,
      storedKeys: sanitized.storedKeys,
      customEndpoints: sanitized.customEndpoints,
      selectedModelsByProvider: sanitized.selectedModelsByProvider,
      customInstructions: mergedInstructions,
      autoLearnInstructions: mergedAutoLearn,
      themePreference: nextThemePref,
      theme: nextResolvedTheme,
      integrations: nextIntegrations,
      workspaceTokenAllowance: nextAllowance,
      pinProtected,
      vaultUnlocked: !pinProtected || Boolean(get().activePin),
      keyringSyncStatus: 'synced',
    });

    try {
      persistStateVault(get(), false);
      safeWriteJson(
        vaultKey(user.uid, 'updated_at'),
        Math.max(localUpdatedAt, remoteUpdatedAt)
      );
      if (pinProtected && get().activePin) {
        await get().unlockVaultWithPin(get().activePin);
      } else {
        await get().hydrateVaultWithoutPin();
      }
    } finally {
      set({ suppressCloudPush: false });
    }
  },

  applyRemoteFirestoreChats: (remoteChats, options) => {
    const activeId = get().activeChatId;
    const pendingId = get().pendingRouteChatId;
    const { mergedList: rawMergedList, nextCloudIds } = mergeSyncedChats({
      localChats: get().chats,
      remoteChats,
      previousCloudIds: knownCloudChatIds,
      isAuthoritativeSnapshot: options?.isAuthoritativeSnapshot ?? false,
      streamingChatId: get().isStreaming ? activeId : null,
      activeChatId: activeId,
      pendingRouteChatId: pendingId,
    });

    knownCloudChatIds.clear();
    for (const id of nextCloudIds) {
      knownCloudChatIds.add(id);
    }

    const mergedList = rawMergedList.length > 0 ? rawMergedList : [createEmptyChat()];

    // Re-hydrate missing artifacts for synced remote messages so code/HTML/tables open on other devices
    let nextArtifacts = get().artifacts;
    let artifactsChanged = false;
    for (const chat of mergedList) {
      for (const msg of chat.messages) {
        if (msg.role !== 'assistant' || !msg.content) continue;
        const missingIds = (msg.artifactIds || []).filter((id) => !nextArtifacts[id]);
        if (missingIds.length === 0 && (msg.artifactIds?.length ?? 0) > 0) continue;
        if (msg.content.includes('```') || msg.content.includes('| ---')) {
          const candidates = detectArtifactsFromContent(msg.content);
          for (const cand of candidates) {
            const artId = `art-${msg.id}-${cand.key}`;
            if (!nextArtifacts[artId]) {
              if (!artifactsChanged) {
                nextArtifacts = { ...nextArtifacts };
                artifactsChanged = true;
              }
              nextArtifacts[artId] = {
                id: artId,
                chatId: chat.id,
                messageId: msg.id,
                title: cand.title,
                kind: cand.kind,
                language: cand.language,
                versions: [
                  {
                    version: 1,
                    title: cand.title,
                    kind: cand.kind,
                    language: cand.language,
                    content: cand.content,
                    tableData: cand.tableData,
                    createdAt: msg.createdAt || chat.updatedAt || Date.now(),
                  },
                ],
                activeVersion: 1,
              };
            }
          }
        }
      }
    }

    if (artifactsChanged) {
      safeWriteJson(STORAGE_KEYS.ARTIFACTS, nextArtifacts);
    }
    safeWriteJson(STORAGE_KEYS.CHATS, mergedList);

    if (pendingId) {
      const targetChat = mergedList.find((c) => c.id === pendingId);
      if (targetChat) {
        const chatArts = Object.values(nextArtifacts).filter((a) => a.chatId === targetChat.id);
        safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, targetChat.id);
        set({
          chats: mergedList,
          artifacts: nextArtifacts,
          activeChatId: targetChat.id,
          pendingRouteChatId: null,
          activeArtifactId:
            chatArts.length > 0 ? chatArts[chatArts.length - 1].id : null,
        });
        syncBrowserChatHash({ kind: 'chat', chatId: targetChat.id }, { replace: true });
        return;
      }
    }

    const activeStillExists = mergedList.some((c) => c.id === activeId);
    const nextActiveId = activeStillExists ? activeId : mergedList[0].id;
    if (!activeStillExists) {
      safeWriteJson(STORAGE_KEYS.ACTIVE_CHAT_ID, nextActiveId);
    }

    set({
      chats: mergedList,
      ...(artifactsChanged ? { artifacts: nextArtifacts } : {}),
      ...(activeStillExists ? {} : { activeChatId: nextActiveId, activeArtifactId: null }),
    });
  },

  hydrateAccountFromCloud: async (profile) => {
    if (profile.isGuest) return;
    const existingHydration = inFlightCloudHydrations.get(profile.uid);
    if (existingHydration) {
      return existingHydration;
    }

    const task = (async () => {
      set({ keyringSyncStatus: 'loading' });
      try {
        if (get().activeVaultNamespace !== profile.uid) {
          await get().switchVaultNamespace(profile.uid);
        }

        const [firestoreRes, serverRes, remoteChatsRes] = await Promise.allSettled([
          loadWorkspaceKeyringFromFirestore(profile.uid),
          loadAccountKeyringFromCloud<AccountKeyringPayload>(),
          loadUserChatsFromFirestore(profile.uid),
        ]);

        const firestoreRemote =
          firestoreRes.status === 'fulfilled' ? firestoreRes.value : null;
        const serverRemote =
          serverRes.status === 'fulfilled' && serverRes.value.supported
            ? serverRes.value.keyring
            : null;
        const serverUpdatedAt =
          serverRes.status === 'fulfilled' ? serverRes.value.updatedAt ?? 0 : 0;
        const remoteChats =
          remoteChatsRes.status === 'fulfilled' ? remoteChatsRes.value : [];

        if (remoteChatsRes.status === 'fulfilled') {
          get().applyRemoteFirestoreChats(remoteChats, { isAuthoritativeSnapshot: true });
        }

        if (firestoreRemote) {
          await get().applyRemoteFirestoreKeyring(firestoreRemote);
        }

        if (serverRemote) {
          const localUpdatedAt = safeReadJson<number>(
            vaultKey(profile.uid, 'updated_at'),
            0
          );
          const remoteUpdatedAt = serverRemote.updatedAt ?? serverUpdatedAt ?? 0;
          const remoteIsNewer = remoteUpdatedAt > localUpdatedAt || (!firestoreRemote && localUpdatedAt === 0);

          const sanitized = sanitizeVaultPayload({
            priorityOrder: serverRemote.priorityOrder?.length
              ? serverRemote.priorityOrder
              : get().priorityOrder,
            storedKeys: remoteIsNewer
              ? { ...get().storedKeys, ...(serverRemote.storedKeys || {}) }
              : { ...(serverRemote.storedKeys || {}), ...get().storedKeys },
            customEndpoints: remoteIsNewer
              ? { ...get().customEndpoints, ...(serverRemote.customEndpoints || {}) }
              : { ...(serverRemote.customEndpoints || {}), ...get().customEndpoints },
            selectedModelsByProvider: {
              ...(serverRemote.selectedModelsByProvider || {}),
              ...get().selectedModelsByProvider,
            },
            pinProtected:
              typeof serverRemote.pinProtected === 'boolean'
                ? serverRemote.pinProtected
                : get().pinProtected,
            updatedAt: Math.max(localUpdatedAt, remoteUpdatedAt),
          });

          const mergedInstructions = mergeInstructionsById(
            get().customInstructions,
            serverRemote.customInstructions || []
          );
          safeWriteJson(STORAGE_KEYS.CUSTOM_INSTRUCTIONS, mergedInstructions);

          const mergedAutoLearn =
            typeof serverRemote.autoLearnInstructions === 'boolean'
              ? serverRemote.autoLearnInstructions
              : get().autoLearnInstructions;
          safeWriteJson(STORAGE_KEYS.AUTO_LEARN_INSTRUCTIONS, mergedAutoLearn);

          const pinProtected = Boolean(sanitized.pinProtected);
          set({
            activeVaultNamespace: profile.uid,
            priorityOrder: sanitized.priorityOrder,
            storedKeys: sanitized.storedKeys,
            customEndpoints: sanitized.customEndpoints,
            selectedModelsByProvider: sanitized.selectedModelsByProvider,
            customInstructions: mergedInstructions,
            autoLearnInstructions: mergedAutoLearn,
            pinProtected,
            vaultUnlocked: !pinProtected,
            keyringSyncStatus: 'synced',
          });
          persistStateVault(get(), false);
          safeWriteJson(
            vaultKey(profile.uid, 'updated_at'),
            Math.max(localUpdatedAt, remoteUpdatedAt)
          );
          await get().hydrateVaultWithoutPin();

          if (!firestoreRemote) {
            await get().syncAccountKeyringToDrive();
          }
        } else if (!firestoreRemote) {
          const hasLocalData =
            Object.keys(get().storedKeys).length > 0 ||
            Object.keys(get().customEndpoints).length > 0 ||
            get().customInstructions.length > 0;
          if (hasLocalData) {
            await get().syncAccountKeyringToDrive();
          } else {
            set({ keyringSyncStatus: 'synced' });
          }
        }

        // Fallback direct lookup if a deep-linked chat wasn't resolved or only has <= 1 message
        const unresolvedId =
          get().pendingRouteChatId ??
          (() => {
            const active = get().chats.find((c) => c.id === get().activeChatId);
            return active && active.messages.length === 1 ? active.id : null;
          })();
        if (unresolvedId) {
          const directChat = await loadChatFromFirestore(profile.uid, unresolvedId).catch(() => null);
          if (directChat) {
            get().applyRemoteFirestoreChats([directChat], { isAuthoritativeSnapshot: false });
          }
        }

        // Push local non-empty/pinned chats that are not yet synced or are strictly newer without losing messages
        const remoteById = new Map(remoteChats.map((rc) => [rc.id, rc]));
        for (const c of get().chats) {
          if (c.messages.length === 0 && !c.pinned) continue;
          const remoteMatch = remoteById.get(c.id);
          const remoteStamp = remoteMatch
            ? Math.max(remoteMatch.clientUpdatedAt ?? 0, remoteMatch.updatedAt ?? 0)
            : -1;
          if (
            !remoteMatch ||
            ((c.updatedAt ?? 0) > remoteStamp &&
              (c.messages.length >= remoteMatch.messages.length || remoteMatch.messages.length <= 1))
          ) {
            void saveChatToFirestore(profile.uid, c).catch(() => {});
          }
        }
      } catch {
        set({ keyringSyncStatus: 'error' });
      }
    })();

    inFlightCloudHydrations.set(profile.uid, task);
    void task.finally(() => {
      if (inFlightCloudHydrations.get(profile.uid) === task) {
        inFlightCloudHydrations.delete(profile.uid);
      }
    });
    return task;
  },

  hydrateAccountFromDrive: async (accessToken, folders, profile) => {
    if (profile.isGuest) return;
    set({ keyringSyncStatus: 'loading' });
    try {
      if (get().activeVaultNamespace !== profile.uid) {
        await get().switchVaultNamespace(profile.uid);
      }

      const remote = await loadAccountKeyringFromDrive<AccountKeyringPayload>({
        accessToken,
        folders,
      });
      if (!remote) {
        const hasLocalKeys =
          Object.keys(get().storedKeys).length > 0 ||
          Object.keys(get().customEndpoints).length > 0;
        if (hasLocalKeys) {
          await get().syncAccountKeyringToDrive();
        } else {
          set({ keyringSyncStatus: 'synced' });
        }
        return;
      }

      const sanitizedMerged = sanitizeVaultPayload({
        priorityOrder: remote.priorityOrder?.length ? remote.priorityOrder : get().priorityOrder,
        storedKeys: {
          ...remote.storedKeys,
          ...get().storedKeys,
        },
        customEndpoints: {
          ...(remote.customEndpoints || {}),
          ...get().customEndpoints,
        },
        selectedModelsByProvider: {
          ...(remote.selectedModelsByProvider || {}),
          ...get().selectedModelsByProvider,
        },
      });
      const mergedStoredKeys = sanitizedMerged.storedKeys;
      const mergedCustomEndpoints = sanitizedMerged.customEndpoints;
      const mergedSelectedModels = sanitizedMerged.selectedModelsByProvider;
      const mergedPriority = sanitizedMerged.priorityOrder;

      const localInstructions = get().customInstructions;
      const remoteInstructions = remote.customInstructions || [];
      const seenInstructionIds = new Set(localInstructions.map((i) => i.id));
      const mergedInstructions = [
        ...localInstructions,
        ...remoteInstructions.filter((i) => !seenInstructionIds.has(i.id)),
      ];
      safeWriteJson(STORAGE_KEYS.CUSTOM_INSTRUCTIONS, mergedInstructions);

      const mergedAutoLearn =
        typeof remote.autoLearnInstructions === 'boolean'
          ? remote.autoLearnInstructions
          : get().autoLearnInstructions;
      safeWriteJson(STORAGE_KEYS.AUTO_LEARN_INSTRUCTIONS, mergedAutoLearn);

      set({
        priorityOrder: mergedPriority,
        storedKeys: mergedStoredKeys,
        customEndpoints: mergedCustomEndpoints,
        selectedModelsByProvider: mergedSelectedModels,
        customInstructions: mergedInstructions,
        autoLearnInstructions: mergedAutoLearn,
        keyringSyncStatus: 'synced',
      });
      persistStateVault(get());
      await get().hydrateVaultWithoutPin();
    } catch {
      set({ keyringSyncStatus: 'error' });
    }
  },
}));
