import type { ChatMessage, ProviderId } from '../types/index.ts';
import { isModelUnavailableError } from './modelResolver.ts';

export interface TokenCostSummary {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedUsd: number;
}

export interface TokenBudgetStatus {
  usedTokens: number;
  allowanceTokens: number;
  remainingTokens: number;
  percentUsed: number;
}

/**
 * Estimates approximate token count using standard 4-chars-per-token heuristic
 * plus attachment overhead.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function estimateMessageTokens(message: ChatMessage): number {
  let tokens = estimateTokens(message.content) + 4;
  if (message.attachments && message.attachments.length > 0) {
    for (const att of message.attachments) {
      if (att.extractedText) {
        tokens += estimateTokens(att.extractedText);
      }
      if (att.kind === 'image') {
        tokens += 258;
      }
    }
  }
  return tokens;
}

export function estimateConversationCost(
  messages: ChatMessage[],
  inputCostPer1M = 0.05,
  outputCostPer1M = 0.2
): TokenCostSummary {
  let inputTokens = 0;
  let outputTokens = 0;

  for (const msg of messages) {
    const t = estimateMessageTokens(msg);
    if (msg.role === 'assistant') {
      outputTokens += msg.tokenUsage?.outputTokens ?? t;
    } else {
      inputTokens += msg.tokenUsage?.inputTokens ?? t;
    }
  }

  const totalTokens = inputTokens + outputTokens;
  const estimatedUsd =
    (inputTokens / 1_000_000) * inputCostPer1M +
    (outputTokens / 1_000_000) * outputCostPer1M;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    estimatedUsd,
  };
}

/**
 * Computes tokens used and tokens remaining against a provider/workspace allowance.
 */
export function calculateTokenBudget(
  usedTokens: number,
  allowanceTokens: number
): TokenBudgetStatus {
  const safeAllowance = Math.max(0, allowanceTokens);
  const safeUsed = Math.max(0, usedTokens);
  const remainingTokens = Math.max(0, safeAllowance - safeUsed);
  const percentUsed =
    safeAllowance > 0 ? Math.min(100, Math.round((safeUsed / safeAllowance) * 100)) : 0;

  return {
    usedTokens: safeUsed,
    allowanceTokens: safeAllowance,
    remainingTokens,
    percentUsed,
  };
}

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(2).replace(/\.00$/, '')}M`;
  }
  if (tokens >= 10_000) {
    return `${(tokens / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return tokens.toLocaleString();
}

export interface ContextGuardResult {
  trimmedMessages: ChatMessage[];
  wasTrimmed: boolean;
  droppedCount: number;
  summaryNote: string | null;
}

/**
 * Guards against context window overflow on smaller fallback models by preserving
 * recent turns and condensing older messages.
 */
export function guardContextWindow(
  messages: ChatMessage[],
  systemPrompt: string,
  maxContextTokens: number,
  reservedOutputTokens = 2048
): ContextGuardResult {
  const budget = Math.max(
    1024,
    maxContextTokens - reservedOutputTokens - estimateTokens(systemPrompt)
  );
  if (messages.length === 0) {
    return { trimmedMessages: [], wasTrimmed: false, droppedCount: 0, summaryNote: null };
  }

  const msgTokens = messages.map((m) => estimateMessageTokens(m));
  const total = msgTokens.reduce((sum, n) => sum + n, 0);

  if (total <= budget) {
    return { trimmedMessages: messages, wasTrimmed: false, droppedCount: 0, summaryNote: null };
  }

  const keptIndices = new Set<number>();
  let usedTokens = 0;
  const summaryOverhead = 140;

  for (let i = messages.length - 1; i >= 0; i--) {
    const cost = msgTokens[i];
    if (keptIndices.size === 0 || usedTokens + cost + summaryOverhead <= budget) {
      keptIndices.add(i);
      usedTokens += cost;
    } else {
      break;
    }
  }

  const droppedMessages = messages.filter((_, idx) => !keptIndices.has(idx));
  const keptMessages = messages.filter((_, idx) => keptIndices.has(idx));

  if (droppedMessages.length === 0) {
    return { trimmedMessages: keptMessages, wasTrimmed: false, droppedCount: 0, summaryNote: null };
  }

  const topicSnippets = droppedMessages
    .filter((m) => m.role === 'user')
    .slice(0, 3)
    .map((m) => m.content.replace(/\s+/g, ' ').trim().slice(0, 90))
    .filter(Boolean);

  const summaryNote = `[Context Window Guard: Condensed ${droppedMessages.length} earlier message(s) to fit fallback model window. Earlier topics: ${
    topicSnippets.length > 0 ? topicSnippets.join(' | ') : 'previous discussion'
  }]`;

  return {
    trimmedMessages: keptMessages,
    wasTrimmed: true,
    droppedCount: droppedMessages.length,
    summaryNote,
  };
}

export function shouldFailoverStatus(status: number, errorMessage = ''): boolean {
  if (
    status === 429 ||
    status === 402 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 529
  ) {
    return true;
  }
  if (isModelUnavailableError(status, errorMessage)) {
    return true;
  }
  const normalized = errorMessage.toLowerCase();
  if (
    status === 403 &&
    !normalized.includes('invalid api key') &&
    !normalized.includes('incorrect api key')
  ) {
    return true;
  }
  return (
    normalized.includes('rate limit') ||
    normalized.includes('quota') ||
    normalized.includes('limit: 0') ||
    normalized.includes('resource_exhausted') ||
    normalized.includes('insufficient') ||
    normalized.includes('credit') ||
    normalized.includes('balance') ||
    normalized.includes('billing') ||
    normalized.includes('payment') ||
    normalized.includes('exceeded') ||
    normalized.includes('tier') ||
    normalized.includes('upgrade') ||
    normalized.includes('not enabled') ||
    normalized.includes('overloaded') ||
    normalized.includes('context length') ||
    normalized.includes('maximum context') ||
    normalized.includes('too many requests') ||
    normalized.includes('no response text')
  );
}

export function describeFailoverReason(
  providerName: string,
  status: number,
  errorMessage = ''
): string {
  const lower = errorMessage.toLowerCase();
  if (isModelUnavailableError(status, errorMessage)) {
    return `${providerName} model unavailable`;
  }
  if (
    status === 402 ||
    lower.includes('credit') ||
    lower.includes('insufficient') ||
    lower.includes('balance') ||
    lower.includes('billing') ||
    lower.includes('payment') ||
    lower.includes('limit: 0')
  ) {
    return `${providerName} credits/quota exhausted`;
  }
  if (
    status === 429 ||
    lower.includes('quota') ||
    lower.includes('rate') ||
    lower.includes('resource_exhausted')
  ) {
    return `${providerName} quota limit`;
  }
  if (status === 403) {
    return `${providerName} plan/access limit`;
  }
  if (status === 503 || status === 529 || lower.includes('overloaded')) {
    return `${providerName} overloaded`;
  }
  if (lower.includes('context')) {
    return `${providerName} context limit`;
  }
  return `${providerName} unavailable (${status || 'network'})`;
}

export function sanitizeFilenamePart(input: string, fallback = 'Workspace'): string {
  const cleaned = input
    .trim()
    .replace(/[^a-zA-Z0-9\s_-]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 40) || fallback;
}

export function formatDriveFileName(
  chatTopic: string,
  cleanFileName: string,
  extension: string,
  date: Date = new Date()
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());

  const topicPart = sanitizeFilenamePart(chatTopic, 'Chat');
  const baseNameWithoutExt = cleanFileName.replace(/\.[^/.]+$/, '');
  const namePart = sanitizeFilenamePart(baseNameWithoutExt, 'File');
  const ext = extension.replace(/^\./, '').toLowerCase() || 'txt';

  return `${yyyy}-${mm}-${dd}_${hh}-${min}_${topicPart}_${namePart}.${ext}`;
}

export function formatCurrencyUsd(usd: number): string {
  if (usd < 0.0001) return '<$0.0001';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

export const PROVIDER_FAILOVER_ORDER_DEFAULT: ProviderId[] = [
  'gemini-server',
  'gemini',
  'groq',
  'openai',
  'anthropic',
  'openrouter',
  'deepseek',
];
