import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateTokenBudget,
  estimateConversationCost,
  estimateTokens,
  formatCompactTokens,
  formatDriveFileName,
  guardContextWindow,
  shouldFailoverStatus,
} from './contextGuard.ts';
import {
  detectArtifactsFromContent,
  parseCsvToTable,
  parseMarkdownTables,
} from './artifactDetector.ts';
import {
  buildEndpointUrl,
  extractUpstreamErrorMessage,
  getProviderApiKeyGuide,
  normalizeEndpointBaseUrl,
  resolveProviderLink,
  shouldFallbackFromStaticProxy,
  shouldProbeChatCompletionFallback,
} from './endpointResolver.ts';
import {
  detectQuizIntent,
  evaluateShortAnswer,
  extractRequestedQuestionCount,
  parseQuizFromContent,
  stripQuizJsonBlock,
} from './quizParser.ts';
import { getMaterialSubfolder } from './exportOrganizer.ts';
import { detectAutoToolMode, shouldEnableWebSearch } from './toolRouter.ts';
import JSZip from 'jszip';
import {
  extractStreamPayloadError,
  parseSseJsonLine,
  sanitizeGeminiTurns,
} from './streamHelpers.ts';
import { formatToolConnectionError } from './toolErrorHelpers.ts';
import {
  applyCrossChatDirectives,
  buildGlobalTrainingPromptBlock,
  extractCrossChatInstructions,
} from './crossChatMemory.ts';
import { exportWorkspaceBundleZip } from '../services/fileGenerator.ts';
import {
  extractRecommendedModelFromError,
  getFallbackModelsForProvider,
  isModelUnavailableError,
  isNonChatModel,
  rankAndFilterModels,
  upgradeDeprecatedModel,
} from './modelResolver.ts';
import {
  buildCandidateQueue,
  formatLockedProviderError,
  getProviderChoiceValue,
  isQuotaOrCreditExhaustedError,
  parseSelectionMode,
} from './providerRouting.ts';
import {
  classifyQuotaError,
  formatProviderQuotaSummary,
  formatRealCreditsUsd,
  parseRateLimitHeaders,
} from './quotaDisplay.ts';
import {
  buildChatRouteHash,
  buildShareableChatUrl,
  parseChatRouteFromLocation,
  sanitizeChatIdParam,
} from './chatUrlRouter.ts';
import {
  decryptKeyringPayload,
  encryptKeyringPayload,
} from '../../server/keyringStore.ts';
import {
  mergeSyncedChats,
  normalizeChatRenameTitle,
  stripUndefinedDeep,
  truncateUtf8Safe,
} from './chatSyncHelpers.ts';
import {
  editUserMessageWithBranch,
  switchUserMessageBranch,
} from './messageBranching.ts';
import {
  isPromptLanguageTag,
  preprocessPromptBlocks,
} from './promptBlockFormatter.ts';
import type { ArtifactVersion, ChatMessage, ChatSession, CustomInstructionItem } from '../types/index.ts';

test('estimateTokens estimates ~4 chars per token', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcdefgh'), 2);
});

test('estimateConversationCost aggregates input/output tokens and USD', () => {
  const msgs: ChatMessage[] = [
    { id: '1', role: 'user', content: 'Hello world', createdAt: 1 },
    { id: '2', role: 'assistant', content: 'Hi! Here is a response.', createdAt: 2 },
  ];
  const summary = estimateConversationCost(msgs);
  assert.ok(summary.inputTokens > 0);
  assert.ok(summary.outputTokens > 0);
  assert.equal(summary.totalTokens, summary.inputTokens + summary.outputTokens);
  assert.ok(summary.estimatedUsd > 0);
});

test('guardContextWindow trims older turns when exceeding model window', () => {
  const longText = 'x'.repeat(2000);
  const msgs: ChatMessage[] = Array.from({ length: 10 }, (_, idx) => ({
    id: `m-${idx}`,
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content: `Message ${idx}: ${longText}`,
    createdAt: idx,
  }));

  const guarded = guardContextWindow(msgs, 'System prompt', 4000, 1000);
  assert.equal(guarded.wasTrimmed, true);
  assert.ok(guarded.droppedCount > 0);
  assert.ok(guarded.trimmedMessages.length < msgs.length);
  assert.ok(guarded.summaryNote?.includes('Context Window Guard'));
});

test('shouldFailoverStatus detects 429, 402, 503 and quota/token errors', () => {
  assert.equal(shouldFailoverStatus(429), true);
  assert.equal(shouldFailoverStatus(402), true);
  assert.equal(shouldFailoverStatus(503), true);
  assert.equal(shouldFailoverStatus(403, 'Model access restricted for current tier'), true);
  assert.equal(shouldFailoverStatus(400, 'RESOURCE_EXHAUSTED quota limit'), true);
  assert.equal(shouldFailoverStatus(400, 'Your credit balance is too low to access API'), true);
  assert.equal(shouldFailoverStatus(401, 'Invalid API key'), false);
});

test('formatDriveFileName enforces standardized YYYY-MM-DD_HH-MM_[ChatTopic]_[CleanFileName].[ext]', () => {
  const d = new Date(2026, 10, 29, 17, 30, 0);
  const name = formatDriveFileName('Sales Report!', 'Q4 Analysis.xlsx', 'xlsx', d);
  assert.equal(name, '2026-11-29_17-30_Sales_Report_Q4_Analysis.xlsx');
});

test('parseMarkdownTables extracts headers and rows cleanly', () => {
  const md = `
Here is your data:

| Region | Revenue | Growth |
| --- | --- | --- |
| North America | **$120,000** | +14% |
| Europe | $95,000 | +11% |
`;
  const tables = parseMarkdownTables(md);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].headers, ['Region', 'Revenue', 'Growth']);
  assert.deepEqual(tables[0].rows[0], ['North America', '$120,000', '+14%']);
});

test('parseCsvToTable parses quoted cells accurately', () => {
  const csv = 'Name,Role,Notes\n"Alice, Smith",Engineer,"Builds AI tools"\nBob,Designer,UI';
  const table = parseCsvToTable(csv);
  if (!table) throw new Error('Expected parsed CSV table');
  assert.deepEqual(table.headers, ['Name', 'Role', 'Notes']);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0][0], 'Alice, Smith');
});

test('detectArtifactsFromContent detects HTML preview and Markdown tables', () => {
  const content =
    'Here is an interactive app:\n```html\n<!doctype html><html><head><title>Runway App</title></head><body><h1>Hi</h1></body></html>\n```';
  const artifacts = detectArtifactsFromContent(content);
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].kind, 'html');
  assert.equal(artifacts[0].title, 'Runway App');
});

test('calculateTokenBudget computes used and remaining tokens accurately', () => {
  const status = calculateTokenBudget(250_000, 1_000_000);
  assert.equal(status.usedTokens, 250_000);
  assert.equal(status.remainingTokens, 750_000);
  assert.equal(status.percentUsed, 25);
  assert.equal(formatCompactTokens(1_250_000), '1.25M');
});

test('resolveProviderLink maps portal links like aistudio.google.com and blocks private hosts', () => {
  const gemini = resolveProviderLink('aistudio.google.com');
  assert.equal(gemini.valid, true);
  assert.equal(gemini.protocol, 'gemini');
  assert.equal(gemini.resolvedBaseUrl, 'https://generativelanguage.googleapis.com/v1beta');

  const mistral = resolveProviderLink('https://api.mistral.ai/v1/');
  assert.equal(mistral.valid, true);
  assert.equal(mistral.protocol, 'openai-compatible');
  assert.equal(mistral.resolvedBaseUrl, 'https://api.mistral.ai/v1');

  const blockedLocal = resolveProviderLink('http://localhost:8080/v1');
  assert.equal(blockedLocal.valid, false);

  const blockedMetadata = resolveProviderLink('https://169.254.169.254/latest');
  assert.equal(blockedMetadata.valid, false);
});

test('getProviderApiKeyGuide returns provider-specific key portal links and setup steps', () => {
  const geminiGuide = getProviderApiKeyGuide('https://aistudio.google.com');
  assert.equal(geminiGuide.providerName, 'Google AI Studio (Gemini)');
  assert.equal(geminiGuide.keyPageUrl, 'https://aistudio.google.com/apikey');
  assert.ok(geminiGuide.steps.length >= 3);

  const openaiGuide = getProviderApiKeyGuide('https://api.openai.com/v1');
  assert.equal(openaiGuide.providerName, 'OpenAI');
  assert.equal(openaiGuide.keyPageUrl, 'https://platform.openai.com/api-keys');

  const customGuide = getProviderApiKeyGuide('https://api.custom-llm.example/v1');
  assert.equal(customGuide.keyPageUrl, 'https://api.custom-llm.example');
  assert.ok(customGuide.steps.length >= 3);
});

test('quizParser detects MCQ & short-answer intent and defaults to 10 or honors custom counts', () => {
  assert.equal(detectQuizIntent('Take a test on JavaScript closures'), 'mcq');
  assert.equal(detectQuizIntent('Give me short questions on thermodynamics'), 'short');
  assert.equal(detectQuizIntent('Physics ka 5 MCQs ka quiz bana do'), 'mcq');
  assert.equal(detectQuizIntent('Summarize this PDF report'), null);

  assert.equal(extractRequestedQuestionCount('Take a quiz on biology'), 10);
  assert.equal(extractRequestedQuestionCount('Take a test of 5 MCQs on optics'), 5);
  assert.equal(extractRequestedQuestionCount('Give me 20 short questions on SQL'), 20);
});

test('quizParser parses interactive_quiz schema (quiz_title, correct_index) in fenced or raw JSON and preserves non-quiz JSON', () => {
  const fencedInteractive = `\`\`\`json
{
  "type": "interactive_quiz",
  "quiz_title": "Thermodynamics Intuition Check",
  "questions": [
    {
      "id": 1,
      "question": "Why does entropy increase in an isolated spontaneous process?",
      "options": [
        "Energy is destroyed",
        "Systems evolve toward states with more accessible microstates",
        "Temperature always drops to zero",
        "Work equals zero"
      ],
      "correct_index": 1,
      "explanation": "More accessible microstates have overwhelmingly higher statistical probability."
    }
  ]
}
\`\`\``;
  const quiz1 = parseQuizFromContent(fencedInteractive);
  if (!quiz1) throw new Error('Expected parsed interactive_quiz');
  assert.equal(quiz1.title, 'Thermodynamics Intuition Check');
  assert.equal(quiz1.mode, 'mcq');
  assert.equal(quiz1.questions[0].id, '1');
  assert.equal(quiz1.questions[0].correctIndex, 1);
  assert.equal(stripQuizJsonBlock(fencedInteractive), '');

  const rawUnfenced = `{
  "type": "interactive_quiz",
  "quiz_title": "Roman Urdu Algebra Quiz",
  "questions": [
    {
      "id": 1,
      "question": "Agar 2x + 4 = 10 ho to x ki value kya hogi?",
      "options": ["2", "3", "4", "5"],
      "correct_index": 1,
      "explanation": "2x = 6 aur phir x = 3 aata hai."
    }
  ]
}`;
  const quiz2 = parseQuizFromContent(rawUnfenced);
  if (!quiz2) throw new Error('Expected parsed raw unfenced quiz');
  assert.equal(quiz2.title, 'Roman Urdu Algebra Quiz');
  assert.equal(quiz2.questions[0].correctIndex, 1);
  assert.equal(stripQuizJsonBlock(rawUnfenced), '');

  const regularJsonCode = 'Here is config:\n```json\n{"port": 3000, "env": "production"}\n```';
  assert.equal(parseQuizFromContent(regularJsonCode), null);
  assert.equal(stripQuizJsonBlock(regularJsonCode), regularJsonCode);

  const goodShort = evaluateShortAnswer(
    'Photosynthesis converts sunlight and carbon dioxide into glucose',
    'Plants convert light energy and CO2 into glucose sugars.',
    ['sunlight', 'carbon dioxide', 'glucose']
  );
  assert.equal(goodShort.isCorrect, true);
  assert.ok(goodShort.scorePercent >= 75);

  const emptyShort = evaluateShortAnswer('   ', 'Expected');
  assert.equal(emptyShort.isCorrect, false);
  assert.equal(emptyShort.scorePercent, 0);
});

test('exportOrganizer groups all code languages into Code folder and separates PDFs, Docs, PPTXs, Spreadsheets, Images, Videos', () => {
  assert.equal(getMaterialSubfolder('pdf'), 'PDFs');
  assert.equal(getMaterialSubfolder('docx'), 'Docs');
  assert.equal(getMaterialSubfolder('.txt'), 'Docs');
  assert.equal(getMaterialSubfolder('pptx'), 'PPTXs');
  assert.equal(getMaterialSubfolder('xlsx'), 'Spreadsheets');
  assert.equal(getMaterialSubfolder('csv'), 'Spreadsheets');
  assert.equal(getMaterialSubfolder('png'), 'Images');
  assert.equal(getMaterialSubfolder('mp4'), 'Videos');

  // All code files share the single 'Code' folder
  assert.equal(getMaterialSubfolder('html'), 'Code');
  assert.equal(getMaterialSubfolder('css'), 'Code');
  assert.equal(getMaterialSubfolder('js'), 'Code');
  assert.equal(getMaterialSubfolder('ts'), 'Code');
  assert.equal(getMaterialSubfolder('tsx'), 'Code');
  assert.equal(getMaterialSubfolder('py'), 'Code');
  assert.equal(getMaterialSubfolder('json'), 'Code');
});

test('detectAutoToolMode auto-routes prompts from Standard Chat and respects manual tool selection', () => {
  assert.equal(detectAutoToolMode('Create an Excel sheet of monthly budget expenses', 'general'), 'spreadsheet');
  assert.equal(detectAutoToolMode('Generate a CSV table of top 10 startups', 'general'), 'spreadsheet');
  assert.equal(detectAutoToolMode('Write a formal project report on solar energy', 'general'), 'write-document');
  assert.equal(detectAutoToolMode('Draft a resume for a senior React engineer', 'general'), 'write-document');
  assert.equal(detectAutoToolMode('Build an interactive calculator app in HTML', 'general'), 'create-app');
  assert.equal(detectAutoToolMode('Create a personal portfolio website landing page', 'general'), 'create-website');
  assert.equal(detectAutoToolMode('Take a 10 MCQ quiz on thermodynamics', 'general'), 'take-quiz');
  assert.equal(detectAutoToolMode('Give me short questions on chemical bonding', 'general'), 'take-quiz');
  assert.equal(detectAutoToolMode('Create simple image of a Bird sitting on Peak of Mountain.', 'general'), 'create-image');
  assert.equal(detectAutoToolMode('Create an image gallery web app', 'general'), 'create-app');
  assert.equal(detectAutoToolMode('Explain Newton second law simply', 'general'), 'general');
  // Do not misclassify software unit test questions as interactive quiz mode
  assert.equal(detectAutoToolMode('How do I write unit tests in vitest?', 'general'), 'general');
  // Respect manually selected tool
  assert.equal(detectAutoToolMode('Create an Excel sheet', 'create-app'), 'create-app');
});

test('shouldEnableWebSearch skips search on standard study/app prompts and enables it on live/reference queries', () => {
  assert.equal(shouldEnableWebSearch('Explain photosynthesis in Roman Urdu', 'low', 'general'), false);
  assert.equal(shouldEnableWebSearch('Build a tip calculator app', 'medium', 'create-app'), false);
  assert.equal(shouldEnableWebSearch('Take a 10 MCQ quiz on arrays', 'low', 'take-quiz'), false);
  assert.equal(shouldEnableWebSearch('What is the latest 2026 Nobel prize news and sources?', 'low', 'general'), true);
  assert.equal(shouldEnableWebSearch('Deep research on quantum error correction', 'astra', 'general'), true);
});

test('detectArtifactsFromContent emits document artifact when forceDocument is true', () => {
  const docText = '# Executive Launch Brief\n\nThis brief outlines our Q4 rollout timeline, milestones, and target customer segments across North America.';
  const artifacts = detectArtifactsFromContent(docText, { forceDocument: true });
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].kind, 'document');
  assert.equal(artifacts[0].title, 'Executive Launch Brief');
});

test('sanitizeGeminiTurns strips empty turns and merges consecutive same-role turns', () => {
  const sanitized = sanitizeGeminiTurns([
    { role: 'user', parts: [{ text: 'First question' }] },
    { role: 'model', parts: [{ text: '   ' }] },
    { role: 'user', parts: [{ text: 'Follow-up question' }] },
    { role: 'model', parts: [] },
    { role: 'model', parts: [{ text: 'Valid reply' }] },
  ]);

  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0].role, 'user');
  assert.equal(sanitized[0].parts.length, 2);
  assert.equal(sanitized[1].role, 'model');
  assert.equal(sanitized[1].parts[0].text, 'Valid reply');
});

test('parseSseJsonLine & extractStreamPayloadError parse SSE payloads and preserve error codes', () => {
  assert.equal(parseSseJsonLine(': connected'), null);
  assert.equal(parseSseJsonLine('data: [DONE]'), null);
  assert.equal(parseSseJsonLine('data: {bad json'), null);

  const parsedErr = parseSseJsonLine(
    'data: {"error":"Upstream connection timed out","status":504}'
  );
  assert.ok(parsedErr);
  assert.deepEqual(extractStreamPayloadError(parsedErr), {
    message: 'Upstream connection timed out',
    status: 504,
  });

  const parsedObjErr = parseSseJsonLine(
    'data: {"error":{"code":429,"message":"Rate limit exceeded"}}'
  );
  assert.ok(parsedObjErr);
  assert.deepEqual(extractStreamPayloadError(parsedObjErr), {
    message: 'Rate limit exceeded',
    status: 429,
  });

  const parsedOk = parseSseJsonLine('data: {"text":"Hello"}');
  assert.ok(parsedOk);
  assert.equal(extractStreamPayloadError(parsedOk), null);
});

test('formatToolConnectionError converts scope/auth/403 JSON errors into "<Tool> not connected"', () => {
  const googleSheets403 =
    'Google Workspace API error (403): { "error": { "code": 403, "message": "Request had insufficient authentication scopes.", "status": "PERMISSION_DENIED", "details": [{ "reason": "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "metadata": { "service": "sheets.googleapis.com" } }] } }';
  assert.equal(
    formatToolConnectionError('Google Sheets', new Error(googleSheets403)),
    'Google Sheets not connected'
  );
  assert.equal(
    formatToolConnectionError('Google Docs', 'Request had insufficient authentication scopes.', 403),
    'Google Docs not connected'
  );
  assert.equal(
    formatToolConnectionError('Google Drive', undefined, 401),
    'Google Drive not connected'
  );
  assert.equal(
    formatToolConnectionError('Gmail', 'UNAUTHENTICATED'),
    'Gmail not connected'
  );
  assert.equal(
    formatToolConnectionError('Google Calendar', '{"message":"Bad credentials"}', 401),
    'Google Calendar not connected'
  );
  assert.equal(
    formatToolConnectionError('GitHub', 'Bad credentials', 401),
    'GitHub not connected'
  );
  assert.equal(
    formatToolConnectionError('Google Docs', 'Entity was not found', 404),
    'Google Docs file not found. Check the URL or ID.'
  );
});

test('exportWorkspaceBundleZip bundles Chat_Transcript.pdf at root and organized Outputs/ artifacts & quizzes', async () => {
  const chat: ChatSession = {
    id: 'chat-zip-test',
    title: 'Student Records Export',
    createdAt: 1000,
    updatedAt: 2000,
    presetId: 'general',
    toolMode: 'general',
    thinkingLevel: 'low',
    selectedMode: 'auto',
    draft: '',
    pinned: false,
    messages: [
      {
        id: 'm1',
        role: 'user',
        content: 'Create a student scores spreadsheet and a 1-question quiz.',
        createdAt: 1000,
      },
      {
        id: 'm2',
        role: 'assistant',
        content:
          'Here is your spreadsheet and web app.\n\n```html\n<!doctype html><html><body><h1>Scores</h1></body></html>\n```',
        createdAt: 1500,
        quizData: {
          title: 'Quick Math Check',
          mode: 'mcq',
          questions: [
            {
              id: '1',
              question: 'What is 2 + 2?',
              options: ['3', '4', '5', '6'],
              correctIndex: 1,
            },
          ],
        },
      },
    ],
  };

  const artifacts: ArtifactVersion[] = [
    {
      version: 1,
      title: 'Student Scores',
      kind: 'table',
      language: 'csv',
      content: 'Name,Score\nAli,95\nSara,92',
      tableData: {
        headers: ['Name', 'Score'],
        rows: [
          ['Ali', '95'],
          ['Sara', '92'],
        ],
      },
      createdAt: 1500,
    },
    {
      version: 1,
      title: 'Scores App',
      kind: 'html',
      language: 'html',
      content: '<!doctype html><html><body><h1>Scores</h1></body></html>',
      createdAt: 1500,
    },
  ];

  const bundle = await exportWorkspaceBundleZip(chat, artifacts, {
    'Quick Math Check': {
      scorePercent: 100,
      correctCount: 1,
      total: 1,
      answers: { 0: { kind: 'mcq', selectedIndex: 1, isCorrect: true } },
    },
  });

  assert.equal(bundle.extension, 'zip');
  assert.ok(bundle.filename.endsWith('_Export.zip'));

  const loaded = await JSZip.loadAsync(await bundle.blob.arrayBuffer());
  const filePaths = Object.keys(loaded.files).filter((p) => !loaded.files[p].dir);

  assert.ok(filePaths.includes('Chat_Transcript.pdf'), `Expected Chat_Transcript.pdf in ${filePaths.join(', ')}`);
  const pdfHeader = await loaded.file('Chat_Transcript.pdf')!.async('string');
  assert.ok(pdfHeader.startsWith('%PDF-'), 'Chat_Transcript.pdf must be a valid PDF');

  assert.ok(
    filePaths.includes('Outputs/Spreadsheets/Student_Scores.xlsx'),
    `Expected spreadsheet in Outputs/Spreadsheets/: ${filePaths.join(', ')}`
  );
  assert.ok(
    filePaths.includes('Outputs/Code/Scores_App.html'),
    `Expected HTML app in Outputs/Code/: ${filePaths.join(', ')}`
  );
  assert.ok(
    filePaths.includes('Outputs/Quizzes/Quick_Math_Check.json'),
    `Expected quiz JSON in Outputs/Quizzes/: ${filePaths.join(', ')}`
  );

  const quizJson = JSON.parse(
    await loaded.file('Outputs/Quizzes/Quick_Math_Check.json')!.async('string')
  ) as { title: string; userResults?: { scorePercent: number; correctCount: number } };
  assert.equal(quizJson.title, 'Quick Math Check');
  assert.equal(quizJson.userResults?.scorePercent, 100);
  assert.equal(quizJson.userResults?.correctCount, 1);
});

test('crossChatMemory extracts standing English & Roman Urdu rules, ignores normal questions, updates conflicting slots, and supports forget', () => {
  // Normal questions and one-off tasks should NOT become global instructions
  assert.equal(extractCrossChatInstructions('Why do objects always fall down?').directives.length, 0);
  assert.equal(extractCrossChatInstructions('Create a React calculator app in HTML').directives.length, 0);

  // Explicit and standing rules ARE extracted across chats
  const extracted1 = extractCrossChatInstructions(
    'From now on always reply in Roman Urdu. Never use emojis in your responses.'
  );
  assert.equal(extracted1.directives.length, 2);
  assert.equal(extracted1.directives[0].category, 'Language');
  assert.equal(extracted1.directives[0].slotKey, 'response-language');
  assert.equal(extracted1.directives[1].slotKey, 'emoji-usage');

  let rules: CustomInstructionItem[] = [];
  const step1 = applyCrossChatDirectives(rules, extracted1, {
    chatId: 'chat-1',
    chatTitle: 'Physics Help',
    now: 1000,
  });
  rules = step1.nextInstructions;
  assert.equal(rules.length, 2);
  assert.equal(step1.changes.filter((c) => c.action === 'added').length, 2);

  // Changing language rule in another chat updates the language slot instead of duplicating
  const extracted2 = extractCrossChatInstructions('In all chats, always respond in English.');
  const step2 = applyCrossChatDirectives(rules, extracted2, {
    chatId: 'chat-2',
    chatTitle: 'Essay Chat',
    now: 2000,
  });
  rules = step2.nextInstructions;
  assert.equal(rules.length, 2);
  assert.equal(step2.changes[0].action, 'updated');
  assert.ok(rules.some((r) => r.text.includes('English')));

  // Prompt block formats active rules for injection into every chat
  const promptBlock = buildGlobalTrainingPromptBlock(rules);
  assert.ok(promptBlock && promptBlock.includes('GLOBAL TRAINED INSTRUCTIONS'));
  assert.ok(promptBlock.includes('English'));

  // Forget command removes matching rule
  const extracted3 = extractCrossChatInstructions('Forget the rule about emojis');
  const step3 = applyCrossChatDirectives(rules, extracted3, {
    chatId: 'chat-3',
    chatTitle: 'Cleanup',
    now: 3000,
  });
  assert.equal(step3.nextInstructions.length, 1);
  assert.equal(step3.changes[0].action, 'removed');
});

test('modelResolver upgrades deprecated Gemini models, ranks latest models first, extracts error replacements, and builds intra-provider fallbacks', () => {
  // Deprecated Gemini models auto-upgrade to latest equivalents
  assert.equal(upgradeDeprecatedModel('gemini', 'models/gemini-2.5-flash'), 'gemini-3.8-flash');
  assert.equal(upgradeDeprecatedModel('gemini-server', 'gemini-2.5-flash'), 'gemini-3.1-flash-lite');
  assert.equal(upgradeDeprecatedModel('gemini', 'gemini-3.8-flash'), 'gemini-3.8-flash');

  // Ranked model discovery strips non-chat/deprecated models and puts newest first
  const ranked = rankAndFilterModels('gemini', [
    'text-embedding-004',
    'gemini-2.5-flash',
    'gemini-2.0-flash-exp',
    'gemini-3.1-flash-lite',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
  ]);
  assert.deepEqual(ranked, ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite']);

  // Detects unavailable/deprecated error and extracts replacement model
  const errMsg =
    'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.8-flash for the latest features and improvements.';
  assert.equal(isModelUnavailableError(404, errMsg), true);
  assert.equal(shouldFailoverStatus(404, errMsg), true);
  assert.equal(extractRecommendedModelFromError(errMsg), 'gemini-3.8-flash');

  // Fallback chain puts recommended model first and excludes the failed model
  const chain = getFallbackModelsForProvider('gemini', 'gemini-2.5-flash', [], errMsg);
  assert.equal(chain[0], 'gemini-3.8-flash');
  assert.ok(chain.includes('gemini-4-hydrogen'));
  assert.ok(!chain.includes('gemini-2.5-flash'));

  // Non-chat/image/zero-quota models are excluded from text chat defaults, ranking, and fallback chains
  assert.equal(isNonChatModel('gemini-3.1-flash-image'), true);
  assert.equal(isNonChatModel('gemini-2.5-flash-image'), true);
  assert.equal(isNonChatModel('gemini-nano-banana-2.1'), true);
  assert.equal(isNonChatModel('gemini-3.8-flash'), false);
  assert.equal(upgradeDeprecatedModel('gemini', 'gemini-3.1-flash-image'), 'gemini-3.8-flash');

  const rankedWithoutImages = rankAndFilterModels('gemini', [
    'gemini-3.1-flash-image',
    'gemini-2.5-flash-image',
    'text-embedding-004',
    'gemini-3.8-flash',
    'gemini-3.1-flash-lite',
  ]);
  assert.deepEqual(rankedWithoutImages, ['gemini-3.8-flash', 'gemini-3.1-flash-lite']);

  const imageOnlyFallback = rankAndFilterModels('gemini', ['gemini-3.1-flash-image']);
  assert.ok(!imageOnlyFallback.includes('gemini-3.1-flash-image'));
  assert.ok(imageOnlyFallback.includes('gemini-3.8-flash'));

  const textFallbackChain = getFallbackModelsForProvider(
    'gemini',
    'gemini-3.8-flash',
    ['gemini-3.1-flash-image', 'gemini-3.1-flash-lite'],
    'Quota exceeded 429 limit: 0'
  );
  assert.ok(!textFallbackChain.includes('gemini-3.1-flash-image'));
  assert.ok(textFallbackChain.includes('gemini-3.1-flash-lite'));

  // Capped to 3 latest free-tier models per connector across Gemini, OpenAI, Anthropic, and OpenRouter
  const geminiTop3 = rankAndFilterModels('gemini', [
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
    'gemini-4-neon',
    'gemini-4-argon',
    'gemini-3.1-pro-preview-customtools',
    'gemini-3.1-flash-image-preview',
    'gemini-3.7-flash',
  ]);
  assert.deepEqual(geminiTop3, ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite']);

  const openaiTop3 = rankAndFilterModels('openai', [
    'gpt-4o-2024-08-06',
    'o1-pro',
    'gpt-4o-mini',
    'gpt-4.1-mini',
    'gpt-4.1-nano',
    'gpt-4o',
    'dall-e-3',
    'gpt-4o-search-preview',
  ]);
  assert.deepEqual(openaiTop3, ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano']);

  const claudeTop3 = rankAndFilterModels('anthropic', [
    'claude-3-opus-20240229',
    'claude-3-5-haiku-latest',
    'claude-3-5-sonnet-latest',
    'claude-3-7-sonnet-latest',
    'claude-sonnet-4-20250514',
  ]);
  assert.deepEqual(claudeTop3, [
    'claude-3-5-haiku-latest',
    'claude-3-5-sonnet-latest',
    'claude-3-7-sonnet-latest',
  ]);

  const openrouterTop3 = rankAndFilterModels('openrouter', [
    'openai/gpt-4o',
    'anthropic/claude-3.5-sonnet',
    'meta-llama/llama-3.3-70b-instruct:free',
    'deepseek/deepseek-r1:free',
    'google/gemma-3-27b-it:free',
  ]);
  assert.equal(openrouterTop3.length, 3);
  assert.ok(openrouterTop3.every((m) => m.endsWith(':free')));
});

test('endpointResolver normalizes base URLs, prevents /v1/v1 or /models/models, and handles 405 fallback & nested errors', () => {
  assert.equal(
    normalizeEndpointBaseUrl('https://api.openai.com/v1/'),
    'https://api.openai.com/v1'
  );
  assert.equal(
    normalizeEndpointBaseUrl('https://gateway.example.com/v1/chat/completions/'),
    'https://gateway.example.com/v1'
  );
  assert.equal(
    normalizeEndpointBaseUrl('https://gateway.example.com/v1/models'),
    'https://gateway.example.com/v1'
  );
  assert.equal(
    normalizeEndpointBaseUrl('https://gateway.example.com/v1/v1'),
    'https://gateway.example.com/v1'
  );

  assert.equal(
    buildEndpointUrl('https://api.openai.com/v1/', '/models'),
    'https://api.openai.com/v1/models'
  );
  assert.equal(
    buildEndpointUrl('https://api.openai.com/v1', '/v1/chat/completions'),
    'https://api.openai.com/v1/chat/completions'
  );

  // Static hosts returning 405/404/HTML without X-Nou-Proxy header must trigger direct fallback
  assert.equal(shouldFallbackFromStaticProxy(405, 'text/plain', false), true);
  assert.equal(shouldFallbackFromStaticProxy(404, 'text/html', false), true);
  assert.equal(shouldFallbackFromStaticProxy(200, 'text/html; charset=utf-8', false), true);
  // Responses originating from the live Node proxy (X-Nou-Proxy: 1) must NOT fall back unnecessarily
  assert.equal(shouldFallbackFromStaticProxy(405, 'application/json', true), false);
  assert.equal(shouldFallbackFromStaticProxy(401, 'application/json', false), false);

  assert.equal(shouldProbeChatCompletionFallback(405), true);
  assert.equal(shouldProbeChatCompletionFallback(404), true);
  assert.equal(shouldProbeChatCompletionFallback(501), true);
  assert.equal(shouldProbeChatCompletionFallback(401), false);

  // Nested OpenAI error payload extraction
  const openAi401 = JSON.stringify({
    error: {
      message: 'Incorrect API key provided: sk-proj-****.',
      type: 'invalid_request_error',
      code: 'invalid_api_key',
    },
  });
  assert.equal(
    extractUpstreamErrorMessage(openAi401, 401, 'OpenAI'),
    'Incorrect API key provided: sk-proj-****.'
  );
  assert.ok(
    extractUpstreamErrorMessage('<html><body>405 Not Allowed</body></html>', 405, 'Provider').includes('405')
  );
});

test('providerRouting enforces provider-only dropdown mapping, strict single-provider lock, and cross-provider Auto queue', () => {
  // Parses provider:*, custom:*, legacy provider:model, and auto
  assert.deepEqual(parseSelectionMode('auto'), { kind: 'auto' });
  assert.deepEqual(parseSelectionMode('provider:gemini'), { kind: 'builtin', providerId: 'gemini' });
  assert.deepEqual(parseSelectionMode('provider:openai'), { kind: 'builtin', providerId: 'openai' });
  assert.deepEqual(parseSelectionMode('custom:ep-groq-1'), {
    kind: 'custom',
    endpointId: 'ep-groq-1',
    explicitModel: undefined,
  });
  assert.deepEqual(parseSelectionMode('gemini:gemini-3.8-flash'), {
    kind: 'builtin',
    providerId: 'gemini',
    explicitModel: 'gemini-3.8-flash',
  });

  // Dropdown normalizes saved legacy or current modes to provider-only choices
  const validChoices = new Set(['auto', 'provider:gemini', 'provider:openai', 'custom:ep-groq-1']);
  assert.equal(getProviderChoiceValue('provider:gemini', validChoices), 'provider:gemini');
  assert.equal(getProviderChoiceValue('gemini:gemini-3.8-flash', validChoices), 'provider:gemini');
  assert.equal(getProviderChoiceValue('custom:ep-groq-1:llama-3.3-70b-versatile', validChoices), 'custom:ep-groq-1');
  assert.equal(getProviderChoiceValue('provider:anthropic', validChoices), 'auto');

  const sharedInput = {
    priorityOrder: ['gemini-server', 'gemini', 'openai', 'anthropic', 'groq', 'openrouter', 'deepseek'] as const,
    decryptedKeys: {
      gemini: 'AIza-test-gemini',
      openai: 'sk-test-openai',
      anthropic: 'sk-ant-test',
    },
    selectedModelsByProvider: {
      gemini: 'gemini-3.1-flash-image', // non-chat model must be skipped automatically
      openai: 'gpt-4o-mini',
    },
    allowServerOwnerGemini: false,
    customEndpoints: [
      {
        id: 'ep-groq-1',
        name: 'My Groq Gateway',
        sourceUrl: 'https://api.groq.com/openai/v1',
        resolvedBaseUrl: 'https://api.groq.com/openai/v1',
        protocol: 'openai-compatible' as const,
        defaultModel: 'llama-3.3-70b-versatile',
        availableModels: ['llama-3.3-70b-versatile'],
        tokenAllowance: 500_000,
        tokensUsed: 0,
        addedAt: 1,
        encryptedKey: 'enc-key',
        iv: 'iv-hex',
        salt: 'salt-hex',
      },
    ],
    decryptedCustomKeys: {
      'ep-groq-1': 'gsk-test-custom',
    },
  };

  // Strict mode: provider:gemini only queues Gemini and automatically replaces zero-quota/image model with valid chat model
  const strictGemini = buildCandidateQueue({
    ...sharedInput,
    priorityOrder: [...sharedInput.priorityOrder],
    selectedMode: 'provider:gemini',
  });
  assert.equal(strictGemini.length, 1);
  assert.equal(strictGemini[0].providerId, 'gemini');
  assert.equal(strictGemini[0].model, 'gemini-3.8-flash');

  // Strict mode: provider:openai only queues OpenAI (no Gemini/Claude/custom)
  const strictOpenAi = buildCandidateQueue({
    ...sharedInput,
    priorityOrder: [...sharedInput.priorityOrder],
    selectedMode: 'provider:openai',
  });
  assert.equal(strictOpenAi.length, 1);
  assert.equal(strictOpenAi[0].providerId, 'openai');

  // Strict mode: custom endpoint locks strictly to that custom endpoint
  const strictCustom = buildCandidateQueue({
    ...sharedInput,
    priorityOrder: [...sharedInput.priorityOrder],
    selectedMode: 'custom:ep-groq-1',
  });
  assert.equal(strictCustom.length, 1);
  assert.equal(strictCustom[0].providerId, 'ep-groq-1');

  // Auto mode: queues ALL configured providers (built-in + custom) for seamless fallback
  const autoQueue = buildCandidateQueue({
    ...sharedInput,
    priorityOrder: [...sharedInput.priorityOrder],
    selectedMode: 'auto',
  });
  assert.deepEqual(
    autoQueue.map((c) => c.providerId),
    ['gemini', 'openai', 'anthropic', 'ep-groq-1']
  );

  // Quota & credit exhaustion messages for locked providers
  assert.equal(isQuotaOrCreditExhaustedError(429, 'RESOURCE_EXHAUSTED'), true);
  assert.equal(isQuotaOrCreditExhaustedError(402, 'Insufficient credits'), true);
  assert.equal(
    formatLockedProviderError('Gemini', 429, 'Quota exceeded'),
    'Credits or quota exhausted for Gemini. Please switch provider or select Auto (Smart Fallback).'
  );
  assert.equal(
    formatLockedProviderError('OpenAI', 401, 'Incorrect API key provided'),
    'API key check failed for OpenAI (Incorrect API key provided). Please update your key, switch provider, or select Auto (Smart Fallback).'
  );
});

test('keyringStore encrypts and decrypts user keyring envelopes bound to user UID AAD', () => {
  const samplePayload = {
    storedKeys: { gemini: { encrypted: { iv: 'a', data: 'b' } } },
    customInstructions: [{ id: 'rule-1', text: 'Reply concisely' }],
    updatedAt: 1700000000000,
  };
  const secret = 'test-server-secret-value';
  const uid = 'google-user-uid-12345';

  const envelope = encryptKeyringPayload(samplePayload, uid, secret);
  assert.ok(envelope.ciphertext.length > 0);
  assert.ok(envelope.iv.length > 0);
  assert.ok(envelope.tag.length > 0);

  const decrypted = decryptKeyringPayload<typeof samplePayload>(envelope, uid, secret);
  assert.deepEqual(decrypted, samplePayload);

  // Wrong UID AAD must reject decryption
  assert.throws(() => {
    decryptKeyringPayload(envelope, 'different-user-uid', secret);
  });
});

test('quotaDisplay parses real rate-limit headers, classifies 402/429 errors, and never fabricates fake millions of tokens', () => {
  const mockHeaders = new Headers({
    'x-nou-rl-remaining-tokens': '14500',
    'x-nou-rl-limit-tokens': '60000',
    'x-nou-rl-remaining-requests': '42',
    'x-nou-rl-limit-requests': '60',
  });
  const parsed = parseRateLimitHeaders(mockHeaders);
  assert.equal(parsed.realRateLimitRemainingTokens, 14500);
  assert.equal(parsed.realRateLimitLimitTokens, 60000);
  assert.equal(parsed.realRateLimitRemainingRequests, 42);
  assert.equal(parsed.realRateLimitLimitRequests, 60);
  assert.equal(parsed.quotaStatus, 'active');

  const zeroHeaders = new Headers({ 'x-ratelimit-remaining-tokens': '0' });
  assert.equal(parseRateLimitHeaders(zeroHeaders).quotaStatus, 'rate_limited');

  const billingErr = classifyQuotaError(402, 'Your credit balance is too low to access Anthropic API');
  assert.equal(billingErr.status, 'exhausted');
  assert.equal(billingErr.isBillingExhausted, true);

  const rlErr = classifyQuotaError(429, 'Rate limit exceeded, retry in 20s');
  assert.equal(rlErr.status, 'rate_limited');
  assert.equal(rlErr.isRateLimited, true);

  assert.equal(formatRealCreditsUsd(0), '$0.00');
  assert.equal(formatRealCreditsUsd(0.0042), '$0.0042');
  assert.equal(formatRealCreditsUsd(4.5), '$4.50');

  const exhaustedSummary = formatProviderQuotaSummary({
    providerId: 'gemini',
    providerLabel: 'Gemini',
    usedTokens: 6768,
    quotaStatus: 'exhausted',
  });
  assert.equal(exhaustedSummary.primaryText, 'Exhausted · 0 left');
  assert.equal(exhaustedSummary.tone, 'rose');

  const creditsSummary = formatProviderQuotaSummary({
    providerId: 'deepseek',
    providerLabel: 'DeepSeek',
    usedTokens: 1200,
    quotaStatus: 'active',
    realCreditsUsd: 3.25,
  });
  assert.equal(creditsSummary.primaryText, 'Remaining: $3.25');
  assert.equal(creditsSummary.tone, 'emerald');

  const rateLimitSummary = formatProviderQuotaSummary({
    providerId: 'openai',
    providerLabel: 'OpenAI',
    usedTokens: 500,
    quotaStatus: 'active',
    realRateLimitRemainingTokens: 14500,
    realRateLimitLimitTokens: 60000,
  });
  assert.equal(rateLimitSummary.primaryText, 'Remaining: 14.5K / 60K tok');
  assert.equal(rateLimitSummary.tone, 'emerald');

  const reqLimitSummary = formatProviderQuotaSummary({
    providerId: 'groq',
    providerLabel: 'Groq',
    usedTokens: 120,
    quotaStatus: 'active',
    realRateLimitRemainingRequests: 42,
    realRateLimitLimitRequests: 60,
  });
  assert.equal(reqLimitSummary.primaryText, 'Remaining: 42 / 60 req');
  assert.equal(reqLimitSummary.tone, 'emerald');

  const geminiNoHeaderSummary = formatProviderQuotaSummary({
    providerId: 'gemini',
    providerLabel: 'Gemini',
    usedTokens: 6768,
  });
  assert.equal(geminiNoHeaderSummary.primaryText, 'Remaining: Check AI Studio');
  assert.ok(!geminiNoHeaderSummary.primaryText.includes('500K'));
  assert.ok(!geminiNoHeaderSummary.primaryText.includes('50M'));
});

test('chatUrlRouter parses #/new-chat, #/chat/:id, ?chat=:id, /c/:id and builds clean shareable sub-links', () => {
  assert.equal(sanitizeChatIdParam('chat-1700000000-abc12'), 'chat-1700000000-abc12');
  assert.equal(sanitizeChatIdParam('bad/id?foo=1'), null);

  assert.deepEqual(
    parseChatRouteFromLocation({ pathname: '/', search: '', hash: '' }),
    { kind: 'new-chat' }
  );
  assert.deepEqual(
    parseChatRouteFromLocation({ pathname: '/', search: '', hash: '#/new-chat' }),
    { kind: 'new-chat' }
  );
  assert.deepEqual(
    parseChatRouteFromLocation({ pathname: '/', search: '', hash: '#/chat/chat-123_abc' }),
    { kind: 'chat', chatId: 'chat-123_abc' }
  );
  assert.deepEqual(
    parseChatRouteFromLocation({ pathname: '/Nou-AI/', search: '?chat=chat-999', hash: '' }),
    { kind: 'chat', chatId: 'chat-999' }
  );
  assert.deepEqual(
    parseChatRouteFromLocation({ pathname: '/Nou-AI/c/chat-777', search: '', hash: '' }),
    { kind: 'chat', chatId: 'chat-777' }
  );

  assert.equal(buildChatRouteHash({ kind: 'new-chat' }), '#/new-chat');
  assert.equal(buildChatRouteHash({ kind: 'chat', chatId: 'chat-42' }), '#/chat/chat-42');
  assert.equal(
    buildShareableChatUrl('chat-42', { origin: 'https://example.com', pathname: '/Nou-AI/' }),
    'https://example.com/Nou-AI/#/chat/chat-42'
  );
});

test('chatSyncHelpers preserve Firestore sentinel instances, bound UTF-8 titles, and merge cross-device chats', () => {
  class FakeFieldValue {
    readonly _methodName = 'serverTimestamp';
  }
  const sentinel = new FakeFieldValue();
  const cleaned = stripUndefinedDeep({
    title: 'Hello',
    optional: undefined,
    nested: { keep: 1, drop: undefined, arr: [1, undefined, { x: 'ok', y: undefined }] },
    updatedAt: sentinel,
  });

  assert.equal(cleaned.updatedAt, sentinel);
  assert.ok(cleaned.updatedAt instanceof FakeFieldValue);
  assert.equal('optional' in cleaned, false);
  assert.deepEqual(cleaned.nested, { keep: 1, arr: [1, { x: 'ok' }] });

  const longEmojiTitle = '🚀'.repeat(120);
  const bounded = truncateUtf8Safe(longEmojiTitle, 180);
  assert.ok(new TextEncoder().encode(bounded).length <= 180);
  assert.ok(bounded.length <= 180);

  const mkChat = (id: string, updatedAt: number, msgCount: number): ChatSession => ({
    id,
    title: `Chat ${id}`,
    createdAt: 1000,
    updatedAt,
    pinned: false,
    presetId: 'general',
    toolMode: 'general',
    thinkingLevel: 'low',
    selectedMode: 'auto',
    messages: Array.from({ length: msgCount }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg ${i}`,
      createdAt: updatedAt,
    })),
    draft: '',
  });

  // Device B merges remote chat updates, accepts new device A chats, keeps unsynced local chat,
  // and drops a previously-synced chat deleted on Device A.
  const localDeletedElsewhere = mkChat('chat-deleted', 1500, 1);
  const localOlder = mkChat('chat-shared', 1200, 1);
  const localBrandNew = mkChat('chat-local-unsynced', 2000, 1);
  const remoteSharedUpdated = { ...mkChat('chat-shared', 3000, 2), clientUpdatedAt: 3000 };
  const remoteFromDeviceA = { ...mkChat('chat-device-a', 2500, 2), clientUpdatedAt: 2500 };

  const { mergedList, nextCloudIds } = mergeSyncedChats({
    localChats: [localDeletedElsewhere, localOlder, localBrandNew],
    remoteChats: [remoteSharedUpdated, remoteFromDeviceA],
    previousCloudIds: new Set(['chat-deleted', 'chat-shared']),
    isAuthoritativeSnapshot: true,
    activeChatId: 'chat-local-unsynced',
  });

  assert.equal(mergedList.some((c) => c.id === 'chat-deleted'), false);
  assert.equal(mergedList.some((c) => c.id === 'chat-local-unsynced'), true);
  assert.equal(mergedList.find((c) => c.id === 'chat-shared')?.messages.length, 2);
  assert.equal(mergedList.some((c) => c.id === 'chat-device-a'), true);
  assert.deepEqual([...nextCloudIds].sort(), ['chat-device-a', 'chat-shared']);

  assert.equal(normalizeChatRenameTitle('Existing Title', '   '), 'Existing Title');
  assert.equal(
    normalizeChatRenameTitle('Old', '  Project\n   Alpha   Notes  '),
    'Project Alpha Notes'
  );
  assert.ok(
    new TextEncoder().encode(normalizeChatRenameTitle('Old', '🚀'.repeat(100))).length <= 180
  );

  // Shorter remote snapshot [U1] with equal/stale timestamp must NEVER overwrite populated [U1, A1] local chat
  const localComplete = mkChat('chat-race', 5000, 2);
  const remoteTruncated = { ...mkChat('chat-race', 5000, 1), clientUpdatedAt: 5000 };
  const raceResult = mergeSyncedChats({
    localChats: [localComplete],
    remoteChats: [remoteTruncated],
    previousCloudIds: new Set(['chat-race']),
    isAuthoritativeSnapshot: true,
    activeChatId: 'chat-race',
  });
  assert.equal(raceResult.mergedList.find((c) => c.id === 'chat-race')?.messages.length, 2);
});

test('messageBranching preserves saved versions, restores downstream replies on switch, and supports multiple edits', () => {
  const initialMessages: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Explain gravity in 2 lines', createdAt: 100 },
    { id: 'a1', role: 'assistant', content: 'Gravity pulls masses together.', createdAt: 101 },
    { id: 'u2', role: 'user', content: 'Give an example', createdAt: 102 },
    { id: 'a2', role: 'assistant', content: 'An apple falling from a tree.', createdAt: 103 },
  ];

  // Edit u1 -> creates v2, saves v1 + its 3 downstream messages
  const editRes1 = editUserMessageWithBranch({
    messages: initialMessages,
    messageId: 'u1',
    newContent: 'Explain quantum tunneling simply',
    now: 200,
  });
  assert.equal(editRes1.didChange, true);
  assert.equal(editRes1.updatedMessages.length, 1);
  assert.equal(editRes1.updatedMessages[0].content, 'Explain quantum tunneling simply');
  assert.equal(editRes1.updatedMessages[0].activeBranchIndex, 1);
  assert.equal(editRes1.updatedMessages[0].branches?.length, 2);
  assert.equal(editRes1.updatedMessages[0].branches?.[0].userContent, 'Explain gravity in 2 lines');
  assert.equal(editRes1.updatedMessages[0].branches?.[0].downstreamMessages.length, 3);

  // Append assistant reply on v2
  const afterV2Reply: ChatMessage[] = [
    ...editRes1.updatedMessages,
    { id: 'a1-v2', role: 'assistant', content: 'Particles cross barriers probabilistically.', createdAt: 201 },
  ];

  // Switch back to v1 -> saves v2's reply and restores v1 prompt + all 3 downstream messages
  const switchToV1 = switchUserMessageBranch({
    messages: afterV2Reply,
    messageId: 'u1',
    targetIndex: 0,
  });
  assert.equal(switchToV1.didSwitch, true);
  assert.equal(switchToV1.updatedMessages.length, 4);
  assert.equal(switchToV1.updatedMessages[0].content, 'Explain gravity in 2 lines');
  assert.equal(switchToV1.updatedMessages[0].activeBranchIndex, 0);
  assert.equal(switchToV1.updatedMessages[1].content, 'Gravity pulls masses together.');
  assert.equal(switchToV1.updatedMessages[3].content, 'An apple falling from a tree.');
  assert.equal(
    switchToV1.updatedMessages[0].branches?.[1].downstreamMessages[0].content,
    'Particles cross barriers probabilistically.'
  );

  // Switch forward to v2 -> restores v2 prompt & reply cleanly
  const switchToV2 = switchUserMessageBranch({
    messages: switchToV1.updatedMessages,
    messageId: 'u1',
    targetIndex: 1,
  });
  assert.equal(switchToV2.didSwitch, true);
  assert.equal(switchToV2.updatedMessages.length, 2);
  assert.equal(switchToV2.updatedMessages[0].content, 'Explain quantum tunneling simply');
  assert.equal(switchToV2.updatedMessages[1].content, 'Particles cross barriers probabilistically.');

  // Edit again from v1 to create v3 without clobbering v1 or v2
  const editToV3 = editUserMessageWithBranch({
    messages: switchToV1.updatedMessages,
    messageId: 'u1',
    newContent: 'Explain thermodynamics laws',
    now: 300,
  });
  assert.equal(editToV3.didChange, true);
  assert.equal(editToV3.updatedMessages[0].branches?.length, 3);
  assert.equal(editToV3.updatedMessages[0].activeBranchIndex, 2);
  assert.equal(editToV3.updatedMessages[0].branches?.[0].downstreamMessages.length, 3);
  assert.equal(editToV3.updatedMessages[0].branches?.[1].downstreamMessages.length, 1);
});

test('promptBlockFormatter promotes prompt sections into prompt cards while leaving normal code & callouts intact', () => {
  assert.equal(isPromptLanguageTag('prompt'), true);
  assert.equal(isPromptLanguageTag('image-prompt'), true);
  assert.equal(isPromptLanguageTag('system-prompt'), true);
  assert.equal(isPromptLanguageTag('typescript'), false);

  const quotedPrompt = `**Image Prompt:**\n> A cinematic wide shot of a misty mountain lake at dawn, golden light.`;
  const formattedQuoted = preprocessPromptBlocks(quotedPrompt);
  assert.ok(formattedQuoted.includes('```prompt\nA cinematic wide shot of a misty mountain lake at dawn, golden light.\n```'));

  const labeledFencePrompt = `### Video Prompt\n\`\`\`text\nSlow drone pan over neon Kyoto streets in rain, 4k.\n\`\`\``;
  const formattedLabeledFence = preprocessPromptBlocks(labeledFencePrompt);
  assert.ok(formattedLabeledFence.includes('```prompt\nSlow drone pan over neon Kyoto streets in rain, 4k.\n```'));

  const inlinePrompt = `**Image Prompt:** "Minimalist isometric studio desk with soft morning shadows, ultra crisp editorial lighting."`;
  const formattedInline = preprocessPromptBlocks(inlinePrompt);
  assert.ok(formattedInline.includes('```prompt\nMinimalist isometric studio desk with soft morning shadows, ultra crisp editorial lighting.\n```'));

  // Non-prompt callouts and regular code blocks must NOT be turned into prompt cards
  const watchOutCallout = `> **Watch Out:** Remember to handle null pointers cleanly.`;
  assert.equal(preprocessPromptBlocks(watchOutCallout), watchOutCallout);

  const normalCode = `Here is a helper:\n\`\`\`ts\nexport const sum = (a: number, b: number) => a + b;\n\`\`\``;
  assert.equal(preprocessPromptBlocks(normalCode), normalCode);

  // Prompt blocks should NOT spawn right-side code artifacts
  const promptResponse = `Here is your prompt:\n\`\`\`prompt\nUltra-detailed architectural render of a glass cabin in cedar forest, natural daylight, 35mm lens.\n\`\`\``;
  assert.equal(detectArtifactsFromContent(promptResponse).length, 0);
});


