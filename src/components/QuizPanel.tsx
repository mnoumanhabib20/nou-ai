import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Award,
  CheckCircle2,
  Download,
  Maximize2,
  Minimize2,
  RotateCcw,
  X,
  XCircle,
} from 'lucide-react';
import { downloadBlob, generatePdfBlob, type QuizResultSnapshot } from '../services/fileGenerator';
import type { QuizPayload } from '../types';
import { evaluateShortAnswer } from '../utils/quizParser';

interface QuizPanelProps {
  quiz: QuizPayload;
  onClose: () => void;
  onResultsChange?: (quizTitle: string, snapshot: QuizResultSnapshot) => void;
}

interface McqAnswerRecord {
  kind: 'mcq';
  selectedIndex: number;
  isCorrect: boolean;
}

interface ShortAnswerRecord {
  kind: 'short';
  userAnswer: string;
  scorePercent: number;
  isCorrect: boolean;
  feedback: string;
}

type AnswerRecord = McqAnswerRecord | ShortAnswerRecord;

export const QuizPanel: React.FC<QuizPanelProps> = ({ quiz, onClose, onResultsChange }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<number, AnswerRecord>>({});
  const [shortDraft, setShortDraft] = useState('');
  const [showReport, setShowReport] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    setCurrentIndex(0);
    setAnswers({});
    setShortDraft('');
    setShowReport(false);
  }, [quiz]);

  const total = quiz?.questions.length ?? 0;
  const correctCount = Object.values(answers).filter((a) => a.isCorrect).length;
  const scorePercent = total > 0 ? Math.round((correctCount / total) * 100) : 0;

  useEffect(() => {
    if (!quiz || !onResultsChange) return;
    if (Object.keys(answers).length === 0) return;
    onResultsChange(quiz.title, {
      scorePercent,
      correctCount,
      total,
      answers,
    });
  }, [quiz, answers, correctCount, total, scorePercent, onResultsChange]);

  if (!quiz || quiz.questions.length === 0) return null;

  const currentQ = quiz.questions[Math.min(currentIndex, total - 1)];
  const currentAnswer = answers[currentIndex];
  const isLast = currentIndex >= total - 1;

  const handleSelectMcqOption = (optIndex: number) => {
    if (currentAnswer) return;
    const isCorrect = optIndex === (currentQ.correctIndex ?? 0);
    setAnswers((prev) => ({
      ...prev,
      [currentIndex]: {
        kind: 'mcq',
        selectedIndex: optIndex,
        isCorrect,
      },
    }));
  };

  const handleCheckShortAnswer = () => {
    if (currentAnswer || !shortDraft.trim()) return;
    const evaluation = evaluateShortAnswer(
      shortDraft,
      currentQ.expectedAnswer || '',
      currentQ.keyPoints
    );
    setAnswers((prev) => ({
      ...prev,
      [currentIndex]: {
        kind: 'short',
        userAnswer: shortDraft.trim(),
        scorePercent: evaluation.scorePercent,
        isCorrect: evaluation.isCorrect,
        feedback: evaluation.feedback,
      },
    }));
  };

  const handleNext = () => {
    if (isLast) {
      setShowReport(true);
      return;
    }
    const nextIdx = currentIndex + 1;
    setCurrentIndex(nextIdx);
    const nextExisting = answers[nextIdx];
    setShortDraft(nextExisting?.kind === 'short' ? nextExisting.userAnswer : '');
  };

  const handleRetake = () => {
    setCurrentIndex(0);
    setAnswers({});
    setShortDraft('');
    setShowReport(false);
  };

  const handleDownloadReportPdf = () => {
    const lines: string[] = [
      `Assessment: ${quiz.title}`,
      `Format: ${quiz.mode === 'mcq' ? 'Multiple Choice' : 'Short Answer'}`,
      `Score: ${correctCount} / ${total} (${scorePercent}%)`,
      '',
      '--- Question Breakdown ---',
      '',
    ];

    quiz.questions.forEach((q, idx) => {
      const rec = answers[idx];
      lines.push(`Q${idx + 1}. ${q.question}`);
      if (q.options && q.options.length > 0) {
        const chosen =
          rec?.kind === 'mcq' ? q.options[rec.selectedIndex] ?? 'Unanswered' : 'Unanswered';
        const correct = q.options[q.correctIndex ?? 0] ?? '';
        lines.push(`Your Answer: ${chosen} (${rec?.isCorrect ? 'Correct' : 'Incorrect'})`);
        lines.push(`Correct Answer: ${correct}`);
      } else {
        const typed = rec?.kind === 'short' ? rec.userAnswer : 'Unanswered';
        lines.push(`Your Answer: ${typed} (${rec?.isCorrect ? 'Accepted' : 'Needs Review'})`);
        lines.push(`Model Answer: ${q.expectedAnswer || ''}`);
      }
      if (q.explanation) {
        lines.push(`Explanation: ${q.explanation}`);
      }
      lines.push('');
    });

    const pdf = generatePdfBlob(
      {
        version: 1,
        title: `${quiz.title} — Score Report (${scorePercent}%)`,
        kind: 'document',
        language: 'markdown',
        content: lines.join('\n'),
        createdAt: Date.now(),
      },
      `${quiz.title.replace(/\s+/g, '_')}_Report`
    );
    downloadBlob(pdf.blob, pdf.filename);
  };

  return (
    <aside
      aria-label="Interactive Quiz Preview Panel"
      data-testid="quiz-panel"
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 flex h-[100dvh] w-screen flex-col bg-white dark:bg-[#161619]'
          : 'flex h-full w-full flex-col border-l border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161619]'
      }
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 sm:gap-3 border-b border-zinc-200 dark:border-zinc-800 px-3 py-2.5 sm:px-4 sm:py-3">
        <div className="min-w-0 flex-1">
          <h2
            id="quiz-panel-title"
            className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100"
          >
            {quiz.title}
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {showReport
              ? `Completed · Final Score ${correctCount}/${total} (${scorePercent}%)`
              : `${quiz.mode === 'mcq' ? 'Multiple Choice' : 'Short Questions'} · Question ${
                  currentIndex + 1
                } of ${total}`}
          </p>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleDownloadReportPdf}
            title="Download Quiz & Score Report (.pdf)"
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 sm:px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
            <span className="hidden sm:inline">Export </span>
            <span>PDF</span>
          </button>

          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            aria-label={isFullscreen ? 'Exit fullscreen quiz' : 'Expand fullscreen quiz'}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Quiz'}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors shrink-0"
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close quiz panel"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Progress Bar */}
      {!showReport && (
        <div className="h-1.5 w-full bg-zinc-100 dark:bg-zinc-800">
          <div
            className="h-full bg-blue-600 transition-all duration-300"
            style={{
              width: `${Math.round(((currentIndex + (currentAnswer ? 1 : 0)) / total) * 100)}%`,
            }}
          />
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 space-y-4 sm:space-y-5">
        {showReport ? (
          <div className="space-y-6">
            <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div
                  className={`flex h-12 w-12 items-center justify-center rounded-xl ${
                    scorePercent >= 70
                      ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400'
                      : 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400'
                  }`}
                >
                  <Award className="h-6 w-6" />
                </div>
                <div>
                  <div className="text-xl font-bold text-zinc-900 dark:text-zinc-50 tabular-nums">
                    {scorePercent}% ({correctCount} / {total})
                  </div>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {scorePercent >= 80
                      ? 'Excellent mastery across the test.'
                      : scorePercent >= 60
                      ? 'Solid understanding — review missed items below.'
                      : 'Keep practicing — review each answer below.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadReportPdf}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Report PDF</span>
                </button>
                <button
                  type="button"
                  onClick={handleRetake}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Retake Test</span>
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {quiz.questions.map((q, idx) => {
                const rec = answers[idx];
                const isOk = Boolean(rec?.isCorrect);
                return (
                  <div
                    key={q.id || idx}
                    className={`rounded-xl border p-4 space-y-2 ${
                      isOk
                        ? 'border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20'
                        : 'border-rose-200 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/20'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {idx + 1}. {q.question}
                      </p>
                      {isOk ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      )}
                    </div>

                    {q.options && q.options.length > 0 ? (
                      <div className="text-xs space-y-1">
                        <div className="text-zinc-600 dark:text-zinc-400">
                          Your choice:{' '}
                          <span className="font-medium text-zinc-900 dark:text-zinc-100">
                            {rec?.kind === 'mcq'
                              ? q.options[rec.selectedIndex] ?? 'Not answered'
                              : 'Not answered'}
                          </span>
                        </div>
                        {!isOk && (
                          <div className="text-emerald-700 dark:text-emerald-400">
                            Correct answer:{' '}
                            <span className="font-medium">
                              {q.options[q.correctIndex ?? 0]}
                            </span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="text-xs space-y-1">
                        <div className="text-zinc-600 dark:text-zinc-400">
                          Your answer:{' '}
                          <span className="font-medium text-zinc-900 dark:text-zinc-100">
                            {rec?.kind === 'short' ? rec.userAnswer : 'Not answered'}
                          </span>
                        </div>
                        <div className="text-emerald-700 dark:text-emerald-400">
                          Model answer: <span className="font-medium">{q.expectedAnswer}</span>
                        </div>
                      </div>
                    )}

                    {q.explanation && (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {q.explanation}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="text-base font-medium leading-relaxed text-zinc-900 dark:text-zinc-100">
              {currentIndex + 1}. {currentQ.question}
            </div>

            {quiz.mode === 'mcq' && currentQ.options && currentQ.options.length > 0 ? (
              <div className="space-y-2.5">
                {currentQ.options.map((optText, optIdx) => {
                  const answered = currentAnswer?.kind === 'mcq' ? currentAnswer : null;
                  const isSelected = answered?.selectedIndex === optIdx;
                  const isRightOption = optIdx === (currentQ.correctIndex ?? 0);

                  let boxStyle =
                    'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 text-zinc-800 dark:text-zinc-200 hover:border-blue-500 dark:hover:border-blue-500';
                  if (answered) {
                    if (isRightOption) {
                      boxStyle =
                        'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-100';
                    } else if (isSelected && !answered.isCorrect) {
                      boxStyle =
                        'border-rose-500 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-100';
                    } else {
                      boxStyle =
                        'border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/30 text-zinc-400 dark:text-zinc-500';
                    }
                  }

                  const letter = String.fromCharCode(65 + optIdx);

                  return (
                    <button
                      key={optIdx}
                      type="button"
                      disabled={Boolean(answered)}
                      onClick={() => handleSelectMcqOption(optIdx)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left text-sm transition-colors ${boxStyle}`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-current/25 text-xs font-semibold">
                          {letter}
                        </span>
                        <span className="leading-snug">{optText}</span>
                      </div>
                      {answered && isRightOption && (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      )}
                      {answered && isSelected && !answered.isCorrect && (
                        <XCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-3">
                <label
                  htmlFor="short-answer-input"
                  className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
                >
                  Type your answer below:
                </label>
                <textarea
                  id="short-answer-input"
                  rows={4}
                  disabled={Boolean(currentAnswer)}
                  value={shortDraft}
                  onChange={(e) => setShortDraft(e.target.value)}
                  placeholder="Write a clear, concise response..."
                  className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-80"
                />

                {!currentAnswer && (
                  <button
                    type="button"
                    disabled={!shortDraft.trim()}
                    onClick={handleCheckShortAnswer}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 px-4 py-2 text-xs font-medium text-white dark:text-zinc-900 hover:opacity-90 disabled:opacity-40"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Check Answer</span>
                  </button>
                )}
              </div>
            )}

            {/* Instant Evaluation Feedback */}
            {currentAnswer && (
              <div
                className={`rounded-xl border p-4 space-y-2 text-xs ${
                  currentAnswer.isCorrect
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-100'
                    : 'border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-rose-900 dark:text-rose-100'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold">
                  {currentAnswer.isCorrect ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                      <span>
                        {currentAnswer.kind === 'short'
                          ? `Accepted (${currentAnswer.scorePercent}% key-point match)`
                          : 'Correct!'}
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircle className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                      <span>
                        {currentAnswer.kind === 'short'
                          ? currentAnswer.feedback
                          : 'Incorrect'}
                      </span>
                    </>
                  )}
                </div>

                {currentAnswer.kind === 'short' && currentQ.expectedAnswer && (
                  <div className="rounded-lg bg-white/70 dark:bg-zinc-900/60 p-2.5 text-zinc-800 dark:text-zinc-200">
                    <span className="font-semibold">Model Answer: </span>
                    {currentQ.expectedAnswer}
                  </div>
                )}

                {currentQ.explanation && (
                  <p className="leading-relaxed opacity-90">{currentQ.explanation}</p>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      {!showReport && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 dark:border-zinc-800 px-3.5 py-2.5 sm:px-5 sm:py-3 bg-zinc-50/70 dark:bg-zinc-900/40">
          <span className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
            Answered: {Object.keys(answers).length} / {total} · Correct: {correctCount}
          </span>

          <button
            type="button"
            disabled={!currentAnswer}
            onClick={handleNext}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 sm:px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <span>{isLast ? 'Finish & View Report' : 'Next Question'}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </aside>
  );
};
