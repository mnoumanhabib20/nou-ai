import { useEffect, useState } from 'react';
import { ApiKeyManagerModal } from './components/ApiKeyManagerModal';
import { ChatWorkspace } from './components/ChatWorkspace';
import { DriveWorkspaceModal } from './components/DriveWorkspaceModal';
import { SettingsModal } from './components/SettingsModal';
import { SignInLanding } from './components/SignInLanding';
import {
  checkServerSessionStatus,
  initGoogleAuth,
  initializeDriveWorkspaceFolders,
  listDriveWorkspaceFiles,
  signInWithGoogleDrive,
  signOutGoogle,
} from './services/googleDriveService';
import { useWorkspaceStore } from './store/useWorkspaceStore';
import type { UserProfile } from './types';

export default function App() {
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
  const hydrateAccountFromDrive = useWorkspaceStore((s) => s.hydrateAccountFromDrive);
  const syncSystemTheme = useWorkspaceStore((s) => s.syncSystemTheme);

  const [authError, setAuthError] = useState<string | null>(null);

  const setupDriveAndAccountKeyring = async (token: string, profile: UserProfile) => {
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
      const msg = err instanceof Error ? err.message : 'Drive setup failed';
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
        void checkServerSessionStatus().then((status) => {
          setServerOwnerAuthorized(status.serverKeyAvailable);
        });
        void setupDriveAndAccountKeyring(token, profile);
      },
      (existingUser) => {
        if (existingUser) {
          setAuthenticatedUser(existingUser);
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

    return () => {
      mediaQuery?.removeEventListener?.('change', handleSystemThemeChange);
      unsubscribe();
    };
  }, []);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    try {
      const { profile, accessToken } = await signInWithGoogleDrive();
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
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Google Sign-In failed. You can still use Guest Local Workspace with your own API key.'
      );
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
          onGoogleSignIn={handleGoogleSignIn}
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
        onGoogleSignIn={handleGoogleSignIn}
      />

      <SettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        onGoogleSignIn={handleGoogleSignIn}
      />
    </>
  );
}
