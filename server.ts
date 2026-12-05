import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  extractRecommendedModelFromError,
  getFallbackModelsForProvider,
  isModelUnavailableError,
  rankAndFilterModels,
  upgradeDeprecatedModel,
} from './src/utils/modelResolver.ts';
import { sanitizeGeminiTurns } from './src/utils/streamHelpers.ts';
import { shouldFailoverStatus } from './src/utils/contextGuard.ts';
import {
  buildEndpointUrl,
  normalizeEndpointBaseUrl,
} from './src/utils/endpointResolver.ts';
import {
  loadEncryptedKeyringFromDisk,
  saveEncryptedKeyringToDisk,
} from './server/keyringStore.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const distIndexPath = path.resolve(__dirname, 'dist', 'index.html');
const isDevProcess =
  process.env.npm_lifecycle_event === 'dev' ||
  process.env.NODE_ENV === 'development' ||
  process.argv.some((arg) => arg.includes('--port'));
const isProduction =
  !isDevProcess &&
  (process.env.NODE_ENV === 'production' ||
    process.env.npm_lifecycle_event === 'start' ||
    (Boolean(process.env.K_SERVICE) && fs.existsSync(distIndexPath)));
const WORKSPACE_OWNER_EMAIL = (
  process.env.OWNER_EMAIL || 'mnoumanhabib20@gmail.com'
).toLowerCase();

function loadFirebaseWebApiKey(): string {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { apiKey?: string };
      return parsed.apiKey || '';
    }
  } catch {
    // Ignore read error
  }
  return '';
}

const FIREBASE_WEB_API_KEY = loadFirebaseWebApiKey();
const KEYRING_DATA_DIR = path.resolve(__dirname, '.data', 'keyrings');
const KEYRING_MASTER_SECRET =
  process.env.CLOUD_KEYRING_SECRET ||
  process.env.SESSION_SECRET ||
  FIREBASE_WEB_API_KEY ||
  'nou-ai-local-keyring-secret-v1';

// Strict allowlist of external LLM provider endpoints (prevents SSRF)
const ALLOWED_PROVIDER_BASES: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  deepseek: 'https://api.deepseek.com/v1',
};

interface GeminiStreamPart {
  text?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
}

interface GeminiStreamTurn {
  role: 'user' | 'model';
  parts: GeminiStreamPart[];
}

interface VerifiedCaller {
  uid: string;
  email: string;
  emailVerified: boolean;
  isOwner: boolean;
}

const VERIFIED_CALLER_CACHE = new Map<string, { caller: VerifiedCaller; expiresAt: number }>();
const CALLER_CACHE_TTL_MS = 5 * 60 * 1000;

async function verifyFirebaseCaller(req: Request): Promise<VerifiedCaller | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken || !FIREBASE_WEB_API_KEY) {
    return null;
  }

  const tokenHash = crypto.createHash('sha256').update(idToken).digest('hex');
  const cached = VERIFIED_CALLER_CACHE.get(tokenHash);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.caller;
  }

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
        FIREBASE_WEB_API_KEY
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
      }>;
    };
    const user = data.users?.[0];
    if (!user?.localId || !user.email) return null;
    const normalizedEmail = user.email.toLowerCase();
    const verified: VerifiedCaller = {
      uid: user.localId,
      email: normalizedEmail,
      emailVerified: Boolean(user.emailVerified),
      isOwner: Boolean(user.emailVerified && normalizedEmail === WORKSPACE_OWNER_EMAIL),
    };
    if (VERIFIED_CALLER_CACHE.size > 500) {
      VERIFIED_CALLER_CACHE.clear();
    }
    VERIFIED_CALLER_CACHE.set(tokenHash, {
      caller: verified,
      expiresAt: Date.now() + CALLER_CACHE_TTL_MS,
    });
    return verified;
  } catch {
    return null;
  }
}

function isDisallowedIpAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    ) {
      return true;
    }
    return false;
  }

  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fe80:') ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('::ffff:127.') ||
      normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:169.254.') ||
      normalized.startsWith('::ffff:192.168.')
    ) {
      return true;
    }
    return false;
  }

  return true;
}

async function assertSafeHttpsBaseUrl(rawBaseUrl: string): Promise<URL> {
  const parsed = new URL(rawBaseUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS custom provider URLs are allowed.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname.includes('.') ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    net.isIP(hostname) !== 0
  ) {
    throw new Error('Private, loopback, or raw IP provider hostnames are not permitted.');
  }

  const records = await dns.lookup(hostname, { all: true });
  if (!records.length) {
    throw new Error('Unable to resolve custom provider hostname.');
  }
  for (const record of records) {
    if (isDisallowedIpAddress(record.address)) {
      throw new Error('Custom provider resolves to a blocked internal network address.');
    }
  }
  return parsed;
}

function getAppBaseUrl(req: Request): string {
  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    return process.env.APP_URL.replace(/\/$/, '');
  }
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      serverGeminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      githubOAuthConfigured: Boolean(
        process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
      ),
      canvaOAuthConfigured: Boolean(
        process.env.CANVA_CLIENT_ID && process.env.CANVA_CLIENT_SECRET
      ),
      notionOAuthConfigured: Boolean(
        process.env.NOTION_CLIENT_ID && process.env.NOTION_CLIENT_SECRET
      ),
      figmaOAuthConfigured: Boolean(
        process.env.FIGMA_CLIENT_ID && process.env.FIGMA_CLIENT_SECRET
      ),
      slackOAuthConfigured: Boolean(
        process.env.SLACK_CLIENT_ID && process.env.SLACK_CLIENT_SECRET
      ),
    });
  });

  /**
   * Verifies caller's Google/Firebase ID token and informs the client whether the
   * signed-in Google account is authorized for the owner's server-side Gemini key.
   */
  app.get('/api/auth/session-status', async (req: Request, res: Response) => {
    const caller = await verifyFirebaseCaller(req);
    if (!caller) {
      res.json({
        authenticated: false,
        isOwner: false,
        serverKeyAvailable: false,
      });
      return;
    }
    res.json({
      authenticated: true,
      isOwner: caller.isOwner,
      email: caller.email,
      serverKeyAvailable: Boolean(caller.isOwner && process.env.GEMINI_API_KEY),
    });
  });

  /**
   * Loads the authenticated Google user's encrypted API keyring & workspace instructions
   * so keys saved on one browser/device automatically sync across all sessions.
   */
  app.get('/api/account/keyring', async (req: Request, res: Response) => {
    const caller = await verifyFirebaseCaller(req);
    if (!caller) {
      res.status(401).json({ error: 'Authentication required to load account keyring.' });
      return;
    }
    try {
      const record = loadEncryptedKeyringFromDisk<Record<string, unknown>>(
        KEYRING_DATA_DIR,
        caller.uid,
        KEYRING_MASTER_SECRET
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        keyring: record?.payload ?? null,
        updatedAt: record?.updatedAt ?? null,
      });
    } catch {
      res.status(500).json({ error: 'Unable to read encrypted account keyring.' });
    }
  });

  /**
   * Persists the authenticated Google user's encrypted API keyring & workspace instructions
   * at rest using AES-256-GCM bound to their verified Firebase UID.
   */
  app.put('/api/account/keyring', async (req: Request, res: Response) => {
    const caller = await verifyFirebaseCaller(req);
    if (!caller) {
      res.status(401).json({ error: 'Authentication required to save account keyring.' });
      return;
    }
    const body = req.body as { keyring?: unknown } | undefined;
    if (!body || typeof body.keyring !== 'object' || body.keyring === null || Array.isArray(body.keyring)) {
      res.status(400).json({ error: 'Invalid keyring payload.' });
      return;
    }
    const serializedSize = Buffer.byteLength(JSON.stringify(body.keyring), 'utf8');
    if (serializedSize > 512 * 1024) {
      res.status(413).json({ error: 'Keyring payload exceeds maximum allowed size.' });
      return;
    }
    try {
      const updatedAt = saveEncryptedKeyringToDisk(
        KEYRING_DATA_DIR,
        caller.uid,
        KEYRING_MASTER_SECRET,
        body.keyring
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, updatedAt });
    } catch {
      res.status(500).json({ error: 'Unable to save encrypted account keyring.' });
    }
  });

  /**
   * Tests built-in server Gemini connectivity — strictly restricted to verified owner sign-in.
   */
  app.post('/api/gemini/test', async (req: Request, res: Response) => {
    const caller = await verifyFirebaseCaller(req);
    if (!caller) {
      res.status(401).json({
        ok: false,
        code: 'AUTH_REQUIRED',
        error: 'Guest mode cannot use the workspace owner key. Sign in with Google or add your own API key.',
      });
      return;
    }
    if (!caller.isOwner) {
      res.status(403).json({
        ok: false,
        code: 'OWNER_ONLY_KEY',
        error: 'Signed-in account uses its own Google Drive-synced API key rather than the owner server key.',
      });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(400).json({ ok: false, error: 'GEMINI_API_KEY is not configured on server.' });
      return;
    }

    const start = Date.now();
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const pager = await ai.models.list({ config: { pageSize: 10 } });
      const fetchedModels = (pager.page ?? [])
        .map((m) => (m.name || '').replace(/^models\//, ''))
        .filter(Boolean);
      const preferredModels = ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen'];
      const models = rankAndFilterModels(
        'gemini-server',
        Array.from(new Set([...preferredModels, ...fetchedModels]))
      ).slice(0, 12);

      res.json({
        ok: true,
        model: models[0] || 'gemini-3.1-flash-lite',
        latencyMs: Date.now() - start,
        models,
      });
    } catch (err: unknown) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Connection test failed',
      });
    }
  });

  /**
   * Resolves a Gemini API key securely: verified workspace owner uses server GEMINI_API_KEY;
   * non-owner or guest users may pass their own BYOK key via x-gemini-api-key header.
   */
  async function resolveGeminiApiKeyForRequest(
    req: Request
  ): Promise<{ apiKey: string; errorStatus?: number; errorMessage?: string; code?: string }> {
    const byokKey = String(req.headers['x-gemini-api-key'] || '').trim();
    if (byokKey) {
      return { apiKey: byokKey };
    }
    const caller = await verifyFirebaseCaller(req);
    if (!caller) {
      return {
        apiKey: '',
        errorStatus: 401,
        code: 'AUTH_REQUIRED',
        errorMessage:
          'Guest mode cannot use the host API key. Sign in with Google or add an API key (or custom provider link + key) in API Keys & Connectors.',
      };
    }
    if (!caller.isOwner) {
      return {
        apiKey: '',
        errorStatus: 403,
        code: 'OWNER_ONLY_KEY',
        errorMessage:
          'Please connect your personal Google AI Studio key or custom provider key for this Google account.',
      };
    }
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return {
        apiKey: '',
        errorStatus: 429,
        code: 'NO_SERVER_KEY',
        errorMessage: 'Server Gemini key is not configured in environment variables.',
      };
    }
    return { apiKey };
  }

  /**
   * Server-side streaming Gemini endpoint using @google/genai.
   * Strictly gated so Guest users NEVER consume the owner's GEMINI_API_KEY.
   */
  app.post('/api/gemini/stream', async (req: Request, res: Response) => {
    const resolved = await resolveGeminiApiKeyForRequest(req);
    if (!resolved.apiKey) {
      res.status(resolved.errorStatus || 401).json({
        error: resolved.errorMessage,
        code: resolved.code,
      });
      return;
    }

    const {
      model,
      systemInstruction,
      contents,
      temperature,
      maxOutputTokens,
      thinkingLevel,
      enableSearch,
    } = req.body as {
      model?: string;
      systemInstruction?: string;
      contents?: GeminiStreamTurn[];
      temperature?: number;
      maxOutputTokens?: number;
      thinkingLevel?: 'low' | 'medium' | 'high' | 'astra';
      enableSearch?: boolean;
    };

    let selectedModel = upgradeDeprecatedModel(
      'gemini-server',
      model || 'gemini-3.1-flash-lite'
    );
    if (thinkingLevel === 'astra' && selectedModel !== 'gemini-4-neon') {
      selectedModel = 'gemini-4-hydrogen';
    }

    if (!Array.isArray(contents) || contents.length === 0) {
      res.status(400).json({ error: 'Missing contents array' });
      return;
    }

    const sanitizedContents = sanitizeGeminiTurns(contents);
    if (sanitizedContents.length === 0) {
      res.status(400).json({ error: 'Conversation has no non-empty message turns to send.' });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey: resolved.apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    req.socket?.setNoDelay?.(true);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(': connected\n\n');
    (res as unknown as { flush?: () => void }).flush?.();

    const buildConfigForModel = (modelName: string): Record<string, unknown> => {
      const mappedThinkingLevel = (() => {
        switch (thinkingLevel) {
          case 'low':
            return modelName === 'gemini-3.1-flash-lite'
              ? ThinkingLevel.MINIMAL
              : ThinkingLevel.LOW;
          case 'medium':
            return modelName === 'gemini-3.1-flash-lite'
              ? ThinkingLevel.LOW
              : ThinkingLevel.MEDIUM;
          case 'high':
            return ThinkingLevel.HIGH;
          case 'astra':
            return 'XHIGH' as ThinkingLevel;
          default:
            return modelName === 'gemini-3.1-flash-lite'
              ? ThinkingLevel.MINIMAL
              : ThinkingLevel.LOW;
        }
      })();

      const isGemini4 = modelName.startsWith('gemini-4');
      const isGemini3Or4 =
        modelName.startsWith('gemini-3') || modelName.startsWith('gemini-4');
      const isGemini25 = modelName.startsWith('gemini-2.5');

      const cfg: Record<string, unknown> = {
        systemInstruction: systemInstruction || undefined,
        maxOutputTokens: typeof maxOutputTokens === 'number' ? maxOutputTokens : undefined,
        abortSignal: controller.signal,
      };

      if (!isGemini4 && typeof temperature === 'number') {
        cfg.temperature = temperature;
      }
      if (isGemini3Or4) {
        cfg.thinkingConfig = { thinkingLevel: mappedThinkingLevel };
      } else if (isGemini25) {
        const budget =
          thinkingLevel === 'high' || thinkingLevel === 'astra'
            ? 4096
            : thinkingLevel === 'medium'
            ? 512
            : 0;
        cfg.thinkingConfig = { thinkingBudget: budget };
      }
      if (enableSearch === true) {
        cfg.tools = [{ googleSearch: {} }];
      }
      return cfg;
    };

    const writeSse = (payload: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      (res as unknown as { flush?: () => void }).flush?.();
    };

    const runModelStream = async (modelName: string) => {
      const stream = await ai.models.generateContentStream({
        model: modelName,
        contents: sanitizedContents,
        config: buildConfigForModel(modelName),
      });

      const collectedSources = new Map<string, { title: string; url: string }>();
      let emittedText = false;

      for await (const chunk of stream) {
        if (controller.signal.aborted) break;
        const text = chunk.text ?? '';
        if (text) {
          emittedText = true;
          writeSse({ text });
        }
        const candidates = (chunk as {
          candidates?: Array<{
            groundingMetadata?: {
              groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
            };
          }>;
        }).candidates;
        const chunks = candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        for (const gChunk of chunks) {
          if (gChunk.web?.uri) {
            collectedSources.set(gChunk.web.uri, {
              url: gChunk.web.uri,
              title: gChunk.web.title || gChunk.web.uri,
            });
          }
        }
      }

      if (collectedSources.size > 0) {
        writeSse({
          groundingSources: Array.from(collectedSources.values()).slice(0, 8),
        });
      }
      return emittedText;
    };

    try {
      let actualModel = selectedModel;
      let emittedText = false;
      const triedModels = new Set<string>();
      const pendingModels: string[] = [selectedModel];
      let lastModelErr: unknown = null;

      while (pendingModels.length > 0) {
        const candidateModel = pendingModels.shift()!;
        if (triedModels.has(candidateModel)) continue;
        triedModels.add(candidateModel);
        actualModel = candidateModel;

        try {
          emittedText = await runModelStream(candidateModel);
          lastModelErr = null;
          break;
        } catch (modelErr: unknown) {
          if (controller.signal.aborted) throw modelErr;
          lastModelErr = modelErr;
          const errMsg = modelErr instanceof Error ? modelErr.message : String(modelErr);
          const errStatus =
            typeof (modelErr as { status?: number })?.status === 'number'
              ? (modelErr as { status: number }).status
              : 0;

          const shouldSwitchModel =
            !emittedText &&
            (isModelUnavailableError(errStatus, errMsg) ||
              shouldFailoverStatus(errStatus, errMsg) ||
              errStatus === 404 ||
              errStatus === 429 ||
              errStatus === 503 ||
              errStatus === 504);

          if (shouldSwitchModel) {
            const suggested = extractRecommendedModelFromError(errMsg);
            const fallbackPool = getFallbackModelsForProvider(
              'gemini-server',
              candidateModel,
              ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-4-neon'],
              errMsg
            );
            const orderedNext = [
              ...(suggested ? [suggested] : []),
              ...fallbackPool,
            ].filter((m) => !triedModels.has(m));
            for (const nextModel of orderedNext) {
              if (!pendingModels.includes(nextModel)) {
                pendingModels.push(nextModel);
              }
            }
            if (pendingModels.length > 0) {
              continue;
            }
          }
          throw modelErr;
        }
      }

      if (lastModelErr) {
        throw lastModelErr;
      }

      if (!emittedText && !controller.signal.aborted) {
        writeSse({
          error: 'The Gemini model returned an empty response. Please try again or switch models.',
          status: 502,
        });
        res.end();
        return;
      }

      writeSse({ done: true, modelUsed: actualModel });
      res.end();
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        res.end();
        return;
      }
      const message = err instanceof Error ? err.message : 'Gemini streaming failed';
      const status =
        typeof (err as { status?: number })?.status === 'number'
          ? (err as { status: number }).status
          : 500;
      writeSse({ error: message, status });
      res.end();
    }
  });

  /**
   * Generates AI images + Google web/image grounded references.
   */
  app.post('/api/gemini/generate-image', async (req: Request, res: Response) => {
    const resolved = await resolveGeminiApiKeyForRequest(req);
    if (!resolved.apiKey) {
      res.status(resolved.errorStatus || 401).json({
        error: resolved.errorMessage,
        code: resolved.code,
      });
      return;
    }

    const { prompt } = req.body as { prompt?: string };
    if (!prompt?.trim()) {
      res.status(400).json({ error: 'Missing image prompt' });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey: resolved.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const extractImageResponse = (response: unknown) => {
      const r = response as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              text?: string;
              inlineData?: { data?: string; mimeType?: string };
            }>;
          };
          groundingMetadata?: {
            groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
          };
        }>;
      };
      const parts = r.candidates?.[0]?.content?.parts ?? [];
      const images: Array<{ dataUrl: string; mimeType: string }> = [];
      const textParts: string[] = [];
      for (const part of parts) {
        if (part.inlineData?.data) {
          const mimeType = part.inlineData.mimeType || 'image/png';
          images.push({
            mimeType,
            dataUrl: `data:${mimeType};base64,${part.inlineData.data}`,
          });
        } else if (part.text) {
          textParts.push(part.text);
        }
      }
      const groundingSources = (r.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [])
        .filter((c) => Boolean(c.web?.uri))
        .map((c) => ({
          url: c.web!.uri!,
          title: c.web!.title || c.web!.uri!,
        }))
        .slice(0, 6);

      return { images, text: textParts.join('\n').trim(), groundingSources };
    };

    const imageModels = [
      'gemini-2.5-flash-image',
      'gemini-3.1-flash-image-preview',
      'gemini-3.1-flash-image',
      'gemini-3.1-flash-lite-image',
      'gemini-nano-banana-2.1',
    ];

    try {
      let result: ReturnType<typeof extractImageResponse> | null = null;
      let modelUsed = imageModels[0];
      let lastErrMsg = 'No image was returned by the model.';

      for (const candidateModel of imageModels) {
        try {
          const resp = await ai.models.generateContent({
            model: candidateModel,
            contents: prompt.trim(),
            config: {
              responseModalities: ['IMAGE', 'TEXT'],
            },
          });
          const parsed = extractImageResponse(resp);
          if (parsed.images.length > 0) {
            result = parsed;
            modelUsed = candidateModel;
            break;
          }
          if (parsed.text) {
            lastErrMsg = parsed.text;
          }
        } catch (err: unknown) {
          lastErrMsg = err instanceof Error ? err.message : lastErrMsg;
        }
      }

      if (!result || result.images.length === 0) {
        res.status(502).json({
          error: lastErrMsg || 'No image was returned by the model. Try a more descriptive prompt.',
        });
        return;
      }

      res.json({
        ok: true,
        modelUsed,
        images: result.images,
        text: result.text,
        groundingSources: result.groundingSources,
      });
    } catch (err: unknown) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Image generation failed.',
      });
    }
  });

  /**
   * Generates short AI videos via Gemini Interactions API (`gemini-omni-1.2-flash`).
   */
  app.post('/api/gemini/generate-video', async (req: Request, res: Response) => {
    const resolved = await resolveGeminiApiKeyForRequest(req);
    if (!resolved.apiKey) {
      res.status(resolved.errorStatus || 401).json({
        error: resolved.errorMessage,
        code: resolved.code,
      });
      return;
    }

    const { prompt, duration, aspectRatio } = req.body as {
      prompt?: string;
      duration?: '4s' | '6s' | '8s';
      aspectRatio?: '16:9' | '9:16' | '1:1';
    };
    if (!prompt?.trim()) {
      res.status(400).json({ error: 'Missing video prompt' });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey: resolved.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    try {
      const interaction = await ai.interactions.create(
        {
          model: 'gemini-omni-1.2-flash',
          input: prompt.trim(),
          background: false,
          store: false,
          stream: false,
          response_format: {
            type: 'video',
            aspect_ratio: aspectRatio || '16:9',
            duration: duration || '8s',
            resolution: '720p',
          },
        } as unknown as Parameters<typeof ai.interactions.create>[0],
        { timeout: 300000 }
      );

      const typedInteraction = interaction as unknown as {
        output_video?: { data?: string; mime_type?: string; uri?: string };
        outputs?: Array<{
          type?: string;
          data?: string;
          mime_type?: string;
          uri?: string;
          text?: string;
        }>;
      };

      const videoOutput =
        typedInteraction.output_video ||
        typedInteraction.outputs?.find((o) => o.type === 'video' || o.mime_type?.startsWith('video/'));

      let videoDataUrl = '';
      const mimeType = videoOutput?.mime_type || 'video/mp4';

      if (videoOutput?.data) {
        videoDataUrl = `data:${mimeType};base64,${videoOutput.data}`;
      } else if (videoOutput?.uri) {
        const dl = await fetch(videoOutput.uri, {
          headers: { 'x-goog-api-key': resolved.apiKey },
        });
        if (dl.ok) {
          const buf = Buffer.from(await dl.arrayBuffer());
          videoDataUrl = `data:${mimeType};base64,${buf.toString('base64')}`;
        }
      }

      if (!videoDataUrl) {
        res.status(502).json({
          error: 'Video generation completed without a playable video payload. Please try another prompt.',
        });
        return;
      }

      res.json({
        ok: true,
        modelUsed: 'gemini-omni-1.2-flash',
        videoDataUrl,
        mimeType,
        summary: `Generated ${duration || '8s'} (${aspectRatio || '16:9'}) video with Gemini Omni.`,
      });
    } catch (err: unknown) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Video generation failed.',
      });
    }
  });

  /**
   * Handle CORS preflight cleanly on LLM proxy endpoints (never return 405).
   */
  const handleProxyPreflight = (_req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, x-api-key, anthropic-version, http-referer, x-title'
    );
    res.status(204).end();
  };

  app.options('/api/llm/proxy', handleProxyPreflight);
  app.options('/api/llm/custom-proxy', handleProxyPreflight);

  /**
   * Allowlisted CORS relay for built-in BYOK providers.
   */
  app.post('/api/llm/proxy', async (req: Request, res: Response) => {
    res.setHeader('X-Nou-Proxy', '1');
    const { provider, endpointPath, method, headers, body } = req.body as {
      provider?: string;
      endpointPath?: string;
      method?: string;
      headers?: Record<string, string>;
      body?: unknown;
    };

    if (!provider || !ALLOWED_PROVIDER_BASES[provider]) {
      res.status(400).json({ error: 'Unsupported provider' });
      return;
    }

    const cleanPath =
      typeof endpointPath === 'string' && endpointPath.startsWith('/')
        ? endpointPath
        : '/chat/completions';

    if (cleanPath.includes('..') || cleanPath.includes('://')) {
      res.status(400).json({ error: 'Invalid endpoint path' });
      return;
    }

    const upstreamMethod =
      typeof method === 'string' && method.toUpperCase() === 'GET' ? 'GET' : 'POST';
    const targetUrl = buildEndpointUrl(ALLOWED_PROVIDER_BASES[provider], cleanPath);
    const safeHeaders: Record<string, string> = {};
    if (upstreamMethod !== 'GET') {
      safeHeaders['Content-Type'] = 'application/json';
    }

    if (headers) {
      for (const [k, v] of Object.entries(headers)) {
        const lower = k.toLowerCase();
        if (
          lower === 'authorization' ||
          lower === 'x-api-key' ||
          lower === 'anthropic-version' ||
          lower === 'http-referer' ||
          lower === 'x-title'
        ) {
          safeHeaders[k] = String(v);
        }
      }
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    try {
      const upstream = await fetch(targetUrl, {
        method: upstreamMethod,
        headers: safeHeaders,
        body: upstreamMethod === 'GET' ? undefined : JSON.stringify(body ?? {}),
        signal: controller.signal,
        redirect: 'error',
      });

      res.status(upstream.status);
      const contentType = upstream.headers.get('content-type') || 'application/json';
      res.setHeader('Content-Type', contentType);
      const rlRemTok =
        upstream.headers.get('x-ratelimit-remaining-tokens') ||
        upstream.headers.get('anthropic-ratelimit-tokens-remaining') ||
        upstream.headers.get('x-ratelimit-remaining-tokens-minute') ||
        upstream.headers.get('x-ratelimit-remaining-tokens-month');
      const rlLimTok =
        upstream.headers.get('x-ratelimit-limit-tokens') ||
        upstream.headers.get('anthropic-ratelimit-tokens-limit') ||
        upstream.headers.get('x-ratelimit-limit-tokens-minute') ||
        upstream.headers.get('x-ratelimit-limit-tokens-month');
      const rlRemReq =
        upstream.headers.get('x-ratelimit-remaining-requests') ||
        upstream.headers.get('anthropic-ratelimit-requests-remaining') ||
        upstream.headers.get('x-ratelimit-remaining-requests-minute') ||
        upstream.headers.get('x-ratelimit-remaining-requests-day');
      const rlLimReq =
        upstream.headers.get('x-ratelimit-limit-requests') ||
        upstream.headers.get('anthropic-ratelimit-requests-limit') ||
        upstream.headers.get('x-ratelimit-limit-requests-minute') ||
        upstream.headers.get('x-ratelimit-limit-requests-day');
      if (rlRemTok) res.setHeader('X-Nou-Rl-Remaining-Tokens', rlRemTok);
      if (rlLimTok) res.setHeader('X-Nou-Rl-Limit-Tokens', rlLimTok);
      if (rlRemReq) res.setHeader('X-Nou-Rl-Remaining-Requests', rlRemReq);
      if (rlLimReq) res.setHeader('X-Nou-Rl-Limit-Requests', rlLimReq);
      res.setHeader(
        'Access-Control-Expose-Headers',
        'X-Nou-Proxy, X-Nou-Rl-Remaining-Tokens, X-Nou-Rl-Limit-Tokens, X-Nou-Rl-Remaining-Requests, X-Nou-Rl-Limit-Requests'
      );

      if (!upstream.body) {
        const text = await upstream.text();
        res.send(text);
        return;
      }

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          res.write(Buffer.from(value));
        }
      }
      res.end();
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        res.end();
        return;
      }
      const message = err instanceof Error ? err.message : 'Upstream provider request failed';
      res.status(502).json({ error: message });
    }
  });

  /**
   * SSRF-guarded relay for user-connected custom provider HTTPS URLs (e.g. Mistral, Together, xAI, OpenAI-compatible gateways).
   */
  app.post('/api/llm/custom-proxy', async (req: Request, res: Response) => {
    res.setHeader('X-Nou-Proxy', '1');
    const { baseUrl, endpointPath, method, headers, body } = req.body as {
      baseUrl?: string;
      endpointPath?: string;
      method?: string;
      headers?: Record<string, string>;
      body?: unknown;
    };

    if (!baseUrl || typeof baseUrl !== 'string') {
      res.status(400).json({ error: 'Missing provider baseUrl' });
      return;
    }

    const cleanPath =
      typeof endpointPath === 'string' && endpointPath.startsWith('/')
        ? endpointPath
        : '/chat/completions';

    if (cleanPath.includes('..') || cleanPath.includes('://') || cleanPath.includes('@')) {
      res.status(400).json({ error: 'Invalid endpoint path' });
      return;
    }

    let safeBase: URL;
    try {
      safeBase = await assertSafeHttpsBaseUrl(baseUrl);
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid custom provider URL',
      });
      return;
    }

    const normalizedBase = normalizeEndpointBaseUrl(
      `${safeBase.origin}${safeBase.pathname.replace(/\/+$/, '')}`
    );
    const upstreamMethod =
      typeof method === 'string' && method.toUpperCase() === 'GET' ? 'GET' : 'POST';
    const targetUrl = buildEndpointUrl(normalizedBase, cleanPath);

    const safeHeaders: Record<string, string> = {};
    if (upstreamMethod !== 'GET') {
      safeHeaders['Content-Type'] = 'application/json';
    }
    if (headers) {
      for (const [k, v] of Object.entries(headers)) {
        const lower = k.toLowerCase();
        if (
          lower === 'authorization' ||
          lower === 'x-api-key' ||
          lower === 'anthropic-version' ||
          lower === 'http-referer' ||
          lower === 'x-title'
        ) {
          safeHeaders[k] = String(v);
        }
      }
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    try {
      const upstream = await fetch(targetUrl, {
        method: upstreamMethod,
        headers: safeHeaders,
        body: upstreamMethod === 'GET' ? undefined : JSON.stringify(body ?? {}),
        signal: controller.signal,
        redirect: 'error',
      });

      res.status(upstream.status);
      const contentType = upstream.headers.get('content-type') || 'application/json';
      res.setHeader('Content-Type', contentType);
      const rlRemTok =
        upstream.headers.get('x-ratelimit-remaining-tokens') ||
        upstream.headers.get('anthropic-ratelimit-tokens-remaining') ||
        upstream.headers.get('x-ratelimit-remaining-tokens-minute') ||
        upstream.headers.get('x-ratelimit-remaining-tokens-month');
      const rlLimTok =
        upstream.headers.get('x-ratelimit-limit-tokens') ||
        upstream.headers.get('anthropic-ratelimit-tokens-limit') ||
        upstream.headers.get('x-ratelimit-limit-tokens-minute') ||
        upstream.headers.get('x-ratelimit-limit-tokens-month');
      const rlRemReq =
        upstream.headers.get('x-ratelimit-remaining-requests') ||
        upstream.headers.get('anthropic-ratelimit-requests-remaining') ||
        upstream.headers.get('x-ratelimit-remaining-requests-minute') ||
        upstream.headers.get('x-ratelimit-remaining-requests-day');
      const rlLimReq =
        upstream.headers.get('x-ratelimit-limit-requests') ||
        upstream.headers.get('anthropic-ratelimit-requests-limit') ||
        upstream.headers.get('x-ratelimit-limit-requests-minute') ||
        upstream.headers.get('x-ratelimit-limit-requests-day');
      if (rlRemTok) res.setHeader('X-Nou-Rl-Remaining-Tokens', rlRemTok);
      if (rlLimTok) res.setHeader('X-Nou-Rl-Limit-Tokens', rlLimTok);
      if (rlRemReq) res.setHeader('X-Nou-Rl-Remaining-Requests', rlRemReq);
      if (rlLimReq) res.setHeader('X-Nou-Rl-Limit-Requests', rlLimReq);
      res.setHeader(
        'Access-Control-Expose-Headers',
        'X-Nou-Proxy, X-Nou-Rl-Remaining-Tokens, X-Nou-Rl-Limit-Tokens, X-Nou-Rl-Remaining-Requests, X-Nou-Rl-Limit-Requests'
      );

      if (!upstream.body) {
        const text = await upstream.text();
        res.send(text);
        return;
      }

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          res.write(Buffer.from(value));
        }
      }
      res.end();
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        res.end();
        return;
      }
      const message = err instanceof Error ? err.message : 'Custom provider request failed';
      res.status(502).json({ error: message });
    }
  });

  /**
   * Unified 3P OAuth 2.0 popup authorization endpoints (GitHub, Canva with PKCE, Notion, Figma, Slack).
   */
  type OAuthConnectorId = 'github' | 'canva' | 'notion' | 'figma' | 'slack';

  interface OAuthProviderMeta {
    id: OAuthConnectorId;
    name: string;
    clientIdEnv: string;
    clientSecretEnv: string;
    authorizeUrl: string;
    setupUrl: string;
    scopes: string;
  }

  const OAUTH_CONNECTORS: Record<OAuthConnectorId, OAuthProviderMeta> = {
    github: {
      id: 'github',
      name: 'GitHub',
      clientIdEnv: 'GITHUB_CLIENT_ID',
      clientSecretEnv: 'GITHUB_CLIENT_SECRET',
      authorizeUrl: 'https://github.com/login/oauth/authorize',
      setupUrl: 'https://github.com/settings/developers',
      scopes: 'read:user repo gist',
    },
    canva: {
      id: 'canva',
      name: 'Canva',
      clientIdEnv: 'CANVA_CLIENT_ID',
      clientSecretEnv: 'CANVA_CLIENT_SECRET',
      authorizeUrl: 'https://www.canva.com/api/oauth/authorize',
      setupUrl: 'https://www.canva.com/developers/',
      scopes: 'design:content:read design:meta:read profile:read',
    },
    notion: {
      id: 'notion',
      name: 'Notion',
      clientIdEnv: 'NOTION_CLIENT_ID',
      clientSecretEnv: 'NOTION_CLIENT_SECRET',
      authorizeUrl: 'https://api.notion.com/v1/oauth/authorize',
      setupUrl: 'https://www.notion.so/profile/integrations',
      scopes: 'workspace',
    },
    figma: {
      id: 'figma',
      name: 'Figma',
      clientIdEnv: 'FIGMA_CLIENT_ID',
      clientSecretEnv: 'FIGMA_CLIENT_SECRET',
      authorizeUrl: 'https://www.figma.com/oauth',
      setupUrl: 'https://www.figma.com/developers/apps',
      scopes: 'files:read',
    },
    slack: {
      id: 'slack',
      name: 'Slack',
      clientIdEnv: 'SLACK_CLIENT_ID',
      clientSecretEnv: 'SLACK_CLIENT_SECRET',
      authorizeUrl: 'https://slack.com/oauth/v2/authorize',
      setupUrl: 'https://api.slack.com/apps',
      scopes: 'channels:read,chat:write',
    },
  };

  const oauthStateStore = new Map<
    string,
    { provider: OAuthConnectorId; codeVerifier?: string; expiresAt: number }
  >();

  function pruneExpiredOAuthStates() {
    const now = Date.now();
    for (const [key, value] of oauthStateStore.entries()) {
      if (value.expiresAt <= now) {
        oauthStateStore.delete(key);
      }
    }
  }

  function isOAuthConnector(raw: string): raw is OAuthConnectorId {
    return raw in OAUTH_CONNECTORS;
  }

  function renderOAuthPopupHtml(payload: {
    type: 'NOU_OAUTH_SUCCESS' | 'NOU_OAUTH_ERROR';
    provider: OAuthConnectorId;
    accountLabel?: string;
    token?: string;
    error?: string;
  }): string {
    const isError = payload.type === 'NOU_OAUTH_ERROR';
    const safeMsg = isError
      ? payload.error || 'Authorization cancelled or failed.'
      : `${OAUTH_CONNECTORS[payload.provider].name} connected! Closing window...`;
    return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Authorization ${isError ? 'Failed' : 'Complete'}</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #0f1115; color: #f4f4f5; }
      .card { max-width: 360px; padding: 24px; border-radius: 16px; border: 1px solid #27272a; background: #18181b; text-align: center; }
      p { margin: 0; font-size: 14px; line-height: 1.5; color: #a1a1aa; }
      h1 { margin: 0 0 8px; font-size: 16px; font-weight: 600; color: ${isError ? '#fda4af' : '#6ee7b7'}; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${isError ? 'Connection Not Completed' : 'Connected Successfully'}</h1>
      <p id="status-msg"></p>
    </div>
    <script>
      document.getElementById('status-msg').textContent = ${JSON.stringify(safeMsg)};
      if (window.opener) {
        window.opener.postMessage(${JSON.stringify(payload)}, '*');
        setTimeout(() => window.close(), ${isError ? 1800 : 400});
      }
    </script>
  </body>
</html>`;
  }

  app.get('/api/oauth/providers', (req: Request, res: Response) => {
    const baseUrl = getAppBaseUrl(req);
    const providers = Object.fromEntries(
      (Object.keys(OAUTH_CONNECTORS) as OAuthConnectorId[]).map((id) => {
        const meta = OAUTH_CONNECTORS[id];
        return [
          id,
          {
            id,
            name: meta.name,
            configured: Boolean(
              process.env[meta.clientIdEnv] && process.env[meta.clientSecretEnv]
            ),
            callbackUrl: `${baseUrl}/auth/callback/${id}`,
            setupUrl: meta.setupUrl,
            clientIdEnv: meta.clientIdEnv,
            clientSecretEnv: meta.clientSecretEnv,
          },
        ];
      })
    );
    res.json({ appBaseUrl: baseUrl, providers });
  });

  app.get('/api/oauth/:provider/url', (req: Request, res: Response) => {
    const providerParam = String(req.params.provider || '').toLowerCase();
    if (!isOAuthConnector(providerParam)) {
      res.status(404).json({ error: 'Unsupported OAuth connector' });
      return;
    }
    const meta = OAUTH_CONNECTORS[providerParam];
    const clientId = process.env[meta.clientIdEnv];
    const clientSecret = process.env[meta.clientSecretEnv];
    const callbackUrl = `${getAppBaseUrl(req)}/auth/callback/${meta.id}`;

    if (!clientId || !clientSecret) {
      res.status(200).json({
        configured: false,
        provider: meta.id,
        name: meta.name,
        callbackUrl,
        setupUrl: meta.setupUrl,
        clientIdEnv: meta.clientIdEnv,
        clientSecretEnv: meta.clientSecretEnv,
        error: `${meta.name} OAuth app credentials (${meta.clientIdEnv} / ${meta.clientSecretEnv}) are not configured yet.`,
      });
      return;
    }

    pruneExpiredOAuthStates();
    const state = crypto.randomBytes(24).toString('hex');
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      state,
    });

    let codeVerifier: string | undefined;
    if (meta.id === 'github') {
      params.set('scope', meta.scopes);
    } else if (meta.id === 'canva') {
      codeVerifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      params.set('response_type', 'code');
      params.set('scope', meta.scopes);
      params.set('code_challenge', challenge);
      params.set('code_challenge_method', 'S256');
    } else if (meta.id === 'notion') {
      params.set('response_type', 'code');
      params.set('owner', 'user');
    } else if (meta.id === 'figma') {
      params.set('response_type', 'code');
      params.set('scope', meta.scopes);
    } else if (meta.id === 'slack') {
      params.set('scope', meta.scopes);
    }

    oauthStateStore.set(state, {
      provider: meta.id,
      codeVerifier,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    res.json({
      configured: true,
      provider: meta.id,
      url: `${meta.authorizeUrl}?${params.toString()}`,
    });
  });

  app.get(
    ['/auth/callback/:provider', '/auth/callback/:provider/'],
    async (req: Request, res: Response) => {
      const providerParam = String(req.params.provider || '').toLowerCase();
      if (!isOAuthConnector(providerParam)) {
        res.status(404).send('Unsupported OAuth connector.');
        return;
      }

      const oauthError = req.query.error ? String(req.query.error) : '';
      if (oauthError) {
        res
          .status(200)
          .send(
            renderOAuthPopupHtml({
              type: 'NOU_OAUTH_ERROR',
              provider: providerParam,
              error: `Provider declined authorization: ${oauthError}`,
            })
          );
        return;
      }

      const code = String(req.query.code || '');
      const state = String(req.query.state || '');
      const storedState = state ? oauthStateStore.get(state) : undefined;
      if (state) {
        oauthStateStore.delete(state);
      }

      if (!code || !storedState || storedState.provider !== providerParam || storedState.expiresAt <= Date.now()) {
        res
          .status(400)
          .send(
            renderOAuthPopupHtml({
              type: 'NOU_OAUTH_ERROR',
              provider: providerParam,
              error: 'OAuth session state expired or is invalid. Please try connecting again.',
            })
          );
        return;
      }

      const meta = OAUTH_CONNECTORS[providerParam];
      const clientId = process.env[meta.clientIdEnv] || '';
      const clientSecret = process.env[meta.clientSecretEnv] || '';
      const redirectUri = `${getAppBaseUrl(req)}/auth/callback/${meta.id}`;

      if (!clientId || !clientSecret) {
        res
          .status(400)
          .send(
            renderOAuthPopupHtml({
              type: 'NOU_OAUTH_ERROR',
              provider: meta.id,
              error: `${meta.name} OAuth secrets are not configured on the server.`,
            })
          );
        return;
      }

      try {
        let token = '';
        let accountLabel = `${meta.name} Connected`;

        if (meta.id === 'github') {
          const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              client_id: clientId,
              client_secret: clientSecret,
              code,
              redirect_uri: redirectUri,
            }),
          });
          const tokenData = (await tokenRes.json()) as { access_token?: string };
          token = tokenData.access_token || '';
          if (token) {
            const profileRes = await fetch('https://api.github.com/user', {
              headers: {
                Authorization: `Bearer ${token}`,
                'User-Agent': 'nou-ai-workspace',
              },
            });
            if (profileRes.ok) {
              const profile = (await profileRes.json()) as { login?: string };
              if (profile.login) accountLabel = `@${profile.login}`;
            }
          }
        } else if (meta.id === 'canva') {
          const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
          const form = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri,
            code_verifier: storedState.codeVerifier || '',
          });
          const tokenRes = await fetch('https://api.canva.com/rest/v1/oauth/token', {
            method: 'POST',
            headers: {
              Authorization: `Basic ${basicAuth}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: form.toString(),
          });
          const tokenData = (await tokenRes.json()) as { access_token?: string };
          token = tokenData.access_token || '';
          if (token) {
            const profileRes = await fetch('https://api.canva.com/rest/v1/users/me/profile', {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (profileRes.ok) {
              const profile = (await profileRes.json()) as { profile?: { display_name?: string } };
              if (profile.profile?.display_name) accountLabel = profile.profile.display_name;
            }
          }
        } else if (meta.id === 'notion') {
          const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
          const tokenRes = await fetch('https://api.notion.com/v1/oauth/token', {
            method: 'POST',
            headers: {
              Authorization: `Basic ${basicAuth}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              grant_type: 'authorization_code',
              code,
              redirect_uri: redirectUri,
            }),
          });
          const tokenData = (await tokenRes.json()) as {
            access_token?: string;
            workspace_name?: string;
          };
          token = tokenData.access_token || '';
          if (tokenData.workspace_name) accountLabel = tokenData.workspace_name;
        } else if (meta.id === 'figma') {
          const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
          const form = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri,
          });
          const tokenRes = await fetch('https://api.figma.com/v1/oauth/token', {
            method: 'POST',
            headers: {
              Authorization: `Basic ${basicAuth}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: form.toString(),
          });
          const tokenData = (await tokenRes.json()) as { access_token?: string };
          token = tokenData.access_token || '';
          if (token) {
            const profileRes = await fetch('https://api.figma.com/v1/me', {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (profileRes.ok) {
              const profile = (await profileRes.json()) as { handle?: string; email?: string };
              accountLabel = profile.handle || profile.email || accountLabel;
            }
          }
        } else if (meta.id === 'slack') {
          const form = new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            code,
            redirect_uri: redirectUri,
          });
          const tokenRes = await fetch('https://slack.com/api/oauth.v2.access', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
          });
          const tokenData = (await tokenRes.json()) as {
            access_token?: string;
            team?: { name?: string };
          };
          token = tokenData.access_token || '';
          if (tokenData.team?.name) accountLabel = tokenData.team.name;
        }

        if (!token) {
          res
            .status(502)
            .send(
              renderOAuthPopupHtml({
                type: 'NOU_OAUTH_ERROR',
                provider: meta.id,
                error: `Unable to complete ${meta.name} token exchange.`,
              })
            );
          return;
        }

        res.send(
          renderOAuthPopupHtml({
            type: 'NOU_OAUTH_SUCCESS',
            provider: meta.id,
            accountLabel,
            token,
          })
        );
      } catch {
        res
          .status(500)
          .send(
            renderOAuthPopupHtml({
              type: 'NOU_OAUTH_ERROR',
              provider: meta.id,
              error: `Failed to exchange ${meta.name} authorization code.`,
            })
          );
      }
    }
  );

  if (isProduction) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use('/nou-ai', express.static(distPath));
    app.use(express.static(distPath));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API endpoint not found' });
        return;
      }
      const indexHtmlPath = path.join(distPath, 'index.html');
      if (!fs.existsSync(indexHtmlPath)) {
        res.status(503).send('Application build artifacts are missing. Run npm run build.');
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    app.use('*', async (req: Request, res: Response) => {
      try {
        const indexPath = path.resolve(__dirname, 'index.html');
        const template = fs.readFileSync(indexPath, 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (e) {
        res.status(500).end(e instanceof Error ? e.message : 'Server error');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nou AI server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
