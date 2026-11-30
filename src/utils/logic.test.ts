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
import { resolveProviderLink } from './endpointResolver.ts';
import {
  detectQuizIntent,
  evaluateShortAnswer,
  extractRequestedQuestionCount,
  parseQuizFromContent,
  stripQuizJsonBlock,
} from './quizParser.ts';
import { getMaterialSubfolder } from './exportOrganizer.ts';
import type { ChatMessage } from '../types/index.ts';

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
  assert.equal(shouldFailoverStatus(400, 'RESOURCE_EXHAUSTED quota limit'), true);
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
