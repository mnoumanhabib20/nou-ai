import type { ThinkingLevelOption, ToolModeId } from '../types';

const IMAGE_PROMPT_REGEX =
  /^\s*(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:generate|create|draw|make|design|render|paint|sketch|illustrate)\s+(?:me\s+)?(?:an?\s+)?(?:[\w-]+\s+){0,4}(?:image|picture|photo|photograph|illustration|logo|artwork|poster|banner|drawing|sketch|wallpaper)\b/i;

const IMAGE_EXCLUSION_REGEX =
  /\b(?:app|website|web\s*page|webpage|landing\s+page|quiz|mcqs?|spreadsheet|excel|csv|table|chart|graph|diagram|flowchart|document|report|html)\b/i;

const VIDEO_PROMPT_REGEX =
  /^\s*(?:please\s+)?(?:generate|create|make|render)\s+(?:a\s+)?(?:short\s+|ai\s+)?(?:video|clip|animation|reel)\b/i;

const CODE_TEST_EXCLUSION_REGEX =
  /\b(?:unit\s+tests?|integration\s+tests?|e2e\s+tests?|test\s+suite|jest|vitest|playwright|pytest)\b/i;

const QUIZ_INTENT_REGEX =
  /\b(?:quiz|mcqs?|multiple[\s-]+choice|short\s+questions?|practice\s+(?:test|questions?)|take\s+(?:a\s+)?(?:test|quiz)|give\s+me\s+(?:a\s+)?(?:\d+\s+)?(?:test|quiz)|create\s+(?:a\s+)?(?:\d+\s+)?(?:test|quiz)|make\s+(?:a\s+)?(?:\d+\s+)?(?:test|quiz)|imtihan|test\s+me)\b/i;

const SPREADSHEET_INTENT_REGEX =
  /\b(?:excel|xlsx|spreadsheet|csv|google\s+sheets?|data\s+sheet|budget\s+sheet|ledger|tabular|data\s+table|\bsheet\b|\brecord\b|\btable\b)\b/i;

const WEBSITE_INTENT_REGEX =
  /\b(?:website|landing\s+page|web\s+page|webpage|homepage|portfolio\s+site|e-?commerce\s+site)\b/i;

const APP_INTENT_REGEX =
  /\b(?:calculator|dashboard|web\s*app|interactive\s+(?:app|ui|tool|widget|game)|html\s+(?:app|file|preview)|todo\s+app|tracker\s+app|kanban|(?:create|build|make|design|develop)\s+(?:me\s+)?(?:an?\s+)?(?:[\w-]+\s+){0,3}app\b|\bui\b|\bhtml\b)\b/i;

const DOCUMENT_INTENT_REGEX =
  /\b(?:docx|word\s+doc(?:ument)?|\bdoc\b|\breport\b|\bletter\b|\bresume\b|\bcv\b|\bbrief\b|\bproposal\b|\bmemo\b|(?:write|create|draft|prepare|generate)\s+(?:me\s+)?(?:an?\s+)?(?:[\w-]+\s+){0,2}(?:document|essay|guide|policy))\b/i;

const WEB_SEARCH_SIGNAL_REGEX =
  /\b(?:latest|current|recent|today|tonight|this\s+week|this\s+month|this\s+year|2025|2026|2027|news|weather|forecast|price|stock|crypto|exchange\s+rate|search\s+(?:the\s+)?web|google|references?|sources?|citations?|links?|verify|who\s+won|score|standings|release\s+date)\b/i;

/**
 * Automatically selects the most appropriate Nou AI tool/skill when the composer
 * is in Standard Chat ('general') mode. Respects any manually chosen tool.
 */
export function detectAutoToolMode(
  prompt: string,
  currentMode: ToolModeId = 'general'
): ToolModeId {
  if (currentMode !== 'general') return currentMode;
  const text = prompt.trim();
  if (!text) return 'general';

  if (IMAGE_PROMPT_REGEX.test(text) && !IMAGE_EXCLUSION_REGEX.test(text)) {
    return 'create-image';
  }
  if (VIDEO_PROMPT_REGEX.test(text)) {
    return 'create-video';
  }
  if (!CODE_TEST_EXCLUSION_REGEX.test(text) && QUIZ_INTENT_REGEX.test(text)) {
    return 'take-quiz';
  }
  if (SPREADSHEET_INTENT_REGEX.test(text)) {
    return 'spreadsheet';
  }
  if (WEBSITE_INTENT_REGEX.test(text)) {
    return 'create-website';
  }
  if (APP_INTENT_REGEX.test(text)) {
    return 'create-app';
  }
  if (DOCUMENT_INTENT_REGEX.test(text)) {
    return 'write-document';
  }

  return 'general';
}

/**
 * Enables Gemini Google Search grounding only when live/web verification is
 * relevant so standard study, coding, and artifact prompts stream in <1-2s.
 */
export function shouldEnableWebSearch(
  prompt: string,
  thinkingLevel: ThinkingLevelOption,
  activeToolMode: ToolModeId
): boolean {
  if (
    activeToolMode === 'take-quiz' ||
    activeToolMode === 'create-app' ||
    activeToolMode === 'create-website' ||
    activeToolMode === 'create-image' ||
    activeToolMode === 'create-video'
  ) {
    return false;
  }

  if (thinkingLevel === 'astra') {
    return true;
  }

  return WEB_SEARCH_SIGNAL_REGEX.test(prompt);
}
