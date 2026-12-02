import type { EndpointProtocol } from '../types/index.ts';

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
    suggestedModel: 'gemini-3.8-flash',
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
    suggestedModel: 'anthropic/claude-3.5-sonnet',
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
 * Normalizes an API base URL by trimming trailing slashes, stripping accidental
 * action endpoints (/models, /chat/completions, /messages), and collapsing
 * duplicate version segments (e.g. /v1/v1 -> /v1).
 */
export function normalizeEndpointBaseUrl(rawBaseUrl: string): string {
  let clean = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!clean) return '';

  // Strip accidental trailing action paths if a user pasted a full endpoint URL
  clean = clean.replace(
    /\/(?:chat\/completions|completions|models|messages)(?:\/)?$/i,
    ''
  );
  clean = clean.replace(/\/+$/, '');

  // Collapse accidental duplicate version segments like /v1/v1 or /v1beta/v1beta
  clean = clean.replace(/(\/v\d+(?:beta|alpha)?)\1+$/i, '$1');

  return clean;
}

/**
 * Safely joins a normalized API base URL and an endpoint path (such as /models
 * or /chat/completions) without creating duplicate slashes or duplicate /v1 segments.
 */
export function buildEndpointUrl(baseUrl: string, endpointPath: string): string {
  const cleanBase = normalizeEndpointBaseUrl(baseUrl);
  let cleanPath = endpointPath.trim();
  if (!cleanPath.startsWith('/')) {
    cleanPath = `/${cleanPath}`;
  }
  cleanPath = cleanPath.replace(/\/{2,}/g, '/');

  if (/\/v1$/i.test(cleanBase) && /^\/v1\//i.test(cleanPath)) {
    cleanPath = cleanPath.slice(3);
  }
  return `${cleanBase}${cleanPath}`;
}

/**
 * Determines whether a frontend proxy call (/api/llm/proxy or /api/llm/custom-proxy)
 * was rejected by a static host / CDN (GitHub Pages, Nginx, file managers) rather than
 * handled by the Nou AI Node backend proxy. Static hosts commonly respond with 404, 405,
 * 501, or HTML fallback pages when receiving POST /api/* requests.
 */
export function shouldFallbackFromStaticProxy(
  status: number,
  contentType: string,
  hasProxyMarkerHeader: boolean
): boolean {
  if (hasProxyMarkerHeader) {
    return false;
  }
  const lowerCt = (contentType || '').toLowerCase();
  return (
    status === 404 ||
    status === 405 ||
    status === 501 ||
    lowerCt.includes('text/html')
  );
}

/**
 * Returns true when GET /models is unsupported by an OpenAI-compatible gateway
 * (404/405/501), signaling that a minimal POST /chat/completions probe should run next.
 */
export function shouldProbeChatCompletionFallback(status: number): boolean {
  return status === 404 || status === 405 || status === 501;
}

/**
 * Extracts a readable error string from upstream provider responses (including nested
 * OpenAI `{ error: { message } }` JSON payloads or plain/HTML error responses).
 */
export function extractUpstreamErrorMessage(
  rawBody: string,
  status: number,
  fallbackLabel = 'Provider'
): string {
  const trimmed = rawBody.trim();
  let parsedMessage = '';

  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const nestedErr = parsed.error;
      if (typeof nestedErr === 'string' && nestedErr.trim()) {
        parsedMessage = nestedErr.trim();
      } else if (nestedErr && typeof nestedErr === 'object') {
        const msg = (nestedErr as Record<string, unknown>).message;
        if (typeof msg === 'string' && msg.trim()) {
          parsedMessage = msg.trim();
        }
      }
      if (!parsedMessage && typeof parsed.message === 'string' && parsed.message.trim()) {
        parsedMessage = parsed.message.trim();
      }
      if (!parsedMessage && typeof parsed.detail === 'string' && parsed.detail.trim()) {
        parsedMessage = parsed.detail.trim();
      }
    } catch {
      // Not JSON — ignore HTML pages and keep concise plain-text errors
      if (!trimmed.startsWith('<') && !trimmed.toLowerCase().includes('<!doctype')) {
        parsedMessage = trimmed.slice(0, 260);
      }
    }
  }

  if (parsedMessage) {
    return parsedMessage;
  }

  if (status === 401) {
    return `${fallbackLabel} rejected the API key (HTTP 401 Unauthorized). Check your key and try again.`;
  }
  if (status === 403) {
    return `${fallbackLabel} denied access (HTTP 403 Forbidden). Check key permissions or account billing.`;
  }
  if (status === 405) {
    return `${fallbackLabel} returned HTTP 405 (Method Not Allowed). Verify the base URL path (e.g. https://api.openai.com/v1) or use Save Key.`;
  }
  if (status === 429) {
    return `${fallbackLabel} returned HTTP 429 (Rate limit or quota exceeded).`;
  }
  return `${fallbackLabel} returned HTTP ${status}. Verify link & key.`;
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

  // Generic OpenAI-compatible HTTPS endpoint: preserve path cleanly (strip trailing slash/action paths)
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const resolvedBaseUrl = normalizeEndpointBaseUrl(
    `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`
  );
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

export interface ProviderApiKeyGuide {
  providerName: string;
  keyPageUrl: string;
  keyPageLabel: string;
  steps: string[];
}

export function getProviderApiKeyGuide(rawInput: string): ProviderApiKeyGuide {
  const resolved = resolveProviderLink(rawInput);
  const name = resolved.valid ? resolved.name : 'AI Provider';
  const normalized = rawInput.toLowerCase();

  if (
    normalized.includes('aistudio.google.com') ||
    normalized.includes('makersuite.google.com') ||
    normalized.includes('generativelanguage.googleapis.com')
  ) {
    return {
      providerName: 'Google AI Studio (Gemini)',
      keyPageUrl: 'https://aistudio.google.com/apikey',
      keyPageLabel: 'aistudio.google.com/apikey',
      steps: [
        'Open Google AI Studio and sign in with your Google account.',
        'Click "Create API key" (select an existing Google Cloud project or create a new one).',
        'Copy the generated key (starts with "AIza...").',
        'Paste it into the API Key field above and click "Test & Connect Key".',
      ],
    };
  }

  if (normalized.includes('openai.com')) {
    return {
      providerName: 'OpenAI',
      keyPageUrl: 'https://platform.openai.com/api-keys',
      keyPageLabel: 'platform.openai.com/api-keys',
      steps: [
        'Sign in to OpenAI Platform and open Dashboard -> API keys.',
        'Click "Create new secret key", give it a name, and copy the "sk-..." token right away.',
        'Make sure billing/credits are active on your OpenAI API account.',
        'Paste the key above and click "Test & Connect Key".',
      ],
    };
  }

  if (normalized.includes('anthropic.com')) {
    return {
      providerName: 'Anthropic (Claude)',
      keyPageUrl: 'https://console.anthropic.com/settings/keys',
      keyPageLabel: 'console.anthropic.com/settings/keys',
      steps: [
        'Sign in to the Anthropic Console and open Settings -> API Keys.',
        'Click "Create Key", name your key, and copy the "sk-ant-..." value.',
        'Confirm your Anthropic workspace has API credits available.',
        'Paste the key above and click "Test & Connect Key".',
      ],
    };
  }

  if (normalized.includes('groq.com')) {
    return {
      providerName: 'Groq Cloud',
      keyPageUrl: 'https://console.groq.com/keys',
      keyPageLabel: 'console.groq.com/keys',
      steps: [
        'Sign in to Groq Console and navigate to API Keys.',
        'Click "Create API Key", enter a label, and copy the "gsk_..." token.',
        'Paste the key into the API Key box above and click "Test & Connect Key".',
      ],
    };
  }

  if (normalized.includes('mistral.ai')) {
    return {
      providerName: 'Mistral AI',
      keyPageUrl: 'https://console.mistral.ai/api-keys',
      keyPageLabel: 'console.mistral.ai/api-keys',
      steps: [
        'Sign in to La Plateforme (console.mistral.ai) and go to API Keys.',
        'Click "Create new key", copy the secret key immediately.',
        'Paste the key above and click "Test & Connect Key".',
      ],
    };
  }

  if (normalized.includes('together.xyz') || normalized.includes('together.ai')) {
    return {
      providerName: 'Together AI',
      keyPageUrl: 'https://api.together.xyz/settings/api-keys',
      keyPageLabel: 'api.together.xyz/settings/api-keys',
      steps: [
        'Sign in to Together AI and open Settings -> API Keys.',
        'Copy your existing key or generate a new API key.',
        'Paste it above and click "Test & Connect Key".',
      ],
    };
  }

  if (normalized.includes('x.ai')) {
    return {
      providerName: 'xAI (Grok)',
      keyPageUrl: 'https://console.x.ai',
      keyPageLabel: 'console.x.ai',
      steps: [
        'Sign in to the xAI Console and select API Keys from the menu.',
        'Create a new API key with chat permissions and copy it.',
        'Paste the key above and click "Test & Connect Key".',
      ],
    };
  }

  if (normalized.includes('openrouter.ai')) {
    return {
      providerName: 'OpenRouter',
      keyPageUrl: 'https://openrouter.ai/keys',
      keyPageLabel: 'openrouter.ai/keys',
      steps: [
        'Sign in to OpenRouter and open Keys.',
        'Click "Create Key", give it a name (and optional credit limit), and copy the "sk-or-..." key.',
        'Paste it above and click "Test & Connect Key".',
      ],
    };
  }

  if (normalized.includes('deepseek.com')) {
    return {
      providerName: 'DeepSeek',
      keyPageUrl: 'https://platform.deepseek.com/api_keys',
      keyPageLabel: 'platform.deepseek.com/api_keys',
      steps: [
        'Sign in to DeepSeek Platform and open API keys.',
        'Click "Create new API key" and copy the generated key.',
        'Paste it above and click "Test & Connect Key".',
      ],
    };
  }

  const fallbackPortal = resolved.valid ? new URL(resolved.resolvedBaseUrl).origin : 'https://aistudio.google.com/apikey';
  return {
    providerName: name,
    keyPageUrl: fallbackPortal,
    keyPageLabel: fallbackPortal.replace(/^https?:\/\//, ''),
    steps: [
      `Open ${name}'s developer dashboard or account settings and sign in.`,
      'Go to the API Keys or Developer Tokens section and generate a new secret key.',
      'Copy the API key, paste it into the API Key field above, and click "Test & Connect Key".',
    ],
  };
}
