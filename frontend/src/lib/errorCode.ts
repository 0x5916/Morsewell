const ERROR_CODE_PATTERN = /^[A-Z0-9_]+$/;

function directCode(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export function extractErrorCodeFromBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const fields = body as Record<string, unknown>;
  const code = directCode(fields.code);
  if (code) return code;

  for (const key of ['error', 'message', 'detail']) {
    const value = fields[key];
    if (typeof value === 'string' && ERROR_CODE_PATTERN.test(value.trim())) return value;
  }
  return null;
}

export function extractErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const { code, body } = error as { code?: unknown; body?: unknown };
  return (
    directCode(code) ??
    extractErrorCodeFromBody(body) ??
    (error instanceof Error && ERROR_CODE_PATTERN.test(error.message.trim()) ? error.message : null)
  );
}
