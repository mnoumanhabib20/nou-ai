import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Cloud,
  Coins,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  GripVertical,
  HelpCircle,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  Unlock,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import { PROVIDERS, USER_KEY_PROVIDERS } from '../constants/providers';
import { testCustomEndpoint, testProviderApiKey } from '../services/llmRouter';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { ProviderId } from '../types';
import { calculateTokenBudget, formatCompactTokens } from '../utils/contextGuard';
import { maskApiKey } from '../utils/cryptoVault';
import {
  isDeprecatedGeminiModel,
  isNonChatModel,
  MAX_MODELS_PER_CONNECTOR,
  rankAndFilterModels,
  upgradeDeprecatedModel,
} from '../utils/modelResolver';
import {
  getProviderApiKeyGuide,
  QUICK_PROVIDER_LINKS,
  resolveProviderLink,
} from '../utils/endpointResolver';

interface ApiKeyManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGoogleSignIn?: () => Promise<void>;
}

export const ApiKeyManagerModal: React.FC<ApiKeyManagerModalProps> = ({
  isOpen,
  onClose,
  onGoogleSignIn,
}) => {
  const user = useWorkspaceStore((s) => s.user);
  const serverOwnerAuthorized = useWorkspaceStore((s) => s.serverOwnerAuthorized);
  const keyringSyncStatus = useWorkspaceStore((s) => s.keyringSyncStatus);
  const priorityOrder = useWorkspaceStore((s) => s.priorityOrder);
  const storedKeys = useWorkspaceStore((s) => s.storedKeys);
  const decryptedKeys = useWorkspaceStore((s) => s.decryptedKeys);
  const customEndpoints = useWorkspaceStore((s) => s.customEndpoints);
  const decryptedCustomKeys = useWorkspaceStore((s) => s.decryptedCustomKeys);
  const selectedModelsByProvider = useWorkspaceStore((s) => s.selectedModelsByProvider);
  const workspaceTokenAllowance = useWorkspaceStore((s) => s.workspaceTokenAllowance);
  const workspaceTokensUsed = useWorkspaceStore((s) => s.workspaceTokensUsed);
  const pinProtected = useWorkspaceStore((s) => s.pinProtected);
  const vaultUnlocked = useWorkspaceStore((s) => s.vaultUnlocked);

  const setPriorityOrder = useWorkspaceStore((s) => s.setPriorityOrder);
  const setSelectedModelForProvider = useWorkspaceStore((s) => s.setSelectedModelForProvider);
  const setProviderTokenAllowance = useWorkspaceStore((s) => s.setProviderTokenAllowance);
  const addTokensToProvider = useWorkspaceStore((s) => s.addTokensToProvider);
  const saveProviderKey = useWorkspaceStore((s) => s.saveProviderKey);
  const removeProviderKey = useWorkspaceStore((s) => s.removeProviderKey);
  const saveCustomEndpoint = useWorkspaceStore((s) => s.saveCustomEndpoint);
  const removeCustomEndpoint = useWorkspaceStore((s) => s.removeCustomEndpoint);
  const setCustomEndpointModel = useWorkspaceStore((s) => s.setCustomEndpointModel);
  const addTokensToCustomEndpoint = useWorkspaceStore((s) => s.addTokensToCustomEndpoint);
  const unlockVaultWithPin = useWorkspaceStore((s) => s.unlockVaultWithPin);
  const enablePinProtection = useWorkspaceStore((s) => s.enablePinProtection);
  const disablePinProtection = useWorkspaceStore((s) => s.disablePinProtection);

  // Connect Any Provider via Link + API Key state
  const [linkUrl, setLinkUrl] = useState('https://aistudio.google.com');
  const [linkApiKey, setLinkApiKey] = useState('');
  const [showLinkApiKey, setShowLinkApiKey] = useState(false);
  const [linkLabelOverride, setLinkLabelOverride] = useState('');
  const [linkModelOverride, setLinkModelOverride] = useState('');
  const [isTestingLink, setIsTestingLink] = useState(false);
  const [linkStatusMsg, setLinkStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showApiKeyGuide, setShowApiKeyGuide] = useState(false);
  const [testingCustomId, setTestingCustomId] = useState<string | null>(null);
  const [customTestMsgs, setCustomTestMsgs] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  // Standard built-in provider state
  const [draftInputs, setDraftInputs] = useState<Partial<Record<ProviderId, string>>>({});
  const [draftTokens, setDraftTokens] = useState<Partial<Record<ProviderId, string>>>({});
  const [testingProvider, setTestingProvider] = useState<ProviderId | null>(null);
  const [testMessages, setTestMessages] = useState<
    Partial<Record<ProviderId, { ok: boolean; text: string }>>
  >({});
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

  const resolvedLink = useMemo(() => resolveProviderLink(linkUrl), [linkUrl]);
  const apiKeyGuide = useMemo(() => getProviderApiKeyGuide(linkUrl), [linkUrl]);

  if (!isOpen) return null;

  const isGuestSession = !user || user.isGuest;
  const customList = Object.values(customEndpoints);

  const handleConnectViaLink = async (shouldTest: boolean) => {
    setLinkStatusMsg(null);
    if (!resolvedLink.valid) {
      setLinkStatusMsg({ ok: false, text: resolvedLink.error || 'Enter a valid HTTPS provider link.' });
      return;
    }
    const cleanKey = linkApiKey.trim();
    if (!cleanKey) {
      setLinkStatusMsg({ ok: false, text: 'Enter your API key directly below the provider link.' });
      return;
    }

    const displayName = linkLabelOverride.trim() || resolvedLink.name;
    const initialModel = linkModelOverride.trim() || resolvedLink.suggestedModel;

    if (!shouldTest) {
      await saveCustomEndpoint({
        name: displayName,
        sourceUrl: linkUrl.trim(),
        resolvedBaseUrl: resolvedLink.resolvedBaseUrl,
        protocol: resolvedLink.protocol,
        defaultModel: initialModel,
        availableModels: [initialModel],
        rawKey: cleanKey,
      });
      setLinkApiKey('');
      setLinkStatusMsg({
        ok: true,
        text: `${displayName} encrypted and saved${!isGuestSession ? ' (syncing to Google Drive)' : ''}.`,
      });
      return;
    }

    setIsTestingLink(true);
    const result = await testCustomEndpoint({
      resolvedBaseUrl: resolvedLink.resolvedBaseUrl,
      protocol: resolvedLink.protocol,
      apiKey: cleanKey,
      model: initialModel,
    });
    setIsTestingLink(false);

    if (result.valid) {
      const models =
        result.models.length > 0 ? result.models : [initialModel];
      const chosenModel = linkModelOverride.trim() || models[0] || initialModel;
      await saveCustomEndpoint({
        name: displayName,
        sourceUrl: linkUrl.trim(),
        resolvedBaseUrl: resolvedLink.resolvedBaseUrl,
        protocol: resolvedLink.protocol,
        defaultModel: chosenModel,
        availableModels: models,
        rawKey: cleanKey,
        isValid: true,
        latencyMs: result.latencyMs,
      });
      setLinkApiKey('');
      setLinkStatusMsg({
        ok: true,
        text: `Connected ${displayName} (${result.latencyMs ?? 0}ms · ${models.length} models ready)`,
      });
    } else {
      setLinkStatusMsg({
        ok: false,
        text: result.error || 'Unable to verify API key on this provider endpoint.',
      });
    }
  };

  const handleTestExistingCustom = async (epId: string) => {
    const ep = customEndpoints[epId];
    const key = decryptedCustomKeys[epId];
    if (!ep || !key) return;
    setTestingCustomId(epId);
    const result = await testCustomEndpoint({
      resolvedBaseUrl: ep.resolvedBaseUrl,
      protocol: ep.protocol,
      apiKey: key,
      model: ep.defaultModel,
    });
    setTestingCustomId(null);

    if (result.valid) {
      const models =
        result.models.length > 0 ? result.models : ep.availableModels;
      const cleanedCurrent =
        isNonChatModel(ep.defaultModel) ||
        (ep.protocol === 'gemini' && isDeprecatedGeminiModel(ep.defaultModel))
          ? ''
          : ep.defaultModel;
      const chosenModel =
        (cleanedCurrent && models.includes(cleanedCurrent) ? cleanedCurrent : '') ||
        result.models[0] ||
        upgradeDeprecatedModel(
          ep.protocol === 'gemini' ? 'gemini' : 'openai-compatible',
          ep.defaultModel
        );
      await saveCustomEndpoint({
        id: ep.id,
        name: ep.name,
        sourceUrl: ep.sourceUrl,
        resolvedBaseUrl: ep.resolvedBaseUrl,
        protocol: ep.protocol,
        defaultModel: chosenModel,
        availableModels: models,
        rawKey: key,
        isValid: true,
        latencyMs: result.latencyMs,
      });
      setCustomTestMsgs((prev) => ({
        ...prev,
        [epId]: {
          ok: true,
          text: `Connected (${result.latencyMs ?? 0}ms · ${result.models.length} models)`,
        },
      }));
    } else {
      setCustomTestMsgs((prev) => ({
        ...prev,
        [epId]: {
          ok: false,
          text: result.error || 'Connection failed.',
        },
      }));
    }
  };

  const handleTestBuiltInConnection = async () => {
    setTestingProvider('gemini-server');
    const result = await testProviderApiKey('gemini-server', '');
    setTestingProvider(null);
    setTestMessages((prev) => ({
      ...prev,
      'gemini-server': result.valid
        ? {
            ok: true,
            text: `Connected (${result.latencyMs ?? 120}ms · ${result.models.length} models ready)`,
          }
        : {
            ok: false,
            text: result.error || 'Connection test failed.',
          },
    }));
  };

  const handleSaveAndTest = async (provider: ProviderId, shouldTest: boolean) => {
    const rawKey = (draftInputs[provider] ?? decryptedKeys[provider] ?? '').trim();
    if (!rawKey) {
      setTestMessages((prev) => ({
        ...prev,
        [provider]: { ok: false, text: 'Enter an API key first.' },
      }));
      return;
    }

    const parsedAllowance = draftTokens[provider]
      ? Number(draftTokens[provider])
      : undefined;

    if (!shouldTest) {
      await saveProviderKey(provider, rawKey, {
        tokenAllowance:
          parsedAllowance && !Number.isNaN(parsedAllowance) ? parsedAllowance : undefined,
      });
      setDraftInputs((prev) => ({ ...prev, [provider]: '' }));
      setTestMessages((prev) => ({
        ...prev,
        [provider]: { ok: true, text: 'API key encrypted and saved.' },
      }));
      return;
    }

    setTestingProvider(provider);
    const result = await testProviderApiKey(provider, rawKey);
    setTestingProvider(null);

    if (result.valid) {
      const currentSelected = selectedModelsByProvider[provider];
      const nonDeprecatedCurrent =
        currentSelected &&
        !isNonChatModel(currentSelected) &&
        !((provider === 'gemini' || provider === 'gemini-server') &&
          isDeprecatedGeminiModel(currentSelected))
          ? currentSelected
          : '';
      const selectedModel =
        nonDeprecatedCurrent ||
        result.models[0] ||
        PROVIDERS[provider].defaultModel;
      await saveProviderKey(provider, rawKey, {
        isValid: true,
        latencyMs: result.latencyMs,
        fetchedModels: result.models,
        selectedModel,
        tokenAllowance:
          parsedAllowance && !Number.isNaN(parsedAllowance) ? parsedAllowance : undefined,
      });
      setDraftInputs((prev) => ({ ...prev, [provider]: '' }));
      setTestMessages((prev) => ({
        ...prev,
        [provider]: {
          ok: true,
          text: `Connected (${result.latencyMs ?? 0}ms · ${result.models.length} models fetched)`,
        },
      }));
    } else {
      setTestMessages((prev) => ({
        ...prev,
        [provider]: {
          ok: false,
          text: result.error || 'Connection test failed.',
        },
      }));
    }
  };

  const handleDeleteBuiltInKey = (provider: ProviderId, providerName: string) => {
    removeProviderKey(provider);
    setDraftInputs((prev) => ({ ...prev, [provider]: '' }));
    setDraftTokens((prev) => ({ ...prev, [provider]: '' }));
    setTestMessages((prev) => ({
      ...prev,
      [provider]: {
        ok: true,
        text: `${providerName} key deleted. You can add a new key for this platform anytime.`,
      },
    }));
  };

  const handleDeleteCustomEndpoint = (epId: string, epName: string) => {
    removeCustomEndpoint(epId);
    setCustomTestMsgs((prev) => {
      const next = { ...prev };
      delete next[epId];
      return next;
    });
    setLinkStatusMsg({
      ok: true,
      text: `${epName} key deleted. Enter a new key above to reconnect this platform.`,
    });
  };

  const movePriority = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= priorityOrder.length) return;
    const next = [...priorityOrder];
    const [item] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, item);
    setPriorityOrder(next);
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    const ok = await unlockVaultWithPin(pinInput);
    if (!ok) {
      setPinError('Incorrect PIN. Unable to decrypt stored API keys.');
    } else {
      setPinInput('');
    }
  };

  const handleSetPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pinInput.trim().length < 4) {
      setPinError('Use at least 4 characters for your encryption PIN.');
      return;
    }
    setPinError(null);
    await enablePinProtection(pinInput.trim());
    setPinInput('');
  };

  const builtInBudget = calculateTokenBudget(workspaceTokensUsed, workspaceTokenAllowance);
  const builtInStatus = testMessages['gemini-server'];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-key-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-2.5 sm:p-4 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800 px-4 py-3 sm:px-6 sm:py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <KeyRound className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" />
            <div className="min-w-0">
              <h2
                id="api-key-modal-title"
                className="text-sm sm:text-base font-semibold text-zinc-900 dark:text-zinc-100"
              >
                API Keys, Provider Links & Token Budgets
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Connect any provider by link + API key, manage per-account keys, and rank failover priority.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close API Key Manager"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-5 sm:space-y-6">
          {/* Account Isolation & Keyring Sync Banner */}
          <section
            className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 ${
              isGuestSession
                ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20'
                : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20'
            }`}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              {isGuestSession ? (
                <Lock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              ) : (
                <UserCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {isGuestSession
                    ? 'Guest Mode · Host API Key Protected'
                    : serverOwnerAuthorized
                    ? `Signed in as Workspace Owner (${user?.email})`
                    : `Signed in as ${user?.email} · Account Keyring Active`}
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                  {isGuestSession
                    ? 'Guest sessions never use the host key. Connect any provider link + key below, or sign in with Google to auto-load keys linked to your Google account.'
                    : keyringSyncStatus === 'loading'
                    ? 'Loading encrypted keys from your Google Drive (AI_Workspace_App)...'
                    : 'Your API keys are isolated to this Google account and auto-synced to your personal Google Drive.'}
                </p>
              </div>
            </div>

            {isGuestSession && onGoogleSignIn ? (
              <button
                type="button"
                onClick={() => void onGoogleSignIn()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-3 py-1.5 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 whitespace-nowrap shrink-0"
              >
                <Cloud className="h-3.5 w-3.5" />
                <span>Sign in with Google</span>
              </button>
            ) : (
              !isGuestSession && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap shrink-0">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Drive Keyring Synced</span>
                </span>
              )
            )}
          </section>

          {/* Connect Any Provider via Link + API Key */}
          <section className="rounded-2xl border border-blue-200/80 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/15 p-3.5 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <Link2 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Connect Any Provider by Link & API Key
                  </h3>
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                  Paste any AI portal or endpoint link (such as{' '}
                  <code className="font-mono">aistudio.google.com</code>,{' '}
                  <code className="font-mono">api.openai.com</code>,{' '}
                  <code className="font-mono">api.mistral.ai</code>, or any HTTPS gateway) and enter your key below.
                </p>
              </div>
            </div>

            {/* Quick Link Presets */}
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PROVIDER_LINKS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setLinkUrl(preset.url);
                    setLinkLabelOverride('');
                    setLinkModelOverride('');
                    setLinkStatusMsg(null);
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    linkUrl.includes(preset.label)
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="space-y-3">
              {/* Row 1: Provider Link */}
              <div className="space-y-1">
                <label
                  htmlFor="custom-provider-link-input"
                  className="block text-xs font-medium text-zinc-800 dark:text-zinc-200"
                >
                  Provider Link or Base URL
                </label>
                <div className="relative">
                  <Globe className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-400" />
                  <input
                    id="custom-provider-link-input"
                    type="text"
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    placeholder="https://aistudio.google.com or https://api.mistral.ai/v1"
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-9 pr-3 py-2 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                {resolvedLink.valid ? (
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-start gap-1.5 min-w-0">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span className="min-w-0 break-words">
                      Detected <strong>{resolvedLink.name}</strong> ({resolvedLink.protocol}) →{' '}
                      <code className="font-mono break-all">{resolvedLink.resolvedBaseUrl}</code>
                    </span>
                  </p>
                ) : (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400">
                    {resolvedLink.error}
                  </p>
                )}
              </div>

              {/* Row 2: API Key directly below the link */}
              <div className="space-y-1">
                <label
                  htmlFor="custom-provider-apikey-input"
                  className="block text-xs font-medium text-zinc-800 dark:text-zinc-200"
                >
                  API Key
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-400" />
                  <input
                    id="custom-provider-apikey-input"
                    type={showLinkApiKey ? 'text' : 'password'}
                    value={linkApiKey}
                    onChange={(e) => setLinkApiKey(e.target.value)}
                    placeholder="Paste your API key for the link above..."
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-9 pr-10 py-2 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLinkApiKey((v) => !v)}
                    aria-label={showLinkApiKey ? 'Hide API key' : 'Show API key'}
                    className="absolute right-2.5 top-2 rounded p-0.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                  >
                    {showLinkApiKey ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              {/* Row 3: Optional Label & Model + Connect Buttons */}
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor="custom-provider-label-input"
                    className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
                  >
                    Connection Label (optional)
                  </label>
                  <input
                    id="custom-provider-label-input"
                    type="text"
                    value={linkLabelOverride}
                    onChange={(e) => setLinkLabelOverride(e.target.value)}
                    placeholder={resolvedLink.valid ? resolvedLink.name : 'Custom Provider'}
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="custom-provider-model-input"
                    className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
                  >
                    Default Model ID (auto-detected on test)
                  </label>
                  <input
                    id="custom-provider-model-input"
                    type="text"
                    value={linkModelOverride}
                    onChange={(e) => setLinkModelOverride(e.target.value)}
                    placeholder={resolvedLink.suggestedModel || 'gpt-4o-mini'}
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs font-mono text-zinc-900 dark:text-zinc-100"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleConnectViaLink(true)}
                  disabled={isTestingLink}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
                >
                  {isTestingLink ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Activity className="h-3.5 w-3.5" />
                  )}
                  <span>Test & Connect Key</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleConnectViaLink(false)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
                >
                  <span>Save Key</span>
                </button>
                <button
                  type="button"
                  aria-expanded={showApiKeyGuide}
                  onClick={() => setShowApiKeyGuide((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                    showApiKeyGuide
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                      : 'border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                  }`}
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                  <span>{showApiKeyGuide ? 'Hide Key Guide' : 'How to get API Key'}</span>
                </button>
              </div>

              {showApiKeyGuide && (
                <div className="rounded-xl border border-blue-200/80 dark:border-blue-900/60 bg-white dark:bg-zinc-900/90 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      How to get your {apiKeyGuide.providerName} API Key
                    </div>
                    <a
                      href={apiKeyGuide.keyPageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 whitespace-nowrap"
                    >
                      <span>Open {apiKeyGuide.keyPageLabel}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-xs text-zinc-600 dark:text-zinc-300">
                    {apiKeyGuide.steps.map((step, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {step}
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {linkStatusMsg && (
                <div
                  className={`flex items-center gap-1.5 text-xs ${
                    linkStatusMsg.ok
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {linkStatusMsg.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{linkStatusMsg.text}</span>
                </div>
              )}
            </div>

            {/* Connected Link-Based Providers */}
            {customList.length > 0 && (
              <div className="pt-2 border-t border-blue-200/60 dark:border-blue-900/40 space-y-2.5">
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  Connected Custom Provider Endpoints ({customList.length})
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  {customList.map((ep) => {
                    const decrypted = decryptedCustomKeys[ep.id];
                    const budget = calculateTokenBudget(
                      ep.tokensUsed ?? 0,
                      ep.tokenAllowance ?? 500_000
                    );
                    const testMsg = customTestMsgs[ep.id];
                    return (
                      <div
                        key={ep.id}
                        className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/80 p-3.5 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                {ep.name}
                              </span>
                              {ep.isValid && (
                                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              )}
                            </div>
                            <div className="truncate text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                              {ep.resolvedBaseUrl}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteCustomEndpoint(ep.id, ep.name)}
                            aria-label={`Delete ${ep.name} key`}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 px-2 py-1 text-[11px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition-colors whitespace-nowrap shrink-0"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Delete Key</span>
                          </button>
                        </div>

                        {decrypted && (
                          <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                            Key: {maskApiKey(decrypted)} · {ep.protocol}
                          </div>
                        )}

                        <div className="flex items-center gap-2">
                          <select
                            value={ep.defaultModel}
                            onChange={(e) => setCustomEndpointModel(ep.id, e.target.value)}
                            aria-label={`Select model for ${ep.name}`}
                            className="min-w-0 flex-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2 py-1 text-xs text-zinc-800 dark:text-zinc-200"
                          >
                            {ep.availableModels
                              .filter((m) => !isNonChatModel(m))
                              .slice(0, MAX_MODELS_PER_CONNECTOR)
                              .map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => void handleTestExistingCustom(ep.id)}
                            disabled={testingCustomId === ep.id}
                            className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-2.5 py-1 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 whitespace-nowrap"
                          >
                            {testingCustomId === ep.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Activity className="h-3 w-3" />
                            )}
                            <span>Test</span>
                          </button>
                        </div>

                        <div className="flex items-center justify-between text-[11px] tabular-nums text-zinc-600 dark:text-zinc-400">
                          <span>
                            Used: {formatCompactTokens(budget.usedTokens)} · Left:{' '}
                            <strong className="text-zinc-900 dark:text-zinc-100">
                              {formatCompactTokens(budget.remainingTokens)}
                            </strong>
                          </span>
                          <button
                            type="button"
                            onClick={() => addTokensToCustomEndpoint(ep.id, 500_000)}
                            className="text-blue-600 dark:text-blue-400 font-medium hover:underline"
                          >
                            +500K tokens
                          </button>
                        </div>

                        {testMsg && (
                          <p
                            className={`text-[11px] ${
                              testMsg.ok
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {testMsg.text}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* PIN Protection Bar */}
          <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                {pinProtected ? (
                  <Lock className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Unlock className="h-4 w-4 text-zinc-500" />
                )}
                <div>
                  <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {pinProtected
                      ? vaultUnlocked
                        ? 'Account Vault Unlocked (PIN-Protected AES-GCM)'
                        : 'Account Vault Locked — Enter PIN to Decrypt Keys'
                      : 'Account-Salted AES-GCM Encryption Active'}
                  </div>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {pinProtected
                      ? 'Keys are isolated per account and require your PIN on reload.'
                      : 'Optionally set a PIN lock to encrypt your account vault.'}
                  </p>
                </div>
              </div>

              {!vaultUnlocked ? (
                <form onSubmit={handleUnlock} className="flex items-center gap-2">
                  <input
                    type="password"
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder="Enter PIN"
                    aria-label="Enter vault PIN"
                    className="w-36 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100"
                  />
                  <button
                    type="submit"
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
                  >
                    Unlock Vault
                  </button>
                </form>
              ) : pinProtected ? (
                <button
                  type="button"
                  onClick={() => disablePinProtection()}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
                >
                  Remove PIN Lock
                </button>
              ) : (
                <form onSubmit={handleSetPin} className="flex items-center gap-2">
                  <input
                    type="password"
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder="Set 4+ char PIN"
                    aria-label="Set encryption PIN"
                    className="w-36 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100"
                  />
                  <button
                    type="submit"
                    className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
                  >
                    Enable PIN
                  </button>
                </form>
              )}
            </div>
            {pinError && (
              <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">{pinError}</p>
            )}
          </section>

          {/* Workspace Owner Built-in Gemini Card (Locked for Guest / Non-owner) */}
          <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Google Gemini (Workspace Owner Key)
                  </h3>
                  {serverOwnerAuthorized ? (
                    <span className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                      · Owner Verified
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400 font-medium">
                      <Lock className="h-3 w-3" />
                      <span>Owner-Only (Disabled in Guest Mode)</span>
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {serverOwnerAuthorized
                    ? 'Active for your verified workspace owner Google account.'
                    : 'Protected so Guest users never consume the owner quota. Use the Link + API Key section above or sign in with Google.'}
                </p>
              </div>

              {serverOwnerAuthorized ? (
                <button
                  type="button"
                  onClick={handleTestBuiltInConnection}
                  disabled={testingProvider === 'gemini-server'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-3 py-1.5 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 whitespace-nowrap"
                >
                  {testingProvider === 'gemini-server' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Activity className="h-3.5 w-3.5" />
                  )}
                  <span>Test Connection</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setLinkUrl('https://aistudio.google.com');
                    document.getElementById('custom-provider-apikey-input')?.focus();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 px-3 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950/50 whitespace-nowrap"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>Use aistudio.google.com Key</span>
                </button>
              )}
            </div>

            {serverOwnerAuthorized && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-zinc-100 dark:border-zinc-800/80 text-xs">
                <div className="flex items-center gap-4 tabular-nums">
                  <span className="text-zinc-600 dark:text-zinc-400">
                    Used:{' '}
                    <strong className="text-zinc-900 dark:text-zinc-100">
                      {formatCompactTokens(builtInBudget.usedTokens)}
                    </strong>
                  </span>
                  <span className="text-zinc-600 dark:text-zinc-400">
                    Remaining:{' '}
                    <strong className="text-emerald-700 dark:text-emerald-400">
                      {formatCompactTokens(builtInBudget.remainingTokens)}
                    </strong>
                  </span>
                  <span className="text-zinc-500 dark:text-zinc-400">
                    Allowance: {formatCompactTokens(builtInBudget.allowanceTokens)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => addTokensToProvider('gemini-server', 250_000)}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200 dark:border-zinc-700 px-2 py-1 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <Plus className="h-3 w-3" />
                    <span>250K tokens</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => addTokensToProvider('gemini-server', 1_000_000)}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200 dark:border-zinc-700 px-2 py-1 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <Plus className="h-3 w-3" />
                    <span>1M tokens</span>
                  </button>
                </div>
              </div>
            )}

            {builtInStatus && (
              <div
                className={`flex items-center gap-1.5 text-xs ${
                  builtInStatus.ok
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {builtInStatus.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{builtInStatus.text}</span>
              </div>
            )}
          </section>

          {/* Standard Provider Key Cards */}
          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                02. Built-in Provider Vault Cards
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Quick-manage keys for Gemini, OpenAI, Anthropic, Groq, OpenRouter, and DeepSeek.
              </p>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {USER_KEY_PROVIDERS.map((providerId) => {
                const cfg = PROVIDERS[providerId];
                const saved = storedKeys[providerId];
                const decrypted = decryptedKeys[providerId];
                const draft = draftInputs[providerId] ?? '';
                const testStatus = testMessages[providerId];
                const rawChoices =
                  saved?.fetchedModels && saved.fetchedModels.length > 0
                    ? saved.fetchedModels
                    : cfg.availableModels.map((m) => m.id);
                const modelChoices = rankAndFilterModels(
                  providerId,
                  rawChoices,
                  MAX_MODELS_PER_CONNECTOR
                );
                const selectedModel =
                  (selectedModelsByProvider[providerId] &&
                  modelChoices.includes(selectedModelsByProvider[providerId]!)
                    ? selectedModelsByProvider[providerId]!
                    : modelChoices[0]) || cfg.defaultModel;

                const providerBudget = calculateTokenBudget(
                  saved?.tokensUsed ?? 0,
                  saved?.tokenAllowance ?? cfg.defaultTokenAllowance
                );

                return (
                  <div
                    key={providerId}
                    className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            {cfg.name}
                          </h4>
                          {saved?.isValid && (
                            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                          )}
                        </div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                          {cfg.description}
                        </p>
                      </div>

                      {saved && (
                        <button
                          type="button"
                          onClick={() => handleDeleteBuiltInKey(providerId, cfg.name)}
                          aria-label={`Delete ${cfg.name} key`}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 px-2 py-1 text-[11px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Delete Key</span>
                        </button>
                      )}
                    </div>

                    {decrypted && !draft && (
                      <div className="text-xs font-mono text-zinc-600 dark:text-zinc-400">
                        Saved key: {maskApiKey(decrypted)}
                      </div>
                    )}

                    <div className="flex items-center gap-1.5">
                      <input
                        type="password"
                        value={draft}
                        onChange={(e) =>
                          setDraftInputs((prev) => ({
                            ...prev,
                            [providerId]: e.target.value,
                          }))
                        }
                        placeholder={decrypted ? 'Replace API key...' : `Paste ${cfg.shortName} key`}
                        aria-label={`${cfg.name} API key`}
                        className="min-w-0 flex-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveAndTest(providerId, false)}
                        className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSaveAndTest(providerId, true)}
                        disabled={testingProvider === providerId}
                        className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-2.5 py-1.5 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 whitespace-nowrap"
                      >
                        {testingProvider === providerId ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Activity className="h-3 w-3" />
                        )}
                        <span>Test Connection</span>
                      </button>
                    </div>

                    {/* Token Allowance & Top-Up */}
                    <div className="rounded-lg bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-200/80 dark:border-zinc-800 px-3 py-2 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                        <span className="inline-flex items-center gap-1 text-zinc-600 dark:text-zinc-400">
                          <Coins className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                          <span>
                            Used: {formatCompactTokens(providerBudget.usedTokens)} · Remaining:{' '}
                            <strong className="text-zinc-900 dark:text-zinc-100">
                              {formatCompactTokens(providerBudget.remainingTokens)}
                            </strong>
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => addTokensToProvider(providerId, 500_000)}
                          disabled={!saved}
                          className="text-blue-600 dark:text-blue-400 font-medium hover:underline disabled:opacity-40"
                        >
                          +500K tokens
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <label
                          htmlFor={`token-limit-${providerId}`}
                          className="text-[11px] text-zinc-500 dark:text-zinc-400 whitespace-nowrap"
                        >
                          Token Limit:
                        </label>
                        <input
                          id={`token-limit-${providerId}`}
                          type="number"
                          min={0}
                          step={50000}
                          value={
                            draftTokens[providerId] ??
                            String(saved?.tokenAllowance ?? cfg.defaultTokenAllowance)
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraftTokens((prev) => ({ ...prev, [providerId]: val }));
                            if (saved && val && !Number.isNaN(Number(val))) {
                              setProviderTokenAllowance(providerId, Number(val));
                            }
                          }}
                          className="w-28 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-0.5 text-[11px] font-mono text-zinc-900 dark:text-zinc-100 tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={`model-select-${providerId}`}
                        className="text-xs text-zinc-500 dark:text-zinc-400 shrink-0"
                      >
                        Default model:
                      </label>
                      <select
                        id={`model-select-${providerId}`}
                        value={selectedModel}
                        onChange={(e) =>
                          setSelectedModelForProvider(providerId, e.target.value)
                        }
                        className="min-w-0 flex-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2.5 py-1 text-xs text-zinc-800 dark:text-zinc-200"
                      >
                        {modelChoices.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>

                    {testStatus && (
                      <div
                        className={`flex items-center gap-1.5 text-xs ${
                          testStatus.ok
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {testStatus.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>{testStatus.text}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Drag & Drop Failover Priority Queue */}
          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                03. Smart Auto-Failover Priority Order
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Drag providers or use the arrows to rank fallback priority when rate or token limits occur.
              </p>
            </div>

            <div className="space-y-1.5">
              {priorityOrder.map((providerId, index) => {
                const cfg = PROVIDERS[providerId];
                const isConfigured =
                  providerId === 'gemini-server'
                    ? serverOwnerAuthorized
                    : Boolean(storedKeys[providerId]);
                return (
                  <div
                    key={providerId}
                    draggable
                    onDragStart={() => setDraggedIndex(index)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (draggedIndex !== null && draggedIndex !== index) {
                        movePriority(draggedIndex, index);
                      }
                      setDraggedIndex(null);
                    }}
                    className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-sm transition-colors ${
                      isConfigured
                        ? 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70'
                        : 'border-dashed border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/20 opacity-75'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <GripVertical className="h-4 w-4 text-zinc-400 cursor-grab shrink-0" />
                      <span className="w-5 text-xs font-mono font-semibold text-zinc-500 tabular-nums">
                        #{index + 1}
                      </span>
                      <div className="min-w-0">
                        <span className="font-medium text-zinc-900 dark:text-zinc-100">
                          {cfg.name}
                        </span>
                        <span className="ml-2 text-xs text-zinc-500 dark:text-zinc-400">
                          ·{' '}
                          {providerId === 'gemini-server' && !serverOwnerAuthorized
                            ? 'Owner-only (locked)'
                            : isConfigured
                            ? 'Ready'
                            : 'No key saved'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => movePriority(index, index - 1)}
                        disabled={index === 0}
                        aria-label={`Move ${cfg.name} up`}
                        className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePriority(index, index + 1)}
                        disabled={index === priorityOrder.length - 1}
                        aria-label={`Move ${cfg.name} down`}
                        className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
