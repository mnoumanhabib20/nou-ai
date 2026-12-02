import { PROVIDERS } from '../constants/providers';
import type {
  Attachment,
  ChatMessage,
  CustomEndpointConfig,
  EndpointProtocol,
  FailoverNotice,
  GroundingSource,
  ModelOption,
  ProviderId,
  ThinkingLevelOption,
} from '../types';
import {
  describeFailoverReason,
  guardContextWindow,
  shouldFailoverStatus,
} from '../utils/contextGuard';
import {
  getFallbackModelsForProvider,
  isModelUnavailableError,
  isNonChatModel,
  MAX_MODELS_PER_CONNECTOR,
  rankAndFilterModels,
  upgradeDeprecatedModel,
  type ModelFamilyKind,
} from '../utils/modelResolver';
import {
  buildEndpointUrl,
  extractUpstreamErrorMessage,
  normalizeEndpointBaseUrl,
  shouldFallbackFromStaticProxy,
  shouldProbeChatCompletionFallback,
} from '../utils/endpointResolver';
import {
  buildCandidateQueue,
  formatLockedProviderError,
  parseSelectionMode,
} from '../utils/providerRouting';
import {
  extractStreamPayloadError,
  parseSseJsonLine,
  sanitizeGeminiTurns,
} from '../utils/streamHelpers';
import {
  classifyQuotaError,
  hasRealNumericQuota,
  parseRateLimitHeaders,
  type QuotaTelemetry,
} from '../utils/quotaDisplay';
import { getFirebaseIdToken } from './googleDriveService';

export interface RouteStreamOptions {
  messages: ChatMessage[];
  systemPrompt: string;
  selectedMode: 'auto' | string; // 'auto', `${provider}:${model}`, or `custom:${endpointId}:${model}`
  priorityOrder: ProviderId[];
  decryptedKeys: Partial<Record<ProviderId, string>>;
  selectedModelsByProvider: Partial<Record<ProviderId, string>>;
  allowServerOwnerGemini: boolean;
  customEndpoints?: CustomEndpointConfig[];
  decryptedCustomKeys?: Record<string, string>;
  temperature?: number;
  maxOutputTokens?: number;
  thinkingLevel?: ThinkingLevelOption;
  enableSearch?: boolean;
  signal?: AbortSignal;
  onToken: (
    chunk: string,
    activeProvider: ProviderId | string,
    activeModel: string,
    activeProviderLabel: string
  ) => void;
  onGroundingSources?: (sources: GroundingSource[]) => void;
  onFailover?: (notice: FailoverNotice) => void;
  onModelAdopted?: (providerId: ProviderId | string, newModel: string) => void;
  onProviderQuotaUpdate?: (
    providerOrCustomId: string,
    update: Partial<QuotaTelemetry> & { exhaustedModel?: string }
  ) => void;
}

export interface RouteStreamResult {
  fullText: string;
  providerUsed: ProviderId | string;
  providerLabel: string;
  modelUsed: string;
  failoverNotice?: FailoverNotice;
  groundingSources?: GroundingSource[];
}

function hasImageAttachments(messages: ChatMessage[]): boolean {
  return messages.some((m) => m.attachments?.some((a) => a.kind === 'image'));
}

function formatMessageTextWithAttachments(msg: ChatMessage): string {
  const docAttachments = (msg.attachments ?? []).filter(
    (a) => a.kind !== 'image' && a.extractedText
  );
  if (docAttachments.length === 0) return msg.content;

  const attachedBlocks = docAttachments
    .map(
      (att) =>
        `\n\n--- Attached File: ${att.name} (${att.mimeType}) ---\n${att.extractedText}\n--- End of ${att.name} ---`
    )
    .join('');
  return `${msg.content}${attachedBlocks}`;
}

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { mimeType: 'image/png', data: dataUrl };
}

class ProviderHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const DIRECT_PROVIDER_BASES: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  deepseek: 'https://api.deepseek.com/v1',
};

function mapThinkingLevelString(
  level: ThinkingLevelOption | undefined,
  model: string
): string | undefined {
  const isFlashLite = model === 'gemini-3.1-flash-lite';
  switch (level) {
    case 'low':
      return isFlashLite ? 'MINIMAL' : 'LOW';
    case 'medium':
      return isFlashLite ? 'LOW' : 'MEDIUM';
    case 'high':
      return 'HIGH';
    case 'astra':
      return 'XHIGH';
    default:
      return isFlashLite ? 'MINIMAL' : 'LOW';
  }
}

async function fetchWithStaticFallback(
  proxyPath: '/api/llm/proxy' | '/api/llm/custom-proxy',
  directUrl: string,
  proxyPayload: Record<string, unknown>,
  directInit: RequestInit
): Promise<Response> {
  try {
    const res = await fetch(proxyPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(proxyPayload),
      signal: directInit.signal,
    });
    const ct = res.headers.get('content-type') || '';
    const hasProxyMarker = Boolean(res.headers.get('x-nou-proxy'));
    // Static hosts (GitHub Pages / CDNs / web file managers) return 404, 405, or HTML for POST /api/*
    if (shouldFallbackFromStaticProxy(res.status, ct, hasProxyMarker)) {
      return fetch(directUrl, directInit);
    }
    return res;
  } catch {
    return fetch(directUrl, directInit);
  }
}

function buildGeminiContents(messages: ChatMessage[]) {
  const rawTurns = messages
    .filter((msg) => !msg.isError)
    .map((msg) => {
      const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
      for (const att of msg.attachments ?? []) {
        if (att.kind === 'image' && att.base64Data) {
          parts.push({ inlineData: parseDataUrl(att.base64Data) });
        }
      }
      const textBody = formatMessageTextWithAttachments(msg);
      if (textBody) {
        parts.push({ text: textBody });
      }
      return {
        role: (msg.role === 'assistant' ? 'model' : 'user') as 'user' | 'model',
        parts,
      };
    });
  return sanitizeGeminiTurns(rawTurns);
}

function createAttemptSignal(
  externalSignal?: AbortSignal,
  timeoutMs = 28000
): {
  signal: AbortSignal;
  markActive: () => void;
  didTimeout: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const markActive = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const cleanup = () => {
    markActive();
    externalSignal?.removeEventListener('abort', onExternalAbort);
  };

  return {
    signal: controller.signal,
    markActive,
    didTimeout: () => timedOut,
    cleanup,
  };
}

async function streamServerGemini(params: {
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  thinkingLevel?: ThinkingLevelOption;
  enableSearch?: boolean;
  signal?: AbortSignal;
  onChunk: (text: string) => void;
  onGrounding?: (sources: GroundingSource[]) => void;
  onHeaders?: (headers: Headers) => void;
}): Promise<string> {
  const idToken = await getFirebaseIdToken();
  if (!idToken) {
    throw new ProviderHttpError(
      'Sign in with your Google workspace account or connect an API key to chat.',
      401
    );
  }

  const contents = buildGeminiContents(params.messages);
  const attempt = createAttemptSignal(params.signal);

  try {
    const res = await fetch('/api/gemini/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        model: params.model,
        systemInstruction: params.systemPrompt,
        contents,
        temperature: params.temperature,
        maxOutputTokens: params.maxOutputTokens,
        thinkingLevel: params.thinkingLevel,
        enableSearch: params.enableSearch,
      }),
      signal: attempt.signal,
    });

    params.onHeaders?.(res.headers);

    const ct = res.headers.get('content-type') || '';
    if (res.status === 404 || ct.includes('text/html')) {
      throw new ProviderHttpError(
        'Static hosting detected: add your Google AI Studio API key in API Keys & Connectors to chat directly from the browser.',
        404
      );
    }

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({ error: res.statusText }));
      throw new ProviderHttpError(errJson.error || 'Server Gemini error', res.status);
    }

    return await readSseTextStream(
      res,
      (parsed) => {
        const err = extractStreamPayloadError(parsed);
        if (err) {
          throw new ProviderHttpError(err.message, err.status);
        }
        if (Array.isArray(parsed.groundingSources) && params.onGrounding) {
          params.onGrounding(parsed.groundingSources as GroundingSource[]);
        }
        return typeof parsed.text === 'string' ? parsed.text : '';
      },
      (chunk) => {
        attempt.markActive();
        params.onChunk(chunk);
      },
      attempt.markActive,
      params.signal
    );
  } catch (err: unknown) {
    if (attempt.didTimeout() && !params.signal?.aborted) {
      throw new ProviderHttpError(
        'Gemini connection timed out before receiving a response. Check your network or API key.',
        504
      );
    }
    throw err;
  } finally {
    attempt.cleanup();
  }
}

async function streamByokGemini(params: {
  apiKey: string;
  baseUrl?: string;
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  thinkingLevel?: ThinkingLevelOption;
  enableSearch?: boolean;
  signal?: AbortSignal;
  onChunk: (text: string) => void;
  onGrounding?: (sources: GroundingSource[]) => void;
  onHeaders?: (headers: Headers) => void;
}): Promise<string> {
  const contents = buildGeminiContents(params.messages);

  let effectiveModel = params.model;
  if (params.thinkingLevel === 'astra' && effectiveModel !== 'gemini-4-neon') {
    effectiveModel = 'gemini-4-hydrogen';
  }

  const base = (
    params.baseUrl || 'https://generativelanguage.googleapis.com/v1beta'
  ).replace(/\/+$/, '');

  const runDirectStream = async (modelName: string): Promise<string> => {
    const url = `${base}/models/${encodeURIComponent(
      modelName
    )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(params.apiKey)}`;

    const isGemini4 = modelName.startsWith('gemini-4');
    const isGemini3Or4 =
      modelName.startsWith('gemini-3') || modelName.startsWith('gemini-4');
    const isGemini25 = modelName.startsWith('gemini-2.5');

    const generationConfig: Record<string, unknown> = {};
    if (!isGemini4 && typeof params.temperature === 'number') {
      generationConfig.temperature = params.temperature;
    }
    if (typeof params.maxOutputTokens === 'number') {
      generationConfig.maxOutputTokens = params.maxOutputTokens;
    }
    const mappedLevel = mapThinkingLevelString(params.thinkingLevel, modelName);
    if (isGemini3Or4 && mappedLevel) {
      generationConfig.thinkingConfig = { thinkingLevel: mappedLevel };
    } else if (isGemini25) {
      const budget =
        params.thinkingLevel === 'high' || params.thinkingLevel === 'astra'
          ? 4096
          : params.thinkingLevel === 'medium'
          ? 512
          : 0;
      generationConfig.thinkingConfig = { thinkingBudget: budget };
    }

    const bodyPayload: Record<string, unknown> = {
      systemInstruction: params.systemPrompt
        ? { parts: [{ text: params.systemPrompt }] }
        : undefined,
      contents,
      generationConfig: Object.keys(generationConfig).length > 0 ? generationConfig : undefined,
    };
    if (params.enableSearch === true) {
      bodyPayload.tools = [{ googleSearch: {} }];
    }

    const attempt = createAttemptSignal(params.signal);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
        signal: attempt.signal,
      });

      params.onHeaders?.(res.headers);

      if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        let parsedErrMsg = errText;
        try {
          const parsed = JSON.parse(errText) as Record<string, unknown>;
          const normalized = extractStreamPayloadError(parsed);
          if (normalized?.message) parsedErrMsg = normalized.message;
        } catch {
          // Keep raw error text
        }
        throw new ProviderHttpError(parsedErrMsg || res.statusText, res.status);
      }

      const collected = new Map<string, GroundingSource>();
      const text = await readSseTextStream(
        res,
        (parsed) => {
          const err = extractStreamPayloadError(parsed);
          if (err) {
            throw new ProviderHttpError(err.message, err.status);
          }
          const candidates = parsed.candidates as
            | Array<{
                content?: { parts?: Array<{ text?: string }> };
                groundingMetadata?: {
                  groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
                };
              }>
            | undefined;
          const chunks = candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
          for (const ch of chunks) {
            if (ch.web?.uri) {
              collected.set(ch.web.uri, {
                url: ch.web.uri,
                title: ch.web.title || ch.web.uri,
              });
            }
          }
          return candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
        },
        (chunk) => {
          attempt.markActive();
          params.onChunk(chunk);
        },
        attempt.markActive,
        params.signal
      );

      if (collected.size > 0 && params.onGrounding) {
        params.onGrounding(Array.from(collected.values()).slice(0, 8));
      }
      return text;
    } catch (err: unknown) {
      if (attempt.didTimeout() && !params.signal?.aborted) {
        throw new ProviderHttpError(
          'Gemini API request timed out before receiving a response.',
          504
        );
      }
      throw err;
    } finally {
      attempt.cleanup();
    }
  };

  return await runDirectStream(effectiveModel);
}

async function streamOpenAiCompatible(params: {
  provider: 'openai' | 'groq' | 'openrouter' | 'deepseek' | 'custom';
  customBaseUrl?: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  supportsVision: boolean;
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  onChunk: (text: string) => void;
  onHeaders?: (headers: Headers) => void;
}): Promise<string> {
  const openAiMessages: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string | Array<{ type: string; text?: string; image_url?: { url: string } }>;
  }> = [];

  if (params.systemPrompt) {
    openAiMessages.push({ role: 'system', content: params.systemPrompt });
  }

  for (const msg of params.messages) {
    if (msg.isError) continue;
    const role = msg.role === 'assistant' ? 'assistant' : 'user';
    const images = (msg.attachments ?? []).filter((a) => a.kind === 'image' && a.base64Data);
    const textBody = formatMessageTextWithAttachments(msg);
    if (!textBody.trim() && images.length === 0) continue;

    if (params.supportsVision && images.length > 0 && role === 'user') {
      const contentParts: Array<{ type: string; text?: string; image_url?: { url: string } }> = [
        { type: 'text', text: textBody || 'Analyze the attached image(s).' },
        ...images.map((img) => ({
          type: 'image_url',
          image_url: { url: img.base64Data! },
        })),
      ];
      openAiMessages.push({ role, content: contentParts });
    } else {
      openAiMessages.push({ role, content: textBody });
    }
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.apiKey}`,
  };
  if (params.provider === 'openrouter' || params.customBaseUrl?.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = window.location.origin;
    headers['X-Title'] = 'Nou AI';
  }

  const requestBody: Record<string, unknown> = {
    model: params.model,
    messages: openAiMessages,
    stream: true,
  };
  if (typeof params.temperature === 'number') requestBody.temperature = params.temperature;
  if (typeof params.maxOutputTokens === 'number') requestBody.max_tokens = params.maxOutputTokens;

  const isCustom = Boolean(params.customBaseUrl);
  const directBase = normalizeEndpointBaseUrl(
    params.customBaseUrl || DIRECT_PROVIDER_BASES[params.provider] || ''
  );
  const attempt = createAttemptSignal(params.signal);
  try {
    const res = await fetchWithStaticFallback(
      isCustom ? '/api/llm/custom-proxy' : '/api/llm/proxy',
      buildEndpointUrl(directBase, '/chat/completions'),
      isCustom
        ? {
            baseUrl: directBase,
            endpointPath: '/chat/completions',
            method: 'POST',
            headers,
            body: requestBody,
          }
        : {
            provider: params.provider,
            endpointPath: '/chat/completions',
            method: 'POST',
            headers,
            body: requestBody,
          },
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(requestBody),
        signal: attempt.signal,
      }
    );

    params.onHeaders?.(res.headers);

    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw new ProviderHttpError(errText, res.status);
    }

    return await readSseTextStream(
      res,
      (parsed) => {
        const err = extractStreamPayloadError(parsed);
        if (err) {
          throw new ProviderHttpError(err.message, err.status);
        }
        const choices = parsed.choices as
          | Array<{ delta?: { content?: string } }>
          | undefined;
        return choices?.[0]?.delta?.content ?? '';
      },
      (chunk) => {
        attempt.markActive();
        params.onChunk(chunk);
      },
      attempt.markActive,
      params.signal
    );
  } catch (err: unknown) {
    if (attempt.didTimeout() && !params.signal?.aborted) {
      throw new ProviderHttpError('Provider request timed out before streaming started.', 504);
    }
    throw err;
  } finally {
    attempt.cleanup();
  }
}

async function streamAnthropic(params: {
  apiKey: string;
  customBaseUrl?: string;
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  onChunk: (text: string) => void;
  onHeaders?: (headers: Headers) => void;
}): Promise<string> {
  const anthropicMessages = params.messages
    .filter((msg) => !msg.isError)
    .map((msg): { role: string; content: string | Array<Record<string, unknown>> } | null => {
      const role = msg.role === 'assistant' ? 'assistant' : 'user';
      const images = (msg.attachments ?? []).filter((a) => a.kind === 'image' && a.base64Data);
      const textBody = formatMessageTextWithAttachments(msg);
      if (!textBody.trim() && images.length === 0) return null;

      if (images.length > 0 && role === 'user') {
        const parts: Array<Record<string, unknown>> = images.map((img) => {
          const parsed = parseDataUrl(img.base64Data!);
          return {
            type: 'image',
            source: {
              type: 'base64',
              media_type: parsed.mimeType,
              data: parsed.data,
            },
          };
        });
        parts.push({ type: 'text', text: textBody || 'Analyze the attached image(s).' });
        return { role, content: parts };
      }

      return { role, content: textBody };
    })
    .filter((m): m is { role: string; content: string | Array<Record<string, unknown>> } => m !== null);

  const isCustom = Boolean(params.customBaseUrl);
  const directBase = normalizeEndpointBaseUrl(
    params.customBaseUrl || DIRECT_PROVIDER_BASES.anthropic
  );
  const requestBody: Record<string, unknown> = {
    model: params.model,
    max_tokens: params.maxOutputTokens ?? 4096,
    system: params.systemPrompt || undefined,
    messages: anthropicMessages,
    stream: true,
  };
  if (typeof params.temperature === 'number') requestBody.temperature = params.temperature;

  const attempt = createAttemptSignal(params.signal);
  try {
    const anthropicHeaders = {
      'x-api-key': params.apiKey,
      'anthropic-version': '2023-06-01',
    };
    const res = await fetchWithStaticFallback(
      isCustom ? '/api/llm/custom-proxy' : '/api/llm/proxy',
      buildEndpointUrl(directBase, '/messages'),
      isCustom
        ? {
            baseUrl: directBase,
            endpointPath: '/messages',
            method: 'POST',
            headers: anthropicHeaders,
            body: requestBody,
          }
        : {
            provider: 'anthropic',
            endpointPath: '/messages',
            method: 'POST',
            headers: anthropicHeaders,
            body: requestBody,
          },
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...anthropicHeaders,
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify(requestBody),
        signal: attempt.signal,
      }
    );

    params.onHeaders?.(res.headers);

    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw new ProviderHttpError(errText, res.status);
    }

    return await readSseTextStream(
      res,
      (parsed) => {
        const err = extractStreamPayloadError(parsed);
        if (err) {
          throw new ProviderHttpError(err.message, err.status);
        }
        if (parsed.type === 'content_block_delta') {
          const delta = parsed.delta as { text?: string } | undefined;
          return delta?.text ?? '';
        }
        return '';
      },
      (chunk) => {
        attempt.markActive();
        params.onChunk(chunk);
      },
      attempt.markActive,
      params.signal
    );
  } catch (err: unknown) {
    if (attempt.didTimeout() && !params.signal?.aborted) {
      throw new ProviderHttpError('Anthropic request timed out before streaming started.', 504);
    }
    throw err;
  } finally {
    attempt.cleanup();
  }
}

async function readSseTextStream(
  res: Response,
  extractText: (parsed: Record<string, unknown>) => string,
  onChunk: (text: string) => void,
  onFrameReceived?: () => void,
  externalSignal?: AbortSignal
): Promise<string> {
  if (!res.body) {
    throw new Error('Streaming response body unavailable');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';

  const processLine = (rawLine: string) => {
    const parsed = parseSseJsonLine(rawLine);
    if (!parsed) return;
    // Run extractText outside JSON.parse try/catch so SSE error payloads propagate properly!
    const deltaText = extractText(parsed);
    if (deltaText) {
      fullText += deltaText;
      onChunk(deltaText);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const rawLine of buffer.split(/\r?\n/)) {
          processLine(rawLine);
        }
      }
      break;
    }

    onFrameReceived?.();
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      processLine(rawLine);
    }
  }

  if (!fullText && !externalSignal?.aborted) {
    throw new ProviderHttpError(
      'No response text was received from the AI provider. Please try again.',
      502
    );
  }

  return fullText;
}

async function executeCandidateModel(params: {
  candidate: ReturnType<typeof buildCandidateQueue>[number];
  modelName: string;
  effectiveSystem: string;
  messages: ChatMessage[];
  options: RouteStreamOptions;
  onChunk: (chunk: string) => void;
  onGrounding: (sources: GroundingSource[]) => void;
}): Promise<string> {
  const { candidate, modelName, effectiveSystem, messages, options, onChunk, onGrounding } =
    params;

  const handleHeaders = (headers: Headers) => {
    const telemetry = parseRateLimitHeaders(headers);
    if (Object.keys(telemetry).length > 0) {
      options.onProviderQuotaUpdate?.(candidate.providerId, telemetry);
    }
  };

  if (candidate.kind === 'custom' && candidate.customEndpoint && candidate.customApiKey) {
    const ep = candidate.customEndpoint;
    if (ep.protocol === 'gemini') {
      return await streamByokGemini({
        apiKey: candidate.customApiKey,
        baseUrl: ep.resolvedBaseUrl,
        model: modelName,
        systemPrompt: effectiveSystem,
        messages,
        temperature: options.temperature,
        maxOutputTokens: options.maxOutputTokens,
        thinkingLevel: options.thinkingLevel,
        enableSearch: options.enableSearch,
        signal: options.signal,
        onChunk,
        onGrounding,
        onHeaders: handleHeaders,
      });
    }
    if (ep.protocol === 'anthropic') {
      return await streamAnthropic({
        apiKey: candidate.customApiKey,
        customBaseUrl: ep.resolvedBaseUrl,
        model: modelName,
        systemPrompt: effectiveSystem,
        messages,
        temperature: options.temperature,
        maxOutputTokens: options.maxOutputTokens,
        signal: options.signal,
        onChunk,
        onHeaders: handleHeaders,
      });
    }
    return await streamOpenAiCompatible({
      provider: 'custom',
      customBaseUrl: ep.resolvedBaseUrl,
      apiKey: candidate.customApiKey,
      model: modelName,
      systemPrompt: effectiveSystem,
      messages,
      supportsVision: candidate.supportsVision,
      temperature: options.temperature,
      maxOutputTokens: options.maxOutputTokens,
      signal: options.signal,
      onChunk,
      onHeaders: handleHeaders,
    });
  }

  if (candidate.providerId === 'gemini-server') {
    return await streamServerGemini({
      model: modelName,
      systemPrompt: effectiveSystem,
      messages,
      temperature: options.temperature,
      maxOutputTokens: options.maxOutputTokens,
      thinkingLevel: options.thinkingLevel,
      enableSearch: options.enableSearch,
      signal: options.signal,
      onChunk,
      onGrounding,
      onHeaders: handleHeaders,
    });
  }

  if (candidate.providerId === 'gemini') {
    return await streamByokGemini({
      apiKey: options.decryptedKeys.gemini!,
      model: modelName,
      systemPrompt: effectiveSystem,
      messages,
      temperature: options.temperature,
      maxOutputTokens: options.maxOutputTokens,
      thinkingLevel: options.thinkingLevel,
      enableSearch: options.enableSearch,
      signal: options.signal,
      onChunk,
      onGrounding,
      onHeaders: handleHeaders,
    });
  }

  if (candidate.providerId === 'anthropic') {
    return await streamAnthropic({
      apiKey: options.decryptedKeys.anthropic!,
      model: modelName,
      systemPrompt: effectiveSystem,
      messages,
      temperature: options.temperature,
      maxOutputTokens: options.maxOutputTokens,
      signal: options.signal,
      onChunk,
      onHeaders: handleHeaders,
    });
  }

  const pId = candidate.providerId as 'openai' | 'groq' | 'openrouter' | 'deepseek';
  return await streamOpenAiCompatible({
    provider: pId,
    apiKey: options.decryptedKeys[pId]!,
    model: modelName,
    systemPrompt: effectiveSystem,
    messages,
    supportsVision: candidate.supportsVision,
    temperature: options.temperature,
    maxOutputTokens: options.maxOutputTokens,
    signal: options.signal,
    onChunk,
    onHeaders: handleHeaders,
  });
}

/**
 * Executes streaming LLM generation with transparent Context Window Guarding,
 * intra-provider latest-model adoption, strict single-provider lock when selected explicitly,
 * and seamless cross-provider auto-failover in Auto mode.
 */
export async function streamWithAutoFailover(
  options: RouteStreamOptions
): Promise<RouteStreamResult> {
  const needsVision = hasImageAttachments(options.messages);
  const parsedSelection = parseSelectionMode(options.selectedMode);
  const isStrictProviderLock = parsedSelection.kind !== 'auto';

  const queue = buildCandidateQueue({
    selectedMode: options.selectedMode,
    priorityOrder: options.priorityOrder,
    decryptedKeys: options.decryptedKeys,
    selectedModelsByProvider: options.selectedModelsByProvider,
    allowServerOwnerGemini: options.allowServerOwnerGemini,
    customEndpoints: options.customEndpoints,
    decryptedCustomKeys: options.decryptedCustomKeys,
    needsVision,
  });

  if (queue.length === 0) {
    if (isStrictProviderLock) {
      throw new Error(
        'Selected provider is unavailable or cannot handle this request. Please switch provider or select Auto (Smart Fallback).'
      );
    }
    throw new Error(
      'No API key is configured for this session. Add an API key (or paste any provider link + API key) in API Keys & Connectors, or sign in with Google to load your saved account keys.'
    );
  }

  let lastError: Error | null = null;
  let initialAttempt: { provider: string; model: string; reason: string } | null = null;

  for (let i = 0; i < queue.length; i++) {
    const candidate = queue[i];

    const guarded = guardContextWindow(
      options.messages,
      options.systemPrompt,
      candidate.contextWindow
    );
    const effectiveSystem = guarded.summaryNote
      ? `${options.systemPrompt}\n\n${guarded.summaryNote}`
      : options.systemPrompt;

    const triedModelsOnCandidate = new Set<string>();
    const pendingModels: string[] = [candidate.model];

    while (pendingModels.length > 0) {
      const activeModel = pendingModels.shift()!;
      if (triedModelsOnCandidate.has(activeModel)) continue;
      triedModelsOnCandidate.add(activeModel);

      let failoverNotice: FailoverNotice | undefined;
      if (initialAttempt && !isStrictProviderLock) {
        failoverNotice = {
          fromProvider: initialAttempt.provider,
          fromModel: initialAttempt.model,
          toProvider: candidate.providerId,
          toModel: activeModel,
          reason: initialAttempt.reason,
        };
        options.onFailover?.(failoverNotice);
      }

      let streamedAnyToken = false;
      let collectedGroundingSources: GroundingSource[] = [];

      try {
        const fullText = await executeCandidateModel({
          candidate,
          modelName: activeModel,
          effectiveSystem,
          messages: guarded.trimmedMessages,
          options,
          onChunk: (chunk) => {
            streamedAnyToken = true;
            options.onToken(chunk, candidate.providerId, activeModel, candidate.providerLabel);
          },
          onGrounding: (sources) => {
            collectedGroundingSources = sources;
            options.onGroundingSources?.(sources);
          },
        });

        options.onProviderQuotaUpdate?.(candidate.providerId, {
          quotaStatus: 'active',
          quotaMessage: undefined,
          quotaUpdatedAt: Date.now(),
        });

        // Refresh real USD balances asynchronously after spending tokens (OpenRouter / DeepSeek)
        const postKey =
          candidate.kind === 'custom'
            ? candidate.customApiKey
            : options.decryptedKeys[candidate.providerId as ProviderId];
        const postBase =
          candidate.kind === 'custom'
            ? candidate.customEndpoint?.resolvedBaseUrl || ''
            : DIRECT_PROVIDER_BASES[candidate.providerId] || '';
        if (
          postKey &&
          (candidate.familyKind === 'openrouter' ||
            candidate.familyKind === 'deepseek' ||
            postBase.includes('openrouter.ai') ||
            postBase.includes('deepseek.com'))
        ) {
          void fetchProviderCreditBalance(candidate.familyKind, postBase, postKey)
            .then((creditUpdate) => {
              if (Object.keys(creditUpdate).length > 0) {
                options.onProviderQuotaUpdate?.(candidate.providerId, creditUpdate);
              }
            })
            .catch(() => {});
        }

        if (activeModel !== candidate.originalModel) {
          options.onModelAdopted?.(candidate.providerId, activeModel);
        }

        return {
          fullText,
          providerUsed: candidate.providerId,
          providerLabel: candidate.providerLabel,
          modelUsed: activeModel,
          failoverNotice,
          groundingSources:
            collectedGroundingSources.length > 0 ? collectedGroundingSources : undefined,
        };
      } catch (err: unknown) {
        if (options.signal?.aborted) {
          throw err;
        }

        const status = err instanceof ProviderHttpError ? err.status : 0;
        const message = err instanceof Error ? err.message : String(err);
        lastError = err instanceof Error ? err : new Error(message);

        const classifiedQuota = classifyQuotaError(status, message);
        if (
          classifiedQuota.status === 'exhausted' ||
          classifiedQuota.status === 'rate_limited'
        ) {
          options.onProviderQuotaUpdate?.(candidate.providerId, {
            quotaStatus: classifiedQuota.status,
            quotaMessage: classifiedQuota.summary,
            quotaUpdatedAt: Date.now(),
            exhaustedModel: activeModel,
            realRateLimitRemainingTokens: 0,
            ...(classifiedQuota.isBillingExhausted ? { realCreditsUsd: 0 } : {}),
          });
        }

        const canRetrySameProviderModel =
          !streamedAnyToken &&
          status !== 401 &&
          (isModelUnavailableError(status, message) ||
            shouldFailoverStatus(status, message) ||
            status === 0 ||
            status >= 400);

        if (canRetrySameProviderModel) {
          const fallbackModels = getFallbackModelsForProvider(
            candidate.familyKind,
            activeModel,
            candidate.availableModels,
            message
          ).filter((m) => !triedModelsOnCandidate.has(m) && !isNonChatModel(m));

          if (fallbackModels.length > 0) {
            if (!initialAttempt) {
              initialAttempt = {
                provider: candidate.providerId,
                model: activeModel,
                reason: describeFailoverReason(candidate.providerLabel, status, message),
              };
            }
            for (const nextM of fallbackModels) {
              if (!pendingModels.includes(nextM)) {
                pendingModels.push(nextM);
              }
            }
            continue;
          }
        }

        // Strict provider lock: NEVER jump to another provider; surface a clear actionable error.
        if (isStrictProviderLock) {
          throw new ProviderHttpError(
            formatLockedProviderError(candidate.providerLabel, status, message),
            status
          );
        }

        const hasNextCandidate = i < queue.length - 1;
        // Auto (Smart Fallback): shift silently to the next configured provider on any failure before output starts.
        const canFailoverProvider = !streamedAnyToken && hasNextCandidate;

        if (canFailoverProvider) {
          if (!initialAttempt) {
            initialAttempt = {
              provider: candidate.providerId,
              model: activeModel,
              reason: describeFailoverReason(candidate.providerLabel, status, message),
            };
          }
          break;
        }

        throw lastError;
      }
    }
  }

  throw lastError ?? new Error('All configured AI providers failed.');
}

export interface ProviderTestResult {
  valid: boolean;
  models: string[];
  latencyMs?: number;
  error?: string;
  quota?: Partial<QuotaTelemetry>;
}

function buildFailureQuota(status: number, errorMessage: string): Partial<QuotaTelemetry> | undefined {
  const classified = classifyQuotaError(status, errorMessage);
  if (classified.status !== 'exhausted' && classified.status !== 'rate_limited') {
    return undefined;
  }
  return {
    quotaStatus: classified.status,
    quotaMessage: classified.summary,
    quotaUpdatedAt: Date.now(),
    realRateLimitRemainingTokens: 0,
    ...(classified.isBillingExhausted ? { realCreditsUsd: 0 } : {}),
  };
}

export async function fetchProviderCreditBalance(
  kind: string,
  baseUrl: string,
  apiKey: string
): Promise<Partial<QuotaTelemetry>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const cleanBase = normalizeEndpointBaseUrl(baseUrl);
    if (kind === 'openrouter' || cleanBase.includes('openrouter.ai')) {
      const authHeaders: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
      };
      if (typeof window !== 'undefined') {
        authHeaders['HTTP-Referer'] = window.location.origin;
        authHeaders['X-Title'] = 'Nou AI';
      }

      const [keyRes, creditsRes] = await Promise.all([
        fetchWithStaticFallback(
          '/api/llm/proxy',
          'https://openrouter.ai/api/v1/auth/key',
          {
            provider: 'openrouter',
            endpointPath: '/auth/key',
            method: 'GET',
            headers: authHeaders,
          },
          {
            method: 'GET',
            headers: authHeaders,
            signal: controller.signal,
          }
        ).catch(() => null),
        fetchWithStaticFallback(
          '/api/llm/proxy',
          'https://openrouter.ai/api/v1/credits',
          {
            provider: 'openrouter',
            endpointPath: '/credits',
            method: 'GET',
            headers: authHeaders,
          },
          {
            method: 'GET',
            headers: authHeaders,
            signal: controller.signal,
          }
        ).catch(() => null),
      ]);

      let keyLimitRemaining: number | undefined;
      if (keyRes?.ok) {
        const keyJson = (await keyRes.json().catch(() => ({}))) as {
          data?: { limit_remaining?: number | null };
        };
        if (
          typeof keyJson.data?.limit_remaining === 'number' &&
          Number.isFinite(keyJson.data.limit_remaining)
        ) {
          keyLimitRemaining = Math.max(0, keyJson.data.limit_remaining);
        }
      }

      let accountCreditsRemaining: number | undefined;
      let hasPositivePurchasedCredits = false;
      if (creditsRes?.ok) {
        const creditsJson = (await creditsRes.json().catch(() => ({}))) as {
          data?: { total_credits?: number | null; total_usage?: number | null };
        };
        const total = creditsJson.data?.total_credits;
        const usage = creditsJson.data?.total_usage ?? 0;
        if (typeof total === 'number' && Number.isFinite(total)) {
          hasPositivePurchasedCredits = total > 0;
          accountCreditsRemaining = Math.max(0, total - (Number.isFinite(usage) ? usage : 0));
        }
      }

      const finalUsd =
        keyLimitRemaining !== undefined
          ? Math.min(keyLimitRemaining, accountCreditsRemaining ?? keyLimitRemaining)
          : accountCreditsRemaining;

      if (finalUsd !== undefined) {
        const isHardZero =
          finalUsd <= 0 && (keyLimitRemaining === 0 || hasPositivePurchasedCredits);
        return {
          realCreditsUsd: finalUsd,
          quotaStatus: isHardZero ? 'exhausted' : 'active',
          ...(isHardZero
            ? { quotaMessage: 'OpenRouter credit balance exhausted ($0.00 left)' }
            : {}),
          quotaUpdatedAt: Date.now(),
        };
      }
    }

    if (kind === 'deepseek' || cleanBase.includes('deepseek.com')) {
      const authHeaders = { Authorization: `Bearer ${apiKey}` };
      const res = await fetchWithStaticFallback(
        '/api/llm/custom-proxy',
        'https://api.deepseek.com/user/balance',
        {
          baseUrl: 'https://api.deepseek.com',
          endpointPath: '/user/balance',
          method: 'GET',
          headers: authHeaders,
        },
        {
          method: 'GET',
          headers: authHeaders,
          signal: controller.signal,
        }
      );
      if (res.ok) {
        const json = (await res.json()) as {
          is_available?: boolean;
          balance_infos?: Array<{ currency?: string; total_balance?: string }>;
        };
        const usdEntry =
          json.balance_infos?.find((b) => b.currency === 'USD') ?? json.balance_infos?.[0];
        const parsedBalance = usdEntry?.total_balance ? Number(usdEntry.total_balance) : NaN;
        if (Number.isFinite(parsedBalance)) {
          return {
            realCreditsUsd: Math.max(0, parsedBalance),
            quotaStatus: json.is_available === false || parsedBalance <= 0 ? 'exhausted' : 'active',
            ...(parsedBalance <= 0 ? { quotaMessage: 'DeepSeek account balance is $0.00' } : {}),
            quotaUpdatedAt: Date.now(),
          };
        }
        if (json.is_available === false) {
          return {
            realCreditsUsd: 0,
            quotaStatus: 'exhausted',
            quotaMessage: 'DeepSeek account credits exhausted',
            quotaUpdatedAt: Date.now(),
          };
        }
      }
    }
  } catch {
    // Best-effort balance probe only
  } finally {
    clearTimeout(timer);
  }
  return {};
}

function mergeSuccessQuota(
  headers: Headers,
  creditTelemetry: Partial<QuotaTelemetry> = {}
): Partial<QuotaTelemetry> {
  const headerTelemetry = parseRateLimitHeaders(headers);
  const merged: Partial<QuotaTelemetry> = {
    quotaStatus: 'active',
    quotaMessage: undefined,
    quotaUpdatedAt: Date.now(),
    ...headerTelemetry,
    ...creditTelemetry,
  };
  return merged;
}

/**
 * Probes real rate-limit headers and detects zero-credit keys when GET /models
 * does not expose rate-limit or billing information.
 */
async function probeLiveRateLimitWindow(params: {
  kind: 'anthropic' | 'openai-compatible' | 'gemini';
  provider?: ProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
}): Promise<Partial<QuotaTelemetry>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    if (params.kind === 'gemini') {
      const cleanBase = normalizeEndpointBaseUrl(params.baseUrl);
      const url = `${buildEndpointUrl(cleanBase, `/models/${params.model}:generateContent`)}?key=${encodeURIComponent(
        params.apiKey
      )}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          generationConfig: { maxOutputTokens: 1 },
        }),
        signal: controller.signal,
      });
      const headerTelemetry = parseRateLimitHeaders(res.headers);
      if (res.ok) {
        return { quotaStatus: 'active', quotaMessage: undefined, ...headerTelemetry };
      }
      const errText = await res.text().catch(() => '');
      const errMsg = extractUpstreamErrorMessage(errText, res.status, 'Gemini');
      return buildFailureQuota(res.status, errMsg) ?? {};
    }

    if (params.kind === 'anthropic') {
      const anthropicHeaders = {
        'x-api-key': params.apiKey,
        'anthropic-version': '2023-06-01',
      };
      const probeBody = {
        model: params.model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }],
      };
      const res = params.provider
        ? await fetchWithStaticFallback(
            '/api/llm/proxy',
            buildEndpointUrl(params.baseUrl, '/messages'),
            {
              provider: params.provider,
              endpointPath: '/messages',
              method: 'POST',
              headers: anthropicHeaders,
              body: probeBody,
            },
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...anthropicHeaders,
                'anthropic-dangerous-direct-browser-access': 'true',
              },
              body: JSON.stringify(probeBody),
              signal: controller.signal,
            }
          )
        : await fetchWithStaticFallback(
            '/api/llm/custom-proxy',
            buildEndpointUrl(params.baseUrl, '/messages'),
            {
              baseUrl: params.baseUrl,
              endpointPath: '/messages',
              method: 'POST',
              headers: anthropicHeaders,
              body: probeBody,
            },
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...anthropicHeaders,
                'anthropic-dangerous-direct-browser-access': 'true',
              },
              body: JSON.stringify(probeBody),
              signal: controller.signal,
            }
          );

      const headerTelemetry = parseRateLimitHeaders(res.headers);
      if (res.ok) {
        return { quotaStatus: 'active', quotaMessage: undefined, ...headerTelemetry };
      }
      const errText = await res.text().catch(() => '');
      const errMsg = extractUpstreamErrorMessage(errText, res.status, 'Anthropic');
      return buildFailureQuota(res.status, errMsg) ?? headerTelemetry;
    }

    const authHeaders: Record<string, string> = {
      Authorization: `Bearer ${params.apiKey}`,
      ...(params.extraHeaders ?? {}),
    };
    const probeBody = {
      model: params.model,
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 1,
      stream: false,
    };
    const res = params.provider
      ? await fetchWithStaticFallback(
          '/api/llm/proxy',
          buildEndpointUrl(params.baseUrl, '/chat/completions'),
          {
            provider: params.provider,
            endpointPath: '/chat/completions',
            method: 'POST',
            headers: authHeaders,
            body: probeBody,
          },
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...authHeaders,
            },
            body: JSON.stringify(probeBody),
            signal: controller.signal,
          }
        )
      : await fetchWithStaticFallback(
          '/api/llm/custom-proxy',
          buildEndpointUrl(params.baseUrl, '/chat/completions'),
          {
            baseUrl: params.baseUrl,
            endpointPath: '/chat/completions',
            method: 'POST',
            headers: authHeaders,
            body: probeBody,
          },
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...authHeaders,
            },
            body: JSON.stringify(probeBody),
            signal: controller.signal,
          }
        );

    const headerTelemetry = parseRateLimitHeaders(res.headers);
    if (res.ok) {
      return { quotaStatus: 'active', quotaMessage: undefined, ...headerTelemetry };
    }
    const errText = await res.text().catch(() => '');
    const errMsg = extractUpstreamErrorMessage(errText, res.status, 'Provider');
    return buildFailureQuota(res.status, errMsg) ?? headerTelemetry;
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Silently refreshes free credit endpoints (OpenRouter / DeepSeek / custom OpenRouter & DeepSeek)
 * with zero token consumption so real USD balances stay current across reloads and devices.
 */
export async function refreshFreeProviderBalances(params: {
  decryptedKeys: Partial<Record<ProviderId, string>>;
  customEndpoints?: CustomEndpointConfig[];
  decryptedCustomKeys?: Record<string, string>;
  onUpdate: (providerOrCustomId: string, update: Partial<QuotaTelemetry>) => void;
}): Promise<void> {
  const jobs: Promise<void>[] = [];

  if (params.decryptedKeys.openrouter) {
    jobs.push(
      fetchProviderCreditBalance(
        'openrouter',
        DIRECT_PROVIDER_BASES.openrouter,
        params.decryptedKeys.openrouter
      ).then((update) => {
        if (Object.keys(update).length > 0) {
          params.onUpdate('openrouter', update);
        }
      })
    );
  }

  if (params.decryptedKeys.deepseek) {
    jobs.push(
      fetchProviderCreditBalance(
        'deepseek',
        DIRECT_PROVIDER_BASES.deepseek,
        params.decryptedKeys.deepseek
      ).then((update) => {
        if (Object.keys(update).length > 0) {
          params.onUpdate('deepseek', update);
        }
      })
    );
  }

  for (const ep of params.customEndpoints ?? []) {
    const key = params.decryptedCustomKeys?.[ep.id];
    if (!key) continue;
    const baseLower = ep.resolvedBaseUrl.toLowerCase();
    const kind = baseLower.includes('openrouter.ai')
      ? 'openrouter'
      : baseLower.includes('deepseek.com')
      ? 'deepseek'
      : null;
    if (!kind) continue;

    jobs.push(
      fetchProviderCreditBalance(kind, ep.resolvedBaseUrl, key).then((update) => {
        if (Object.keys(update).length > 0) {
          params.onUpdate(ep.id, update);
        }
      })
    );
  }

  await Promise.allSettled(jobs);
}

/**
 * Tests a provider's API connection (both owner-only Workspace Gemini and BYOK keys),
 * measures roundtrip latency, and fetches available models + live quota telemetry.
 */
export async function testProviderApiKey(
  provider: ProviderId,
  apiKey: string
): Promise<ProviderTestResult> {
  const start = performance.now();

  if (provider === 'gemini-server') {
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) {
        return {
          valid: false,
          models: [],
          error: 'Sign in with Google first (Guest mode cannot access owner workspace key).',
        };
      }
      const res = await fetch('/api/gemini/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = (await res.json()) as {
        ok?: boolean;
        models?: string[];
        latencyMs?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        const errMsg = data.error || `Server returned HTTP ${res.status}`;
        return {
          valid: false,
          models: [],
          error: errMsg,
          quota: buildFailureQuota(res.status, errMsg),
        };
      }
      return {
        valid: true,
        models: data.models ?? PROVIDERS['gemini-server'].availableModels.map((m) => m.id),
        latencyMs: data.latencyMs ?? Math.round(performance.now() - start),
        quota: mergeSuccessQuota(res.headers),
      };
    } catch (err: unknown) {
      return {
        valid: false,
        models: [],
        error: err instanceof Error ? err.message : 'Unable to reach Workspace Gemini endpoint',
      };
    }
  }

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return { valid: false, models: [], error: 'API key cannot be empty.' };
  }

  try {
    if (provider === 'gemini') {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(
          trimmedKey
        )}`
      );
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const errMsg = extractUpstreamErrorMessage(errText, res.status, 'Gemini');
        return {
          valid: false,
          models: [],
          error: errMsg,
          quota: buildFailureQuota(res.status, errMsg),
        };
      }
      const data = (await res.json()) as {
        models?: Array<{ name: string; supportedGenerationMethods?: string[] }>;
      };
      const rawModels = (data.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''));
      const models = rankAndFilterModels(
        'gemini',
        rawModels,
        MAX_MODELS_PER_CONNECTOR
      );
      const finalModels =
        models.length > 0 ? models : PROVIDERS.gemini.availableModels.map((m) => m.id);
      let quota = mergeSuccessQuota(res.headers);
      if (!hasRealNumericQuota(quota)) {
        const probeTelemetry = await probeLiveRateLimitWindow({
          kind: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          apiKey: trimmedKey,
          model: finalModels[0] || 'gemini-3.1-flash-lite',
        });
        quota = { ...quota, ...probeTelemetry };
      }
      return {
        valid: true,
        models: finalModels,
        latencyMs: Math.round(performance.now() - start),
        quota,
      };
    }

    if (provider === 'anthropic') {
      const res = await fetchWithStaticFallback(
        '/api/llm/proxy',
        `${DIRECT_PROVIDER_BASES.anthropic}/models`,
        {
          provider: 'anthropic',
          endpointPath: '/models',
          method: 'GET',
          headers: {
            'x-api-key': trimmedKey,
            'anthropic-version': '2023-06-01',
          },
        },
        {
          method: 'GET',
          headers: {
            'x-api-key': trimmedKey,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
        }
      );
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const errMsg = extractUpstreamErrorMessage(errText, res.status, 'Anthropic');
        return {
          valid: false,
          models: [],
          error: errMsg,
          quota: buildFailureQuota(res.status, errMsg),
        };
      }
      const data = (await res.json()) as { data?: Array<{ id: string }> };
      const models = rankAndFilterModels(
        'anthropic',
        (data.data ?? []).map((m) => m.id),
        MAX_MODELS_PER_CONNECTOR
      );
      const finalModels =
        models.length > 0 ? models : PROVIDERS.anthropic.availableModels.map((m) => m.id);
      let quota = mergeSuccessQuota(res.headers);
      if (!hasRealNumericQuota(quota)) {
        const probeTelemetry = await probeLiveRateLimitWindow({
          kind: 'anthropic',
          provider: 'anthropic',
          baseUrl: DIRECT_PROVIDER_BASES.anthropic,
          apiKey: trimmedKey,
          model: finalModels[0] || PROVIDERS.anthropic.defaultModel,
        });
        quota = { ...quota, ...probeTelemetry };
      }
      return {
        valid: true,
        models: finalModels,
        latencyMs: Math.round(performance.now() - start),
        quota,
      };
    }

    if (
      provider === 'openai' ||
      provider === 'groq' ||
      provider === 'openrouter' ||
      provider === 'deepseek'
    ) {
      const directBase = DIRECT_PROVIDER_BASES[provider];
      const authHeaders: Record<string, string> = {
        Authorization: `Bearer ${trimmedKey}`,
      };
      if (provider === 'openrouter' && typeof window !== 'undefined') {
        authHeaders['HTTP-Referer'] = window.location.origin;
        authHeaders['X-Title'] = 'Nou AI';
      }

      const res = await fetchWithStaticFallback(
        '/api/llm/proxy',
        buildEndpointUrl(directBase, '/models'),
        {
          provider,
          endpointPath: '/models',
          method: 'GET',
          headers: authHeaders,
        },
        {
          method: 'GET',
          headers: authHeaders,
        }
      );

      if (!res.ok && shouldProbeChatCompletionFallback(res.status)) {
        const probeModel = PROVIDERS[provider].defaultModel;
        const probeBody = {
          model: probeModel,
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 1,
          stream: false,
        };
        const chatRes = await fetchWithStaticFallback(
          '/api/llm/proxy',
          buildEndpointUrl(directBase, '/chat/completions'),
          {
            provider,
            endpointPath: '/chat/completions',
            method: 'POST',
            headers: authHeaders,
            body: probeBody,
          },
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...authHeaders,
            },
            body: JSON.stringify(probeBody),
          }
        );
        if (chatRes.ok) {
          const creditTelemetry = await fetchProviderCreditBalance(provider, directBase, trimmedKey);
          return {
            valid: true,
            models: PROVIDERS[provider].availableModels.map((m) => m.id),
            latencyMs: Math.round(performance.now() - start),
            quota: mergeSuccessQuota(chatRes.headers, creditTelemetry),
          };
        }
        const chatErrText = await chatRes.text().catch(() => '');
        const errMsg = extractUpstreamErrorMessage(
          chatErrText,
          chatRes.status,
          PROVIDERS[provider].shortName
        );
        return {
          valid: false,
          models: [],
          error: errMsg,
          quota: buildFailureQuota(chatRes.status, errMsg),
        };
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const errMsg = extractUpstreamErrorMessage(
          errText,
          res.status,
          PROVIDERS[provider].shortName
        );
        return {
          valid: false,
          models: [],
          error: errMsg,
          quota: buildFailureQuota(res.status, errMsg),
        };
      }
      const [data, creditTelemetry] = await Promise.all([
        res.json() as Promise<{ data?: Array<{ id: string }> }>,
        fetchProviderCreditBalance(provider, directBase, trimmedKey),
      ]);
      const models = rankAndFilterModels(
        provider,
        (data.data ?? []).map((m) => m.id),
        MAX_MODELS_PER_CONNECTOR
      );
      const finalModels =
        models.length > 0 ? models : PROVIDERS[provider].availableModels.map((m) => m.id);
      let quota = mergeSuccessQuota(res.headers, creditTelemetry);
      if (!hasRealNumericQuota(quota)) {
        const probeTelemetry = await probeLiveRateLimitWindow({
          kind: 'openai-compatible',
          provider,
          baseUrl: directBase,
          apiKey: trimmedKey,
          model: finalModels[0] || PROVIDERS[provider].defaultModel,
          extraHeaders:
            provider === 'openrouter' && typeof window !== 'undefined'
              ? {
                  'HTTP-Referer': window.location.origin,
                  'X-Title': 'Nou AI',
                }
              : undefined,
        });
        quota = { ...quota, ...probeTelemetry };
      }
      return {
        valid: true,
        models: finalModels,
        latencyMs: Math.round(performance.now() - start),
        quota,
      };
    }

    return { valid: false, models: [], error: 'Unknown provider' };
  } catch (err: unknown) {
    return {
      valid: false,
      models: [],
      error: err instanceof Error ? err.message : 'Network error while validating key',
    };
  }
}

/**
 * Tests any user-connected provider link (Gemini / Anthropic / OpenAI-compatible HTTPS API)
 * and fetches available models + live quota telemetry.
 */
export async function testCustomEndpoint(params: {
  resolvedBaseUrl: string;
  protocol: EndpointProtocol;
  apiKey: string;
  model?: string;
}): Promise<ProviderTestResult> {
  const start = performance.now();
  const trimmedKey = params.apiKey.trim();
  if (!trimmedKey) {
    return { valid: false, models: [], error: 'API key cannot be empty.' };
  }

  try {
    const cleanBase = normalizeEndpointBaseUrl(params.resolvedBaseUrl);
    if (!cleanBase) {
      return { valid: false, models: [], error: 'Provider base URL cannot be empty.' };
    }

    if (params.protocol === 'gemini') {
      const res = await fetch(
        `${buildEndpointUrl(cleanBase, '/models')}?key=${encodeURIComponent(trimmedKey)}`
      );
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const errMsg = extractUpstreamErrorMessage(errText, res.status, 'Gemini');
        return {
          valid: false,
          models: [],
          error: errMsg,
          quota: buildFailureQuota(res.status, errMsg),
        };
      }
      const data = (await res.json()) as {
        models?: Array<{ name: string; supportedGenerationMethods?: string[] }>;
      };
      const rawModels = (data.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''));
      const models = rankAndFilterModels('gemini', rawModels, MAX_MODELS_PER_CONNECTOR);
      const finalModels =
        models.length > 0
          ? models
          : ['gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
      let quota = mergeSuccessQuota(res.headers);
      if (!hasRealNumericQuota(quota)) {
        const probeTelemetry = await probeLiveRateLimitWindow({
          kind: 'gemini',
          baseUrl: cleanBase,
          apiKey: trimmedKey,
          model: params.model?.trim() || finalModels[0],
        });
        quota = { ...quota, ...probeTelemetry };
      }
      return {
        valid: true,
        models: finalModels,
        latencyMs: Math.round(performance.now() - start),
        quota,
      };
    }

    if (params.protocol === 'anthropic') {
      const anthropicHeaders = {
        'x-api-key': trimmedKey,
        'anthropic-version': '2023-06-01',
      };
      const res = await fetchWithStaticFallback(
        '/api/llm/custom-proxy',
        buildEndpointUrl(cleanBase, '/models'),
        {
          baseUrl: cleanBase,
          endpointPath: '/models',
          method: 'GET',
          headers: anthropicHeaders,
        },
        {
          method: 'GET',
          headers: {
            ...anthropicHeaders,
            'anthropic-dangerous-direct-browser-access': 'true',
          },
        }
      );

      if (!res.ok && shouldProbeChatCompletionFallback(res.status)) {
        const probeModel = params.model?.trim() || 'claude-3-5-sonnet-latest';
        const probeBody = {
          model: probeModel,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'hi' }],
        };
        const msgRes = await fetchWithStaticFallback(
          '/api/llm/custom-proxy',
          buildEndpointUrl(cleanBase, '/messages'),
          {
            baseUrl: cleanBase,
            endpointPath: '/messages',
            method: 'POST',
            headers: anthropicHeaders,
            body: probeBody,
          },
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...anthropicHeaders,
              'anthropic-dangerous-direct-browser-access': 'true',
            },
            body: JSON.stringify(probeBody),
          }
        );
        if (msgRes.ok) {
          return {
            valid: true,
            models: [probeModel, 'claude-3-5-haiku-latest'],
            latencyMs: Math.round(performance.now() - start),
            quota: mergeSuccessQuota(msgRes.headers),
          };
        }
        const msgErrText = await msgRes.text().catch(() => '');
        const errMsg = extractUpstreamErrorMessage(msgErrText, msgRes.status, 'Anthropic');
        return {
          valid: false,
          models: [],
          error: errMsg,
          quota: buildFailureQuota(msgRes.status, errMsg),
        };
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const errMsg = extractUpstreamErrorMessage(errText, res.status, 'Anthropic');
        return {
          valid: false,
          models: [],
          error: errMsg,
          quota: buildFailureQuota(res.status, errMsg),
        };
      }
      const data = (await res.json()) as { data?: Array<{ id: string }> };
      const models = rankAndFilterModels(
        'anthropic',
        (data.data ?? []).map((m) => m.id),
        MAX_MODELS_PER_CONNECTOR
      );
      const finalModels =
        models.length > 0
          ? models
          : PROVIDERS.anthropic.availableModels.map((m) => m.id);
      let quota = mergeSuccessQuota(res.headers);
      if (!hasRealNumericQuota(quota)) {
        const probeTelemetry = await probeLiveRateLimitWindow({
          kind: 'anthropic',
          baseUrl: cleanBase,
          apiKey: trimmedKey,
          model: params.model?.trim() || finalModels[0],
        });
        quota = { ...quota, ...probeTelemetry };
      }
      return {
        valid: true,
        models: finalModels,
        latencyMs: Math.round(performance.now() - start),
        quota,
      };
    }

    const authHeaders: Record<string, string> = {
      Authorization: `Bearer ${trimmedKey}`,
    };
    if (cleanBase.includes('openrouter.ai') && typeof window !== 'undefined') {
      authHeaders['HTTP-Referer'] = window.location.origin;
      authHeaders['X-Title'] = 'Nou AI';
    }

    const res = await fetchWithStaticFallback(
      '/api/llm/custom-proxy',
      buildEndpointUrl(cleanBase, '/models'),
      {
        baseUrl: cleanBase,
        endpointPath: '/models',
        method: 'GET',
        headers: authHeaders,
      },
      {
        method: 'GET',
        headers: authHeaders,
      }
    );

    const inferredKind: ModelFamilyKind = cleanBase.includes('openai.com')
      ? 'openai'
      : cleanBase.includes('groq.com')
      ? 'groq'
      : cleanBase.includes('openrouter.ai')
      ? 'openrouter'
      : cleanBase.includes('deepseek.com')
      ? 'deepseek'
      : 'openai-compatible';

    // If GET /models is rejected with 404/405/501 by a gateway/provider, probe POST /chat/completions
    if (!res.ok && shouldProbeChatCompletionFallback(res.status)) {
      const probeModel = params.model?.trim() || 'gpt-4o-mini';
      const probeBody = {
        model: probeModel,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
        stream: false,
      };
      const chatRes = await fetchWithStaticFallback(
        '/api/llm/custom-proxy',
        buildEndpointUrl(cleanBase, '/chat/completions'),
        {
          baseUrl: cleanBase,
          endpointPath: '/chat/completions',
          method: 'POST',
          headers: authHeaders,
          body: probeBody,
        },
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
          },
          body: JSON.stringify(probeBody),
        }
      );

      if (chatRes.ok) {
        const creditTelemetry = await fetchProviderCreditBalance(
          inferredKind,
          cleanBase,
          trimmedKey
        );
        return {
          valid: true,
          models: [probeModel],
          latencyMs: Math.round(performance.now() - start),
          quota: mergeSuccessQuota(chatRes.headers, creditTelemetry),
        };
      }

      const chatErrText = await chatRes.text().catch(() => '');
      const errMsg = extractUpstreamErrorMessage(chatErrText, chatRes.status, 'Provider');
      return {
        valid: false,
        models: [],
        error: errMsg,
        quota: buildFailureQuota(chatRes.status, errMsg),
      };
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const errMsg = extractUpstreamErrorMessage(errText, res.status, 'Provider');
      return {
        valid: false,
        models: [],
        error: errMsg,
        quota: buildFailureQuota(res.status, errMsg),
      };
    }

    const [data, creditTelemetry] = await Promise.all([
      res.json() as Promise<{ data?: Array<{ id: string }> }>,
      fetchProviderCreditBalance(inferredKind, cleanBase, trimmedKey),
    ]);
    const models = rankAndFilterModels(
      inferredKind,
      (data.data ?? []).map((m) => m.id),
      MAX_MODELS_PER_CONNECTOR
    );
    let quota = mergeSuccessQuota(res.headers, creditTelemetry);
    if (!hasRealNumericQuota(quota)) {
      const probeTelemetry = await probeLiveRateLimitWindow({
        kind: 'openai-compatible',
        baseUrl: cleanBase,
        apiKey: trimmedKey,
        model: params.model?.trim() || models[0] || 'gpt-4o-mini',
        extraHeaders:
          cleanBase.includes('openrouter.ai') && typeof window !== 'undefined'
            ? {
                'HTTP-Referer': window.location.origin,
                'X-Title': 'Nou AI',
              }
            : undefined,
      });
      quota = { ...quota, ...probeTelemetry };
    }
    return {
      valid: true,
      models,
      latencyMs: Math.round(performance.now() - start),
      quota,
    };
  } catch (err: unknown) {
    return {
      valid: false,
      models: [],
      error: err instanceof Error ? err.message : 'Unable to connect to provider endpoint.',
    };
  }
}

export function attachmentsHaveImages(attachments: Attachment[]): boolean {
  return attachments.some((a) => a.kind === 'image');
}

export interface ImageProviderEndpoint {
  id: string;
  label: string;
  baseUrl: string;
  apiKey: string;
}

const GEMINI_IMAGE_MODELS = [
  'gemini-2.5-flash-image',
  'gemini-3.1-flash-image-preview',
  'gemini-3.1-flash-image',
  'gemini-3.1-flash-lite-image',
  'gemini-nano-banana-2.1',
] as const;

export async function generateWorkspaceImage(params: {
  prompt: string;
  byokGeminiKey?: string;
  allowServerOwnerGemini?: boolean;
  openaiEndpoints?: ImageProviderEndpoint[];
  signal?: AbortSignal;
}): Promise<{
  images: Array<{ dataUrl: string; mimeType: string }>;
  text: string;
  providerUsed: string;
  modelUsed: string;
  failoverNotice?: FailoverNotice;
  groundingSources: GroundingSource[];
}> {
  let lastErrorMessage = 'Image generation failed.';
  let firstAttempt: { provider: string; model: string; reason: string } | null = null;

  // 1. Try backend Gemini image route when server key or BYOK Gemini key is present
  if (params.allowServerOwnerGemini || params.byokGeminiKey) {
    try {
      const idToken = await getFirebaseIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
      if (params.byokGeminiKey) headers['x-gemini-api-key'] = params.byokGeminiKey;

      const res = await fetch('/api/gemini/generate-image', {
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: params.prompt }),
        signal: params.signal,
      });

      const ct = res.headers.get('content-type') || '';
      const isStaticHost = res.status === 404 || ct.includes('text/html');
      if (res.ok && !isStaticHost) {
        const data = (await res.json()) as {
          images?: Array<{ dataUrl: string; mimeType: string }>;
          text?: string;
          modelUsed?: string;
          groundingSources?: GroundingSource[];
        };
        if (data.images && data.images.length > 0) {
          return {
            images: data.images,
            text: data.text ?? '',
            providerUsed: params.allowServerOwnerGemini ? 'gemini-server' : 'gemini',
            modelUsed: data.modelUsed || GEMINI_IMAGE_MODELS[0],
            groundingSources: data.groundingSources ?? [],
          };
        }
      } else if (!isStaticHost) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
        lastErrorMessage = errJson?.error || `Gemini image returned HTTP ${res.status}`;
        firstAttempt = {
          provider: params.allowServerOwnerGemini ? 'gemini-server' : 'gemini',
          model: GEMINI_IMAGE_MODELS[0],
          reason: describeFailoverReason('Gemini Image', res.status, lastErrorMessage),
        };
      }
    } catch (err: unknown) {
      if (params.signal?.aborted) throw err;
      lastErrorMessage = err instanceof Error ? err.message : lastErrorMessage;
    }
  }

  // 2. Direct client Gemini image model cascade (static host or server fallback)
  if (params.byokGeminiKey) {
    for (const modelId of GEMINI_IMAGE_MODELS) {
      try {
        const directRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            modelId
          )}:generateContent?key=${encodeURIComponent(params.byokGeminiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: params.prompt }] }],
              generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
            }),
            signal: params.signal,
          }
        );

        if (!directRes.ok) {
          const errText = await directRes.text().catch(() => directRes.statusText);
          lastErrorMessage = extractUpstreamErrorMessage(errText, directRes.status, 'Gemini');
          if (!firstAttempt) {
            firstAttempt = {
              provider: 'gemini',
              model: modelId,
              reason: describeFailoverReason('Gemini', directRes.status, lastErrorMessage),
            };
          }
          continue;
        }

        const directJson = (await directRes.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{ text?: string; inlineData?: { data?: string; mimeType?: string } }>;
            };
          }>;
        };
        const parts = directJson.candidates?.[0]?.content?.parts ?? [];
        const images: Array<{ dataUrl: string; mimeType: string }> = [];
        const texts: string[] = [];
        for (const p of parts) {
          if (p.inlineData?.data) {
            const mime = p.inlineData.mimeType || 'image/png';
            images.push({ mimeType: mime, dataUrl: `data:${mime};base64,${p.inlineData.data}` });
          } else if (p.text) {
            texts.push(p.text);
          }
        }
        if (images.length > 0) {
          return {
            images,
            text: texts.join('\n').trim(),
            providerUsed: 'gemini',
            modelUsed: modelId,
            failoverNotice: firstAttempt
              ? {
                  fromProvider: firstAttempt.provider,
                  fromModel: firstAttempt.model,
                  toProvider: 'gemini',
                  toModel: modelId,
                  reason: firstAttempt.reason,
                }
              : undefined,
            groundingSources: [],
          };
        }
      } catch (err: unknown) {
        if (params.signal?.aborted) throw err;
        lastErrorMessage = err instanceof Error ? err.message : lastErrorMessage;
      }
    }
  }

  // 3. Cross-provider fallback to connected OpenAI / OpenAI-compatible image endpoints
  for (const ep of params.openaiEndpoints ?? []) {
    const cleanBase = normalizeEndpointBaseUrl(ep.baseUrl);
    if (!cleanBase || !ep.apiKey.trim()) continue;
    for (const imgModel of ['gpt-image-1', 'dall-e-3']) {
      try {
        const body = {
          model: imgModel,
          prompt: params.prompt,
          n: 1,
          size: '1024x1024',
          ...(imgModel === 'dall-e-3' ? { response_format: 'b64_json' } : {}),
        };
        const headers = { Authorization: `Bearer ${ep.apiKey.trim()}` };
        const res = await fetchWithStaticFallback(
          '/api/llm/custom-proxy',
          buildEndpointUrl(cleanBase, '/images/generations'),
          {
            baseUrl: cleanBase,
            endpointPath: '/images/generations',
            method: 'POST',
            headers,
            body,
          },
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...headers,
            },
            body: JSON.stringify(body),
            signal: params.signal,
          }
        );

        if (!res.ok) {
          const errText = await res.text().catch(() => res.statusText);
          lastErrorMessage = extractUpstreamErrorMessage(errText, res.status, ep.label);
          if (!firstAttempt) {
            firstAttempt = {
              provider: ep.id,
              model: imgModel,
              reason: describeFailoverReason(ep.label, res.status, lastErrorMessage),
            };
          }
          continue;
        }

        const data = (await res.json()) as {
          data?: Array<{ b64_json?: string; url?: string }>;
        };
        const firstImg = data.data?.[0];
        const dataUrl = firstImg?.b64_json
          ? `data:image/png;base64,${firstImg.b64_json}`
          : firstImg?.url;
        if (dataUrl) {
          return {
            images: [{ dataUrl, mimeType: 'image/png' }],
            text: '',
            providerUsed: ep.id,
            modelUsed: imgModel,
            failoverNotice: firstAttempt
              ? {
                  fromProvider: firstAttempt.provider,
                  fromModel: firstAttempt.model,
                  toProvider: ep.id,
                  toModel: imgModel,
                  reason: firstAttempt.reason,
                }
              : undefined,
            groundingSources: [],
          };
        }
      } catch (err: unknown) {
        if (params.signal?.aborted) throw err;
        lastErrorMessage = err instanceof Error ? err.message : lastErrorMessage;
      }
    }
  }

  throw new Error(lastErrorMessage);
}

export async function generateWorkspaceVideo(params: {
  prompt: string;
  duration?: '4s' | '6s' | '8s';
  aspectRatio?: '16:9' | '9:16' | '1:1';
  byokGeminiKey?: string;
  signal?: AbortSignal;
}): Promise<{
  videoDataUrl: string;
  mimeType: string;
  modelUsed: string;
  summary: string;
}> {
  const idToken = await getFirebaseIdToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  if (params.byokGeminiKey) headers['x-gemini-api-key'] = params.byokGeminiKey;

  const res = await fetch('/api/gemini/generate-video', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      prompt: params.prompt,
      duration: params.duration || '8s',
      aspectRatio: params.aspectRatio || '16:9',
    }),
    signal: params.signal,
  });

  const ct = res.headers.get('content-type') || '';
  if (res.status === 404 || ct.includes('text/html')) {
    throw new Error(
      'Video generation requires an active backend server endpoint (/api/gemini/generate-video).'
    );
  }

  if (!res.ok) {
    const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errJson?.error || `Video generation returned HTTP ${res.status}`);
  }

  return (await res.json()) as {
    videoDataUrl: string;
    mimeType: string;
    modelUsed: string;
    summary: string;
  };
}

