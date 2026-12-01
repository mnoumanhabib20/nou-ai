import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  CloudOff,
  FolderSync,
  KeyRound,
  LogOut,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  Pin,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2,
} from 'lucide-react';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

interface SidebarProps {
  onGoogleSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export const Sidebar: React.FC<SidebarProps> = ({ onGoogleSignIn, onSignOut }) => {
  const [searchQuery, setSearchQuery] = useState('');

  const chats = useWorkspaceStore((s) => s.chats);
  const activeChatId = useWorkspaceStore((s) => s.activeChatId);
  const theme = useWorkspaceStore((s) => s.theme);
  const themePreference = useWorkspaceStore((s) => s.themePreference);
  const user = useWorkspaceStore((s) => s.user);
  const driveSyncStatus = useWorkspaceStore((s) => s.driveSyncStatus);
  const storedKeys = useWorkspaceStore((s) => s.storedKeys);
  const customEndpoints = useWorkspaceStore((s) => s.customEndpoints);
  const serverOwnerAuthorized = useWorkspaceStore((s) => s.serverOwnerAuthorized);
  const integrations = useWorkspaceStore((s) => s.integrations);
  const needsDriveReauth = useWorkspaceStore((s) => s.needsDriveReauth);

  const createNewChat = useWorkspaceStore((s) => s.createNewChat);
  const selectChat = useWorkspaceStore((s) => s.selectChat);
  const deleteChat = useWorkspaceStore((s) => s.deleteChat);
  const togglePinChat = useWorkspaceStore((s) => s.togglePinChat);
  const toggleTheme = useWorkspaceStore((s) => s.toggleTheme);
  const setSidebarOpen = useWorkspaceStore((s) => s.setSidebarOpen);
  const setApiKeyModalOpen = useWorkspaceStore((s) => s.setApiKeyModalOpen);
  const setDriveModalOpen = useWorkspaceStore((s) => s.setDriveModalOpen);
  const setSettingsModalOpen = useWorkspaceStore((s) => s.setSettingsModalOpen);

  const filteredChats = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? chats.filter(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.messages.some((m) => m.content.toLowerCase().includes(q))
        )
      : chats;

    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
  }, [chats, searchQuery]);

  const pinnedChats = filteredChats.filter((c) => c.pinned);
  const recentChats = filteredChats.filter((c) => !c.pinned);

  const configuredKeyCount =
    Object.keys(storedKeys).length + Object.keys(customEndpoints).length;
  const connectedIntegrationCount = Object.values(integrations).filter(
    (item) => item?.connected
  ).length;

  const renderChatRow = (chat: (typeof chats)[number]) => {
    const isActive = chat.id === activeChatId;
    return (
      <div
        key={chat.id}
        className={`group flex items-center justify-between gap-1.5 rounded-lg px-2.5 py-2 text-sm transition-colors ${
          isActive
            ? 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-medium'
            : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/50 dark:hover:bg-zinc-800/60'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            selectChat(chat.id);
            if (window.innerWidth < 1024) setSidebarOpen(false);
          }}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <span className="truncate">{chat.title}</span>
        </button>

        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
          <button
            type="button"
            onClick={() => togglePinChat(chat.id)}
            aria-label={chat.pinned ? `Unpin '${chat.title}'` : `Pin '${chat.title}'`}
            className={`rounded p-1 hover:bg-zinc-300/60 dark:hover:bg-zinc-700 ${
              chat.pinned ? 'text-blue-600 dark:text-blue-400 opacity-100' : 'text-zinc-500'
            }`}
          >
            <Pin className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => deleteChat(chat.id)}
            aria-label={`Delete '${chat.title}'`}
            className="rounded p-1 text-zinc-500 hover:bg-rose-100 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <aside
      aria-label="Workspace navigation sidebar"
      className="flex h-full w-[272px] shrink-0 flex-col border-r border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-[#141417] shadow-xl lg:shadow-none"
    >
      {/* Top Header */}
      <div className="flex items-center justify-between gap-2 px-3.5 pt-3.5 pb-2.5">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-8 items-center justify-center overflow-hidden rounded-lg bg-white ring-1 ring-zinc-200/80 dark:ring-zinc-700/80 shrink-0">
            <img
              src="./assets/aistudio/image_f2e4ccca.png"
              alt="Nou AI logo"
              className="h-full w-full object-contain object-top scale-[1.03]"
            />
          </div>
          <span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Nou AI
          </span>
        </div>

        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          aria-label="Collapse sidebar"
          className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

      {/* New Chat CTA */}
      <div className="px-3 pb-2.5 space-y-2">
        <button
          type="button"
          onClick={() => {
            createNewChat();
            if (window.innerWidth < 1024) setSidebarOpen(false);
          }}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-3 py-2 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 transition-colors whitespace-nowrap"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>New Chat</span>
        </button>

        {/* Search Chats */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats..."
            aria-label="Search chats"
            className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 pl-8 pr-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>
      </div>

      {/* Chat List */}
      <div className="flex-1 overflow-y-auto px-2.5 py-1 space-y-4">
        {pinnedChats.length > 0 && (
          <div>
            <div className="px-2 pb-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Pinned
            </div>
            <div className="space-y-0.5">{pinnedChats.map(renderChatRow)}</div>
          </div>
        )}

        <div>
          <div className="px-2 pb-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            Recent Chats
          </div>
          {recentChats.length > 0 ? (
            <div className="space-y-0.5">{recentChats.map(renderChatRow)}</div>
          ) : (
            <p className="px-2 py-3 text-xs text-zinc-500 dark:text-zinc-400">
              No matching conversations.
            </p>
          )}
        </div>
      </div>

      {/* Bottom Controls: Drive Sync, API Keys, Settings, Theme & User Profile */}
      <div className="border-t border-zinc-200 dark:border-zinc-800 p-3 space-y-2">
        {/* Drive Sync Status Trigger */}
        <button
          type="button"
          onClick={() => setDriveModalOpen(true)}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 py-2 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800/80 transition-colors"
        >
          <div className="flex items-center gap-2 min-w-0">
            {driveSyncStatus === 'synced' || driveSyncStatus === 'syncing' ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <CloudOff className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
            )}
            <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
              {driveSyncStatus === 'synced'
                ? 'Synced to Drive'
                : driveSyncStatus === 'syncing'
                ? 'Syncing to Drive...'
                : driveSyncStatus === 'initializing'
                ? 'Setting up Drive...'
                : 'Google Drive Sync'}
            </span>
          </div>
          <FolderSync className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
        </button>

        {/* API Keys & Priority Queue */}
        <button
          type="button"
          onClick={() => setApiKeyModalOpen(true)}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 py-2 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800/80 transition-colors"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <span className="font-medium text-zinc-800 dark:text-zinc-200">
              API Keys & Tokens
            </span>
          </div>
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
            {configuredKeyCount > 0
              ? `${configuredKeyCount} saved`
              : serverOwnerAuthorized
              ? 'Owner Key'
              : 'Add Key'}
          </span>
        </button>

        {/* Settings & Integrations */}
        <button
          type="button"
          onClick={() => setSettingsModalOpen(true, 'integrations')}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 py-2 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800/80 transition-colors"
        >
          <div className="flex items-center gap-2">
            <Settings className="h-3.5 w-3.5 text-zinc-600 dark:text-zinc-300 shrink-0" />
            <span className="font-medium text-zinc-800 dark:text-zinc-200">
              Settings & Tools
            </span>
          </div>
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
            {connectedIntegrationCount > 0 ? `${connectedIntegrationCount} active` : 'Apps'}
          </span>
        </button>

        {/* User Profile & Theme */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex min-w-0 items-center gap-2">
            {user?.photoURL ? (
              <img
                src={user.photoURL}
                alt={user.name}
                referrerPolicy="no-referrer"
                className="h-7 w-7 rounded-full object-cover border border-zinc-200 dark:border-zinc-700 shrink-0"
              />
            ) : (
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-200 dark:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 shrink-0">
                {(user?.name || 'G')[0].toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                {user?.name || 'Guest'}
              </div>
              {user?.isGuest || needsDriveReauth ? (
                <button
                  type="button"
                  onClick={onGoogleSignIn}
                  className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                >
                  {needsDriveReauth ? 'Reconnect Drive' : 'Sign in with Google'}
                </button>
              ) : (
                <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                  {user?.email}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={`Theme: ${
                themePreference === 'system' ? `System (${theme})` : theme
              }. Click to toggle Light/Dark`}
              className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
            >
              {themePreference === 'system' ? (
                <Monitor className="h-4 w-4" />
              ) : theme === 'dark' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
            {user && !user.isGuest && (
              <button
                type="button"
                onClick={onSignOut}
                aria-label="Sign out"
                className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
};
