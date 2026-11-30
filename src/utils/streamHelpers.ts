export interface GeminiPartPayload {
  text?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
}

export interface GeminiTurnPayload {
  role: 'user' | 'model';
  parts: GeminiPartPayload[];
}

/**
 * Strips empty turns (e.g. failed/interrupted turns with 0 tokens) and merges
 * consecutive turns of the same role so Gemini API never rejects history with 400.
 */
export function sanitizeGeminiTurns(turns: GeminiTurnPayload[]): GeminiTurnPayload[] {
  const cleaned: GeminiTurnPayload[] = [];
  for (const turn of turns) {
    const validParts = (turn.parts ?? []).filter(
      (p) => (typeof p.text === 'string' && p.text.trim().length > 0) || Boolean(p.inlineData?.data)
    );
    if (validParts.length === 0) continue;

    const last = cleaned[cleaned.length - 1];
    if (last && last.role === turn.role) {
      last.parts = [...last.parts, ...validParts];
    } else {
      cleaned.push({ role: turn.role, parts: validParts });
    }
  }
  return cleaned;
}

/**
 * Parses a single SSE line payload as JSON without trapping downstream handler errors.
 */
export function parseSseJsonLine(rawLine: string): Record<string, unknown> | null {
  const line = rawLine.trim();
  if (!line.startsWith('data:')) return null;
  const payload = line.slice(5).trim();
  if (!payload || payload === '[DONE]') return null;
  try {
    const parsed = JSON.parse(payload);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Normalizes SSE/API error payloads from either server proxy or direct provider streams.
 */
export function extractStreamPayloadError(
  parsed: Record<string, unknown>
): { message: string; status: number } | null {
  const errField = parsed.error;
  if (!errField) return null;

  if (typeof errField === 'string') {
    const status = typeof parsed.status === 'number' ? parsed.status : 500;
    return { message: errField, status };
  }

  if (typeof errField === 'object') {
    const obj = errField as { message?: unknown; code?: unknown; status?: unknown };
    const message =
      typeof obj.message === 'string' && obj.message.trim()
        ? obj.message
        : JSON.stringify(errField);
    const status =
      typeof obj.code === 'number'
        ? obj.code
        : typeof obj.status === 'number'
        ? obj.status
        : typeof parsed.status === 'number'
        ? parsed.status
        : 500;
    return { message, status };
  }

  return { message: String(errField), status: 500 };
}
