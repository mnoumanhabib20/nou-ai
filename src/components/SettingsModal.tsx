import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FolderGit2,
  KeyRound,
  Link2,
  Loader2,
  Monitor,
  Moon,
  Palette,
  Plug,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { INTEGRATIONS_CATALOG } from '../constants/providers';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { IntegrationId, ThemePreference } from '../types';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGoogleSignIn: () => Promise<void>;
}

type OAuthConnectorId = 'github' | 'canva' | 'notion' | 'figma' | 'slack';

interface OAuthProviderStatus {
  id: OAuthConnectorId;
  name: string;
  configured: boolean;
  callbackUrl: string;
  setupUrl: string;
  clientIdEnv: string;
  clientSecretEnv: string;
}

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
  const storedKeys = useWorkspaceStore((s) => s.storedKeys);
  const customEndpoints = useWorkspaceStore((s) => s.customEndpoints);
  const serverOwnerAuthorized = useWorkspaceStore((s) => s.serverOwnerAuthorized);
  const workspaceTokenAllowance = useWorkspaceStore((s) => s.workspaceTokenAllowance);
  const workspaceTokensUsed = useWorkspaceStore((s) => s.workspaceTokensUsed);

  const [connectingId, setConnectingId] = useState<OAuthConnectorId | null>(null);
  const [oauthNotice, setOauthNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [oauthSetupPrompt, setOauthSetupPrompt] = useState<OAuthProviderStatus | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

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
            : 'Connected via OAuth';
        connectIntegration(provider, {
          accountLabel: label,
          token: event.data.token || undefined,
        });
        setConnectingId(null);
        setOauthSetupPrompt(null);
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

  const handleOAuthConnect = async (provider: OAuthConnectorId) => {
    setOauthNotice(null);
    setOauthSetupPrompt(null);
    setConnectingId(provider);
    try {
      const res = await fetch(`/api/oauth/${provider}/url`);
      const data = (await res.json()) as {
        configured?: boolean;
        url?: string;
        name?: string;
        callbackUrl?: string;
        setupUrl?: string;
        clientIdEnv?: string;
        clientSecretEnv?: string;
        error?: string;
      };

      if (!res.ok || !data.configured || !data.url) {
        setConnectingId(null);
        setOauthSetupPrompt({
          id: provider,
          name: data.name || provider.charAt(0).toUpperCase() + provider.slice(1),
          configured: false,
          callbackUrl:
            data.callbackUrl || `${window.location.origin}/auth/callback/${provider}`,
          setupUrl: data.setupUrl || 'https://github.com/settings/developers',
          clientIdEnv: data.clientIdEnv || `${provider.toUpperCase()}_CLIENT_ID`,
          clientSecretEnv:
            data.clientSecretEnv || `${provider.toUpperCase()}_CLIENT_SECRET`,
        });
        return;
      }

      const authPopup = window.open(
        data.url,
        `nou_oauth_${provider}`,
        'width=620,height=740'
      );
      if (!authPopup) {
        setConnectingId(null);
        setOauthNotice({
          kind: 'error',
          text: 'Popup was blocked by your browser. Please allow popups for this site and click Connect again.',
        });
        return;
      }

      // Clear spinner if user closes popup manually without completing
      const watcher = window.setInterval(() => {
        if (authPopup.closed) {
          window.clearInterval(watcher);
          setConnectingId((current) => (current === provider ? null : current));
        }
      }, 600);
    } catch (err: unknown) {
      setConnectingId(null);
      setOauthNotice({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : `Unable to initiate ${provider} browser authorization.`,
      });
    }
  };

  const handleCopyCallbackUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCallback(true);
      setTimeout(() => setCopiedCallback(false), 1600);
    } catch {
      // Ignore clipboard failure
    }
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
                Workspace Settings & Tool Integrations
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Connect Google Workspace, GitHub, Canva, Notion, Figma, and Slack via one-click browser sign-in.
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
          className="flex items-center gap-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 px-6 py-2.5"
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
                      Sign in with Google in your browser to authorize Drive, Sheets, Docs, Slides,
                      Gmail, Calendar, and Tasks.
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

              {/* Developer & Design Tools (GitHub, Canva, Notion, Figma, Slack) */}
              <section className="space-y-3">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    02. Apps & Connectors
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Click Connect to sign in on the provider&apos;s website and authorize access directly.
                  </p>
                </div>

                {oauthSetupPrompt && (
                  <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/25 p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h4 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          One-time OAuth App registration needed for {oauthSetupPrompt.name}
                        </h4>
                        <p className="mt-0.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                          Register your {oauthSetupPrompt.name} OAuth app using the redirect URL below and add{' '}
                          <code className="font-mono text-zinc-800 dark:text-zinc-200">
                            {oauthSetupPrompt.clientIdEnv}
                          </code>{' '}
                          and{' '}
                          <code className="font-mono text-zinc-800 dark:text-zinc-200">
                            {oauthSetupPrompt.clientSecretEnv}
                          </code>{' '}
                          to Secrets so users can sign in directly with one click.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setOauthSetupPrompt(null)}
                        aria-label="Dismiss OAuth setup guide"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-[11px] font-mono text-zinc-800 dark:text-zinc-200">
                        <span className="truncate">{oauthSetupPrompt.callbackUrl}</span>
                        <button
                          type="button"
                          onClick={() => void handleCopyCallbackUrl(oauthSetupPrompt.callbackUrl)}
                          className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-sans font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 shrink-0"
                        >
                          {copiedCallback ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          <span>{copiedCallback ? 'Copied' : 'Copy Callback URL'}</span>
                        </button>
                      </div>

                      <a
                        href={oauthSetupPrompt.setupUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
                      >
                        <span>Open {oauthSetupPrompt.name} Portal</span>
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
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
                                    {state.accountLabel || 'Connected'}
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
            <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-6 space-y-4">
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
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
