import { PROVIDERS } from '../constants/providers';
import type {
  CustomEndpointConfig,
  ProviderId,
} from '../types';
import { shouldFailoverStatus } from './contextGuard';
import {
  isNonChatModel,
  upgradeDeprecatedModel,
  type ModelFamilyKind,
} from './modelResolver';

export type ParsedSelectionMode =
  | { kind: 'auto' }
  | { kind: 'builtin'; providerId: ProviderId; explicitModel?: string }
  | { kind: 'custom'; endpointId: string; explicitModel?: string };

export interface CandidateEntry {
  kind: 'builtin' | 'custom';
  providerId: ProviderId | string;
  providerLabel: string;
  model: string;
  originalModel: string;
  familyKind: ModelFamilyKind;
  availableModels: string[];
  contextWindow: number;
  supportsVision: boolean;
  customEndpoint?: CustomEndpointConfig;
  customApiKey?: string;
}

export interface BuildQueueInput {
  selectedMode: 'auto' | string;
  priorityOrder: ProviderId[];
  decryptedKeys: Partial<Record<ProviderId, string>>;
  selectedModelsByProvider: Partial<Record<ProviderId, string>>;
  allowServerOwnerGemini: boolean;
  customEndpoints?: CustomEndpointConfig[];
  decryptedCustomKeys?: Record<string, string>;
  needsVision?: boolean;
}

export function inferCustomFamilyKind(ep: CustomEndpointConfig): ModelFamilyKind {
  if (ep.protocol === 'gemini') return 'gemini';
  if (ep.protocol === 'anthropic') return 'anthropic';
  const combined = `${ep.sourceUrl} ${ep.resolvedBaseUrl} ${ep.name}`.toLowerCase();
  if (combined.includes('openai.com')) return 'openai';
  if (combined.includes('groq.com')) return 'groq';
  if (combined.includes('openrouter.ai')) return 'openrouter';
  if (combined.includes('deepseek.com')) return 'deepseek';
  return 'openai-compatible';
}

export function parseSelectionMode(selectedMode?: string | null): ParsedSelectionMode {
  const raw = (selectedMode || 'auto').trim();
  if (!raw || raw === 'auto') {
    return { kind: 'auto' };
  }

  if (raw.startsWith('provider:')) {
    const pid = raw.slice('provider:'.length).trim() as ProviderId;
    if (PROVIDERS[pid]) {
      return { kind: 'builtin', providerId: pid };
    }
    return { kind: 'auto' };
  }

  if (raw.startsWith('custom:')) {
    const withoutPrefix = raw.slice('custom:'.length);
    const sepIdx = withoutPrefix.indexOf(':');
    const endpointId = sepIdx >= 0 ? withoutPrefix.slice(0, sepIdx) : withoutPrefix;
    const explicitModel = sepIdx >= 0 ? withoutPrefix.slice(sepIdx + 1).trim() : '';
    return {
      kind: 'custom',
      endpointId,
      explicitModel: explicitModel || undefined,
    };
  }

  // Legacy `${providerId}:${modelId}` format
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0) {
    const pid = raw.slice(0, colonIdx) as ProviderId;
    const explicitModel = raw.slice(colonIdx + 1).trim();
    if (PROVIDERS[pid]) {
      return {
        kind: 'builtin',
        providerId: pid,
        explicitModel: explicitModel || undefined,
      };
    }
  }

  if (PROVIDERS[raw as ProviderId]) {
    return { kind: 'builtin', providerId: raw as ProviderId };
  }

  return { kind: 'auto' };
}

/**
 * Maps any saved chat mode (provider-only or legacy provider:model)
 * into a clean provider-only `<select>` value.
 */
export function getProviderChoiceValue(
  selectedMode: string | undefined,
  validValues: Set<string>
): string {
  const parsed = parseSelectionMode(selectedMode);
  if (parsed.kind === 'builtin') {
    const candidate = `provider:${parsed.providerId}`;
    return validValues.has(candidate) ? candidate : 'auto';
  }
  if (parsed.kind === 'custom') {
    const candidate = `custom:${parsed.endpointId}`;
    return validValues.has(candidate) ? candidate : 'auto';
  }
  return 'auto';
}

function getBuiltInMeta(provider: ProviderId, modelId: string) {
  const config = PROVIDERS[provider];
  const found = config.availableModels.find((m) => m.id === modelId);
  if (found) return found;
  return {
    id: modelId,
    label: modelId,
    provider,
    contextWindow: 64000,
    supportsVision:
      provider === 'gemini' ||
      provider === 'gemini-server' ||
      provider === 'openai' ||
      provider === 'anthropic',
    inputCostPer1M: 0.5,
    outputCostPer1M: 1.5,
  };
}

function buildBuiltinCandidate(
  provider: ProviderId,
  options: BuildQueueInput,
  explicitModel?: string
): CandidateEntry | null {
  const config = PROVIDERS[provider];
  if (!config) return null;

  const rawModel =
    explicitModel ||
    options.selectedModelsByProvider[provider] ||
    config.defaultModel;
  let model = upgradeDeprecatedModel(provider, rawModel);
  if (isNonChatModel(model)) {
    model = config.defaultModel;
  }
  let meta = getBuiltInMeta(provider, model);

  if (options.needsVision && !meta.supportsVision) {
    const visionModel = config.availableModels.find((m) => m.supportsVision);
    if (!visionModel) return null;
    model = visionModel.id;
    meta = visionModel;
  }

  return {
    kind: 'builtin',
    providerId: provider,
    providerLabel: provider === 'gemini-server' ? 'Gemini' : config.shortName,
    model,
    originalModel: rawModel,
    familyKind: provider,
    availableModels: config.availableModels
      .map((m) => m.id)
      .filter((m) => !isNonChatModel(m)),
    contextWindow: meta.contextWindow,
    supportsVision: meta.supportsVision,
  };
}

function buildCustomCandidate(
  ep: CustomEndpointConfig,
  epKey: string,
  options: BuildQueueInput,
  explicitModel?: string
): CandidateEntry | null {
  const familyKind = inferCustomFamilyKind(ep);
  const rawModel = explicitModel || ep.defaultModel;
  let model = upgradeDeprecatedModel(familyKind, rawModel);
  if (isNonChatModel(model)) {
    const safeModel = ep.availableModels.find((m) => !isNonChatModel(m));
    model = safeModel || upgradeDeprecatedModel(familyKind, 'gpt-4o-mini');
  }
  const supportsVision =
    ep.protocol === 'gemini' ||
    ep.protocol === 'anthropic' ||
    /vision|gpt-4o|gemini|claude|grok/i.test(model);

  if (options.needsVision && !supportsVision) {
    return null;
  }

  return {
    kind: 'custom',
    providerId: ep.id,
    providerLabel: ep.name,
    model,
    originalModel: rawModel,
    familyKind,
    availableModels: ep.availableModels.filter((m) => !isNonChatModel(m)),
    contextWindow: ep.protocol === 'gemini' ? 1_000_000 : 128_000,
    supportsVision,
    customEndpoint: ep,
    customApiKey: epKey,
  };
}

/**
 * Builds the execution candidate queue:
 * - When a specific provider (`provider:*` or `custom:*`) is locked, returns ONLY that provider.
 * - When `'auto'` is selected, includes all configured built-in and custom providers for seamless fallback.
 */
export function buildCandidateQueue(options: BuildQueueInput): CandidateEntry[] {
  const customList = options.customEndpoints ?? [];
  const customKeys = options.decryptedCustomKeys ?? {};

  const canUseBuiltIn = (p: ProviderId) => {
    if (p === 'gemini-server') return options.allowServerOwnerGemini;
    return Boolean(options.decryptedKeys[p]?.trim());
  };

  const parsed = parseSelectionMode(options.selectedMode);

  // Strict single-provider mode
  if (parsed.kind === 'custom') {
    const ep = customList.find((c) => c.id === parsed.endpointId);
    const epKey = customKeys[parsed.endpointId]?.trim();
    if (!ep || !epKey) return [];
    const entry = buildCustomCandidate(ep, epKey, options, parsed.explicitModel);
    return entry ? [entry] : [];
  }

  if (parsed.kind === 'builtin') {
    if (!canUseBuiltIn(parsed.providerId)) return [];
    const entry = buildBuiltinCandidate(parsed.providerId, options, parsed.explicitModel);
    return entry ? [entry] : [];
  }

  // Auto (Smart Fallback) across all connected providers
  const queue: CandidateEntry[] = [];

  for (const provider of options.priorityOrder) {
    if (!canUseBuiltIn(provider)) continue;
    const entry = buildBuiltinCandidate(provider, options);
    if (entry && !queue.some((q) => q.kind === 'builtin' && q.providerId === provider)) {
      queue.push(entry);
    }
  }

  for (const ep of customList) {
    const epKey = customKeys[ep.id]?.trim();
    if (!epKey) continue;
    const entry = buildCustomCandidate(ep, epKey, options);
    if (entry && !queue.some((q) => q.kind === 'custom' && q.providerId === ep.id)) {
      queue.push(entry);
    }
  }

  return queue;
}

export function isQuotaOrCreditExhaustedError(status: number, message: string): boolean {
  if (status === 402 || status === 429) return true;
  if (shouldFailoverStatus(status, message) && status !== 503 && status !== 504 && status !== 404) {
    return true;
  }
  return /quota|resource_exhausted|rate.?limit|limit:\s*0|credit|balance|insufficient_quota|billing|payment required|exceeded/i.test(
    message
  );
}

export function formatLockedProviderError(
  providerLabel: string,
  status: number,
  rawMessage: string
): string {
  const cleanLabel = providerLabel.trim() || 'Selected Provider';
  if (isQuotaOrCreditExhaustedError(status, rawMessage)) {
    return `Credits or quota exhausted for ${cleanLabel}. Please switch provider or select Auto (Smart Fallback).`;
  }
  const detail = rawMessage.trim() || (status > 0 ? `HTTP ${status}` : 'Request failed');
  if (status === 401 || /invalid.*key|incorrect api key|unauthorized/i.test(detail)) {
    return `API key check failed for ${cleanLabel} (${detail}). Please update your key, switch provider, or select Auto (Smart Fallback).`;
  }
  return `${cleanLabel} is currently unavailable (${detail}). Please switch provider or select Auto (Smart Fallback).`;
}
