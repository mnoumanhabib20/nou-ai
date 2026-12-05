import { getApps, initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  ChatMessage,
  ChatSession,
  CustomEndpointConfig,
  CustomInstructionItem,
  IntegrationId,
  IntegrationState,
  ProviderId,
  StoredProviderKey,
  ThemePreference,
  ThinkingLevelOption,
} from '../types';
import {
  stripUndefinedDeep,
  truncateUtf8Safe,
  type SyncedChatWithMeta,
} from '../utils/chatSyncHelpers';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

let dbInstance: ReturnType<typeof getFirestore> | null = null;
let authInstance: ReturnType<typeof getAuth> | null = null;

try {
  const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
  authInstance = getAuth(app);
  dbInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
} catch {
  dbInstance = null;
  authInstance = null;
}

export const db = dbInstance;

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const currentUser = authInstance?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) ?? [],
    },
  };
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error:', serialized);
  throw new Error(serialized);
}

let didRunConnectionTest = false;
export async function testFirestoreConnection(): Promise<void> {
  if (!db || didRunConnectionTest) return;
  didRunConnectionTest = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration (Firestore client offline).');
    }
    // Missing test/connection or unauthenticated before sign-in is expected
  }
}

if (typeof window !== 'undefined') {
  void testFirestoreConnection();
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function isVerifiedOwner(uid: string): boolean {
  if (!db || !authInstance?.currentUser) return false;
  if (!VALID_ID_REGEX.test(uid)) return false;
  return (
    authInstance.currentUser.uid === uid &&
    Boolean(authInstance.currentUser.emailVerified)
  );
}

function isFirestorePermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const msg = (err as { message?: unknown }).message;
  return (
    code === 'permission-denied' ||
    (typeof msg === 'string' && msg.toLowerCase().includes('insufficient permissions'))
  );
}

export interface SyncedWorkspaceKeyringData {
  ownerUid: string;
  priorityOrder: ProviderId[];
  storedKeys: Partial<Record<ProviderId, StoredProviderKey>>;
  customEndpoints: Record<string, CustomEndpointConfig>;
  selectedModelsByProvider: Partial<Record<ProviderId, string>>;
  customInstructions: CustomInstructionItem[];
  autoLearnInstructions: boolean;
  pinProtected: boolean;
  themePreference: ThemePreference;
  integrationsMeta?: Record<
    string,
    { id: IntegrationId; enabled: boolean; connected: boolean; accountLabel?: string; lastSyncedAt?: number }
  >;
  workspaceTokenAllowance?: number;
  clientUpdatedAt: number;
}

const VALID_THEMES = new Set<ThemePreference>(['system', 'light', 'dark']);
const VALID_THINKING = new Set<ThinkingLevelOption>(['low', 'medium', 'high', 'astra']);
const knownKeyringUids = new Set<string>();
const knownChatDocKeys = new Set<string>();
const inFlightDocWrites = new Map<string, Promise<unknown>>();

async function serializeDocWrite<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = inFlightDocWrites.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  inFlightDocWrites.set(key, next);
  try {
    return await next;
  } finally {
    if (inFlightDocWrites.get(key) === next) {
      inFlightDocWrites.delete(key);
    }
  }
}

function isFirestoreNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const msg = (err as { message?: unknown }).message;
  return (
    code === 'not-found' ||
    (typeof msg === 'string' && msg.toLowerCase().includes('no document to update'))
  );
}

function sanitizeIntegrationsMeta(
  integrations?: Record<IntegrationId, IntegrationState>
): SyncedWorkspaceKeyringData['integrationsMeta'] {
  if (!integrations) return undefined;
  const meta: NonNullable<SyncedWorkspaceKeyringData['integrationsMeta']> = {};
  const entries = Object.entries(integrations).slice(0, 32) as Array<
    [IntegrationId, IntegrationState]
  >;
  for (const [id, item] of entries) {
    if (!item) continue;
    meta[id] = stripUndefinedDeep({
      id: item.id,
      enabled: Boolean(item.enabled),
      connected: Boolean(item.connected),
      accountLabel: item.accountLabel ? String(item.accountLabel).slice(0, 120) : undefined,
      lastSyncedAt: typeof item.lastSyncedAt === 'number' ? item.lastSyncedAt : undefined,
    });
  }
  return meta;
}

function sanitizeKeyringForWrite(
  uid: string,
  input: Omit<SyncedWorkspaceKeyringData, 'ownerUid' | 'integrationsMeta'> & {
    integrations?: Record<IntegrationId, IntegrationState>;
  }
): SyncedWorkspaceKeyringData {
  const priorityOrder = (input.priorityOrder || [])
    .filter((p): p is ProviderId => typeof p === 'string' && p.length > 0)
    .slice(0, 16);

  const storedEntries = Object.entries(input.storedKeys || {}).slice(0, 20);
  const storedKeys: Partial<Record<ProviderId, StoredProviderKey>> = {};
  for (const [k, v] of storedEntries) {
    if (v) {
      storedKeys[k as ProviderId] = stripUndefinedDeep(v);
    }
  }

  const customEntries = Object.entries(input.customEndpoints || {}).slice(0, 40);
  const customEndpoints: Record<string, CustomEndpointConfig> = {};
  for (const [k, v] of customEntries) {
    if (v) {
      customEndpoints[k] = stripUndefinedDeep(v);
    }
  }

  const selectedEntries = Object.entries(input.selectedModelsByProvider || {}).slice(0, 20);
  const selectedModelsByProvider: Partial<Record<ProviderId, string>> = {};
  for (const [k, v] of selectedEntries) {
    if (typeof v === 'string' && v.trim()) {
      selectedModelsByProvider[k as ProviderId] = v.trim();
    }
  }

  const customInstructions = (input.customInstructions || [])
    .slice(0, 200)
    .map((inst) => stripUndefinedDeep(inst));

  const themePreference: ThemePreference = VALID_THEMES.has(input.themePreference)
    ? input.themePreference
    : 'system';

  const integrationsMeta = sanitizeIntegrationsMeta(input.integrations);

  return stripUndefinedDeep({
    ownerUid: uid,
    priorityOrder,
    storedKeys,
    customEndpoints,
    selectedModelsByProvider,
    customInstructions,
    autoLearnInstructions: Boolean(input.autoLearnInstructions),
    pinProtected: Boolean(input.pinProtected),
    themePreference,
    ...(integrationsMeta ? { integrationsMeta } : {}),
    ...(typeof input.workspaceTokenAllowance === 'number' &&
    Number.isFinite(input.workspaceTokenAllowance) &&
    input.workspaceTokenAllowance >= 0
      ? { workspaceTokenAllowance: Math.floor(input.workspaceTokenAllowance) }
      : {}),
    clientUpdatedAt:
      typeof input.clientUpdatedAt === 'number' && input.clientUpdatedAt >= 0
        ? input.clientUpdatedAt
        : Date.now(),
  });
}

function sanitizeChatMessageForFirestore(
  msg: ChatMessage,
  options?: { stripBinary?: boolean; includeBranches?: boolean }
): ChatMessage {
  const MAX_DATA_URL_CHARS = options?.stripBinary ? 0 : 100_000;
  const MAX_EXTRACTED_CHARS = options?.stripBinary ? 3_000 : 10_000;

  const cleanAttachments = msg.attachments?.map((att) =>
    stripUndefinedDeep({
      ...att,
      base64Data:
        att.base64Data && att.base64Data.length <= MAX_DATA_URL_CHARS
          ? att.base64Data
          : undefined,
      extractedText: att.extractedText
        ? att.extractedText.slice(0, MAX_EXTRACTED_CHARS)
        : undefined,
    })
  );

  const cleanMedia = msg.generatedMedia?.map((m) =>
    stripUndefinedDeep({
      ...m,
      dataUrl: m.dataUrl && m.dataUrl.length <= MAX_DATA_URL_CHARS ? m.dataUrl : '',
    })
  );

  const includeBranches = options?.includeBranches !== false;
  const cleanBranches =
    includeBranches && Array.isArray(msg.branches) && msg.branches.length > 0
      ? msg.branches.slice(-8).map((b) =>
          stripUndefinedDeep({
            id: String(b.id || `branch-${Date.now()}`),
            userContent: String(b.userContent || '').slice(0, 40_000),
            createdAt: typeof b.createdAt === 'number' ? b.createdAt : Date.now(),
            downstreamMessages: (b.downstreamMessages || [])
              .slice(0, 40)
              .map((dm) =>
                sanitizeChatMessageForFirestore(dm, {
                  stripBinary: true,
                  includeBranches: false,
                })
              ),
          })
        )
      : undefined;

  return stripUndefinedDeep({
    ...msg,
    content: (msg.content || '').slice(0, 100_000),
    ...(cleanAttachments ? { attachments: cleanAttachments } : {}),
    ...(cleanMedia ? { generatedMedia: cleanMedia } : {}),
    ...(cleanBranches ? { branches: cleanBranches } : {}),
  });
}

function sanitizeChatForWrite(uid: string, chat: ChatSession) {
  const safeTitle = truncateUtf8Safe(chat.title || 'New Conversation', 180) || 'New Conversation';
  const safePreset = truncateUtf8Safe(chat.presetId || 'general', 64) || 'general';
  const safeTool = truncateUtf8Safe(chat.toolMode || 'general', 64) || 'general';
  const safeThinking: ThinkingLevelOption = VALID_THINKING.has(chat.thinkingLevel)
    ? chat.thinkingLevel
    : 'low';
  const safeMode = truncateUtf8Safe(chat.selectedMode || 'auto', 128) || 'auto';

  const rawMessages = (chat.messages || []).slice(-250);
  let safeMessages = rawMessages.map((m) => sanitizeChatMessageForFirestore(m));

  // Enforce safe < 750 KB UTF-8 footprint so Firestore 1 MB document cap never rejects chat content
  const FIRESTORE_SAFE_UTF8_BYTES = 750_000;
  const encoder = new TextEncoder();
  const utf8ByteLen = (val: unknown) => encoder.encode(JSON.stringify(val)).length;

  if (utf8ByteLen(safeMessages) > FIRESTORE_SAFE_UTF8_BYTES) {
    safeMessages = rawMessages.map((m, idx) =>
      sanitizeChatMessageForFirestore(m, {
        stripBinary: idx < rawMessages.length - 1,
        includeBranches: true,
      })
    );
  }
  if (utf8ByteLen(safeMessages) > FIRESTORE_SAFE_UTF8_BYTES) {
    safeMessages = rawMessages.map((m) =>
      sanitizeChatMessageForFirestore(m, {
        stripBinary: true,
        includeBranches: false,
      })
    );
  }
  if (utf8ByteLen(safeMessages) > FIRESTORE_SAFE_UTF8_BYTES && safeMessages.length > 2) {
    safeMessages = safeMessages.map((m, idx) =>
      idx < safeMessages.length - 2 && m.content.length > 8_000
        ? { ...m, content: `${m.content.slice(0, 8_000)}\n...(truncated for cloud sync)` }
        : m
    );
  }
  while (utf8ByteLen(safeMessages) > FIRESTORE_SAFE_UTF8_BYTES && safeMessages.length > 2) {
    safeMessages = safeMessages.slice(1);
  }

  const genParams = chat.generationParams
    ? stripUndefinedDeep({
        temperature:
          typeof chat.generationParams.temperature === 'number'
            ? chat.generationParams.temperature
            : 0.7,
        maxOutputTokens:
          typeof chat.generationParams.maxOutputTokens === 'number'
            ? chat.generationParams.maxOutputTokens
            : 4096,
        customSystemInstructions: (
          chat.generationParams.customSystemInstructions || ''
        ).slice(0, 4000),
      })
    : undefined;

  return stripUndefinedDeep({
    ownerUid: uid,
    id: chat.id,
    title: safeTitle,
    pinned: Boolean(chat.pinned),
    presetId: safePreset,
    toolMode: safeTool,
    thinkingLevel: safeThinking,
    selectedMode: safeMode,
    ...(genParams ? { generationParams: genParams } : {}),
    messages: safeMessages,
    clientUpdatedAt:
      typeof chat.updatedAt === 'number' && chat.updatedAt >= 0 ? chat.updatedAt : Date.now(),
  });
}

export async function loadWorkspaceKeyringFromFirestore(
  uid: string
): Promise<SyncedWorkspaceKeyringData | null> {
  if (!db || !isVerifiedOwner(uid)) return null;
  const path = `users/${uid}/workspace/keyring`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'workspace', 'keyring'));
    if (!snap.exists()) return null;
    knownKeyringUids.add(uid);
    return snap.data() as SyncedWorkspaceKeyringData;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveWorkspaceKeyringToFirestore(
  uid: string,
  input: Omit<SyncedWorkspaceKeyringData, 'ownerUid' | 'integrationsMeta'> & {
    integrations?: Record<IntegrationId, IntegrationState>;
  }
): Promise<boolean> {
  if (!db || !isVerifiedOwner(uid)) return false;
  const path = `users/${uid}/workspace/keyring`;
  const ref = doc(db, 'users', uid, 'workspace', 'keyring');
  const sanitized = sanitizeKeyringForWrite(uid, input);

  const mutableFields = {
    ...stripUndefinedDeep({
      priorityOrder: sanitized.priorityOrder,
      storedKeys: sanitized.storedKeys,
      customEndpoints: sanitized.customEndpoints,
      selectedModelsByProvider: sanitized.selectedModelsByProvider,
      customInstructions: sanitized.customInstructions,
      autoLearnInstructions: sanitized.autoLearnInstructions,
      pinProtected: sanitized.pinProtected,
      themePreference: sanitized.themePreference,
      ...(sanitized.integrationsMeta ? { integrationsMeta: sanitized.integrationsMeta } : {}),
      ...(typeof sanitized.workspaceTokenAllowance === 'number'
        ? { workspaceTokenAllowance: sanitized.workspaceTokenAllowance }
        : {}),
      clientUpdatedAt: sanitized.clientUpdatedAt,
    }),
    updatedAt: serverTimestamp(),
  };

  return serializeDocWrite(`keyring:${uid}`, async () => {
    try {
      const updateOrRecreateLegacy = async () => {
        try {
          await updateDoc(ref, mutableFields);
        } catch (err) {
          if (isFirestorePermissionDeniedError(err)) {
            await deleteDoc(ref);
            await setDoc(ref, {
              ...sanitized,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            return;
          }
          throw err;
        }
      };

      if (knownKeyringUids.has(uid)) {
        try {
          await updateOrRecreateLegacy();
          return true;
        } catch (err) {
          if (!isFirestoreNotFoundError(err)) throw err;
          knownKeyringUids.delete(uid);
        }
      }
      const existingSnap = await getDoc(ref);
      if (existingSnap.exists()) {
        knownKeyringUids.add(uid);
        await updateOrRecreateLegacy();
      } else {
        await setDoc(ref, {
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        knownKeyringUids.add(uid);
      }
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  });
}

export function subscribeWorkspaceKeyring(
  uid: string,
  onData: (data: SyncedWorkspaceKeyringData | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  if (!db || !isVerifiedOwner(uid)) {
    return () => {};
  }
  const path = `users/${uid}/workspace/keyring`;
  const ref = doc(db, 'users', uid, 'workspace', 'keyring');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      knownKeyringUids.add(uid);
      onData(snap.data() as SyncedWorkspaceKeyringData);
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        handleFirestoreError(error, OperationType.GET, path);
      }
    }
  );
}

export async function saveChatToFirestore(uid: string, chat: ChatSession): Promise<boolean> {
  if (!db || !isVerifiedOwner(uid)) return false;
  if (!VALID_ID_REGEX.test(chat.id)) return false;
  if ((chat.messages?.length ?? 0) === 0 && !chat.pinned) return false;

  const path = `users/${uid}/chats/${chat.id}`;
  const ref = doc(db, 'users', uid, 'chats', chat.id);
  const cacheKey = `${uid}:${chat.id}`;

  return serializeDocWrite(`chat:${cacheKey}`, async () => {
    const sanitized = sanitizeChatForWrite(uid, chat);
    const mutableFields = {
      ...stripUndefinedDeep({
        title: sanitized.title,
        pinned: sanitized.pinned,
        presetId: sanitized.presetId,
        toolMode: sanitized.toolMode,
        thinkingLevel: sanitized.thinkingLevel,
        selectedMode: sanitized.selectedMode,
        ...(sanitized.generationParams ? { generationParams: sanitized.generationParams } : {}),
        messages: sanitized.messages,
        clientUpdatedAt: sanitized.clientUpdatedAt,
      }),
      updatedAt: serverTimestamp(),
    };

    const updateOrRecreateLegacy = async () => {
      try {
        await updateDoc(ref, mutableFields);
      } catch (err) {
        if (isFirestorePermissionDeniedError(err)) {
          await deleteDoc(ref);
          await setDoc(ref, {
            ...sanitized,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return;
        }
        throw err;
      }
    };

    try {
      if (knownChatDocKeys.has(cacheKey)) {
        try {
          await updateOrRecreateLegacy();
          return true;
        } catch (err) {
          if (!isFirestoreNotFoundError(err)) throw err;
          knownChatDocKeys.delete(cacheKey);
        }
      }
      const existingSnap = await getDoc(ref);
      if (existingSnap.exists()) {
        knownChatDocKeys.add(cacheKey);
        await updateOrRecreateLegacy();
      } else {
        await setDoc(ref, {
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        knownChatDocKeys.add(cacheKey);
      }
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  });
}

export async function deleteChatFromFirestore(uid: string, chatId: string): Promise<void> {
  if (!db || !isVerifiedOwner(uid) || !VALID_ID_REGEX.test(chatId)) return;
  const path = `users/${uid}/chats/${chatId}`;
  try {
    knownChatDocKeys.delete(`${uid}:${chatId}`);
    await deleteDoc(doc(db, 'users', uid, 'chats', chatId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function toEpochMs(ts: unknown, fallback: number): number {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts instanceof Timestamp) return ts.toMillis();
  if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis?: unknown }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return fallback;
}

function mapChatDocs(
  uid: string,
  docs: Array<{ id: string; data: () => Record<string, unknown> }>
): SyncedChatWithMeta[] {
  const list: SyncedChatWithMeta[] = [];
  for (const d of docs) {
    const raw = d.data();
    const chatId = typeof raw.id === 'string' ? raw.id : d.id;
    knownChatDocKeys.add(`${uid}:${chatId}`);
    const hasClientUpdated =
      typeof raw.clientUpdatedAt === 'number' && raw.clientUpdatedAt > 0;
    const clientUpdated = hasClientUpdated ? (raw.clientUpdatedAt as number) : 0;
    const serverUpdated = toEpochMs(raw.updatedAt, clientUpdated || Date.now());
    const resolvedUpdated = hasClientUpdated ? clientUpdated : serverUpdated;
    list.push({
      id: chatId,
      title: typeof raw.title === 'string' ? raw.title : 'New Conversation',
      pinned: Boolean(raw.pinned),
      presetId: typeof raw.presetId === 'string' ? raw.presetId : 'general',
      toolMode: (typeof raw.toolMode === 'string' ? raw.toolMode : 'general') as ChatSession['toolMode'],
      thinkingLevel: (
        VALID_THINKING.has(raw.thinkingLevel as ThinkingLevelOption)
          ? raw.thinkingLevel
          : 'low'
      ) as ThinkingLevelOption,
      selectedMode: typeof raw.selectedMode === 'string' ? raw.selectedMode : 'auto',
      generationParams: raw.generationParams as ChatSession['generationParams'],
      messages: Array.isArray(raw.messages) ? (raw.messages as ChatMessage[]) : [],
      draft: '',
      createdAt: toEpochMs(raw.createdAt, resolvedUpdated),
      updatedAt: resolvedUpdated,
      clientUpdatedAt: hasClientUpdated ? clientUpdated : serverUpdated,
    });
  }
  list.sort((a, b) => b.updatedAt - a.updatedAt);
  return list;
}

export async function loadChatFromFirestore(
  uid: string,
  chatId: string
): Promise<SyncedChatWithMeta | null> {
  if (!db || !isVerifiedOwner(uid) || !VALID_ID_REGEX.test(chatId)) return null;
  const path = `users/${uid}/chats/${chatId}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'chats', chatId));
    if (!snap.exists()) return null;
    const mapped = mapChatDocs(uid, [
      { id: snap.id, data: () => snap.data() as Record<string, unknown> },
    ]);
    return mapped[0] ?? null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function loadUserChatsFromFirestore(uid: string): Promise<SyncedChatWithMeta[]> {
  if (!db || !isVerifiedOwner(uid)) return [];
  const path = `users/${uid}/chats`;
  try {
    const chatsQuery = query(collection(db, 'users', uid, 'chats'), where('ownerUid', '==', uid));
    const snapshot = await getDocs(chatsQuery);
    return mapChatDocs(
      uid,
      snapshot.docs.map((d) => ({
        id: d.id,
        data: () => d.data() as Record<string, unknown>,
      }))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeUserChats(
  uid: string,
  onChats: (chats: SyncedChatWithMeta[], meta: { fromCache: boolean }) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  if (!db || !isVerifiedOwner(uid)) {
    return () => {};
  }
  const path = `users/${uid}/chats`;
  const chatsQuery = query(collection(db, 'users', uid, 'chats'), where('ownerUid', '==', uid));
  return onSnapshot(
    chatsQuery,
    (snapshot) => {
      const list = mapChatDocs(
        uid,
        snapshot.docs.map((d) => ({
          id: d.id,
          data: () => d.data() as Record<string, unknown>,
        }))
      );
      onChats(list, { fromCache: snapshot.metadata.fromCache });
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    }
  );
}
