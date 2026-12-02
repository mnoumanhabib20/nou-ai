import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { DriveFolderMap, DriveSyncedFile, UserProfile, ChatSession } from '../types';
import { formatDriveFileName } from '../utils/contextGuard';
import { formatToolConnectionError } from '../utils/toolErrorHelpers';

export const DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/presentations.readonly',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/tasks.readonly',
];

const ROOT_FOLDER_NAME = 'AI_Workspace_App';
const SUBFOLDERS = [
  '01_User_Uploads',
  '02_Generated_Files',
  '03_Chat_History_Backups',
] as const;

let auth: ReturnType<typeof getAuth> | null = null;
try {
  const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
  auth = getAuth(app);
} catch {
  auth = null;
}

const basicGoogleProvider = new GoogleAuthProvider();
basicGoogleProvider.addScope('profile');
basicGoogleProvider.addScope('email');
basicGoogleProvider.setCustomParameters({ prompt: 'select_account' });

const workspaceGoogleProvider = new GoogleAuthProvider();
for (const scope of DRIVE_SCOPES) {
  workspaceGoogleProvider.addScope(scope);
}
workspaceGoogleProvider.setCustomParameters({ prompt: 'consent' });

// Keep OAuth access token strictly in memory (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;

export function toUserProfile(user: User): UserProfile {
  return {
    uid: user.uid,
    name: user.displayName || user.email?.split('@')[0] || 'Workspace User',
    email: user.email || '',
    photoURL: user.photoURL || undefined,
    isGuest: false,
  };
}

export function formatGoogleAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const code = (err as { code?: string })?.code || '';

  if (
    code === 'auth/unauthorized-domain' ||
    raw.includes('unauthorized-domain')
  ) {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return `Domain "${host}" is not listed under Firebase Authorized Domains yet. Add it in Firebase Console -> Authentication -> Settings, or continue in Guest Local Workspace with your API key.`;
  }

  if (
    raw.includes('access_denied') ||
    raw.includes('verification') ||
    raw.includes('403')
  ) {
    return 'Google Sign-In returned Error 403 (access_denied) because the Google Cloud OAuth Consent Screen is still in Testing mode or awaiting verification for this account. Add your email under Test Users or publish the app in Google Cloud Audience settings, or continue with Guest Local Workspace.';
  }

  if (code === 'auth/popup-closed-by-user') {
    return 'Google Sign-In window was closed before completing login. Try again or continue as Guest.';
  }

  if (code === 'auth/popup-blocked') {
    return 'Browser blocked the Google Sign-In popup. Allow popups for this site and click Sign in with Google again.';
  }

  return raw || 'Google Sign-In could not be completed. You can continue using Guest Local Workspace.';
}

export function initGoogleAuth(
  onAuthSuccess: (profile: UserProfile, token: string) => void,
  onNeedsAuth: (existingFirebaseUser: UserProfile | null) => void
) {
  if (!auth) {
    onNeedsAuth(null);
    return () => {};
  }
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      onAuthSuccess(toUserProfile(user), cachedAccessToken || '');
    } else if (!isSigningIn) {
      cachedAccessToken = null;
      onNeedsAuth(null);
    }
  });
}

export async function signInBasicGoogle(): Promise<{
  profile: UserProfile;
  accessToken: string;
}> {
  if (!auth) {
    throw new Error('Google Sign-In is unavailable in this environment.');
  }
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, basicGoogleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken || '';
    if (token) {
      cachedAccessToken = token;
    }
    return {
      profile: toUserProfile(result.user),
      accessToken: token,
    };
  } catch (err) {
    throw new Error(formatGoogleAuthError(err));
  } finally {
    isSigningIn = false;
  }
}

export async function authorizeGoogleWorkspaceScopes(): Promise<{
  profile: UserProfile;
  accessToken: string;
}> {
  if (!auth) {
    throw new Error('Google Workspace authorization is unavailable in this environment.');
  }
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, workspaceGoogleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken || '';
    if (token) {
      cachedAccessToken = token;
    }
    return {
      profile: toUserProfile(result.user),
      accessToken: token,
    };
  } catch (err) {
    throw new Error(formatGoogleAuthError(err));
  } finally {
    isSigningIn = false;
  }
}

export async function signInWithGoogleDrive(
  requestWorkspaceScopes = false
): Promise<{
  profile: UserProfile;
  accessToken: string;
}> {
  if (!requestWorkspaceScopes) {
    return signInBasicGoogle();
  }
  try {
    return await authorizeGoogleWorkspaceScopes();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // If unverified Workspace scopes blocked consent, fall back cleanly to basic Google account sign-in
    if (
      msg.includes('access_denied') ||
      msg.includes('verification') ||
      msg.includes('403')
    ) {
      return signInBasicGoogle();
    }
    throw err;
  }
}

export function getInMemoryDriveToken(): string | null {
  return cachedAccessToken;
}

export async function signOutGoogle(): Promise<void> {
  if (auth) {
    await auth.signOut();
  }
  cachedAccessToken = null;
}

async function googleApiFetch(
  url: string,
  accessToken: string,
  init?: RequestInit,
  toolName = 'Google Workspace'
) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(formatToolConnectionError(toolName, errText, res.status));
  }
  return res;
}

async function findOrCreateFolder(
  accessToken: string,
  folderName: string,
  parentId?: string
): Promise<string> {
  const escaped = folderName.replace(/'/g, "\\'");
  const qParts = [
    `name = '${escaped}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    'trashed = false',
  ];
  if (parentId) {
    qParts.push(`'${parentId}' in parents`);
  }

  const query = encodeURIComponent(qParts.join(' and '));
  const listRes = await googleApiFetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name)&spaces=drive`,
    accessToken,
    undefined,
    'Google Drive'
  );
  const data = (await listRes.json()) as { files?: Array<{ id: string; name: string }> };
  if (data.files && data.files.length > 0) {
    return data.files[0].id;
  }

  const createRes = await googleApiFetch(
    'https://www.googleapis.com/drive/v3/files?fields=id,name',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    },
    'Google Drive'
  );
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export async function initializeDriveWorkspaceFolders(
  accessToken: string
): Promise<DriveFolderMap> {
  const rootId = await findOrCreateFolder(accessToken, ROOT_FOLDER_NAME);
  const [uploadsId, generatedId, backupsId] = await Promise.all(
    SUBFOLDERS.map((sub) => findOrCreateFolder(accessToken, sub, rootId))
  );

  return {
    rootId,
    uploadsId,
    generatedId,
    backupsId,
  };
}

export async function uploadFileToDriveFolder(params: {
  accessToken: string;
  folderId: string;
  chatTopic: string;
  cleanFileName: string;
  extension: string;
  blob: Blob;
  mimeType: string;
  existingFileId?: string;
}): Promise<{ id: string; name: string; webViewLink: string }> {
  const standardizedName = formatDriveFileName(
    params.chatTopic,
    params.cleanFileName,
    params.extension
  );

  const metadata: Record<string, unknown> = {
    name: standardizedName,
    mimeType: params.mimeType,
  };
  if (!params.existingFileId) {
    metadata.parents = [params.folderId];
  }

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' })
  );
  form.append('file', params.blob, standardizedName);

  const uploadUrl = params.existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${params.existingFileId}?uploadType=multipart&fields=id,name,webViewLink`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink';

  const res = await googleApiFetch(
    uploadUrl,
    params.accessToken,
    {
      method: params.existingFileId ? 'PATCH' : 'POST',
      body: form,
    },
    'Google Drive'
  );

  const file = (await res.json()) as { id: string; name: string; webViewLink?: string };
  return {
    id: file.id,
    name: file.name,
    webViewLink: file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`,
  };
}

export async function backupChatHistoryToDrive(params: {
  accessToken: string;
  folders: DriveFolderMap;
  chat: ChatSession;
}): Promise<{ id: string; name: string; webViewLink: string }> {
  const jsonPayload = JSON.stringify(
    {
      app: 'Nou AI',
      backedUpAt: new Date().toISOString(),
      chat: params.chat,
    },
    null,
    2
  );
  const blob = new Blob([jsonPayload], { type: 'application/json' });
  return uploadFileToDriveFolder({
    accessToken: params.accessToken,
    folderId: params.folders.backupsId,
    chatTopic: params.chat.title,
    cleanFileName: `Backup_${params.chat.id.slice(0, 6)}`,
    extension: 'json',
    blob,
    mimeType: 'application/json',
    existingFileId: params.chat.driveBackupFileId,
  });
}

export async function listDriveWorkspaceFiles(
  accessToken: string,
  folders: DriveFolderMap
): Promise<DriveSyncedFile[]> {
  const folderEntries: Array<{
    id: string;
    label: DriveSyncedFile['folder'];
  }> = [
    { id: folders.uploadsId, label: '01_User_Uploads' },
    { id: folders.generatedId, label: '02_Generated_Files' },
    { id: folders.backupsId, label: '03_Chat_History_Backups' },
  ];

  const allFiles: DriveSyncedFile[] = [];

  await Promise.all(
    folderEntries.map(async (entry) => {
      const q = encodeURIComponent(`'${entry.id}' in parents and trashed = false`);
      const res = await googleApiFetch(
        `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime desc&pageSize=25&fields=files(id,name,mimeType,webViewLink,createdTime,size)`,
        accessToken,
        undefined,
        'Google Drive'
      );
      const data = (await res.json()) as {
        files?: Array<{
          id: string;
          name: string;
          mimeType: string;
          webViewLink?: string;
          createdTime?: string;
          size?: string;
        }>;
      };
      for (const f of data.files ?? []) {
        allFiles.push({
          ...f,
          folder: entry.label,
        });
      }
    })
  );

  return allFiles.sort((a, b) =>
    (b.createdTime ?? '').localeCompare(a.createdTime ?? '')
  );
}

export async function deleteDriveFile(
  accessToken: string,
  fileId: string
): Promise<void> {
  await googleApiFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}`,
    accessToken,
    { method: 'DELETE' },
    'Google Drive'
  );
}

/**
 * Google Sheets API v4: Create a real Google Sheet from an AI table artifact.
 */
export async function createGoogleSheetFromTable(params: {
  accessToken: string;
  title: string;
  headers: string[];
  rows: string[][];
}): Promise<{ spreadsheetId: string; spreadsheetUrl: string }> {
  const createRes = await googleApiFetch(
    'https://sheets.googleapis.com/v4/spreadsheets',
    params.accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        properties: { title: params.title },
      }),
    },
    'Google Sheets'
  );
  const created = (await createRes.json()) as {
    spreadsheetId: string;
    spreadsheetUrl: string;
    sheets?: Array<{ properties?: { title?: string } }>;
  };

  const firstSheetTitle = created.sheets?.[0]?.properties?.title || 'Sheet1';
  const values = [params.headers, ...params.rows];

  await googleApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${created.spreadsheetId}/values/${encodeURIComponent(
      `${firstSheetTitle}!A1`
    )}?valueInputOption=USER_ENTERED`,
    params.accessToken,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values }),
    },
    'Google Sheets'
  );

  return {
    spreadsheetId: created.spreadsheetId,
    spreadsheetUrl:
      created.spreadsheetUrl ||
      `https://docs.google.com/spreadsheets/d/${created.spreadsheetId}/edit`,
  };
}

/**
 * Google Sheets API v4: Read a Google Sheet by ID or URL into structured rows.
 */
export async function readGoogleSheet(
  accessToken: string,
  spreadsheetIdOrUrl: string
): Promise<{ title: string; headers: string[]; rows: string[][]; csv: string }> {
  const idMatch = spreadsheetIdOrUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  const spreadsheetId = idMatch ? idMatch[1] : spreadsheetIdOrUrl.trim();

  const metaRes = await googleApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=properties.title,sheets.properties.title`,
    accessToken,
    undefined,
    'Google Sheets'
  );
  const meta = (await metaRes.json()) as {
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string } }>;
  };
  const sheetTitle = meta.sheets?.[0]?.properties?.title || 'Sheet1';
  const valuesRes = await googleApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
      sheetTitle
    )}`,
    accessToken,
    undefined,
    'Google Sheets'
  );
  const valData = (await valuesRes.json()) as { values?: string[][] };
  const allRows = valData.values ?? [];
  const headers = allRows[0] ?? [];
  const rows = allRows.slice(1);
  const csv = allRows
    .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\n');

  return {
    title: meta.properties?.title || 'Google Sheet',
    headers,
    rows,
    csv,
  };
}

/**
 * Google Docs API v1: Create a real Google Doc from an AI artifact.
 */
export async function createGoogleDocFromContent(params: {
  accessToken: string;
  title: string;
  content: string;
}): Promise<{ documentId: string; documentUrl: string }> {
  const createRes = await googleApiFetch(
    'https://docs.googleapis.com/v1/documents',
    params.accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: params.title }),
    },
    'Google Docs'
  );
  const doc = (await createRes.json()) as { documentId: string };

  if (params.content.trim()) {
    await googleApiFetch(
      `https://docs.googleapis.com/v1/documents/${doc.documentId}:batchUpdate`,
      params.accessToken,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: [
            {
              insertText: {
                location: { index: 1 },
                text: params.content,
              },
            },
          ],
        }),
      },
      'Google Docs'
    );
  }

  return {
    documentId: doc.documentId,
    documentUrl: `https://docs.google.com/document/d/${doc.documentId}/edit`,
  };
}

/**
 * Google Docs API v1: Read a Google Doc by ID or URL.
 */
export async function readGoogleDoc(
  accessToken: string,
  documentIdOrUrl: string
): Promise<{ title: string; text: string }> {
  const idMatch = documentIdOrUrl.match(/\/document\/d\/([a-zA-Z0-9-_]+)/);
  const documentId = idMatch ? idMatch[1] : documentIdOrUrl.trim();

  const res = await googleApiFetch(
    `https://docs.googleapis.com/v1/documents/${documentId}`,
    accessToken,
    undefined,
    'Google Docs'
  );
  const data = (await res.json()) as {
    title?: string;
    body?: {
      content?: Array<{
        paragraph?: {
          elements?: Array<{ textRun?: { content?: string } }>;
        };
      }>;
    };
  };

  const parts: string[] = [];
  for (const el of data.body?.content ?? []) {
    if (el.paragraph?.elements) {
      const line = el.paragraph.elements.map((e) => e.textRun?.content ?? '').join('');
      parts.push(line);
    }
  }

  return {
    title: data.title || 'Google Doc',
    text: parts.join('').trim(),
  };
}

export async function fetchWorkspaceContextSummary(
  accessToken: string,
  kind: 'gmail' | 'calendar' | 'tasks'
): Promise<string> {
  if (kind === 'gmail') {
    const res = await googleApiFetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5',
      accessToken,
      undefined,
      'Gmail'
    );
    const list = (await res.json()) as { messages?: Array<{ id: string }> };
    const details = await Promise.all(
      (list.messages ?? []).slice(0, 5).map(async (m) => {
        const msgRes = await googleApiFetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`,
          accessToken,
          undefined,
          'Gmail'
        );
        const msg = (await msgRes.json()) as {
          snippet?: string;
          payload?: { headers?: Array<{ name: string; value: string }> };
        };
        const subject =
          msg.payload?.headers?.find((h) => h.name === 'Subject')?.value || '(No Subject)';
        const from = msg.payload?.headers?.find((h) => h.name === 'From')?.value || '';
        return `- **${subject}** (${from}): ${msg.snippet || ''}`;
      })
    );
    return `Recent Gmail Messages:\n${details.join('\n') || 'No recent messages found.'}`;
  }

  if (kind === 'calendar') {
    const nowIso = new Date().toISOString();
    const res = await googleApiFetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(
        nowIso
      )}&maxResults=8&singleEvents=true&orderBy=startTime`,
      accessToken,
      undefined,
      'Google Calendar'
    );
    const data = (await res.json()) as {
      items?: Array<{
        summary?: string;
        start?: { dateTime?: string; date?: string };
      }>;
    };
    const lines = (data.items ?? []).map(
      (ev) => `- ${ev.start?.dateTime || ev.start?.date || ''} — ${ev.summary || 'Untitled Event'}`
    );
    return `Upcoming Calendar Events:\n${lines.join('\n') || 'No upcoming events.'}`;
  }

  const res = await googleApiFetch(
    'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?maxResults=10',
    accessToken,
    undefined,
    'Google Tasks'
  );
  const data = (await res.json()) as {
    items?: Array<{ title?: string; status?: string }>;
  };
  const lines = (data.items ?? []).map(
    (t) => `- [${t.status === 'completed' ? 'x' : ' '}] ${t.title || 'Untitled Task'}`
  );
  return `Google Tasks:\n${lines.join('\n') || 'No active tasks.'}`;
}

export async function getFirebaseIdToken(): Promise<string | null> {
  if (!auth?.currentUser) return null;
  try {
    return await auth.currentUser.getIdToken();
  } catch {
    return null;
  }
}

export async function checkServerSessionStatus(): Promise<{
  authenticated: boolean;
  isOwner: boolean;
  email?: string;
  serverKeyAvailable: boolean;
}> {
  const idToken = await getFirebaseIdToken();
  if (!idToken) {
    return { authenticated: false, isOwner: false, serverKeyAvailable: false };
  }
  try {
    const res = await fetch('/api/auth/session-status', {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return { authenticated: false, isOwner: false, serverKeyAvailable: false };
    }
    return (await res.json()) as {
      authenticated: boolean;
      isOwner: boolean;
      email?: string;
      serverKeyAvailable: boolean;
    };
  } catch {
    return { authenticated: false, isOwner: false, serverKeyAvailable: false };
  }
}

const ACCOUNT_KEYRING_FILENAME = 'nou_ai_account_keys.json';

export async function saveAccountKeyringToDrive(params: {
  accessToken: string;
  folders: DriveFolderMap;
  accountEmail: string;
  payload: unknown;
}): Promise<void> {
  const q = encodeURIComponent(
    `'${params.folders.backupsId}' in parents and name = '${ACCOUNT_KEYRING_FILENAME}' and trashed = false`
  );
  const listRes = await googleApiFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    params.accessToken,
    undefined,
    'Google Drive'
  );
  const existing = (await listRes.json()) as { files?: Array<{ id: string }> };
  const existingFileId = existing.files?.[0]?.id;

  const blob = new Blob(
    [
      JSON.stringify(
        {
          app: 'Nou AI Account Keyring',
          accountEmail: params.accountEmail,
          updatedAt: new Date().toISOString(),
          data: params.payload,
        },
        null,
        2
      ),
    ],
    { type: 'application/json' }
  );

  const metadata: Record<string, unknown> = {
    name: ACCOUNT_KEYRING_FILENAME,
    mimeType: 'application/json',
  };
  if (!existingFileId) {
    metadata.parents = [params.folders.backupsId];
  }

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' })
  );
  form.append('file', blob, ACCOUNT_KEYRING_FILENAME);

  const uploadUrl = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=multipart&fields=id`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id';

  await googleApiFetch(
    uploadUrl,
    params.accessToken,
    {
      method: existingFileId ? 'PATCH' : 'POST',
      body: form,
    },
    'Google Drive'
  );
}

export async function loadAccountKeyringFromDrive<T>(params: {
  accessToken: string;
  folders: DriveFolderMap;
}): Promise<T | null> {
  const q = encodeURIComponent(
    `'${params.folders.backupsId}' in parents and name = '${ACCOUNT_KEYRING_FILENAME}' and trashed = false`
  );
  const listRes = await googleApiFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    params.accessToken,
    undefined,
    'Google Drive'
  );
  const existing = (await listRes.json()) as { files?: Array<{ id: string }> };
  const fileId = existing.files?.[0]?.id;
  if (!fileId) return null;

  const dlRes = await googleApiFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    params.accessToken,
    undefined,
    'Google Drive'
  );
  const parsed = (await dlRes.json()) as { data?: T };
  return parsed.data ?? null;
}

export async function loadAccountKeyringFromCloud<T>(): Promise<{
  keyring: T | null;
  updatedAt: number | null;
  supported: boolean;
}> {
  const idToken = await getFirebaseIdToken();
  if (!idToken) {
    return { keyring: null, updatedAt: null, supported: false };
  }
  try {
    const res = await fetch('/api/account/keyring', {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    const ct = res.headers.get('content-type') || '';
    if (res.status === 404 || !ct.includes('application/json')) {
      return { keyring: null, updatedAt: null, supported: false };
    }
    if (!res.ok) {
      return { keyring: null, updatedAt: null, supported: true };
    }
    const data = (await res.json()) as { keyring?: T | null; updatedAt?: number | null };
    return {
      keyring: data.keyring ?? null,
      updatedAt: data.updatedAt ?? null,
      supported: true,
    };
  } catch {
    return { keyring: null, updatedAt: null, supported: false };
  }
}

export async function saveAccountKeyringToCloud(payload: unknown): Promise<{
  ok: boolean;
  supported: boolean;
  updatedAt?: number;
}> {
  const idToken = await getFirebaseIdToken();
  if (!idToken) {
    return { ok: false, supported: false };
  }
  try {
    const res = await fetch('/api/account/keyring', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ keyring: payload }),
    });
    const ct = res.headers.get('content-type') || '';
    if (res.status === 404 || res.status === 405 || !ct.includes('application/json')) {
      return { ok: false, supported: false };
    }
    if (!res.ok) {
      return { ok: false, supported: true };
    }
    const data = (await res.json()) as { ok?: boolean; updatedAt?: number };
    return { ok: Boolean(data.ok), supported: true, updatedAt: data.updatedAt };
  } catch {
    return { ok: false, supported: false };
  }
}


