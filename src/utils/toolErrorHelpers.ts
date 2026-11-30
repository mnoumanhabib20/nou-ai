/**
 * Normalizes tool integration and Google Workspace API errors into clean,
 * user-friendly "<Tool Name> not connected" messages without raw JSON dumps.
 */
export function formatToolConnectionError(
  toolName: string,
  err?: unknown,
  statusCode?: number
): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();

  const isNotConnected =
    !trimmed ||
    statusCode === 401 ||
    statusCode === 403 ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('access_token_scope_insufficient') ||
    lower.includes('insufficient authentication scopes') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthenticated') ||
    lower.includes('access_denied') ||
    lower.includes('not connected') ||
    lower.includes('invalid credentials') ||
    lower.includes('unauthorized') ||
    lower.includes('re-authorize') ||
    lower.includes('sign in with google');

  if (isNotConnected) {
    return `${toolName} not connected`;
  }

  if (statusCode === 404 || lower.includes('not_found') || lower.includes('http 404')) {
    return `${toolName} file not found. Check the URL or ID.`;
  }

  // Strip raw JSON error bodies if present (e.g. Google/GitHub API responses)
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart)) as {
        error?: { message?: string; status?: string; code?: number } | string;
        message?: string;
      };
      const nestedCode =
        typeof parsed?.error === 'object' ? parsed.error?.code : undefined;
      const extracted =
        typeof parsed?.error === 'object'
          ? parsed.error?.message
          : typeof parsed?.error === 'string'
          ? parsed.error
          : parsed?.message;

      if (
        nestedCode === 401 ||
        nestedCode === 403 ||
        (extracted &&
          /scope|permission|auth|token|credential|unauthenticated|denied/i.test(extracted))
      ) {
        return `${toolName} not connected`;
      }
      if (extracted) {
        return `${toolName}: ${extracted}`;
      }
    } catch {
      return `${toolName} not connected`;
    }
  }

  return trimmed.length > 140 ? `${toolName} not connected` : trimmed;
}
