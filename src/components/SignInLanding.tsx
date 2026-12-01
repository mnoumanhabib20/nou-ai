import React, { useState } from 'react';
import { ArrowRight, HardDrive, Layers, ShieldCheck, Zap } from 'lucide-react';
import firebaseConfig from '../../firebase-applet-config.json';

interface SignInLandingProps {
  onGoogleSignIn: () => Promise<void>;
  onContinueAsGuest: () => void;
  authError: string | null;
}

export const SignInLanding: React.FC<SignInLandingProps> = ({
  onGoogleSignIn,
  onContinueAsGuest,
  authError,
}) => {
  const [isSigningIn, setIsSigningIn] = useState(false);

  const handleGoogleClick = async () => {
    setIsSigningIn(true);
    try {
      await onGoogleSignIn();
    } finally {
      setIsSigningIn(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-zinc-50 dark:bg-[#111113] text-zinc-900 dark:text-zinc-100 flex flex-col justify-between px-6 py-8">
      {/* Top Bar */}
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between gap-8">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-9 items-center justify-center overflow-hidden rounded-lg bg-white ring-1 ring-zinc-200/80 dark:ring-zinc-700/80 shrink-0">
            <img
              src="./assets/aistudio/image_f2e4ccca.png"
              alt="Nou AI logo"
              className="h-full w-full object-contain object-top scale-[1.03]"
            />
          </div>
          <span className="text-lg font-semibold tracking-tight whitespace-nowrap shrink-0">
            Nou AI
          </span>
        </div>

        <button
          type="button"
          onClick={onContinueAsGuest}
          className="text-sm font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0"
        >
          Open Local Workspace
        </button>
      </header>

      {/* Center Hero */}
      <main className="mx-auto my-auto w-full max-w-4xl py-12">
        <div className="grid gap-10 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-7 space-y-6">
            <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 leading-[1.15] text-balance">
              One focused AI workspace for code, spreadsheets, documents, and Drive sync.
            </h1>
            <p className="text-base leading-relaxed text-zinc-600 dark:text-zinc-400 max-w-xl">
              Connect your Google Drive for automated folder organization and backups, route
              prompts across Gemini, Claude, OpenAI, Groq, OpenRouter, and DeepSeek with
              automatic quota failover, and export deliverables directly to Excel, Word, or PDF.
            </p>

            {authError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-sm text-rose-800 dark:text-rose-200 space-y-2"
              >
                <p>{authError}</p>
                {(authError.includes('403') ||
                  authError.includes('access_denied') ||
                  authError.includes('Testing mode') ||
                  authError.includes('Authorized Domains')) && (
                  <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                    {authError.includes('Authorized Domains') ? (
                      <a
                        href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold underline hover:text-rose-950 dark:hover:text-white"
                      >
                        Open Firebase Authorized Domains
                      </a>
                    ) : (
                      <a
                        href={`https://console.cloud.google.com/auth/audience?project=${firebaseConfig.projectId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold underline hover:text-rose-950 dark:hover:text-white"
                      >
                        Open Google Cloud Audience / Test Users
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={onContinueAsGuest}
                      className="rounded-lg bg-zinc-900 dark:bg-zinc-100 px-2.5 py-1 font-medium text-white dark:text-zinc-900 hover:opacity-90"
                    >
                      Use Local Workspace Now
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleGoogleClick}
                disabled={isSigningIn}
                className="gsi-material-button"
              >
                <div className="gsi-material-button-state" />
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      style={{ display: 'block' }}
                      aria-hidden="true"
                    >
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
                      <path fill="none" d="M0 0h48v48H0z" />
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents">
                    {isSigningIn ? 'Signing in...' : 'Sign in with Google'}
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={onContinueAsGuest}
                className="inline-flex h-[44px] items-center gap-2 rounded-[10px] border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-4 text-sm font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
              >
                <span>Continue as Guest</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619] p-6 space-y-5">
            <div className="flex items-start gap-3">
              <Zap className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Smart Multi-Provider Failover
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  Automatic switching on 429, 402, or 503 limits with context window guarding.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 border-t border-zinc-100 dark:border-zinc-800/80 pt-4">
              <Layers className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Split-Screen Artifacts & Exports
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  Live HTML previews, interactive spreadsheet tables, and client-side .xlsx, .docx,
                  and .pdf downloads.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 border-t border-zinc-100 dark:border-zinc-800/80 pt-4">
              <HardDrive className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Automated Google Drive Workspace
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  Auto-organizes uploads, generated files, and chat backups inside{' '}
                  <span className="font-mono">AI_Workspace_App</span>.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 border-t border-zinc-100 dark:border-zinc-800/80 pt-4">
              <ShieldCheck className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  AES-GCM Encrypted Key Vault
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  BYOK keys stay encrypted in your browser using an optional PIN and session salt.
                </p>
              </div>
            </div>
          </div>
        </div>
      </main>

      <footer className="mx-auto w-full max-w-5xl text-xs text-zinc-500 dark:text-zinc-500 flex items-center justify-between">
        <span>Nou AI Workspace</span>
        <span>Built for web, PWA, and desktop/mobile wrappers</span>
      </footer>
    </div>
  );
};
