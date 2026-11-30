export type MaterialSubfolder =
  | 'PDFs'
  | 'Docs'
  | 'PPTXs'
  | 'Spreadsheets'
  | 'Code'
  | 'Images'
  | 'Videos';

const CODE_EXTENSIONS = new Set([
  'html',
  'htm',
  'css',
  'scss',
  'sass',
  'less',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'py',
  'java',
  'c',
  'cpp',
  'cc',
  'h',
  'hpp',
  'cs',
  'go',
  'rs',
  'php',
  'rb',
  'swift',
  'kt',
  'kts',
  'sql',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'json',
  'xml',
  'yaml',
  'yml',
  'toml',
  'svg',
  'vue',
  'svelte',
  'astro',
  'r',
  'dart',
]);

/**
 * Classifies any generated file extension into its organized ZIP subfolder.
 * All programming/web languages (html, css, js, ts, python, json, svg, etc.)
 * intentionally share the single `Code` subfolder.
 */
export function getMaterialSubfolder(rawExtension: string): MaterialSubfolder {
  const ext = rawExtension.replace(/^\./, '').trim().toLowerCase();

  if (ext === 'pdf') return 'PDFs';
  if (ext === 'ppt' || ext === 'pptx') return 'PPTXs';
  if (ext === 'xls' || ext === 'xlsx' || ext === 'csv') return 'Spreadsheets';
  if (
    ext === 'png' ||
    ext === 'jpg' ||
    ext === 'jpeg' ||
    ext === 'webp' ||
    ext === 'gif' ||
    ext === 'bmp'
  ) {
    return 'Images';
  }
  if (ext === 'mp4' || ext === 'webm' || ext === 'mov' || ext === 'avi') {
    return 'Videos';
  }
  if (CODE_EXTENSIONS.has(ext)) {
    return 'Code';
  }
  return 'Docs';
}
