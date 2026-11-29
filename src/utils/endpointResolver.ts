import type { EndpointProtocol } from '../types';

export interface ResolvedProviderLink {
  valid: boolean;
  name: string;
  resolvedBaseUrl: string;
  protocol: EndpointProtocol;
  suggestedModel: string;
  error?: string;
}

const KNOWN_PORTALS: Array<{
  match: (host: string) => boolean;
  name: string;
  resolvedBaseUrl: string;
  protocol: EndpointProtocol;
  suggestedModel: string;
}> = [
  {
    match: (h) =>
      h.includes('aistudio.google.com') ||
      h.includes('makersuite.google.com') ||
      h.includes('generativelanguage.googleapis.com'),
    name: 'Google AI Studio (Gemini)',
    resolvedBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    protocol: 'gemini',
    suggestedModel: 'gemini-3.1-flash-lite',
  },
  {
    match: (h) => h.includes('openai.com'),
    name: 'OpenAI',
    resolvedBaseUrl: 'https://api.openai.com/v1',
    protocol: 'openai-compatible',
    suggestedModel: 'gpt-4o-mini',
  },
  {
    match: (h) => h.includes('anthropic.com'),
    name: 'Anthropic (Claude)',
    resolvedBaseUrl: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
    suggestedModel: 'claude-3-5-sonnet-latest',
  },
  {
    match: (h) => h.includes('groq.com'),
    name: 'Groq Cloud',
    resolvedBaseUrl: 'https://api.groq.com/openai/v1',
    protocol: 'openai-compatible',
    suggestedModel: 'llama-3.3-70b-versatile',
  },
  {
    match: (h) => h.includes('openrouter.ai'),
    name: 'OpenRouter',
    resolvedBaseUrl: 'https://openrouter.ai/api/v1',
    protocol: 'openai-compatible',
    suggestedModel: 'google/gemini-2.5-flash',
  },
  {
    match: (h) => h.includes('deepseek.com'),
    name: 'DeepSeek',
    resolvedBaseUrl: 'https://api.deepseek.com/v1',
    protocol: 'openai-compatible',
    suggestedModel: 'deepseek-chat',
  },
  {
    match: (h) => h.includes('mistral.ai'),
    name: 'Mistral AI',
    resolvedBaseUrl: 'https://api.mistral.ai/v1',
    protocol: 'openai-compatible',
    suggestedModel: 'mistral-small-latest',
  },
  {
    match: (h) => h.includes('together.xyz') || h.includes('together.ai'),
    name: 'Together AI',
    resolvedBaseUrl: 'https://api.together.xyz/v1',
    protocol: 'openai-compatible',
    suggestedModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
  },
  {
    match: (h) => h === 'x.ai' || h.endsWith('.x.ai'),
    name: 'xAI (Grok)',
    resolvedBaseUrl: 'https://api.x.ai/v1',
    protocol: 'openai-compatible',
    suggestedModel: 'grok-2-latest',
  },
  {
    match: (h) => h.includes('perplexity.ai'),
    name: 'Perplexity Sonar',
    resolvedBaseUrl: 'https://api.perplexity.ai',
    protocol: 'openai-compatible',
    suggestedModel: 'sonar',
  },
  {
    match: (h) => h.includes('fireworks.ai'),
    name: 'Fireworks AI',
    resolvedBaseUrl: 'https://api.fireworks.ai/inference/v1',
    protocol: 'openai-compatible',
    suggestedModel: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
  },
  {
    match: (h) => h.includes('cerebras.ai'),
    name: 'Cerebras',
    resolvedBaseUrl: 'https://api.cerebras.ai/v1',
    protocol: 'openai-compatible',
    suggestedModel: 'llama-3.3-70b',
  },
];

function isBlockedPrivateHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '::1' ||
    lower === '0.0.0.0'
  ) {
    return true;
  }
  // Block raw IPv4 private/loopback/link-local/CGNAT literals
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(lower)) {
    const parts = lower.split('.').map(Number);
    const [a, b] = parts;
    if (
      a === 127 ||
      a === 10 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves any user-pasted provider portal URL or API base URL (such as
 * `aistudio.google.com`, `https://api.mistral.ai/v1`, or `https://api.together.xyz/v1`)
 * into a safe, normalized HTTPS API endpoint and protocol.
 */
export function resolveProviderLink(rawInput: string): ResolvedProviderLink {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      name: '',
      resolvedBaseUrl: '',
      protocol: 'openai-compatible',
      suggestedModel: '',
      error: 'Enter a provider link or API base URL.',
    };
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return {
      valid: false,
      name: '',
      resolvedBaseUrl: '',
      protocol: 'openai-compatible',
      suggestedModel: '',
      error: 'Enter a valid URL such as aistudio.google.com or https://api.openai.com/v1.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      name: '',
      resolvedBaseUrl: '',
      protocol: 'openai-compatible',
      suggestedModel: '',
      error: 'Only HTTPS provider URLs are permitted for API key security.',
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname.includes('.') || isBlockedPrivateHostname(hostname)) {
    return {
      valid: false,
      name: '',
      resolvedBaseUrl: '',
      protocol: 'openai-compatible',
      suggestedModel: '',
      error: 'Private, loopback, and local network addresses are not permitted.',
    };
  }

  const portalMatch = KNOWN_PORTALS.find((p) => p.match(hostname));
  if (portalMatch) {
    return {
      valid: true,
      name: portalMatch.name,
      resolvedBaseUrl: portalMatch.resolvedBaseUrl,
      protocol: portalMatch.protocol,
      suggestedModel: portalMatch.suggestedModel,
    };
  }

  // Generic OpenAI-compatible HTTPS endpoint: preserve path cleanly (strip trailing slash)
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const resolvedBaseUrl = `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`;
  const friendlyHost = hostname.replace(/^api\./, '').split('.')[0] || hostname;
  const titleName = friendlyHost.charAt(0).toUpperCase() + friendlyHost.slice(1);

  return {
    valid: true,
    name: `${titleName} API`,
    resolvedBaseUrl,
    protocol: 'openai-compatible',
    suggestedModel: 'gpt-4o-mini',
  };
}

export const QUICK_PROVIDER_LINKS = [
  { label: 'aistudio.google.com', url: 'https://aistudio.google.com' },
  { label: 'api.openai.com', url: 'https://api.openai.com/v1' },
  { label: 'console.anthropic.com', url: 'https://console.anthropic.com' },
  { label: 'console.groq.com', url: 'https://console.groq.com' },
  { label: 'api.mistral.ai', url: 'https://api.mistral.ai/v1' },
  { label: 'api.together.xyz', url: 'https://api.together.xyz/v1' },
  { label: 'api.x.ai', url: 'https://api.x.ai/v1' },
  { label: 'openrouter.ai', url: 'https://openrouter.ai/api/v1' },
] as const;
