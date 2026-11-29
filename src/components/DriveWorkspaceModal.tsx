import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Folder,
  HardDrive,
  Loader2,
  RefreshCw,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  backupChatHistoryToDrive,
  deleteDriveFile,
  getInMemoryDriveToken,
  listDriveWorkspaceFiles,
} from '../services/googleDriveService';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { DriveSyncedFile } from '../types';

interface DriveWorkspaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGoogleSignIn: () => Promise<void>;
}

export const DriveWorkspaceModal: React.FC<DriveWorkspaceModalProps> = ({
  isOpen,
  onClose,
  onGoogleSignIn,
}) => {
  const user = useWorkspaceStore((s) => s.user);
  const driveFolders = useWorkspaceStore((s) => s.driveFolders);
  const driveFiles = useWorkspaceStore((s) => s.driveFiles);
  const driveSyncStatus = useWorkspaceStore((s) => s.driveSyncStatus);
  const chats = useWorkspaceStore((s) => s.chats);
  const activeChatId = useWorkspaceStore((s) => s.activeChatId);

  const setDriveFiles = useWorkspaceStore((s) => s.setDriveFiles);
  const setDriveSyncStatus = useWorkspaceStore((s) => s.setDriveSyncStatus);
  const updateChatDriveBackup = useWorkspaceStore((s) => s.updateChatDriveBackup);

  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<DriveSyncedFile | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeChat = chats.find((c) => c.id === activeChatId) ?? chats[0];

  const refreshFiles = async () => {
    const token = getInMemoryDriveToken();
    if (!token || !driveFolders) return;
    setIsLoadingFiles(true);
    setErrorMsg(null);
    try {
      const files = await listDriveWorkspaceFiles(token, driveFolders);
      setDriveFiles(files);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load Drive files');
    } finally {
      setIsLoadingFiles(false);
    }
  };

  useEffect(() => {
    if (isOpen && driveFolders && getInMemoryDriveToken()) {
      void refreshFiles();
    }
  }, [isOpen, driveFolders]);

  if (!isOpen) return null;

  const handleBackupChat = async () => {
    const token = getInMemoryDriveToken();
    if (!token || !driveFolders || !activeChat) return;
    setIsBackingUp(true);
    setDriveSyncStatus('syncing');
    setErrorMsg(null);
    try {
      const uploaded = await backupChatHistoryToDrive({
        accessToken: token,
        folders: driveFolders,
        chat: activeChat,
      });
      updateChatDriveBackup(activeChat.id, uploaded.id, uploaded.webViewLink);
      setDriveSyncStatus('synced');
      await refreshFiles();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Backup failed';
      setErrorMsg(msg);
      setDriveSyncStatus('error', msg);
    } finally {
      setIsBackingUp(false);
    }
  };

  const confirmDeleteFile = async () => {
    const token = getInMemoryDriveToken();
    if (!token || !pendingDelete) return;
    setIsDeleting(true);
    try {
      await deleteDriveFile(token, pendingDelete.id);
      setDriveFiles(driveFiles.filter((f) => f.id !== pendingDelete.id));
      setPendingDelete(null);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete Drive file');
    } finally {
      setIsDeleting(false);
    }
  };

  const tokenAvailable = Boolean(getInMemoryDriveToken()) && Boolean(driveFolders);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="drive-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619] shadow-xl">
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <HardDrive className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <div>
              <h2
                id="drive-modal-title"
                className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
              >
                Google Drive Workspace
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Automated structure inside <span className="font-mono">AI_Workspace_App</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Google Drive modal"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {!tokenAvailable || user?.isGuest ? (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-6 text-center space-y-3">
              <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                Connect your Google account to enable automated Drive folders
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                Upon sign-in, Nou AI creates <span className="font-mono">AI_Workspace_App</span>{' '}
                with <span className="font-mono">01_User_Uploads</span>,{' '}
                <span className="font-mono">02_Generated_Files</span>, and{' '}
                <span className="font-mono">03_Chat_History_Backups</span>.
              </p>
              <button
                type="button"
                onClick={onGoogleSignIn}
                className="gsi-material-button mx-auto"
              >
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg viewBox="0 0 48 48" style={{ display: 'block' }} aria-hidden="true">
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents">Sign in with Google</span>
                </div>
              </button>
            </div>
          ) : (
            <>
              {/* Folder Structure Summary */}
              <div className="grid gap-3 sm:grid-cols-3">
                {(
                  [
                    {
                      name: '01_User_Uploads',
                      desc: 'Uploaded PDFs, images & datasets',
                      id: driveFolders?.uploadsId,
                    },
                    {
                      name: '02_Generated_Files',
                      desc: 'Exported .xlsx, .docx, .pdf & HTML',
                      id: driveFolders?.generatedId,
                    },
                    {
                      name: '03_Chat_History_Backups',
                      desc: 'JSON conversation snapshots',
                      id: driveFolders?.backupsId,
                    },
                  ] as const
                ).map((folder) => (
                  <a
                    key={folder.name}
                    href={
                      folder.id
                        ? `https://drive.google.com/drive/folders/${folder.id}`
                        : 'https://drive.google.com'
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-3.5 hover:border-blue-500/50 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Folder className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                        <span className="truncate font-mono text-xs font-medium text-zinc-900 dark:text-zinc-100">
                          {folder.name}
                        </span>
                      </div>
                      <ExternalLink className="h-3 w-3 text-zinc-400 shrink-0" />
                    </div>
                    <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                      {folder.desc}
                    </p>
                  </a>
                ))}
              </div>

              {/* Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>
                    Status: {driveSyncStatus === 'syncing' ? 'Syncing...' : 'Synced to Drive'}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={refreshFiles}
                    disabled={isLoadingFiles}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isLoadingFiles ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleBackupChat}
                    disabled={isBackingUp || !activeChat}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {isBackingUp ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <UploadCloud className="h-3.5 w-3.5" />
                    )}
                    <span>Backup Current Chat</span>
                  </button>
                </div>
              </div>

              {errorMsg && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {errorMsg}
                </div>
              )}

              {/* Synced Files List */}
              <div className="overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400">
                    <tr>
                      <th className="px-3.5 py-2.5 font-medium">File Name</th>
                      <th className="px-3.5 py-2.5 font-medium">Folder</th>
                      <th className="px-3.5 py-2.5 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {driveFiles.length === 0 ? (
                      <tr>
                        <td
                          colSpan={3}
                          className="px-4 py-6 text-center text-zinc-500 dark:text-zinc-400"
                        >
                          {isLoadingFiles
                            ? 'Loading synced Drive files...'
                            : 'No files synced yet. Upload a file in chat or save an artifact to Drive.'}
                        </td>
                      </tr>
                    ) : (
                      driveFiles.map((file) => (
                        <tr key={file.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/40">
                          <td className="px-3.5 py-2.5 font-mono text-zinc-900 dark:text-zinc-100">
                            {file.name}
                          </td>
                          <td className="px-3.5 py-2.5 text-zinc-500 dark:text-zinc-400">
                            {file.folder}
                          </td>
                          <td className="px-3.5 py-2.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              {file.webViewLink && (
                                <a
                                  href={file.webViewLink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline"
                                >
                                  <span>Open</span>
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => setPendingDelete(file)}
                                aria-label={`Delete '${file.name}' from Google Drive`}
                                className="rounded p-1 text-zinc-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {/* Explicit Confirmation Dialog for Destructive Drive Operations */}
        {pendingDelete && (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-drive-delete-title"
            className="border-t border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-6 py-4 flex flex-wrap items-center justify-between gap-3"
          >
            <div>
              <h3
                id="confirm-drive-delete-title"
                className="text-xs font-semibold text-rose-900 dark:text-rose-100"
              >
                Delete '{pendingDelete.name}' from Google Drive?
              </h3>
              <p className="text-xs text-rose-700 dark:text-rose-300">
                This permanently removes the file from {pendingDelete.folder}.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                disabled={isDeleting}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeleteFile}
                disabled={isDeleting}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700"
              >
                {isDeleting ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
