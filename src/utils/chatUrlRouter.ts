export type ChatRouteTarget =
  | { kind: 'new-chat' }
  | { kind: 'chat'; chatId: string };

const VALID_CHAT_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function sanitizeChatIdParam(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let decoded = raw.trim();
  try {
    decoded = decodeURIComponent(decoded).trim();
  } catch {
    // Keep trimmed value if malformed URI sequence
  }
  decoded = decoded.replace(/^\/+|\/+$/g, '');
  if (!VALID_CHAT_ID_REGEX.test(decoded)) {
    return null;
  }
  return decoded;
}

export function parseChatRouteFromLocation(
  loc?: Pick<Location, 'pathname' | 'search' | 'hash'> | null
): ChatRouteTarget {
  const targetLoc =
    loc ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!targetLoc) {
    return { kind: 'new-chat' };
  }

  const rawHash = (targetLoc.hash || '').trim();
  if (rawHash) {
    const cleanHash = rawHash.replace(/^#\/?/, '');
    const hashChatMatch = cleanHash.match(/^(?:chat|c)\/([^/?#]+)/i);
    if (hashChatMatch) {
      const chatId = sanitizeChatIdParam(hashChatMatch[1]);
      if (chatId) {
        return { kind: 'chat', chatId };
      }
    }
    if (/^new-chat(?:\/|$|\?)/i.test(cleanHash)) {
      return { kind: 'new-chat' };
    }
  }

  const rawSearch = (targetLoc.search || '').trim();
  if (rawSearch) {
    try {
      const params = new URLSearchParams(rawSearch);
      const queryChat = sanitizeChatIdParam(params.get('chat'));
      if (queryChat) {
        return { kind: 'chat', chatId: queryChat };
      }
    } catch {
      // Ignore malformed search query
    }
  }

  const rawPath = (targetLoc.pathname || '').trim();
  if (rawPath) {
    const pathMatch = rawPath.match(/(?:^|\/)(?:chat|c)\/([a-zA-Z0-9_-]{1,128})\/?$/i);
    if (pathMatch) {
      const chatId = sanitizeChatIdParam(pathMatch[1]);
      if (chatId) {
        return { kind: 'chat', chatId };
      }
    }
  }

  return { kind: 'new-chat' };
}

export function buildChatRouteHash(target: ChatRouteTarget): string {
  if (target.kind === 'chat') {
    const safeId = sanitizeChatIdParam(target.chatId);
    if (safeId) {
      return `#/chat/${safeId}`;
    }
  }
  return '#/new-chat';
}

export function syncBrowserChatHash(
  target: ChatRouteTarget,
  options?: { replace?: boolean }
): void {
  if (typeof window === 'undefined' || !window.history) return;
  const nextHash = buildChatRouteHash(target);
  if (window.location.hash === nextHash) return;

  const basePath = `${window.location.pathname}${window.location.search}`;
  const nextUrl = `${basePath}${nextHash}`;
  try {
    if (options?.replace) {
      window.history.replaceState(null, '', nextUrl);
    } else {
      window.history.pushState(null, '', nextUrl);
    }
  } catch {
    window.location.hash = nextHash;
  }
}

export function buildShareableChatUrl(
  chatId: string,
  loc?: Pick<Location, 'origin' | 'pathname'> | null
): string {
  const safeId = sanitizeChatIdParam(chatId);
  const hash = safeId ? `#/chat/${safeId}` : '#/new-chat';
  const targetLoc =
    loc ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!targetLoc) return hash;
  const cleanPathname = targetLoc.pathname || '/';
  return `${targetLoc.origin}${cleanPathname}${hash}`;
}
