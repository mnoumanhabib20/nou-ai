import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  CloudOff,
  FolderSync,
  KeyRound,
  LogOut,
  MessageSquare,
  Monitor,
  Moon,
  MoreVertical,
  PanelLeftClose,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

interface SidebarProps {
  onGoogleSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

interface FloatingMenuState {
  chatId: string;
  top: number;
  left: number;
}

export const Sidebar: React.FC<SidebarProps> = ({ onGoogleSignIn, onSignOut }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [menuState, setMenuState] = useState<FloatingMenuState | null>(null);
  const [renamingChatId, setRenamingChatId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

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
  const renameChat = useWorkspaceStore((s) => s.renameChat);
  const deleteChat = useWorkspaceStore((s) => s.deleteChat);
  const togglePinChat = useWorkspaceStore((s) => s.togglePinChat);
  const toggleTheme = useWorkspaceStore((s) => s.toggleTheme);
  const setSidebarOpen = useWorkspaceStore((s) => s.setSidebarOpen);
  const setApiKeyModalOpen = useWorkspaceStore((s) => s.setApiKeyModalOpen);
  const setDriveModalOpen = useWorkspaceStore((s) => s.setDriveModalOpen);
  const setSettingsModalOpen = useWorkspaceStore((s) => s.setSettingsModalOpen);

  useEffect(() => {
    if (!menuState) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-chat-menu-root="true"]')) return;
      if (target?.closest('[data-chat-menu-trigger="true"]')) return;
      setMenuState(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuState(null);
      }
    };

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('touchstart', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuState]);

  useEffect(() => {
    if (renamingChatId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingChatId]);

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

  const openChatMenu = (chatId: string, triggerEl: HTMLButtonElement) => {
    if (menuState?.chatId === chatId) {
      setMenuState(null);
      return;
    }
    const rect = triggerEl.getBoundingClientRect();
    const menuWidth = 156;
    const menuHeight = 128;
    const margin = 8;

    const clampedLeft = Math.max(
      margin,
      Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - margin)
    );
    const fitsBelow = rect.bottom + 4 + menuHeight <= window.innerHeight - margin;
    const top = fitsBelow
      ? rect.bottom + 4
      : Math.max(margin, rect.top - menuHeight - 4);

    setMenuState({ chatId, top, left: clampedLeft });
  };

  const commitRename = (chatId: string) => {
    if (renamingChatId !== chatId) return;
    renameChat(chatId, renameDraft);
    setRenamingChatId(null);
    setRenameDraft('');
  };

  const cancelRename = () => {
    setRenamingChatId(null);
    setRenameDraft('');
  };

  const activeMenuChat = menuState
    ? chats.find((c) => c.id === menuState.chatId) ?? null
    : null;

  const renderChatRow = (chat: (typeof chats)[number]) => {
    const isActive = chat.id === activeChatId;
    const isMenuOpen = menuState?.chatId === chat.id;
    const isRenaming = renamingChatId === chat.id;

    if (isRenaming) {
      return (
        <form
          key={chat.id}
          onSubmit={(e) => {
            e.preventDefault();
            commitRename(chat.id);
          }}
          className="flex items-center gap-1 rounded-lg bg-white dark:bg-zinc-900 border border-blue-600 px-2 py-1.5"
        >
          <input
            ref={renameInputRef}
            type="text"
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                cancelRename();
              }
            }}
            aria-label={`Rename '${chat.title}'`}
            className="min-w-0 flex-1 bg-transparent text-base sm:text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none"
          />
          <button
            type="submit"
            aria-label={`Save name for '${chat.title}'`}
            className="rounded p-1 text-emerald-600 dark:text-emerald-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
          >
            <Check className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={cancelRename}
            aria-label={`Cancel renaming '${chat.title}'`}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </form>
      );
    }

    return (
      <div
        key={chat.id}
        className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-2 text-sm transition-colors ${
          isActive
            ? 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-medium'
            : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/50 dark:hover:bg-zinc-800/60'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            setMenuState(null);
            selectChat(chat.id);
          }}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {chat.pinned ? (
            <Pin className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
          ) : (
            <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          )}
          <span className="truncate">{chat.title}</span>
        </button>

        <button
          type="button"
          data-chat-menu-trigger="true"
          onClick={(e) => {
            e.stopPropagation();
            openChatMenu(chat.id, e.currentTarget);
          }}
          aria-label={`Chat options for '${chat.title}'`}
          aria-haspopup="menu"
          aria-expanded={isMenuOpen}
          className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors shrink-0 ${
            isMenuOpen
              ? 'bg-zinc-300/70 dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100'
              : 'text-zinc-500 dark:text-zinc-400 hover:bg-zinc-300/60 dark:hover:bg-zinc-700 hover:text-zinc-900 dark:hover:text-zinc-100'
          }`}
        >
          <MoreVertical className="h-4 w-4" />
        </button>
      </div>
    );
  };

  return (
    <aside
      aria-label="Workspace navigation sidebar"
      className="relative flex h-full w-[272px] shrink-0 flex-col border-r border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-[#141417] shadow-xl lg:shadow-none"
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
          onClick={() => {
            setMenuState(null);
            setSidebarOpen(false);
          }}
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
            setMenuState(null);
            createNewChat();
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
            className="w-full rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 pl-8 pr-3 py-1.5 text-base sm:text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>
      </div>

      {/* Chat List */}
      <div
        onScroll={() => {
          if (menuState) setMenuState(null);
        }}
        className="flex-1 overflow-y-auto px-2.5 py-1 space-y-4"
      >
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

      {/* Floating 3-Dots Conversation Action Menu */}
      {menuState && activeMenuChat && (
        <div
          ref={menuContainerRef}
          data-chat-menu-root="true"
          role="menu"
          aria-label={`Actions for '${activeMenuChat.title}'`}
          style={{ top: menuState.top, left: menuState.left }}
          className="fixed z-50 w-[156px] rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#18181c] p-1 shadow-xl text-zinc-900 dark:text-zinc-100"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRenamingChatId(activeMenuChat.id);
              setRenameDraft(activeMenuChat.title);
              setMenuState(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            <Pencil className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
            <span>Rename</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              togglePinChat(activeMenuChat.id);
              setMenuState(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            <Pin className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
            <span>{activeMenuChat.pinned ? 'Unpin chat' : 'Pin chat'}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const id = activeMenuChat.id;
              setMenuState(null);
              deleteChat(id);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>Delete</span>
          </button>
        </div>
      )}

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
