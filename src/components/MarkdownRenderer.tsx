import React, { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { Check, Copy, CornerDownLeft, PanelRightOpen, Sparkles } from 'lucide-react';
import { isPromptLanguageTag, preprocessPromptBlocks } from '../utils/promptBlockFormatter';

interface MarkdownRendererProps {
  content: string;
  onOpenArtifactByCode?: (code: string) => void;
  onUsePrompt?: (promptText: string) => void;
}

class MarkdownErrorBoundary extends React.Component<
  { fallbackText: string; children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { fallbackText: string; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: { fallbackText: string }) {
    if (prevProps.fallbackText !== this.props.fallbackText && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="whitespace-pre-wrap break-words text-[14.5px] sm:text-[15px] leading-7 text-zinc-800 dark:text-zinc-200">
          {this.props.fallbackText}
        </div>
      );
    }
    return this.props.children;
  }
}

function extractTextFromChildren(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractTextFromChildren).join('');
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractTextFromChildren(node.props.children);
  }
  return '';
}

async function copyTextSafely(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const el = document.createElement('textarea');
      el.value = text;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  }
}

interface PromptCardProps {
  rawPrompt: string;
  onUsePrompt?: (promptText: string) => void;
}

function PromptCard({ rawPrompt, onUsePrompt }: PromptCardProps) {
  const [copied, setCopied] = useState(false);
  const cleanPrompt = rawPrompt.trim();

  const handleCopy = async () => {
    if (await copyTextSafely(cleanPrompt)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      data-prompt-card="true"
      className="my-4 max-w-full overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-700/80 bg-zinc-50 dark:bg-[#19191e] shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200/80 dark:border-zinc-800 bg-zinc-100/80 dark:bg-zinc-900/90 px-3.5 py-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
          <Sparkles className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
          <span>Prompt</span>
        </div>

        <div className="flex items-center gap-1.5">
          {onUsePrompt && cleanPrompt && (
            <button
              type="button"
              onClick={() => onUsePrompt(cleanPrompt)}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition-colors whitespace-nowrap shrink-0"
              aria-label="Use prompt in composer"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
              <span>Use</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
            aria-label="Copy prompt"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="px-4 py-3.5 text-[14.5px] leading-relaxed text-zinc-900 dark:text-zinc-100 whitespace-pre-wrap break-words select-text font-sans">
        {cleanPrompt}
      </div>
    </div>
  );
}

interface CodeBlockProps {
  language: string;
  rawCode: string;
  children: React.ReactNode;
  onOpenArtifact?: (code: string) => void;
}

function CodeBlock({ language, rawCode, children, onOpenArtifact }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const lines = rawCode.replace(/\n$/, '').split('\n');
  const isSubstantial =
    lines.length >= 6 ||
    language === 'html' ||
    language === 'svg' ||
    language === 'csv' ||
    rawCode.length >= 220;

  const handleCopy = async () => {
    if (await copyTextSafely(rawCode)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="my-4 max-w-full overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#141417]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-100/80 dark:bg-zinc-900/80 px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {language || 'text'}
          </span>
          <span className="text-xs text-zinc-400 tabular-nums">
            {lines.length} {lines.length === 1 ? 'line' : 'lines'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isSubstantial && onOpenArtifact && (
            <button
              type="button"
              onClick={() => onOpenArtifact(rawCode)}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition-colors whitespace-nowrap shrink-0"
              aria-label={`Open ${language || 'code'} block in Artifact panel`}
            >
              <PanelRightOpen className="h-3.5 w-3.5" />
              <span>Preview Artifact</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
            aria-label="Copy code block"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="flex overflow-x-auto text-[13px] leading-6 font-mono">
        <div
          aria-hidden="true"
          className="select-none border-r border-zinc-200/80 dark:border-zinc-800/80 bg-zinc-100/40 dark:bg-zinc-900/40 px-3 py-3 text-right text-zinc-400 dark:text-zinc-600 tabular-nums"
        >
          {lines.map((_, idx) => (
            <div key={idx}>{idx + 1}</div>
          ))}
        </div>
        <pre className="flex-1 overflow-x-auto p-3 m-0 bg-transparent">
          <code className={`hljs language-${language || 'plaintext'}`}>{children}</code>
        </pre>
      </div>
    </div>
  );
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  onOpenArtifactByCode,
  onUsePrompt,
}) => {
  const formattedContent = useMemo(() => preprocessPromptBlocks(content), [content]);

  return (
    <div className="prose-nou min-w-0 max-w-full overflow-x-hidden break-words text-[14.5px] sm:text-[15px] leading-7 text-zinc-800 dark:text-zinc-200">
      <MarkdownErrorBoundary fallbackText={content}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeHighlight, rehypeKatex]}
          components={{
            h1: ({ children }) => (
              <h1 className="mt-5 mb-2.5 text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                {children}
              </h1>
            ),
            h2: ({ children }) => (
              <h2 className="mt-5 mb-2 text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                {children}
              </h2>
            ),
            h3: ({ children }) => (
              <h3 className="mt-4 mb-1.5 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                {children}
              </h3>
            ),
            p: ({ children }) => <p className="mb-3 last:mb-0">{children}</p>,
            ul: ({ children }) => (
              <ul className="mb-3 ml-5 list-disc space-y-1.5">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="mb-3 ml-5 list-decimal space-y-1.5">{children}</ol>
            ),
            li: ({ children }) => <li className="leading-relaxed">{children}</li>,
            blockquote: ({ children }) => (
              <blockquote className="my-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100/60 dark:bg-zinc-900/60 px-4 py-2.5 text-zinc-700 dark:text-zinc-300">
                {children}
              </blockquote>
            ),
            a: ({ href, children }) => {
              const safeHref =
                href && (href.startsWith('http://') || href.startsWith('https://'))
                  ? href
                  : '#';
              return (
                <a
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-blue-600 dark:text-blue-400 underline underline-offset-2 hover:text-blue-700 dark:hover:text-blue-300"
                >
                  {children}
                </a>
              );
            },
            table: ({ children }) => (
              <div className="my-4 max-w-full overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
                <table className="w-full border-collapse text-left text-xs sm:text-sm tabular-nums">
                  {children}
                </table>
              </div>
            ),
            thead: ({ children }) => (
              <thead className="bg-zinc-100 dark:bg-zinc-900 text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                {children}
              </thead>
            ),
            th: ({ children }) => (
              <th className="border-b border-zinc-200 dark:border-zinc-800 px-3.5 py-2.5">
                {children}
              </th>
            ),
            td: ({ children }) => (
              <td className="border-b border-zinc-200/70 dark:border-zinc-800/70 px-3.5 py-2 text-zinc-700 dark:text-zinc-300">
                {children}
              </td>
            ),
            pre: ({ children }) => <>{children}</>,
            code: ({ className, children, ...props }) => {
              const match = /language-([a-zA-Z0-9_-]+)/.exec(className || '');
              const lang = match?.[1] || 'text';
              const rawText = extractTextFromChildren(children);
              const isBlock = Boolean(match) || rawText.includes('\n');

              if (!isBlock) {
                return (
                  <code
                    className="rounded-md bg-zinc-200/70 dark:bg-zinc-800 px-1.5 py-0.5 font-mono text-[13px] text-zinc-900 dark:text-zinc-100"
                    {...props}
                  >
                    {children}
                  </code>
                );
              }

              if (isPromptLanguageTag(lang)) {
                return <PromptCard rawPrompt={rawText} onUsePrompt={onUsePrompt} />;
              }

              return (
                <CodeBlock
                  language={lang}
                  rawCode={rawText}
                  onOpenArtifact={onOpenArtifactByCode}
                >
                  {children}
                </CodeBlock>
              );
            },
          }}
        >
          {formattedContent}
        </ReactMarkdown>
      </MarkdownErrorBoundary>
    </div>
  );
};
