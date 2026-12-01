export type ModelFamilyKind =
  | 'gemini-server'
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'groq'
  | 'openrouter'
  | 'deepseek'
  | 'openai-compatible';

export const LATEST_GEMINI_MODELS = [
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-4-neon',
] as const;

const LATEST_DEFAULTS_BY_KIND: Record<ModelFamilyKind, string[]> = {
  'gemini-server': ['gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-4-neon'],
  gemini: ['gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-4-neon'],
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'],
  anthropic: ['claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest', 'claude-3-7-sonnet-latest'],
  groq: [
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'meta-llama/llama-4-scout-17b-16e-instruct',
  ],
  openrouter: [
    'anthropic/claude-3.5-sonnet',
    'openai/gpt-4o-mini',
    'google/gemini-2.5-flash',
  ],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  'openai-compatible': [],
};

const NON_CHAT_MODEL_RE =
  /(?:^|[-_/:])(embedding|embed|aqa|imagen|veo|tts|whisper|dall-e|moderation|transcribe|realtime|sora|lyria|robotics|computer-use|bison|gecko|image|imagegen|nano-banana|audio|speech|search-only)(?:$|[-_/:.0-9])/i;

const DEPRECATED_GEMINI_RE =
  /^(?:models\/)?gemini-(?:1\.0|1\.5|2\.0|2\.5|pro-vision)(?:[-.]|$)/i;

export function normalizeModelId(modelId: string): string {
  return modelId.trim().replace(/^models\//i, '');
}

export function isNonChatModel(modelId: string): boolean {
  const clean = normalizeModelId(modelId);
  if (!clean) return false;
  return NON_CHAT_MODEL_RE.test(clean);
}

export function isDeprecatedGeminiModel(modelId: string): boolean {
  const clean = normalizeModelId(modelId);
  if (!clean || clean.includes('/')) return false;
  return DEPRECATED_GEMINI_RE.test(clean);
}

/**
 * Automatically upgrades known deprecated/legacy Gemini model IDs or accidental
 * image/embedding/non-chat model IDs to the latest working text-chat model so
 * saved browser state or defaults never hit zero-quota image/404 errors on normal prompts.
 */
export function upgradeDeprecatedModel(
  kind: ModelFamilyKind,
  modelId: string
): string {
  const clean = normalizeModelId(modelId);
  if (!clean || isNonChatModel(clean)) {
    return LATEST_DEFAULTS_BY_KIND[kind][0] || 'gemini-3.8-flash';
  }
  if ((kind === 'gemini' || kind === 'gemini-server') && isDeprecatedGeminiModel(clean)) {
    if (clean.includes('pro')) {
      return kind === 'gemini-server' ? 'gemini-4-hydrogen' : 'gemini-4-neon';
    }
    return kind === 'gemini-server' ? 'gemini-3.1-flash-lite' : 'gemini-3.8-flash';
  }
  return clean;
}

/**
 * Detects whether an HTTP status or provider error message indicates the selected
 * model is unavailable, deprecated, retired, or not found for this API key/version.
 */
export function isModelUnavailableError(status: number, errorMessage = ''): boolean {
  const lower = errorMessage.toLowerCase();
  if (status === 404 || status === 410) {
    return true;
  }
  if (
    lower.includes('no longer available') ||
    lower.includes('deprecated') ||
    lower.includes('decommissioned') ||
    lower.includes('model_not_found') ||
    lower.includes('not supported for generatecontent') ||
    lower.includes('is not found for api version') ||
    lower.includes('does not exist') ||
    lower.includes('please update your code to use') ||
    lower.includes('unknown model') ||
    lower.includes('invalid model') ||
    lower.includes('not a valid model')
  ) {
    return true;
  }
  if (status === 400 && lower.includes('model')) {
    return (
      lower.includes('not found') ||
      lower.includes('unavailable') ||
      lower.includes('unsupported')
    );
  }
  return false;
}

/**
 * Extracts a recommended replacement model ID from provider error messages such as:
 * "This model models/gemini-2.5-flash is no longer available... Please update your code to use models/gemini-3.8-flash"
 */
export function extractRecommendedModelFromError(errorMessage: string): string | null {
  if (!errorMessage) return null;

  const patterns = [
    /(?:update your code to use|use|try|switch to|migrate to|replaced by|instead use)\s+[`"']?(?:models\/)?([a-z0-9][a-z0-9._:/-]{2,64})[`"']?/gi,
    /(?:models\/)([a-z0-9][a-z0-9._-]{2,64})/gi,
  ];

  const deprecatedMentioned = new Set<string>();
  const deprecatedMatch = errorMessage.match(
    /(?:this model|model)\s+[`"']?(?:models\/)?([a-z0-9][a-z0-9._:/-]{2,64})[`"']?\s+(?:is no longer available|is deprecated|does not exist|was not found|is not found)/i
  );
  if (deprecatedMatch?.[1]) {
    deprecatedMentioned.add(normalizeModelId(deprecatedMatch[1]).toLowerCase());
  }

  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(errorMessage)) !== null) {
      const candidate = normalizeModelId(match[1]).replace(/[.,;:!?)]+$/, '');
      if (
        !candidate ||
        candidate.length < 4 ||
        candidate.startsWith('http') ||
        candidate === 'interactions' ||
        candidate === 'generateContent' ||
        deprecatedMentioned.has(candidate.toLowerCase()) ||
        isDeprecatedGeminiModel(candidate)
      ) {
        continue;
      }
      if (/^(?:gemini|gpt|claude|llama|deepseek|mistral|grok|sonar|qwen|o[134]-|[a-z0-9-]+\/)/i.test(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function scoreModelForRanking(kind: ModelFamilyKind, modelId: string): number {
  const lower = modelId.toLowerCase();
  if (NON_CHAT_MODEL_RE.test(lower)) return -1000;

  if (kind === 'gemini' || kind === 'gemini-server') {
    if (lower === 'gemini-3.8-flash') return 200;
    if (lower === 'gemini-4-hydrogen') return 195;
    if (lower === 'gemini-3.1-flash-lite') return 190;
    if (lower === 'gemini-4-neon') return 180;
    if (lower.startsWith('gemini-4')) return 170;
    if (lower.startsWith('gemini-3.8')) return 165;
    if (lower.startsWith('gemini-3.1')) return 160;
    if (lower.startsWith('gemini-3')) return 150;
    if (lower.includes('-exp') || lower.includes('preview')) return 40;
    if (isDeprecatedGeminiModel(lower)) return -500;
    return 50;
  }

  if (kind === 'openai') {
    if (lower === 'gpt-4o-mini') return 180;
    if (lower === 'gpt-4o') return 175;
    if (lower.startsWith('gpt-4.1')) return 170;
    if (lower.startsWith('o4-') || lower.startsWith('o3-')) return 150;
    if (lower.startsWith('gpt-3.5')) return 20;
    return 60;
  }

  if (kind === 'anthropic') {
    if (lower.includes('claude-sonnet-4') || lower.includes('claude-4')) return 190;
    if (lower.includes('claude-3-7-sonnet')) return 185;
    if (lower.includes('claude-3-5-sonnet')) return 180;
    if (lower.includes('claude-3-5-haiku')) return 170;
    return 60;
  }

  if (kind === 'groq') {
    if (lower === 'llama-3.3-70b-versatile') return 190;
    if (lower.includes('llama-4')) return 180;
    if (lower === 'llama-3.1-8b-instant') return 170;
    return 60;
  }

  if (kind === 'deepseek') {
    if (lower === 'deepseek-chat') return 190;
    if (lower === 'deepseek-reasoner') return 180;
    return 60;
  }

  if (kind === 'openrouter') {
    if (lower === 'anthropic/claude-3.5-sonnet') return 185;
    if (lower === 'openai/gpt-4o-mini') return 180;
    if (lower.includes('gemini-3')) return 175;
    return 60;
  }

  return 50;
}

/**
 * Filters out non-chat (image/embedding/audio/video) and deprecated models and ranks
 * the newest, most reliable text-chat models first.
 */
export function rankAndFilterModels(
  kind: ModelFamilyKind,
  rawModels: string[]
): string[] {
  const unique = Array.from(
    new Set(rawModels.map((m) => normalizeModelId(m)).filter(Boolean))
  );
  if (unique.length === 0) return [];

  const filtered = unique.filter((id) => {
    if (isNonChatModel(id)) return false;
    if ((kind === 'gemini' || kind === 'gemini-server') && isDeprecatedGeminiModel(id)) {
      return false;
    }
    return true;
  });

  if (filtered.length > 0) {
    return [...filtered].sort(
      (a, b) => scoreModelForRanking(kind, b) - scoreModelForRanking(kind, a)
    );
  }

  const defaults = LATEST_DEFAULTS_BY_KIND[kind] ?? [];
  if (defaults.length > 0) {
    return [...defaults];
  }

  const nonImageFallback = unique.filter((id) => !isNonChatModel(id));
  return nonImageFallback;
}

/**
 * Builds an ordered list of working text-chat fallback models to try on the SAME provider
 * before switching to another provider (excluding image/embedding/non-chat models).
 */
export function getFallbackModelsForProvider(
  kind: ModelFamilyKind,
  currentModel: string,
  availableModels: string[] = [],
  errorMessage?: string
): string[] {
  const cleanCurrent = normalizeModelId(currentModel);
  const candidates: string[] = [];

  if (errorMessage) {
    const suggested = extractRecommendedModelFromError(errorMessage);
    if (suggested && suggested !== cleanCurrent && !isNonChatModel(suggested)) {
      candidates.push(suggested);
    }
  }

  for (const m of LATEST_DEFAULTS_BY_KIND[kind] ?? []) {
    if (m !== cleanCurrent && !isNonChatModel(m) && !candidates.includes(m)) {
      candidates.push(m);
    }
  }

  for (const m of rankAndFilterModels(kind, availableModels)) {
    if (m !== cleanCurrent && !isNonChatModel(m) && !candidates.includes(m)) {
      candidates.push(m);
    }
  }

  return candidates;
}
