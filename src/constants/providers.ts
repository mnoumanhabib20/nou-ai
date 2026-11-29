import type {
  IntegrationCatalogItem,
  ProviderConfig,
  ProviderId,
  SystemPromptPreset,
  ToolModeDefinition,
} from '../types';

export const PROVIDERS: Record<ProviderId, ProviderConfig> = {
  'gemini-server': {
    id: 'gemini-server',
    name: 'Google Gemini (Workspace)',
    shortName: 'Gemini',
    description: 'Built-in server-proxied Gemini with instant streaming and zero manual setup.',
    requiresUserKey: false,
    defaultModel: 'gemini-3.1-flash-lite',
    defaultTokenAllowance: 1_000_000,
    availableModels: [
      {
        id: 'gemini-3.1-flash-lite',
        label: 'Gemini 3.1 Flash Lite (Instant)',
        provider: 'gemini-server',
        contextWindow: 1_000_000,
        supportsVision: true,
        inputCostPer1M: 0.05,
        outputCostPer1M: 0.2,
        speedBadge: 'Instant',
      },
      {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen (Balanced)',
        provider: 'gemini-server',
        contextWindow: 1_000_000,
        supportsVision: true,
        inputCostPer1M: 0.1,
        outputCostPer1M: 0.4,
        speedBadge: 'Fast',
      },
    ],
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini (BYOK)',
    shortName: 'Gemini',
    description: 'Personal Google AI Studio API key with full model control and token tracking.',
    requiresUserKey: true,
    defaultModel: 'gemini-3.1-flash-lite',
    defaultTokenAllowance: 1_000_000,
    availableModels: [
      {
        id: 'gemini-3.1-flash-lite',
        label: 'Gemini 3.1 Flash Lite (Instant)',
        provider: 'gemini',
        contextWindow: 1_000_000,
        supportsVision: true,
        inputCostPer1M: 0.05,
        outputCostPer1M: 0.2,
      },
      {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen',
        provider: 'gemini',
        contextWindow: 1_000_000,
        supportsVision: true,
        inputCostPer1M: 0.1,
        outputCostPer1M: 0.4,
      },
      {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon (Pro)',
        provider: 'gemini',
        contextWindow: 1_000_000,
        supportsVision: true,
        inputCostPer1M: 1.25,
        outputCostPer1M: 5.0,
      },
    ],
  },
  groq: {
    id: 'groq',
    name: 'Groq Cloud',
    shortName: 'Groq',
    description: 'Ultra-low latency inference for Llama 3.3 and vision models.',
    requiresUserKey: true,
    defaultModel: 'llama-3.3-70b-versatile',
    defaultTokenAllowance: 500_000,
    availableModels: [
      {
        id: 'llama-3.3-70b-versatile',
        label: 'Llama 3.3 70B Versatile',
        provider: 'groq',
        contextWindow: 128_000,
        supportsVision: false,
        inputCostPer1M: 0.59,
        outputCostPer1M: 0.79,
      },
      {
        id: 'meta-llama/llama-4-scout-17b-16e-instruct',
        label: 'Llama 4 Scout 17B Vision',
        provider: 'groq',
        contextWindow: 131_072,
        supportsVision: true,
        inputCostPer1M: 0.11,
        outputCostPer1M: 0.34,
      },
      {
        id: 'llama-3.1-8b-instant',
        label: 'Llama 3.1 8B Instant',
        provider: 'groq',
        contextWindow: 128_000,
        supportsVision: false,
        inputCostPer1M: 0.05,
        outputCostPer1M: 0.08,
      },
    ],
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    shortName: 'OpenAI',
    description: 'GPT-4o, GPT-4o-mini, and reasoning models.',
    requiresUserKey: true,
    defaultModel: 'gpt-4o-mini',
    defaultTokenAllowance: 500_000,
    availableModels: [
      {
        id: 'gpt-4o-mini',
        label: 'GPT-4o Mini',
        provider: 'openai',
        contextWindow: 128_000,
        supportsVision: true,
        inputCostPer1M: 0.15,
        outputCostPer1M: 0.6,
      },
      {
        id: 'gpt-4o',
        label: 'GPT-4o',
        provider: 'openai',
        contextWindow: 128_000,
        supportsVision: true,
        inputCostPer1M: 2.5,
        outputCostPer1M: 10.0,
      },
    ],
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    shortName: 'Claude',
    description: 'Claude Sonnet and Haiku models for writing, code, and artifacts.',
    requiresUserKey: true,
    defaultModel: 'claude-3-5-sonnet-latest',
    defaultTokenAllowance: 500_000,
    availableModels: [
      {
        id: 'claude-3-5-sonnet-latest',
        label: 'Claude 3.5 Sonnet',
        provider: 'anthropic',
        contextWindow: 200_000,
        supportsVision: true,
        inputCostPer1M: 3.0,
        outputCostPer1M: 15.0,
      },
      {
        id: 'claude-3-5-haiku-latest',
        label: 'Claude 3.5 Haiku',
        provider: 'anthropic',
        contextWindow: 200_000,
        supportsVision: true,
        inputCostPer1M: 0.8,
        outputCostPer1M: 4.0,
      },
    ],
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    shortName: 'OpenRouter',
    description: 'Unified gateway to 200+ open and frontier models.',
    requiresUserKey: true,
    defaultModel: 'google/gemini-2.5-flash',
    defaultTokenAllowance: 500_000,
    availableModels: [
      {
        id: 'google/gemini-2.5-flash',
        label: 'Gemini 2.5 Flash (OR)',
        provider: 'openrouter',
        contextWindow: 1_000_000,
        supportsVision: true,
        inputCostPer1M: 0.15,
        outputCostPer1M: 0.6,
      },
      {
        id: 'anthropic/claude-3.5-sonnet',
        label: 'Claude 3.5 Sonnet (OR)',
        provider: 'openrouter',
        contextWindow: 200_000,
        supportsVision: true,
        inputCostPer1M: 3.0,
        outputCostPer1M: 15.0,
      },
    ],
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    description: 'DeepSeek Chat and Reasoner models for coding and analysis.',
    requiresUserKey: true,
    defaultModel: 'deepseek-chat',
    defaultTokenAllowance: 500_000,
    availableModels: [
      {
        id: 'deepseek-chat',
        label: 'DeepSeek V3 Chat',
        provider: 'deepseek',
        contextWindow: 64_000,
        supportsVision: false,
        inputCostPer1M: 0.27,
        outputCostPer1M: 1.1,
      },
      {
        id: 'deepseek-reasoner',
        label: 'DeepSeek R1 Reasoner',
        provider: 'deepseek',
        contextWindow: 64_000,
        supportsVision: false,
        inputCostPer1M: 0.55,
        outputCostPer1M: 2.19,
      },
    ],
  },
};

export const USER_KEY_PROVIDERS: ProviderId[] = [
  'gemini',
  'openai',
  'anthropic',
  'groq',
  'openrouter',
  'deepseek',
];

export const SYSTEM_PROMPT_PRESETS: SystemPromptPreset[] = [
  {
    id: 'general',
    name: 'General Assistant',
    description: 'Balanced assistant for writing, research, coding, and file creation.',
    prompt:
      'You are Nou AI, a fast, thoughtful AI workspace assistant. Respond clearly and concisely. Whenever generating apps, websites, code, spreadsheets, or structured reports, output clean fenced ```html```, ```csv```, or Markdown blocks so the Artifact Preview panel renders them interactively.',
  },
  {
    id: 'architect',
    name: 'Code Architect',
    description: 'Production TypeScript, React, system design, and self-contained HTML apps.',
    prompt:
      'You are a Principal Software Architect inside Nou AI. Write clean, modular, production code. For interactive apps or UI previews, output a single self-contained ```html``` document with polished CSS and vanilla JS so it renders live in the Artifact Preview panel.',
  },
  {
    id: 'analyst',
    name: 'Data & Excel Analyst',
    description: 'Structured Markdown tables & CSV datasets ready for .xlsx / Google Sheets.',
    prompt:
      'You are a Principal Data & Financial Analyst inside Nou AI. Present findings with clean Markdown tables (no bold asterisks inside numeric cells) and actionable takeaways ready for Excel (.xlsx), CSV, or Google Sheets export.',
  },
  {
    id: 'writer',
    name: 'Document Writer',
    description: 'Executive briefs, proposals, and reports formatted for .docx, .pdf, and Google Docs.',
    prompt:
      'You are an Executive Document Writer inside Nou AI. Structure deliverables with clear H1/H2/H3 headings, concise bullets, and summary tables ready for Word (.docx), PDF, and Google Docs export.',
  },
];

export const TOOL_MODES: ToolModeDefinition[] = [
  {
    id: 'general',
    name: 'Standard Chat',
    shortLabel: 'Standard',
    description: 'Fast conversational answers and general problem solving',
    systemAddendum: '',
  },
  {
    id: 'create-app',
    name: 'Create App',
    shortLabel: 'Create App',
    description: 'Build a complete interactive single-file HTML/JS web app with live preview',
    systemAddendum:
      'ACTIVE TOOL MODE: CREATE APP. Build a complete, polished, self-contained interactive web application inside a single ```html``` block with responsive layout, clean CSS, and working interactive JavaScript so the user can use it immediately inside the Artifact Preview panel.',
  },
  {
    id: 'create-website',
    name: 'Create Website',
    shortLabel: 'Create Website',
    description: 'Design a responsive landing page or multi-section website preview',
    systemAddendum:
      'ACTIVE TOOL MODE: CREATE WEBSITE. Design a modern, responsive, production-grade website inside a single self-contained ```html``` block with clean typography, crisp spacing, navigation, hero, feature grid, and interactive sections.',
  },
  {
    id: 'analyze-files',
    name: 'Analyze Files & Data',
    shortLabel: 'Analyze Files',
    description: 'Deeply inspect uploaded PDFs, spreadsheets, images, and code repositories',
    systemAddendum:
      'ACTIVE TOOL MODE: ANALYZE FILES. Perform thorough structural, quantitative, and qualitative analysis of any attached files, tables, documents, or images. Summarize key insights and include structured Markdown tables where helpful.',
  },
  {
    id: 'spreadsheet',
    name: 'Spreadsheet & Sheets',
    shortLabel: 'Spreadsheet',
    description: 'Generate structured datasets for Excel (.xlsx) and Google Sheets',
    systemAddendum:
      'ACTIVE TOOL MODE: SPREADSHEET. Output clean, structured Markdown tables with crisp headers, aligned numeric columns, and totals without raw markdown asterisks inside table cells so the table can be exported directly to Excel or Google Sheets.',
  },
  {
    id: 'write-document',
    name: 'Write Document',
    shortLabel: 'Write Document',
    description: 'Create formatted reports for Word (.docx), PDF, and Google Docs',
    systemAddendum:
      'ACTIVE TOOL MODE: WRITE DOCUMENT. Draft a well-structured, executive-ready document using clear # / ## / ### Markdown headings, concise bullet points, and summary tables ready for Google Docs, Word (.docx), and PDF export.',
  },
];

export const INTEGRATIONS_CATALOG: IntegrationCatalogItem[] = [
  {
    id: 'google-drive',
    name: 'Google Drive',
    category: 'google-workspace',
    description: 'Auto-sync uploads, generated artifacts, and chat backups to AI_Workspace_App.',
    authType: 'google-oauth',
  },
  {
    id: 'google-sheets',
    name: 'Google Sheets',
    category: 'google-workspace',
    description: 'Create live Google Sheets from AI tables and import spreadsheet ranges into chat.',
    authType: 'google-oauth',
  },
  {
    id: 'google-docs',
    name: 'Google Docs',
    category: 'google-workspace',
    description: 'Export AI documents directly to Google Docs or attach existing Docs as context.',
    authType: 'google-oauth',
  },
  {
    id: 'google-slides',
    name: 'Google Slides',
    category: 'google-workspace',
    description: 'Pull presentation outlines and slide text from Google Slides into chat.',
    authType: 'google-oauth',
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'google-workspace',
    description: 'Search and summarize recent email threads right inside your workspace.',
    authType: 'google-oauth',
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    category: 'google-workspace',
    description: 'Read upcoming events and schedules to prepare briefs and meeting notes.',
    authType: 'google-oauth',
  },
  {
    id: 'google-tasks',
    name: 'Google Tasks',
    category: 'google-workspace',
    description: 'Import active task lists into chat for planning and prioritization.',
    authType: 'google-oauth',
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'developer-design',
    description: 'Browse repositories, attach source files into chat, and export artifacts as Gists.',
    authType: 'oauth-3p',
  },
  {
    id: 'canva',
    name: 'Canva',
    category: 'developer-design',
    description: 'Authorize Canva to launch design templates and sync creative briefs.',
    authType: 'oauth-3p',
  },
  {
    id: 'notion',
    name: 'Notion',
    category: 'developer-design',
    description: 'Sign in with Notion to reference workspace pages, docs, and databases.',
    authType: 'oauth-3p',
  },
  {
    id: 'figma',
    name: 'Figma',
    category: 'developer-design',
    description: 'Connect your Figma account to inspect design files, frames, and tokens.',
    authType: 'oauth-3p',
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'developer-design',
    description: 'Authorize Slack to share generated summaries and updates with channels.',
    authType: 'oauth-3p',
  },
];

export const STARTER_PROMPTS = [
  {
    title: 'Create an Interactive SaaS Runway App',
    presetId: 'architect',
    toolMode: 'create-app' as const,
    prompt:
      'Build a sleek, interactive SaaS Burn Rate & Runway Calculator app with sliders for monthly revenue, expenses, and cash balance, updating a live runway breakdown.',
  },
  {
    title: 'Generate a Q4 Sales Sheet for Excel & Sheets',
    presetId: 'analyst',
    toolMode: 'spreadsheet' as const,
    prompt:
      'Generate a realistic Q4 Regional Sales Performance dataset with 8 regions, columns for Region, Units Sold, Revenue USD, Target USD, Variance %, and Top Category plus executive takeaways.',
  },
  {
    title: 'Draft a Product Launch Brief (.docx / Docs)',
    presetId: 'writer',
    toolMode: 'write-document' as const,
    prompt:
      'Write a structured Executive Product Launch Brief for a mobile expense-tracking app, including Executive Summary, Target Segments, Launch Milestones table, and Risk Mitigation plan.',
  },
];
