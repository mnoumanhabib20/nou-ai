import type { ChatSession } from '../types';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively removes `undefined` fields from plain objects and arrays while
 * leaving class instances / sentinels (such as Firestore `FieldValue` from
 * `serverTimestamp()`, `Timestamp`, or `Date`) completely untouched.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Truncates text so both JS character length and UTF-8 byte length stay within `maxBytes`.
 */
export function truncateUtf8Safe(input: string, maxBytes: number): string {
  const trimmed = input.trim();
  if (!trimmed || maxBytes <= 0) return '';
  if (trimmed.length * 4 <= maxBytes) return trimmed;

  const encoder = new TextEncoder();
  if (encoder.encode(trimmed).length <= maxBytes && trimmed.length <= maxBytes) {
    return trimmed;
  }

  let out = '';
  let byteCount = 0;
  for (const ch of trimmed) {
    const chBytes = encoder.encode(ch).length;
    if (out.length + ch.length > maxBytes || byteCount + chBytes > maxBytes) {
      break;
    }
    out += ch;
    byteCount += chBytes;
  }
  return out;
}

export interface SyncedChatWithMeta extends ChatSession {
  clientUpdatedAt?: number;
}

/**
 * Merges remote cloud chats with local chats for cross-device continuity:
 * - Adds new remote chats not present locally
 * - Updates existing chats when the cloud copy is newer or has more messages
 *   (skipping the actively streaming chat if local is mid-generation)
 * - Removes chats that were previously confirmed in cloud (`previousCloudIds`)
 *   but are absent from an authoritative (non-cache) cloud snapshot (cross-device delete)
 */
export function mergeSyncedChats(params: {
  localChats: ChatSession[];
  remoteChats: SyncedChatWithMeta[];
  previousCloudIds?: ReadonlySet<string>;
  isAuthoritativeSnapshot?: boolean;
  streamingChatId?: string | null;
  activeChatId?: string;
  pendingRouteChatId?: string | null;
}): {
  mergedList: ChatSession[];
  nextCloudIds: Set<string>;
} {
  const {
    localChats,
    remoteChats,
    previousCloudIds,
    isAuthoritativeSnapshot = false,
    streamingChatId = null,
    activeChatId,
    pendingRouteChatId = null,
  } = params;

  const remoteIdSet = new Set(remoteChats.map((rc) => rc.id));
  const mergedById = new Map<string, ChatSession>();

  for (const c of localChats) {
    const deletedRemotely =
      isAuthoritativeSnapshot &&
      Boolean(previousCloudIds?.has(c.id)) &&
      !remoteIdSet.has(c.id) &&
      c.id !== streamingChatId;
    if (!deletedRemotely) {
      mergedById.set(c.id, c);
    }
  }

  for (const rc of remoteChats) {
    const { clientUpdatedAt, ...cleanRemote } = rc;
    const remoteStamp =
      typeof clientUpdatedAt === 'number' && clientUpdatedAt > 0
        ? clientUpdatedAt
        : cleanRemote.updatedAt ?? 0;
    const existing = mergedById.get(cleanRemote.id);

    if (!existing) {
      mergedById.set(cleanRemote.id, {
        ...cleanRemote,
        updatedAt: remoteStamp || cleanRemote.updatedAt,
      });
      continue;
    }

    if (streamingChatId && cleanRemote.id === streamingChatId) {
      continue;
    }

    const localStamp = existing.updatedAt ?? 0;
    const remoteHasContent = cleanRemote.messages.length > 0;
    const localHasMoreMessages = existing.messages.length > cleanRemote.messages.length;
    const useRemote =
      (remoteStamp > localStamp && (remoteHasContent || existing.messages.length === 0)) ||
      (remoteStamp === localStamp && cleanRemote.messages.length >= existing.messages.length) ||
      (cleanRemote.messages.length > existing.messages.length &&
        !localHasMoreMessages &&
        existing.messages.length === 0) ||
      (cleanRemote.messages.length > existing.messages.length && remoteStamp >= localStamp);

    if (useRemote) {
      mergedById.set(cleanRemote.id, {
        ...cleanRemote,
        updatedAt: remoteStamp || cleanRemote.updatedAt,
        draft: existing.draft || cleanRemote.draft || '',
      });
    }
  }

  const mergedList = Array.from(mergedById.values()).sort((a, b) => {
    if (a.id === activeChatId && a.messages.length === 0 && !pendingRouteChatId) return -1;
    if (b.id === activeChatId && b.messages.length === 0 && !pendingRouteChatId) return 1;
    return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  });

  const nextCloudIds = new Set<string>(previousCloudIds ?? []);
  if (isAuthoritativeSnapshot) {
    nextCloudIds.clear();
  }
  for (const id of remoteIdSet) {
    nextCloudIds.add(id);
  }

  return { mergedList, nextCloudIds };
}

export function normalizeChatRenameTitle(currentTitle: string, nextTitle: string): string {
  const collapsed = nextTitle.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return currentTitle || 'New Conversation';
  }
  return truncateUtf8Safe(collapsed, 180) || currentTitle || 'New Conversation';
}

