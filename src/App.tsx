import { useEffect, useState } from 'react';
import { ApiKeyManagerModal } from './components/ApiKeyManagerModal';
import { ChatWorkspace } from './components/ChatWorkspace';
import { DriveWorkspaceModal } from './components/DriveWorkspaceModal';
import { SettingsModal } from './components/SettingsModal';
import { SignInLanding } from './components/SignInLanding';
import {
  authorizeGoogleWorkspaceScopes,
  checkServerSessionStatus,
  initGoogleAuth,
  initializeDriveWorkspaceFolders,
  listDriveWorkspaceFiles,
  signInBasicGoogle,
  signOutGoogle,
} from './services/googleDriveService';
import {
  subscribeUserChats,
  subscribeWorkspaceKeyring,
} from './services/firestoreSyncService';
import { useWorkspaceStore } from './store/useWorkspaceStore';
import type { UserProfile } from './types';
import { formatToolConnectionError } from './utils/toolErrorHelpers';

export default function App() {
  const user = useWorkspaceStore((s) => s.user);
  const hasEnteredWorkspace = useWorkspaceStore((s) => s.hasEnteredWorkspace);
  const isApiKeyModalOpen = useWorkspaceStore((s) => s.isApiKeyModalOpen);
  const isDriveModalOpen = useWorkspaceStore((s) => s.isDriveModalOpen);
  const isSettingsModalOpen = useWorkspaceStore((s) => s.isSettingsModalOpen);

  const enterGuestWorkspace = useWorkspaceStore((s) => s.enterGuestWorkspace);
  const setServerOwnerAuthorized = useWorkspaceStore((s) => s.setServerOwnerAuthorized);
  const setAuthenticatedUser = useWorkspaceStore((s) => s.setAuthenticatedUser);
  const setNeedsDriveReauth = useWorkspaceStore((s) => s.setNeedsDriveReauth);
  const setDriveFolders = useWorkspaceStore((s) => s.setDriveFolders);
  const setDriveFiles = useWorkspaceStore((s) => s.setDriveFiles);
  const setDriveSyncStatus = useWorkspaceStore((s) => s.setDriveSyncStatus);
  const resetAuthToLanding = useWorkspaceStore((s) => s.resetAuthToLanding);
  const setApiKeyModalOpen = useWorkspaceStore((s) => s.setApiKeyModalOpen);
  const setDriveModalOpen = useWorkspaceStore((s) => s.setDriveModalOpen);
  const setSettingsModalOpen = useWorkspaceStore((s) => s.setSettingsModalOpen);
  const hydrateVaultWithoutPin = useWorkspaceStore((s) => s.hydrateVaultWithoutPin);
  const hydrateAccountFromCloud = useWorkspaceStore((s) => s.hydrateAccountFromCloud);
  const hydrateAccountFromDrive = useWorkspaceStore((s) => s.hydrateAccountFromDrive);
  const applyRemoteFirestoreKeyring = useWorkspaceStore((s) => s.applyRemoteFirestoreKeyring);
  const applyRemoteFirestoreChats = useWorkspaceStore((s) => s.applyRemoteFirestoreChats);
  const syncRouteFromHash = useWorkspaceStore((s) => s.syncRouteFromHash);
  const syncSystemTheme = useWorkspaceStore((s) => s.syncSystemTheme);

  const [authError, setAuthError] = useState<string | null>(null);

  const setupDriveAndAccountKeyring = async (token: string, profile: UserProfile) => {
    if (!token) {
      setNeedsDriveReauth(true, profile);
      return undefined;
    }
    setDriveSyncStatus('initializing');
    try {
      const folders = await initializeDriveWorkspaceFolders(token);
      setDriveFolders(folders);
      setDriveSyncStatus('synced');
      const [files] = await Promise.all([
        listDriveWorkspaceFiles(token, folders),
        hydrateAccountFromDrive(token, folders, profile),
      ]);
      setDriveFiles(files);
      return folders;
    } catch (err: unknown) {
      const msg = formatToolConnectionError('Google Drive', err);
      setDriveSyncStatus('error', msg);
      return undefined;
    }
  };

  useEffect(() => {
    void hydrateVaultWithoutPin();

    const mediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
    const handleSystemThemeChange = () => syncSystemTheme();
    mediaQuery?.addEventListener?.('change', handleSystemThemeChange);

    const unsubscribe = initGoogleAuth(
      (profile, token) => {
        setAuthenticatedUser(profile);
        void hydrateAccountFromCloud(profile);
        void checkServerSessionStatus().then((status) => {
          setServerOwnerAuthorized(status.serverKeyAvailable);
        });
        if (token) {
          void setupDriveAndAccountKeyring(token, profile);
        } else {
          setNeedsDriveReauth(true, profile);
        }
      },
      (existingUser) => {
        if (existingUser) {
          setAuthenticatedUser(existingUser);
          void hydrateAccountFromCloud(existingUser);
          setNeedsDriveReauth(true, existingUser);
          void checkServerSessionStatus().then((status) => {
            setServerOwnerAuthorized(status.serverKeyAvailable);
          });
        } else {
          setServerOwnerAuthorized(false);
          setNeedsDriveReauth(false, null);
        }
      }
    );

    const handleHashChange = () => syncRouteFromHash();
    window.addEventListener('hashchange', handleHashChange);

    return () => {
      mediaQuery?.removeEventListener?.('change', handleSystemThemeChange);
      window.removeEventListener('hashchange', handleHashChange);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!user || user.isGuest) return;
    const unsubKeyring = subscribeWorkspaceKeyring(
      user.uid,
      (remote) => {
        void applyRemoteFirestoreKeyring(remote);
      },
      () => {
        // Real-time listener errors are handled gracefully without crashing UI
      }
    );
    const unsubChats = subscribeUserChats(
      user.uid,
      (remoteChats, meta) => {
        applyRemoteFirestoreChats(remoteChats, { isAuthoritativeSnapshot: !meta.fromCache });
      },
      () => {
        // Real-time listener errors are handled gracefully without crashing UI
      }
    );
    return () => {
      unsubKeyring();
      unsubChats();
    };
  }, [user?.uid, user?.isGuest, applyRemoteFirestoreKeyring, applyRemoteFirestoreChats]);

  /**
   * Standard Google Sign-In uses basic profile/email scopes so unverified Workspace scopes
   * never block users with Error 403 access_denied.
   */
  const handleGoogleSignIn = async () => {
    setAuthError(null);
    try {
      const { profile, accessToken } = await signInBasicGoogle();
      setAuthenticatedUser(profile);
      const [status] = await Promise.all([
        checkServerSessionStatus(),
        hydrateAccountFromCloud(profile),
      ]);
      setServerOwnerAuthorized(status.serverKeyAvailable);
      if (accessToken) {
        const folders = await setupDriveAndAccountKeyring(accessToken, profile);
        if (folders) {
          setAuthenticatedUser(profile, folders);
        }
      } else {
        setNeedsDriveReauth(true, profile);
      }
    } catch (err: unknown) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Google Sign-In failed. You can still use Guest Local Workspace with your own API key.'
      );
    }
  };

  /**
   * Explicit Google Workspace scopes consent (Drive, Sheets, Docs, Gmail, Calendar, Tasks),
   * invoked when the user explicitly clicks Connect Drive / Workspace inside the app.
   */
  const handleWorkspaceDriveAuth = async () => {
    setAuthError(null);
    try {
      const { profile, accessToken } = await authorizeGoogleWorkspaceScopes();
      setAuthenticatedUser(profile);
      const [status, folders] = await Promise.all([
        checkServerSessionStatus(),
        setupDriveAndAccountKeyring(accessToken, profile),
      ]);
      setServerOwnerAuthorized(status.serverKeyAvailable);
      if (folders) {
        setAuthenticatedUser(profile, folders);
      }
    } catch (err: unknown) {
      const msg = formatToolConnectionError('Google Workspace', err);
      setDriveSyncStatus('error', msg);
      setAuthError(msg);
    }
  };

  const handleSignOut = async () => {
    await signOutGoogle();
    resetAuthToLanding();
  };

  return (
    <>
      {!hasEnteredWorkspace ? (
        <SignInLanding
          onGoogleSignIn={handleGoogleSignIn}
          onContinueAsGuest={enterGuestWorkspace}
          authError={authError}
        />
      ) : (
        <ChatWorkspace
          onGoogleSignIn={handleWorkspaceDriveAuth}
          onSignOut={handleSignOut}
        />
      )}

      <ApiKeyManagerModal
        isOpen={isApiKeyModalOpen}
        onClose={() => setApiKeyModalOpen(false)}
        onGoogleSignIn={handleGoogleSignIn}
      />

      <DriveWorkspaceModal
        isOpen={isDriveModalOpen}
        onClose={() => setDriveModalOpen(false)}
        onGoogleSignIn={handleWorkspaceDriveAuth}
      />

      <SettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        onGoogleSignIn={handleWorkspaceDriveAuth}
      />
    </>
  );
}
