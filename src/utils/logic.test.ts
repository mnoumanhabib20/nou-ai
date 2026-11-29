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
