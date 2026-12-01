import type { CustomInstructionItem } from '../types';

export type LearnedRuleCategory =
  | 'Language'
  | 'Style & Tone'
  | 'Formatting'
  | 'Code & Tech'
  | 'Profile & Context'
  | 'Workflow Rule';

export interface ExtractedCrossChatDirective {
  title: string;
  text: string;
  category: LearnedRuleCategory;
  slotKey?: string;
}

export interface CrossChatMemoryExtractionResult {
  directives: ExtractedCrossChatDirective[];
  forgetQueries: string[];
}

export interface AppliedCrossChatMemoryChange {
  id: string;
  title: string;
  text: string;
  action: 'added' | 'updated' | 'removed';
}

const QUESTION_PREFIX_RE =
  /^(what|why|how|when|where|who|which|whom|whose|is|are|was|were|do|does|did|can|could|would|should|will|have|has|had|kya|kyun|kyon|kaise|kab|kahan|kaun|kis)\b/i;

const STANDING_SCOPE_RE =
  /\b(from now on|in all chats?|in every chat|across all chats?|across chats?|for all future chats?|for every response|in all responses?|ab se|aaj se|har chat me(?:in)?|har bar|hamesha ke liye)\b/i;

const EXPLICIT_REMEMBER_RE =
  /^(?:\/remember|remember(?:\s+that)?|keep in mind(?:\s+that)?|please remember(?:\s+that)?|note that|don'?t forget(?:\s+that)?|yaad rakh(?:na|o)(?:\s+ke)?|yad rakh(?:na|o)(?:\s+ke)?)\s*[:,]?\s*(.+)$/i;

const DIRECTIVE_VERB_RE =
  /\b(?:always|never|hamesha|kabhi\s+(?:bhi\s+)?mat|prefer|avoid|stop\s+(?:using|writing|adding|giving|making|doing|saying|replying|answering)|don'?t\s+(?:use|include|add|give|write|make|reply|answer|apologize|explain)|do not\s+(?:use|include|add|give|write|make|reply|answer|apologize|explain)|respond\s+(?:in|with|using|like)|reply\s+(?:in|with|using|like)|answer\s+(?:in|with|using|like)|write\s+(?:in|with|using)|explain\s+(?:in|with|using)|speak\s+(?:in|to me)|talk\s+(?:in|to me)|treat me|address me|call me|my name is|mera naam|i am (?:a |an )?|i'm (?:a |an )?|i work as|i study|main .* (?:hoon|hu))\b/i;

const FORGET_RULE_RE =
  /^(?:\/forget|forget(?:\s+the)?(?:\s+rule|\s+instruction|\s+preference|\s+memory)?(?:\s+about)?|stop following(?:\s+the)?(?:\s+rule|\s+instruction)?(?:\s+about)?|remove(?:\s+the)?(?:\s+rule|\s+instruction|\s+memory)(?:\s+about)?|clear(?:\s+the)?(?:\s+rule|\s+instruction)?(?:\s+about)?)\s*[:,]?\s*(.+)$/i;

const ONE_OFF_TASK_RE =
  /^(?:create|build|make|generate|write|draft|summarize|translate|fix|debug|convert|export|take a test|take a quiz|give me a quiz)\b/i;

function normalizeRuleText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanDirectiveSentence(sentence: string): string {
  return sentence
    .trim()
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(
      /^(?:from now on|in all chats?|in every chat|across all chats?|for all future chats?|ab se|aaj se|har chat me(?:in)?)\s*[,:-]?\s*/i,
      ''
    )
    .replace(/^(?:please|kindly|plz)\s+/i, '')
    .trim();
}

function classifyDirective(text: string): {
  category: LearnedRuleCategory;
  title: string;
  slotKey?: string;
} {
  const lower = text.toLowerCase();

  if (/\b(?:call me|my name is|mera naam)\b/i.test(lower)) {
    return {
      category: 'Profile & Context',
      title: 'User Name & Identity',
      slotKey: 'user-name',
    };
  }

  if (/\b(?:i am (?:a |an )?|i'm (?:a |an )?|i work as|i study|main .* (?:hoon|hu))\b/i.test(lower)) {
    return {
      category: 'Profile & Context',
      title: 'User Background & Role',
      slotKey: 'user-background',
    };
  }

  if (
    /\b(?:roman urdu|urdu|english|hindi|arabic|spanish|french|german|language|zaban)\b/i.test(lower) &&
    /\b(?:reply|respond|answer|write|speak|talk|use|always|hamesha|only|mein|me)\b/i.test(lower)
  ) {
    return {
      category: 'Language',
      title: 'Preferred Response Language',
      slotKey: 'response-language',
    };
  }

  if (/\b(?:emoji|emojis)\b/i.test(lower)) {
    return {
      category: 'Style & Tone',
      title: 'Emoji Preference',
      slotKey: 'emoji-usage',
    };
  }

  if (
    /\b(?:short|concise|brief|in detail|detailed|in-depth|step by step|step-by-step|bullet points?|bullets|table|markdown|summary first)\b/i.test(
      lower
    )
  ) {
    const isLength = /\b(?:short|concise|brief|in detail|detailed|in-depth)\b/i.test(lower);
    return {
      category: 'Formatting',
      title: isLength ? 'Response Depth & Length' : 'Output Formatting Rule',
      slotKey: isLength ? 'response-length' : undefined,
    };
  }

  if (
    /\b(?:typescript|javascript|python|react|tailwind|comments|code|programming|strict types|sql|java|c\+\+)\b/i.test(
      lower
    )
  ) {
    return {
      category: 'Code & Tech',
      title: 'Coding Preference',
    };
  }

  if (/\b(?:tone|casual|formal|direct|friendly|academic|teacher|mentor|senior)\b/i.test(lower)) {
    return {
      category: 'Style & Tone',
      title: 'Communication Tone',
      slotKey: 'communication-tone',
    };
  }

  const words = text.replace(/[.!?]+$/, '').split(/\s+/).slice(0, 5).join(' ');
  return {
    category: 'Workflow Rule',
    title: words.length > 36 ? `${words.slice(0, 33)}...` : words || 'Cross-Chat Instruction',
  };
}

function splitCandidateSentences(rawText: string): string[] {
  const withoutCodeBlocks = rawText.replace(/```[\s\S]*?```/g, ' ').trim();
  if (!withoutCodeBlocks) return [];
  return withoutCodeBlocks
    .split(/(?<=[.!?\n])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6 && s.length <= 280);
}

/**
 * Extracts standing cross-chat user instructions, preferences, profile context,
 * and forget commands from any chat message while ignoring one-off questions/tasks.
 */
export function extractCrossChatInstructions(rawText: string): CrossChatMemoryExtractionResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { directives: [], forgetQueries: [] };
  }

  const directives: ExtractedCrossChatDirective[] = [];
  const forgetQueries: string[] = [];
  const seenNormalized = new Set<string>();

  const sentences = splitCandidateSentences(trimmed);
  for (const sentence of sentences) {
    const forgetMatch = sentence.match(FORGET_RULE_RE);
    if (forgetMatch && forgetMatch[1]) {
      const target = forgetMatch[1].replace(/[.!?]+$/, '').trim();
      if (target.length >= 2) {
        forgetQueries.push(target);
      }
      continue;
    }

    const rememberMatch = sentence.match(EXPLICIT_REMEMBER_RE);
    if (rememberMatch && rememberMatch[1]) {
      const body = cleanDirectiveSentence(rememberMatch[1]);
      if (body.length >= 4) {
        const norm = normalizeRuleText(body);
        if (norm && !seenNormalized.has(norm)) {
          seenNormalized.add(norm);
          const meta = classifyDirective(body);
          directives.push({
            title: meta.title,
            text: body.charAt(0).toUpperCase() + body.slice(1),
            category: meta.category,
            slotKey: meta.slotKey,
          });
        }
      }
      continue;
    }

    const hasStandingScope = STANDING_SCOPE_RE.test(sentence);
    const isQuestion = sentence.endsWith('?') && QUESTION_PREFIX_RE.test(sentence);
    if (isQuestion && !hasStandingScope) {
      continue;
    }

    const cleaned = cleanDirectiveSentence(sentence);
    if (!cleaned || cleaned.length < 6) continue;

    // Ignore one-off build/ask prompts unless explicitly scoped to all/future chats
    if (!hasStandingScope && ONE_OFF_TASK_RE.test(cleaned)) {
      continue;
    }

    const hasDirectiveVerb = DIRECTIVE_VERB_RE.test(sentence);
    if (!hasStandingScope && !hasDirectiveVerb) {
      continue;
    }

    // Extra guard for standalone "always"/"never" inside descriptive statements vs instructions
    if (!hasStandingScope) {
      const startsImperativeOrProfile =
        /^(?:always|never|hamesha|kabhi|please|don'?t|do not|avoid|stop|prefer|i prefer|respond|reply|answer|write|explain|speak|talk|treat me|address me|call me|my name is|mera naam|i am (?:a |an )?|i'm (?:a |an )?|i work as|i study|main\b)/i.test(
          cleaned
        );
      if (!startsImperativeOrProfile) {
        continue;
      }
    }

    const norm = normalizeRuleText(cleaned);
    if (!norm || seenNormalized.has(norm)) continue;
    seenNormalized.add(norm);

    const meta = classifyDirective(cleaned);
    directives.push({
      title: meta.title,
      text: cleaned.charAt(0).toUpperCase() + cleaned.slice(1),
      category: meta.category,
      slotKey: meta.slotKey,
    });
  }

  return { directives, forgetQueries };
}

/**
 * Applies newly extracted cross-chat directives and forget requests against existing
 * workspace instructions, deduplicating identical rules and updating superseded slots.
 */
export function applyCrossChatDirectives(
  existing: CustomInstructionItem[],
  extraction: CrossChatMemoryExtractionResult,
  meta: { chatId: string; chatTitle: string; now?: number }
): {
  nextInstructions: CustomInstructionItem[];
  changes: AppliedCrossChatMemoryChange[];
} {
  let next = [...existing];
  const changes: AppliedCrossChatMemoryChange[] = [];
  const now = meta.now ?? Date.now();

  // 1. Handle explicit forget/remove commands first
  for (const query of extraction.forgetQueries) {
    const queryWords = normalizeRuleText(query)
      .split(' ')
      .filter((w) => w.length >= 2);
    if (queryWords.length === 0) continue;

    const remaining: CustomInstructionItem[] = [];
    for (const item of next) {
      const hay = normalizeRuleText(`${item.title} ${item.text} ${item.category || ''}`);
      const matches = queryWords.some((word) => hay.includes(word));
      if (matches) {
        changes.push({
          id: item.id,
          title: item.title,
          text: item.text,
          action: 'removed',
        });
      } else {
        remaining.push(item);
      }
    }
    next = remaining;
  }

  // 2. Add or update learned directives
  for (const directive of extraction.directives) {
    const normNew = normalizeRuleText(directive.text);
    const exactIndex = next.findIndex((item) => normalizeRuleText(item.text) === normNew);

    if (exactIndex >= 0) {
      const prev = next[exactIndex];
      if (!prev.enabled) {
        const updatedItem: CustomInstructionItem = {
          ...prev,
          enabled: true,
          updatedAt: now,
          sourceChatId: meta.chatId,
          sourceChatTitle: meta.chatTitle,
        };
        next[exactIndex] = updatedItem;
        changes.push({
          id: updatedItem.id,
          title: updatedItem.title,
          text: updatedItem.text,
          action: 'updated',
        });
      }
      continue;
    }

    // If an auto-learned rule occupies the same semantic slot (e.g. response language), replace it
    if (directive.slotKey) {
      const slotIndex = next.findIndex(
        (item) =>
          item.source === 'auto-chat' &&
          item.slotKey &&
          item.slotKey === directive.slotKey
      );
      if (slotIndex >= 0) {
        const prev = next[slotIndex];
        const updatedItem: CustomInstructionItem = {
          ...prev,
          title: directive.title,
          text: directive.text,
          category: directive.category,
          slotKey: directive.slotKey,
          enabled: true,
          updatedAt: now,
          sourceChatId: meta.chatId,
          sourceChatTitle: meta.chatTitle,
        };
        next[slotIndex] = updatedItem;
        changes.push({
          id: updatedItem.id,
          title: updatedItem.title,
          text: updatedItem.text,
          action: 'updated',
        });
        continue;
      }
    }

    const created: CustomInstructionItem = {
      id: `inst-${now}-${Math.random().toString(36).slice(2, 6)}`,
      title: directive.title,
      text: directive.text,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      source: 'auto-chat',
      category: directive.category,
      slotKey: directive.slotKey,
      sourceChatId: meta.chatId,
      sourceChatTitle: meta.chatTitle,
    };

    next = [created, ...next];
    changes.push({
      id: created.id,
      title: created.title,
      text: created.text,
      action: 'added',
    });
  }

  return { nextInstructions: next, changes };
}

/**
 * Formats active cross-chat instructions & manual training rules into a single
 * deterministic system-prompt section applied to every conversation.
 */
export function buildGlobalTrainingPromptBlock(
  instructions: CustomInstructionItem[]
): string | null {
  const active = instructions.filter((item) => item.enabled && item.text.trim().length > 0);
  if (active.length === 0) return null;

  const lines = active.slice(0, 25).map((item, idx) => {
    const tag = item.category || (item.source === 'auto-chat' ? 'Learned' : 'Manual');
    return `${idx + 1}. [${tag} · ${item.title}]: ${item.text}`;
  });

  return [
    'GLOBAL TRAINED INSTRUCTIONS & CROSS-CHAT MEMORY (Apply consistently across EVERY chat unless the user explicitly overrides a rule for this turn only):',
    ...lines,
  ].join('\n');
}
