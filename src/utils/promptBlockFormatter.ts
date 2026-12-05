const PROMPT_FENCE_LANGS = new Set([
  'prompt',
  'prompt-text',
  'system-prompt',
  'image-prompt',
  'video-prompt',
]);

const GENERIC_TEXT_LANGS = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'markdown', 'md']);

const PROMPT_LABEL_RE =
  /^(?:#{1,4}\s*)?(?:\*\*|__)?(?:(?:detailed|optimized|ready[- ]to[- ]use|final|suggested|example|master|full|image|video|system|ai|midjourney|dall-?e|veo|sora|chatgpt|gemini|claude|runway|stable diffusion|coding|study)\s+)*prompt(?:\s*\([^)]+\))?(?:\s*\d+)?\s*[:\-–]?\s*(?:\*\*|__)?\s*[:\-–]?\s*(.*)$/i;

const PROMPT_INTRO_RE =
  /^(?:here(?:'s| is)\s+(?:a|an|the|your)\s+(?:ready[- ]to[- ]use\s+|optimized\s+|detailed\s+)?(?:[\w-]+\s+)?prompt(?:\s+you\s+can\s+(?:copy|use))?)\s*[:\-]?\s*$/i;

export function isPromptLanguageTag(lang: string | undefined): boolean {
  if (!lang) return false;
  return PROMPT_FENCE_LANGS.has(lang.toLowerCase().trim());
}

function normalizeFenceText(text: string): string {
  return text.replace(/```/g, '\\`\\`\\`').trim();
}

/**
 * Normalizes fenced prompt blocks and promotes unambiguous prompt sections
 * (e.g., `**Prompt:**\n> ...` or `### Image Prompt\n```text ...`) into
 * ```prompt fences so MarkdownRenderer displays them in a Gemini-style Prompt Card.
 * Normal code blocks and non-prompt blockquotes (like `> **Watch Out:**`) remain untouched.
 */
export function preprocessPromptBlocks(markdown: string): string {
  if (!markdown || !markdown.trim()) return markdown;

  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];

  let i = 0;
  let lastMeaningfulLine = '';

  const lineSignalsPrompt = (line: string): boolean => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    if (PROMPT_INTRO_RE.test(trimmed)) return true;
    const match = trimmed.match(PROMPT_LABEL_RE);
    if (!match) return false;
    const trailing = (match[1] || '').trim();
    // Require it to act as a heading/label rather than a mid-sentence remark
    return trailing.length === 0 || /^[*_`"]+$/.test(trailing);
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. Handle fenced code blocks safely
    const fenceOpenMatch = trimmed.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceOpenMatch) {
      const lang = (fenceOpenMatch[1] || '').toLowerCase().trim();
      const bodyLines: string[] = [];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        if (lines[j].trim() === '```') {
          closed = true;
          break;
        }
        bodyLines.push(lines[j]);
        j++;
      }

      if (!closed) {
        // Still streaming an unclosed fence — keep as-is unless explicitly prompt
        if (isPromptLanguageTag(lang)) {
          out.push('```prompt');
          out.push(...bodyLines);
        } else {
          out.push(line, ...bodyLines);
        }
        break;
      }

      if (isPromptLanguageTag(lang)) {
        out.push('```prompt', ...bodyLines, '```');
      } else if (GENERIC_TEXT_LANGS.has(lang) && lineSignalsPrompt(lastMeaningfulLine)) {
        out.push('```prompt', ...bodyLines, '```');
      } else {
        out.push(line, ...bodyLines, '```');
      }
      lastMeaningfulLine = '';
      i = j + 1;
      continue;
    }

    // 2. Inline prompt label followed immediately by blockquote (`**Prompt:**\n> ...`)
    if (trimmed.startsWith('>') && lineSignalsPrompt(lastMeaningfulLine)) {
      const quoteLines: string[] = [];
      let j = i;
      while (j < lines.length && lines[j].trim().startsWith('>')) {
        quoteLines.push(lines[j].replace(/^\s*>\s?/, ''));
        j++;
      }
      const quoteText = normalizeFenceText(quoteLines.join('\n'));
      // Don't convert short callouts like Watch Out
      if (quoteText && !/^\*\*Watch Out:/i.test(quoteText)) {
        out.push('```prompt', quoteText, '```');
        lastMeaningfulLine = '';
        i = j;
        continue;
      }
    }

    // 3. Single-line `**Image Prompt:** "Create a..."` or `**Prompt:** Create a...`
    const inlineMatch = trimmed.match(PROMPT_LABEL_RE);
    if (
      inlineMatch &&
      inlineMatch[1] &&
      inlineMatch[1].trim().length >= 24 &&
      !/^#{1,4}\s/.test(trimmed) &&
      !trimmed.startsWith('>') &&
      !trimmed.startsWith('- ') &&
      !trimmed.startsWith('* ')
    ) {
      let promptBody = inlineMatch[1].trim();
      if (
        (promptBody.startsWith('"') && promptBody.endsWith('"')) ||
        (promptBody.startsWith('“') && promptBody.endsWith('”'))
      ) {
        promptBody = promptBody.slice(1, -1).trim();
      }
      const labelPrefix = trimmed.slice(0, trimmed.length - inlineMatch[1].trim().length).trim();
      out.push(labelPrefix);
      out.push('```prompt', normalizeFenceText(promptBody), '```');
      lastMeaningfulLine = '';
      i++;
      continue;
    }

    out.push(line);
    if (trimmed.length > 0) {
      lastMeaningfulLine = trimmed;
    }
    i++;
  }

  return out.join('\n');
}
