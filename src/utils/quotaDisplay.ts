import type { QuotaStatus } from '../types/index.ts';
import { formatCompactTokens } from './contextGuard.ts';

export interface QuotaTelemetry {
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

export interface QuotaDisplaySummary {
  primaryText: string;
  mobileText: string;
  badgeText: string;
  tone: 'emerald' | 'amber' | 'rose' | 'neutral';
  tooltip: string;
}

function parseFiniteNonNegativeInt(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.floor(parsed);
}

/**
 * Extracts real provider rate-limit headers from direct or proxied upstream responses.
 */
export function parseRateLimitHeaders(headers: Pick<Headers, 'get'>): Partial<QuotaTelemetry> {
  const remTokens =
    parseFiniteNonNegativeInt(headers.get('x-nou-rl-remaining-tokens')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-remaining-tokens')) ??
    parseFiniteNonNegativeInt(headers.get('anthropic-ratelimit-tokens-remaining')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-remaining-tokens-minute')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-remaining-tokens-month'));

  const limitTokens =
    parseFiniteNonNegativeInt(headers.get('x-nou-rl-limit-tokens')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-limit-tokens')) ??
    parseFiniteNonNegativeInt(headers.get('anthropic-ratelimit-tokens-limit')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-limit-tokens-minute')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-limit-tokens-month'));

  const remRequests =
    parseFiniteNonNegativeInt(headers.get('x-nou-rl-remaining-requests')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-remaining-requests')) ??
    parseFiniteNonNegativeInt(headers.get('anthropic-ratelimit-requests-remaining')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-remaining-requests-minute')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-remaining-requests-day'));

  const limitRequests =
    parseFiniteNonNegativeInt(headers.get('x-nou-rl-limit-requests')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-limit-requests')) ??
    parseFiniteNonNegativeInt(headers.get('anthropic-ratelimit-requests-limit')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-limit-requests-minute')) ??
    parseFiniteNonNegativeInt(headers.get('x-ratelimit-limit-requests-day'));

  if (
    remTokens === undefined &&
    limitTokens === undefined &&
    remRequests === undefined &&
    limitRequests === undefined
  ) {
    return {};
  }

  const isLimitZero = remTokens === 0 || remRequests === 0;
  return {
    ...(remTokens !== undefined ? { realRateLimitRemainingTokens: remTokens } : {}),
    ...(limitTokens !== undefined ? { realRateLimitLimitTokens: limitTokens } : {}),
    ...(remRequests !== undefined ? { realRateLimitRemainingRequests: remRequests } : {}),
    ...(limitRequests !== undefined ? { realRateLimitLimitRequests: limitRequests } : {}),
    quotaStatus: isLimitZero ? 'rate_limited' : 'active',
    quotaUpdatedAt: Date.now(),
  };
}

/**
 * Classifies an HTTP status and provider error string into a real quota state.
 */
export function classifyQuotaError(
  status: number,
  errorMessage: string
): { status: QuotaStatus; isBillingExhausted: boolean; isRateLimited: boolean; summary: string } {
  const lower = (errorMessage || '').toLowerCase();
  const isBillingExhausted =
    status === 402 ||
    lower.includes('insufficient_quota') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('credit balance is too low') ||
    lower.includes('insufficient credits') ||
    lower.includes('billing') ||
    lower.includes('payment required') ||
    lower.includes('limit: 0') ||
    lower.includes('resource_exhausted');

  const isRateLimited =
    !isBillingExhausted &&
    (status === 429 || lower.includes('rate limit') || lower.includes('too many requests'));

  if (isBillingExhausted) {
    return {
      status: 'exhausted',
      isBillingExhausted: true,
      isRateLimited: false,
      summary: 'Credits or free quota exhausted (0 left)',
    };
  }

  if (isRateLimited) {
    return {
      status: 'rate_limited',
      isBillingExhausted: false,
      isRateLimited: true,
      summary: 'Rate limit reached (retry or switch provider)',
    };
  }

  return {
    status: 'unknown',
    isBillingExhausted: false,
    isRateLimited: false,
    summary: errorMessage || `HTTP ${status}`,
  };
}

export function formatRealCreditsUsd(usd: number): string {
  if (usd <= 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function hasRealNumericQuota(t?: Partial<QuotaTelemetry> | null): boolean {
  if (!t) return false;
  return (
    typeof t.realCreditsUsd === 'number' ||
    typeof t.realRateLimitRemainingTokens === 'number' ||
    typeof t.realRateLimitRemainingRequests === 'number'
  );
}

/**
 * Builds truthful quota/credits text for header & API key cards.
 * Never fabricates arbitrary 500K / 50.24M remaining numbers.
 */
export function formatProviderQuotaSummary(input: {
  providerId?: string;
  providerLabel: string;
  usedTokens: number;
  quotaStatus?: QuotaStatus;
  quotaMessage?: string;
  realCreditsUsd?: number;
  realRateLimitRemainingTokens?: number;
  realRateLimitLimitTokens?: number;
  realRateLimitRemainingRequests?: number;
  realRateLimitLimitRequests?: number;
}): QuotaDisplaySummary {
  const {
    providerId,
    providerLabel,
    usedTokens,
    quotaStatus,
    quotaMessage,
    realCreditsUsd,
    realRateLimitRemainingTokens,
    realRateLimitLimitTokens,
    realRateLimitRemainingRequests,
    realRateLimitLimitRequests,
  } = input;

  if (quotaStatus === 'exhausted') {
    const balanceHint =
      typeof realCreditsUsd === 'number' ? ` · ${formatRealCreditsUsd(realCreditsUsd)} left` : ' · 0 left';
    return {
      primaryText: `Exhausted${balanceHint}`,
      mobileText: '0 left',
      badgeText: `Quota Exhausted${balanceHint}`,
      tone: 'rose',
      tooltip: `${providerLabel}: ${quotaMessage || 'Credits or quota exhausted (0 remaining).'}`,
    };
  }

  if (quotaStatus === 'rate_limited') {
    return {
      primaryText: 'Rate Limit (0 left)',
      mobileText: 'Limit hit',
      badgeText: 'Rate Limit Reached',
      tone: 'amber',
      tooltip: `${providerLabel}: ${quotaMessage || 'Rate limit reached. Retry shortly or switch provider.'}`,
    };
  }

  if (typeof realCreditsUsd === 'number') {
    const formattedUsd = formatRealCreditsUsd(realCreditsUsd);
    const isZero = realCreditsUsd <= 0;
    return {
      primaryText: `Remaining: ${formattedUsd}`,
      mobileText: formattedUsd,
      badgeText: `${formattedUsd} credits left`,
      tone: isZero ? 'rose' : 'emerald',
      tooltip: `${providerLabel} live account balance: ${formattedUsd} remaining (Session used: ${formatCompactTokens(usedTokens)} tokens).`,
    };
  }

  if (typeof realRateLimitRemainingTokens === 'number') {
    const remStr = formatCompactTokens(realRateLimitRemainingTokens);
    const limStr =
      typeof realRateLimitLimitTokens === 'number' && realRateLimitLimitTokens > 0
        ? ` / ${formatCompactTokens(realRateLimitLimitTokens)}`
        : '';
    return {
      primaryText: `Remaining: ${remStr}${limStr} tok`,
      mobileText: `${remStr} left`,
      badgeText: `${remStr}${limStr} tok window left`,
      tone: realRateLimitRemainingTokens === 0 ? 'rose' : 'emerald',
      tooltip: `${providerLabel} live rate-limit window: ${remStr}${limStr} tokens remaining.`,
    };
  }

  if (typeof realRateLimitRemainingRequests === 'number') {
    const limReqStr =
      typeof realRateLimitLimitRequests === 'number' && realRateLimitLimitRequests > 0
        ? ` / ${realRateLimitLimitRequests}`
        : '';
    return {
      primaryText: `Remaining: ${realRateLimitRemainingRequests}${limReqStr} req`,
      mobileText: `${realRateLimitRemainingRequests} req`,
      badgeText: `${realRateLimitRemainingRequests}${limReqStr} req window left`,
      tone: realRateLimitRemainingRequests === 0 ? 'rose' : 'emerald',
      tooltip: `${providerLabel} live request limit: ${realRateLimitRemainingRequests}${limReqStr} requests remaining in current window.`,
    };
  }

  const isGeminiFamily =
    providerId === 'gemini' ||
    providerId === 'gemini-server' ||
    providerLabel.toLowerCase().includes('gemini');

  if (isGeminiFamily) {
    return {
      primaryText: 'Remaining: Check AI Studio',
      mobileText: 'AI Studio',
      badgeText: 'View Quota in AI Studio',
      tone: quotaStatus === 'active' ? 'emerald' : 'neutral',
      tooltip: `${providerLabel}: Google Gemini API does not include remaining balance or daily quota in API responses. Click to view or test keys, check Google AI Studio (aistudio.google.com/usage), or connect OpenRouter/DeepSeek/OpenAI/Groq for live remaining counts.`,
    };
  }

  return {
    primaryText: 'Remaining: Click to Sync',
    mobileText: 'Sync Quota',
    badgeText: 'Click Test to read live limit',
    tone: quotaStatus === 'active' ? 'emerald' : 'neutral',
    tooltip: `${providerLabel}: Click Test Connection or send a message to read live remaining balance or rate-limit headers from your provider.`,
  };
}
