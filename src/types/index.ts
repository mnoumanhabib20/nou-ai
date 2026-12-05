export type ProviderId =
  | 'gemini-server'
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'groq'
  | 'openrouter'
  | 'deepseek';

export type EndpointProtocol = 'gemini' | 'openai-compatible' | 'anthropic';

export type ThemePreference = 'system' | 'light' | 'dark';

export type ThinkingLevelOption = 'low' | 'medium' | 'high' | 'astra';

export type ToolModeId =
  | 'general'
  | 'create-app'
  | 'create-website'
  | 'analyze-files'
  | 'write-document'
  | 'spreadsheet'
  | 'create-image'
  | 'create-video'
  | 'take-quiz';

export type IntegrationId =
  | 'google-drive'
  | 'google-sheets'
  | 'google-docs'
  | 'google-slides'
  | 'gmail'
  | 'google-calendar'
  | 'google-tasks'
  | 'github'
  | 'canva'
  | 'notion'
  | 'slack'
  | 'figma';

export interface IntegrationState {
  id: IntegrationId;
  enabled: boolean;
  connected: boolean;
  accountLabel?: string;
  token?: string;
  lastSyncedAt?: number;
}

export interface CustomInstructionItem {
  id: string;
  title: string;
  text: string;
  enabled: boolean;
  createdAt: number;
  updatedAt?: number;
  source?: 'manual' | 'auto-chat';
  category?: string;
  slotKey?: string;
  sourceChatId?: string;
  sourceChatTitle?: string;
}

export interface GroundingSource {
  title: string;
  url: string;
  snippet?: string;
  imageUrl?: string;
}

export interface GeneratedMediaItem {
  id: string;
  kind: 'image' | 'video';
  dataUrl: string;
  mimeType: string;
  prompt: string;
  createdAt: number;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options?: string[];
  correctIndex?: number;
  expectedAnswer?: string;
  keyPoints?: string[];
  explanation?: string;
}

export interface QuizPayload {
  title: string;
  mode: 'mcq' | 'short';
  questions: QuizQuestion[];
}

export interface ModelOption {
  id: string;
  label: string;
  provider: ProviderId;
  contextWindow: number;
  supportsVision: boolean;
  inputCostPer1M: number;
  outputCostPer1M: number;
  speedBadge?: string;
}

export interface ProviderConfig {
  id: ProviderId;
  name: string;
  shortName: string;
  description: string;
  requiresUserKey: boolean;
  defaultModel: string;
  defaultTokenAllowance: number;
  availableModels: ModelOption[];
}

export type QuotaStatus = 'active' | 'exhausted' | 'rate_limited' | 'unknown';

export interface StoredProviderKey {
  provider: ProviderId;
  encryptedKey: string;
  iv: string;
  salt: string;
  isValid?: boolean;
  lastTestedAt?: number;
  lastLatencyMs?: number;
  fetchedModels?: string[];
  selectedModel?: string;
  tokenAllowance?: number;
  tokensUsed?: number;
  quotaStatus?: QuotaStatus;
  quotaMessage?: string;
  realCreditsUsd?: number;
  realRateLimitRemainingTokens?: number;
  realRateLimitLimitTokens?: number;
  realRateLimitRemainingRequests?: number;
  realRateLimitLimitRequests?: number;
  quotaUpdatedAt?: number;
  exhaustedModels?: string[];
}

export interface CustomEndpointConfig {
  id: string;
  name: string;
  sourceUrl: string;
  resolvedBaseUrl: string;
  protocol: EndpointProtocol;
  defaultModel: string;
  availableModels: string[];
  encryptedKey: string;
  iv: string;
  salt: string;
  isValid?: boolean;
  lastTestedAt?: number;
  lastLatencyMs?: number;
  tokenAllowance?: number;
  tokensUsed?: number;
  quotaStatus?: QuotaStatus;
  quotaMessage?: string;
  realCreditsUsd?: number;
  realRateLimitRemainingTokens?: number;
  realRateLimitLimitTokens?: number;
  realRateLimitRemainingRequests?: number;
  realRateLimitLimitRequests?: number;
  quotaUpdatedAt?: number;
  exhaustedModels?: string[];
}

export interface GenerationParams {
  temperature: number;
  maxOutputTokens: number;
  customSystemInstructions?: string;
}

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'document' | 'data' | 'code';
  base64Data?: string;
  extractedText?: string;
  tablePreview?: {
    headers: string[];
    rows: string[][];
  };
  driveFileId?: string;
  driveWebViewLink?: string;
  source?: 'device' | 'google-drive' | 'google-docs' | 'google-sheets' | 'github' | 'canva';
}

export type ArtifactKind = 'html' | 'svg' | 'code' | 'table' | 'document' | 'json';

export interface ArtifactVersion {
  version: number;
  title: string;
  kind: ArtifactKind;
  language: string;
  content: string;
  tableData?: {
    headers: string[];
    rows: string[][];
  };
  createdAt: number;
  driveFileId?: string;
  driveWebViewLink?: string;
  externalUrl?: string;
}

export interface ArtifactItem {
  id: string;
  chatId: string;
  messageId: string;
  title: string;
  kind: ArtifactKind;
  language: string;
  versions: ArtifactVersion[];
  activeVersion: number;
}

export interface FailoverNotice {
  fromProvider: ProviderId | string;
  fromModel: string;
  toProvider: ProviderId | string;
  toModel: string;
  reason: string;
}

export interface MessageBranch {
  id: string;
  userContent: string;
  createdAt: number;
  downstreamMessages: ChatMessage[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
  attachments?: Attachment[];
  generatedMedia?: GeneratedMediaItem[];
  groundingSources?: GroundingSource[];
  quizData?: QuizPayload;
  providerUsed?: ProviderId | string;
  modelUsed?: string;
  thinkingLevelUsed?: ThinkingLevelOption;
  toolModeUsed?: ToolModeId;
  latencyMs?: number;
  failoverNotice?: FailoverNotice;
  artifactIds?: string[];
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  };
  learnedMemoryChanges?: Array<{
    id: string;
    title: string;
    text: string;
    action: 'added' | 'updated' | 'removed';
  }>;
  branches?: MessageBranch[];
  activeBranchIndex?: number;
  isError?: boolean;
}

export interface SystemPromptPreset {
  id: string;
  name: string;
  description: string;
  prompt: string;
}

export interface ToolModeDefinition {
  id: ToolModeId;
  name: string;
  shortLabel: string;
  description: string;
  systemAddendum: string;
}

export interface IntegrationCatalogItem {
  id: IntegrationId;
  name: string;
  category: 'google-workspace' | 'developer-design';
  description: string;
  authType: 'google-oauth' | 'oauth-3p' | 'token';
  scopes?: string[];
  docsUrl?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
  presetId: string;
  toolMode: ToolModeId;
  thinkingLevel: ThinkingLevelOption;
  selectedMode: 'auto' | string;
  generationParams?: GenerationParams;
  messages: ChatMessage[];
  draft: string;
  driveBackupFileId?: string;
  driveBackupLink?: string;
  lastSyncedAt?: number;
}

export interface DriveFolderMap {
  rootId: string;
  uploadsId: string;
  generatedId: string;
  backupsId: string;
}

export interface DriveSyncedFile {
  id: string;
  name: string;
  mimeType: string;
  webViewLink?: string;
  folder: '01_User_Uploads' | '02_Generated_Files' | '03_Chat_History_Backups';
  createdTime?: string;
  size?: string;
}

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  photoURL?: string;
  isGuest: boolean;
}
