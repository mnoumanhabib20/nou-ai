import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FolderGit2,
  KeyRound,
  Link2,
  Loader2,
  Monitor,
  Moon,
  Palette,
  Plug,
  Plus,
  Settings,
  ShieldCheck,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { INTEGRATIONS_CATALOG, PROVIDERS } from '../constants/providers';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { IntegrationId, ProviderId, ThemePreference } from '../types';
import { maskApiKey } from '../utils/cryptoVault';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGoogleSignIn: () => Promise<void>;
}

type OAuthConnectorId = 'github' | 'canva' | 'notion' | 'figma' | 'slack';

const PROVIDER_LOGIN_URLS: Record<OAuthConnectorId, { name: string; loginUrl: string }> = {
  github: { name: 'GitHub', loginUrl: 'https://github.com/login' },
  canva: { name: 'Canva', loginUrl: 'https://www.canva.com/login' },
  notion: { name: 'Notion', loginUrl: 'https://www.notion.so/login' },
  figma: { name: 'Figma', loginUrl: 'https://www.figma.com/login' },
  slack: { name: 'Slack', loginUrl: 'https://slack.com/signin' },
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  onGoogleSignIn,
}) => {
  const settingsTab = useWorkspaceStore((s) => s.settingsTab);
  const setSettingsModalOpen = useWorkspaceStore((s) => s.setSettingsModalOpen);
  const setApiKeyModalOpen = useWorkspaceStore((s) => s.setApiKeyModalOpen);
  const setDriveModalOpen = useWorkspaceStore((s) => s.setDriveModalOpen);

  const user = useWorkspaceStore((s) => s.user);
  const themePreference = useWorkspaceStore((s) => s.themePreference);
  const setThemePreference = useWorkspaceStore((s) => s.setThemePreference);
  const integrations = useWorkspaceStore((s) => s.integrations);
  const toggleIntegrationEnabled = useWorkspaceStore((s) => s.toggleIntegrationEnabled);
  const connectIntegration = useWorkspaceStore((s) => s.connectIntegration);
  const disconnectIntegration = useWorkspaceStore((s) => s.disconnectIntegration);

  const customInstructions = useWorkspaceStore((s) => s.customInstructions);
  const autoLearnInstructions = useWorkspaceStore((s) => s.autoLearnInstructions);
  const addCustomInstruction = useWorkspaceStore((s) => s.addCustomInstruction);
  const toggleCustomInstruction = useWorkspaceStore((s) => s.toggleCustomInstruction);
  const deleteCustomInstruction = useWorkspaceStore((s) => s.deleteCustomInstruction);
  const setAutoLearnInstructions = useWorkspaceStore((s) => s.setAutoLearnInstructions);
  const clearAutoLearnedInstructions = useWorkspaceStore((s) => s.clearAutoLearnedInstructions);

  const storedKeys = useWorkspaceStore((s) => s.storedKeys);
  const decryptedKeys = useWorkspaceStore((s) => s.decryptedKeys);
  const customEndpoints = useWorkspaceStore((s) => s.customEndpoints);
  const decryptedCustomKeys = useWorkspaceStore((s) => s.decryptedCustomKeys);
  const removeProviderKey = useWorkspaceStore((s) => s.removeProviderKey);
  const removeCustomEndpoint = useWorkspaceStore((s) => s.removeCustomEndpoint);
  const serverOwnerAuthorized = useWorkspaceStore((s) => s.serverOwnerAuthorized);
  const workspaceTokenAllowance = useWorkspaceStore((s) => s.workspaceTokenAllowance);
  const workspaceTokensUsed = useWorkspaceStore((s) => s.workspaceTokensUsed);

  const [connectingId, setConnectingId] = useState<OAuthConnectorId | null>(null);
  const [oauthNotice, setOauthNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [pendingAuthorize, setPendingAuthorize] = useState<{
    id: OAuthConnectorId;
    name: string;
    loginUrl: string;
    popupBlocked?: boolean;
  } | null>(null);
  const [authorizeLabel, setAuthorizeLabel] = useState('');

  // Custom Training Instructions form state
  const [instructionTitle, setInstructionTitle] = useState('');
  const [instructionText, setInstructionText] = useState('');

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const origin = event.origin;
      if (
        origin !== window.location.origin &&
        !origin.endsWith('.run.app') &&
        !origin.includes('localhost')
      ) {
        return;
      }
      if (event.data?.type === 'NOU_OAUTH_SUCCESS') {
        const provider = event.data.provider as IntegrationId;
        const label =
          typeof event.data.accountLabel === 'string' && event.data.accountLabel
            ? event.data.accountLabel
            : 'Authorized';
        connectIntegration(provider, {
          accountLabel: label,
          token: event.data.token || undefined,
        });
        setConnectingId(null);
        setPendingAuthorize(null);
        setOauthNotice({
          kind: 'success',
          text: `${provider.charAt(0).toUpperCase() + provider.slice(1)} authorized (${label}).`,
        });
      } else if (event.data?.type === 'NOU_OAUTH_ERROR') {
        setConnectingId(null);
        setOauthNotice({
          kind: 'error',
          text:
            typeof event.data.error === 'string'
              ? event.data.error
              : 'Authorization was cancelled or not completed.',
        });
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [connectIntegration]);

  if (!isOpen) return null;

  const openProviderBrowserAuth = (provider: OAuthConnectorId) => {
    const meta = PROVIDER_LOGIN_URLS[provider];
    const win = window.open(
      meta.loginUrl,
      `nou_login_${provider}`,
      'width=960,height=720,noopener,noreferrer'
    );
    setAuthorizeLabel('');
    setPendingAuthorize({
      id: provider,
      name: meta.name,
      loginUrl: meta.loginUrl,
      popupBlocked: !win,
    });
  };

  const handleOAuthConnect = async (provider: OAuthConnectorId) => {
    setOauthNotice(null);
    setPendingAuthorize(null);
    setConnectingId(provider);

    try {
      const res = await fetch(`/api/oauth/${provider}/url`);
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = (await res.json()) as { configured?: boolean; url?: string };
        if (data.configured && data.url) {
          const authPopup = window.open(
            data.url,
            `nou_oauth_${provider}`,
            'width=620,height=740'
          );
          if (!authPopup) {
            setConnectingId(null);
            setOauthNotice({
              kind: 'error',
              text: 'Popup was blocked by your browser. Please allow popups and click Connect again.',
            });
            return;
          }
          const watcher = window.setInterval(() => {
            if (authPopup.closed) {
              window.clearInterval(watcher);
              setConnectingId((current) => (current === provider ? null : current));
            }
          }, 600);
          return;
        }
      }

      // Interactive browser login + Authorize flow (works everywhere including GitHub Pages & static hosts)
      setConnectingId(null);
      openProviderBrowserAuth(provider);
    } catch {
      setConnectingId(null);
      openProviderBrowserAuth(provider);
    }
  };

  const handleConfirmAuthorize = () => {
    if (!pendingAuthorize) return;
    const label = authorizeLabel.trim() || `${pendingAuthorize.name} Account`;
    connectIntegration(pendingAuthorize.id, {
      accountLabel: label,
    });
    setOauthNotice({
      kind: 'success',
      text: `${pendingAuthorize.name} authorized and connected (${label}).`,
    });
    setPendingAuthorize(null);
    setAuthorizeLabel('');
  };

  const handleAddInstruction = (e: React.FormEvent) => {
    e.preventDefault();
    if (!instructionText.trim()) return;
    addCustomInstruction(instructionText, instructionTitle);
    setInstructionTitle('');
    setInstructionText('');
  };

  const googleWorkspaceTools = INTEGRATIONS_CATALOG.filter(
    (i) => i.category === 'google-workspace'
  );
  const externalTools = INTEGRATIONS_CATALOG.filter(
    (i) => i.category === 'developer-design'
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619] shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Settings className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <div>
              <h2
                id="settings-modal-title"
                className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
              >
                Workspace Settings & Integrations
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Connect tools via browser authorization, manage training instructions, and customize appearance.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Settings"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex flex-wrap items-center gap-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 px-6 py-2.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={settingsTab === 'integrations'}
            onClick={() => setSettingsModalOpen(true, 'integrations')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              settingsTab === 'integrations'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100'
            }`}
          >
            <Plug className="h-3.5 w-3.5" />
            <span>Tools & Integrations</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={settingsTab === 'instructions'}
            onClick={() => setSettingsModalOpen(true, 'instructions')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              settingsTab === 'instructions'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>
              Instructions
              {customInstructions.length > 0 ? ` (${customInstructions.length})` : ''}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={settingsTab === 'appearance'}
            onClick={() => setSettingsModalOpen(true, 'appearance')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              settingsTab === 'appearance'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100'
            }`}
          >
            <Palette className="h-3.5 w-3.5" />
            <span>Appearance</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={settingsTab === 'api-keys'}
            onClick={() => setSettingsModalOpen(true, 'api-keys')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              settingsTab === 'api-keys'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>API Keys & Tokens</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {oauthNotice && (
            <div
              className={`rounded-xl border px-4 py-2.5 text-xs ${
                oauthNotice.kind === 'success'
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                  : 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
              }`}
            >
              {oauthNotice.text}
            </div>
          )}

          {settingsTab === 'integrations' && (
            <div className="space-y-8">
              {/* Google Workspace Section */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      01. Google Workspace Tools
                    </h3>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Authorize Drive, Sheets, Docs, Slides, Gmail, Calendar, and Tasks directly in your browser.
                    </p>
                  </div>

                  {user?.isGuest ? (
                    <button
                      type="button"
                      onClick={() => void onGoogleSignIn()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
                    >
                      <span>Connect Google Workspace</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        setDriveModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Manage Drive Folders</span>
                    </button>
                  )}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  {googleWorkspaceTools.map((tool) => {
                    const state = integrations[tool.id];
                    return (
                      <div
                        key={tool.id}
                        className="flex items-start justify-between gap-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-4"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                              {tool.name}
                            </span>
                            {state?.connected && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                <CheckCircle2 className="h-3 w-3" />
                                <span>Connected</span>
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                            {tool.description}
                          </p>
                        </div>

                        {user?.isGuest ? (
                          <button
                            type="button"
                            onClick={() => void onGoogleSignIn()}
                            className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-2.5 py-1.5 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 whitespace-nowrap shrink-0"
                          >
                            <span>Connect</span>
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={Boolean(state?.enabled)}
                            aria-label={`Toggle ${tool.name}`}
                            onClick={() => toggleIntegrationEnabled(tool.id)}
                            className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                              state?.enabled
                                ? 'bg-blue-600'
                                : 'bg-zinc-300 dark:bg-zinc-700'
                            }`}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                state?.enabled ? 'translate-x-4.5' : 'translate-x-1'
                              }`}
                            />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Apps & Connectors (Browser Sign-In + Authorize Prompt) */}
              <section className="space-y-3">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    02. Apps & Connectors
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Click Connect to sign in on the app&apos;s website in a new window and click Authorize — no manual keys or environment variables needed.
                  </p>
                </div>

                {pendingAuthorize && (
                  <div
                    role="region"
                    aria-label={`Authorize ${pendingAuthorize.name}`}
                    className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/25 p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <ShieldCheck className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                        <div>
                          <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            Authorize {pendingAuthorize.name} Access
                          </h4>
                          <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-300">
                            {pendingAuthorize.popupBlocked
                              ? `Click "Open ${pendingAuthorize.name} Login" below to sign in, then click Authorize.`
                              : `${pendingAuthorize.name} opened in a new browser window. After signing in, click Authorize below to link your workspace.`}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPendingAuthorize(null)}
                        aria-label="Cancel authorization"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={authorizeLabel}
                        onChange={(e) => setAuthorizeLabel(e.target.value)}
                        placeholder={`Optional ${pendingAuthorize.name} username or workspace name`}
                        aria-label={`${pendingAuthorize.name} account name`}
                        className="min-w-[200px] flex-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                      <a
                        href={pendingAuthorize.loginUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
                      >
                        <span>Open {pendingAuthorize.name} Login</span>
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={handleConfirmAuthorize}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Authorize</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  {externalTools.map((tool) => {
                    const connectorId = tool.id as OAuthConnectorId;
                    const state = integrations[tool.id];
                    const isConnecting = connectingId === connectorId;

                    return (
                      <div
                        key={tool.id}
                        className="flex flex-col justify-between gap-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-4"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                {tool.name}
                              </span>
                              {state?.connected && (
                                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                                  <span className="truncate max-w-[140px]">
                                    {state.accountLabel || 'Authorized'}
                                  </span>
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                              {tool.description}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {state?.connected ? (
                            <>
                              <button
                                type="button"
                                disabled={isConnecting}
                                onClick={() => void handleOAuthConnect(connectorId)}
                                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/70 px-3 py-2 text-xs font-medium text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap"
                              >
                                {isConnecting ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <ExternalLink className="h-3.5 w-3.5" />
                                )}
                                <span>{isConnecting ? 'Authorizing...' : 'Reconnect'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => disconnectIntegration(tool.id)}
                                className="rounded-lg border border-rose-200 dark:border-rose-900/50 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 whitespace-nowrap"
                              >
                                Disconnect
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={isConnecting}
                              onClick={() => void handleOAuthConnect(connectorId)}
                              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-3.5 py-2 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-60 transition-colors whitespace-nowrap"
                            >
                              {isConnecting ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : tool.id === 'github' ? (
                                <FolderGit2 className="h-3.5 w-3.5" />
                              ) : (
                                <Link2 className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {isConnecting
                                  ? `Authorizing ${tool.name}...`
                                  : `Connect ${tool.name}`}
                              </span>
                              {!isConnecting && <ExternalLink className="h-3 w-3 opacity-70" />}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          )}

          {settingsTab === 'instructions' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-blue-200/80 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/15 p-4">
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Cross-Chat Training & Instructions
                  </h3>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                    Instructions you give in any chat (e.g. &ldquo;Always reply in Roman Urdu&rdquo;, &ldquo;Keep answers concise&rdquo;, &ldquo;Remember I study CS&rdquo;) are automatically learned and adopted across every conversation.
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-800 dark:text-zinc-200 shrink-0 cursor-pointer">
                  <span>Auto-learn from chats</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoLearnInstructions}
                    aria-label="Toggle auto-learn instructions from chats"
                    onClick={() => setAutoLearnInstructions(!autoLearnInstructions)}
                    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                      autoLearnInstructions
                        ? 'bg-blue-600'
                        : 'bg-zinc-300 dark:bg-zinc-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                        autoLearnInstructions ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </label>
              </div>

              <form
                onSubmit={handleAddInstruction}
                className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60 p-4 space-y-3"
              >
                <div className="space-y-1.5">
                  <label
                    htmlFor="instruction-title-input"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Rule Label (optional)
                  </label>
                  <input
                    id="instruction-title-input"
                    type="text"
                    value={instructionTitle}
                    onChange={(e) => setInstructionTitle(e.target.value)}
                    placeholder="e.g. Concise Engineering Style, Brand Voice, Exam Tutor..."
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="instruction-body-input"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Training Instruction
                  </label>
                  <textarea
                    id="instruction-body-input"
                    rows={3}
                    value={instructionText}
                    onChange={(e) => setInstructionText(e.target.value)}
                    placeholder="e.g. Always explain concepts with real-world code examples, verified references, and step-by-step summaries."
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={!instructionText.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Instruction</span>
                  </button>
                </div>
              </form>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    Saved &amp; Learned Instructions ({customInstructions.length})
                  </div>
                  {customInstructions.some((item) => item.source === 'auto-chat') && (
                    <button
                      type="button"
                      onClick={() => clearAutoLearnedInstructions()}
                      className="text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:underline"
                    >
                      Clear Auto-Learned
                    </button>
                  )}
                </div>

                {customInstructions.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 p-6 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    No training instructions added yet. Give any standing instruction in chat or add one above to customize how Nou AI behaves across all chats.
                  </div>
                ) : (
                  customInstructions.map((item) => (
                    <div
                      key={item.id}
                      className={`flex items-start justify-between gap-3 rounded-xl border p-4 transition-colors ${
                        item.enabled
                          ? 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60'
                          : 'border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/50 dark:bg-zinc-900/20 opacity-70'
                      }`}
                    >
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {item.title || 'Custom Rule'}
                          </span>
                          <span
                            className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                              item.enabled
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400'
                                : 'bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500'
                            }`}
                          >
                            {item.enabled ? 'Active' : 'Paused'}
                          </span>
                          <span
                            className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                              item.source === 'auto-chat'
                                ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                                : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400'
                            }`}
                          >
                            {item.source === 'auto-chat'
                              ? `Learned from chat${
                                  item.sourceChatTitle && item.sourceChatTitle !== 'New Conversation'
                                    ? ` · ${item.sourceChatTitle.slice(0, 22)}`
                                    : ''
                                }`
                              : 'Manual'}
                          </span>
                          {item.category && (
                            <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                              · {item.category}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap leading-relaxed">
                          {item.text}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={item.enabled}
                          aria-label={`Toggle instruction ${item.title}`}
                          onClick={() => toggleCustomInstruction(item.id)}
                          className={`relative inline-flex h-5 w-9 cursor-pointer items-center rounded-full transition-colors ${
                            item.enabled
                              ? 'bg-blue-600'
                              : 'bg-zinc-300 dark:bg-zinc-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                              item.enabled ? 'translate-x-4.5' : 'translate-x-1'
                            }`}
                          />
                        </button>

                        <button
                          type="button"
                          onClick={() => deleteCustomInstruction(item.id)}
                          aria-label={`Delete instruction ${item.title}`}
                          className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {settingsTab === 'appearance' && (
            <section className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Theme Preference
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Nou AI uses your operating system theme by default, or you can lock Light or Dark mode.
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                {(
                  [
                    {
                      id: 'system' as ThemePreference,
                      label: 'System Default',
                      desc: 'Matches OS appearance automatically',
                      icon: Monitor,
                    },
                    {
                      id: 'light' as ThemePreference,
                      label: 'Light Mode',
                      desc: 'Clean neutral alabaster canvas',
                      icon: Sun,
                    },
                    {
                      id: 'dark' as ThemePreference,
                      label: 'Dark Mode',
                      desc: 'Deep charcoal studio contrast',
                      icon: Moon,
                    },
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon;
                  const active = themePreference === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setThemePreference(opt.id)}
                      className={`rounded-xl border p-4 text-left transition-colors space-y-2 ${
                        active
                          ? 'border-blue-600 bg-blue-50/60 dark:bg-blue-950/30'
                          : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 hover:border-zinc-300 dark:hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <Icon
                          className={`h-4 w-4 ${
                            active ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-500'
                          }`}
                        />
                        {active && (
                          <CheckCircle2 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                        )}
                      </div>
                      <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {opt.label}
                      </div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">{opt.desc}</div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {settingsTab === 'api-keys' && (
            <section className="space-y-4">
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      API Key Vault & Token Balances
                    </h3>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                      {Object.keys(storedKeys).length + Object.keys(customEndpoints).length} key(s) saved in this{' '}
                      {user?.isGuest ? 'Guest session' : `${user?.email || 'account'} keyring`}.{' '}
                      {serverOwnerAuthorized
                        ? `Owner Workspace budget: ${workspaceTokensUsed.toLocaleString()} used / ${Math.max(
                            0,
                            workspaceTokenAllowance - workspaceTokensUsed
                          ).toLocaleString()} remaining.`
                        : 'Host workspace key is protected in Guest mode — add any provider link + API key in the manager.'}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      setApiKeyModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-4 py-2 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 whitespace-nowrap"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>Open API Keys & Token Manager</span>
                  </button>
                </div>
              </div>

              {(Object.keys(storedKeys).length > 0 || Object.keys(customEndpoints).length > 0) && (
                <div className="space-y-2.5">
                  <div className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    Saved Platform Keys (Delete to replace with another key)
                  </div>
                  {(Object.keys(storedKeys) as ProviderId[]).map((pid) => {
                    const entry = storedKeys[pid];
                    if (!entry) return null;
                    const cfg = PROVIDERS[pid];
                    const raw = decryptedKeys[pid];
                    return (
                      <div
                        key={pid}
                        className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {cfg?.name || pid}
                          </div>
                          <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                            {raw ? maskApiKey(raw) : 'Encrypted in vault'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeProviderKey(pid)}
                          aria-label={`Delete ${cfg?.name || pid} key`}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 px-2.5 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 whitespace-nowrap shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete Key</span>
                        </button>
                      </div>
                    );
                  })}

                  {Object.values(customEndpoints).map((ep) => {
                    const raw = decryptedCustomKeys[ep.id];
                    return (
                      <div
                        key={ep.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {ep.name}
                          </div>
                          <div className="truncate text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                            {raw ? maskApiKey(raw) : 'Encrypted in vault'} · {ep.resolvedBaseUrl}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeCustomEndpoint(ep.id)}
                          aria-label={`Delete ${ep.name} key`}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 px-2.5 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 whitespace-nowrap shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete Key</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
