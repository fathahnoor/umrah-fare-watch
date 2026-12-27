// Types for the plain-JS Pages build script, used by tests.
export function validateApiBase(raw: unknown): string;
export function buildCsp(apiBase: string): string;
export function sanitizeReference(raw: string): unknown;
export function buildPages(options: { outDir: string; apiBase: unknown; referenceJson?: string }): {
  outDir: string;
  apiBase: string;
  files: string[];
  copied: string[];
  reference: { items: unknown[]; generatedAt: string } | null;
};
export function listFiles(dir: string, prefix?: string): string[];
export const ALLOWED_EXTENSIONS: Set<string>;
