import type { QuizPayload, QuizQuestion } from '../types';

export function detectQuizIntent(prompt: string): 'mcq' | 'short' | null {
  const lower = prompt.toLowerCase();
  const hasTestWord =
    /\b(take\s+(?:a\s+)?(?:test|quiz|exam)|give\s+me\s+(?:a\s+)?(?:test|quiz|mcqs?|questions)|test\s+me|quiz\s+me|practice\s+test|practice\s+questions|mock\s+test|short\s+questions?|mcqs?|multiple[\s-]choice|quiz\s+(?:lo|le\s+lo|bana\s+do|banao|do)|test\s+(?:lo|le\s+lo|bana\s+do|banao|do)|sawal(?:at)?\s+(?:do|pooch|puch|banao)|imtihan)\b/i.test(
      lower
    );
  if (!hasTestWord) return null;

  if (
    /\b(short\s+questions?|short[\s-]answer|subjective|open[\s-]ended|written\s+questions?)\b/i.test(
      lower
    ) &&
    !/\bmcq|multiple[\s-]choice\b/i.test(lower)
  ) {
    return 'short';
  }
  return 'mcq';
}

export function extractRequestedQuestionCount(prompt: string, defaultCount = 10): number {
  const patterns = [
    /\b(\d{1,2})\s*(?:mcqs?|multiple[\s-]choice|short\s+questions?|questions?|qs|items|problems|sawal(?:at)?)\b/i,
    /\b(?:of|with|contain|having|generate|create|take|make|ka|ke)\s+(\d{1,2})\b/i,
  ];

  for (const regex of patterns) {
    const match = prompt.match(regex);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 50) {
        return parsed;
      }
    }
  }
  return defaultCount;
}

export function buildQuizPromptInstruction(
  mode: 'mcq' | 'short',
  questionCount: number
): string {
  if (mode === 'short') {
    return `
INTERACTIVE SHORT-ANSWER TEST MODE:
Generate EXACTLY ${questionCount} short-answer questions on the requested topic in the same language and tone the user used.
Output ONLY a valid JSON object wrapped in a \`\`\`json code block following this schema:
{
  "type": "interactive_quiz",
  "mode": "short",
  "quiz_title": "Short-Answer Assessment Title",
  "questions": [
    {
      "id": 1,
      "question": "Clear concise short-answer question?",
      "expectedAnswer": "Concise ideal model answer (1-3 sentences).",
      "keyPoints": ["key concept 1", "key concept 2"],
      "explanation": "Brief explanation reinforcing why this answer is correct."
    }
  ]
}`;
  }

  return `
INTERACTIVE QUIZ MODE:
Generate EXACTLY ${questionCount} multiple-choice questions on the requested topic in the same language and tone the user used.
Do NOT write plain-text questions and answers in normal paragraphs.
Output ONLY a valid JSON object wrapped in a \`\`\`json code block following this exact schema:
{
  "type": "interactive_quiz",
  "quiz_title": "Short title of the quiz",
  "questions": [
    {
      "id": 1,
      "question": "Clear, conceptual or problem-solving question text",
      "options": [
        "Option A",
        "Option B",
        "Option C",
        "Option D"
      ],
      "correct_index": 0,
      "explanation": "Clear explanation of why the correct option is right and why key distractors are wrong."
    }
  ]
}
Ensure \`correct_index\` is the 0-based index (0, 1, 2, or 3) of the right option in \`options\`, and keep options distinct, plausible, and unambiguous.`;
}

interface RawQuizJsonShape {
  type?: string;
  quiz_title?: string;
  title?: string;
  mode?: string;
  questions?: Array<
    Partial<QuizQuestion> & {
      id?: string | number;
      correct_index?: number;
      expected_answer?: string;
      key_points?: string[];
    }
  >;
}

function normalizeParsedQuizObject(parsed: RawQuizJsonShape): QuizPayload | null {
  if (!parsed || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
    return null;
  }

  const first = parsed.questions[0];
  const hasMcqOptions = Array.isArray(first.options) && first.options.length >= 2;
  const mode: 'mcq' | 'short' =
    parsed.mode === 'short' ||
    (!hasMcqOptions && Boolean(first.expectedAnswer || first.expected_answer))
      ? 'short'
      : 'mcq';

  const cleanQuestions: QuizQuestion[] = parsed.questions
    .filter((q) => typeof q.question === 'string' && q.question.trim().length > 0)
    .map((q, idx) => {
      const rawCorrect =
        typeof q.correct_index === 'number'
          ? q.correct_index
          : typeof q.correctIndex === 'number'
          ? q.correctIndex
          : 0;
      const safeCorrect =
        Number.isFinite(rawCorrect) && rawCorrect >= 0 ? Math.floor(rawCorrect) : 0;

      return {
        id: q.id !== undefined && q.id !== null ? String(q.id) : `q-${idx + 1}`,
        question: q.question!.trim(),
        options: Array.isArray(q.options) ? q.options.map(String) : undefined,
        correctIndex: safeCorrect,
        expectedAnswer:
          typeof q.expectedAnswer === 'string'
            ? q.expectedAnswer
            : typeof q.expected_answer === 'string'
            ? q.expected_answer
            : undefined,
        keyPoints: Array.isArray(q.keyPoints)
          ? q.keyPoints.map(String)
          : Array.isArray(q.key_points)
          ? q.key_points.map(String)
          : undefined,
        explanation: typeof q.explanation === 'string' ? q.explanation : undefined,
      };
    });

  if (cleanQuestions.length === 0) return null;

  const title =
    (typeof parsed.quiz_title === 'string' && parsed.quiz_title.trim()) ||
    (typeof parsed.title === 'string' && parsed.title.trim()) ||
    (mode === 'short' ? 'Short-Answer Test' : 'Interactive Quiz');

  return {
    title,
    mode,
    questions: cleanQuestions,
  };
}

function extractBalancedJsonObjects(text: string): Array<{ raw: string; start: number; end: number }> {
  const results: Array<{ raw: string; start: number; end: number }> = [];
  let depth = 0;
  let startIdx = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') {
      if (depth === 0) startIdx = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && startIdx !== -1) {
        results.push({
          raw: text.slice(startIdx, i + 1),
          start: startIdx,
          end: i + 1,
        });
        startIdx = -1;
      }
    }
  }
  return results;
}

export function parseQuizFromContent(content: string): QuizPayload | null {
  if (!content || !content.trim()) return null;

  // 1. Check fenced ```quiz-json``` or ```json``` blocks
  const jsonFenceRegex = /```(?:quiz-json|json)\s*\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = jsonFenceRegex.exec(content)) !== null) {
    const rawJson = match[1].trim();
    try {
      const parsed = JSON.parse(rawJson) as RawQuizJsonShape;
      const normalized = normalizeParsedQuizObject(parsed);
      if (normalized) return normalized;
    } catch {
      // Try next block
    }
  }

  // 2. Fallback: Check raw JSON objects (when structured output / unfenced JSON is emitted)
  const objects = extractBalancedJsonObjects(content);
  for (const obj of objects) {
    if (!obj.raw.includes('"questions"')) continue;
    try {
      const parsed = JSON.parse(obj.raw) as RawQuizJsonShape;
      const normalized = normalizeParsedQuizObject(parsed);
      if (normalized) return normalized;
    } catch {
      // Ignore malformed candidate
    }
  }

  return null;
}

export function stripQuizJsonBlock(content: string): string {
  if (!content) return '';

  // Remove only fenced quiz/json blocks that actually parse as a quiz payload
  let cleaned = content.replace(/```(?:quiz-json|json)\s*\n([\s\S]*?)```/gi, (full, inner) => {
    try {
      const parsed = JSON.parse(String(inner).trim()) as RawQuizJsonShape;
      if (normalizeParsedQuizObject(parsed)) {
        return '';
      }
    } catch {
      // Preserve non-quiz JSON blocks
    }
    return full;
  });

  // Also remove raw unfenced interactive quiz JSON objects
  const objects = extractBalancedJsonObjects(cleaned);
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i];
    if (!obj.raw.includes('"questions"')) continue;
    try {
      const parsed = JSON.parse(obj.raw) as RawQuizJsonShape;
      if (normalizeParsedQuizObject(parsed)) {
        cleaned = `${cleaned.slice(0, obj.start)}${cleaned.slice(obj.end)}`;
      }
    } catch {
      // Preserve non-quiz objects
    }
  }

  return cleaned.trim();
}

const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'to',
  'of',
  'in',
  'on',
  'at',
  'for',
  'with',
  'and',
  'or',
  'by',
  'from',
  'as',
  'that',
  'this',
  'it',
  'its',
  'they',
  'we',
  'can',
  'will',
]);

function tokenizeMeaningful(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}

export function evaluateShortAnswer(
  userAnswer: string,
  expectedAnswer: string,
  keyPoints?: string[]
): { scorePercent: number; isCorrect: boolean; feedback: string } {
  const cleanUser = userAnswer.trim();
  if (!cleanUser) {
    return {
      scorePercent: 0,
      isCorrect: false,
      feedback: 'No answer entered. Compare with the model answer below.',
    };
  }

  const userTokens = new Set(tokenizeMeaningful(cleanUser));
  const referenceSource =
    keyPoints && keyPoints.length > 0 ? keyPoints.join(' ') : expectedAnswer;
  const targetTokens = Array.from(new Set(tokenizeMeaningful(referenceSource)));

  if (targetTokens.length === 0) {
    const hasLength = cleanUser.length >= 8;
    return {
      scorePercent: hasLength ? 100 : 50,
      isCorrect: hasLength,
      feedback: hasLength
        ? 'Answer recorded. Review the model response below.'
        : 'Answer is very brief. Compare with the model answer below.',
    };
  }

  let matched = 0;
  for (const tok of targetTokens) {
    if (
      userTokens.has(tok) ||
      Array.from(userTokens).some((ut) => ut.startsWith(tok) || tok.startsWith(ut))
    ) {
      matched++;
    }
  }

  const ratio = matched / targetTokens.length;
  const scorePercent = Math.min(100, Math.round(ratio * 100));
  const isCorrect =
    scorePercent >= 45 || cleanUser.toLowerCase() === expectedAnswer.trim().toLowerCase();

  if (scorePercent >= 75) {
    return {
      scorePercent,
      isCorrect: true,
      feedback: 'Strong match! Your answer covers the key concepts accurately.',
    };
  }
  if (isCorrect) {
    return {
      scorePercent,
      isCorrect: true,
      feedback: 'Partially/mostly correct — key concept identified. See full model answer below.',
    };
  }
  return {
    scorePercent,
    isCorrect: false,
    feedback: 'Needs review — compare your response against the model answer below.',
  };
}
