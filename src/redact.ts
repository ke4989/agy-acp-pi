const secret = /^(?:authorization|cookie|credentials?|password|private[_-]?key|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token)$/i;
export function redactText(value: string): string {
  return value.replace(/\bBearer\s+[^\s"']+/gi, "Bearer [redacted]")
    .replace(/((?:--)?(?:api[_-]?key|(?:access|refresh|id)[_-]?token|client[_-]?secret|code[_-]?verifier|password|secret|token)[\s=:]+)[^\s"']+/gi, "$1[redacted]")
    .replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/gi, "$1[redacted]@")
    .replace(/([?&](?:key|token|secret|password|api_key|access_token|refresh_token|id_token|client_secret|code|state|code_verifier)=)[^&\s]+/gi, "$1[redacted]");
}
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[depth omitted]";
  if (typeof value === "string") return redactText(value).slice(0, 16000);
  if (Array.isArray(value)) return value.slice(0, 128).map(item => redact(item, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, secret.test(key) || /^(?:content|text|newText|oldText|new_string|old_string|diff|patch|file_contents|rawOutput)$/i.test(key) ? "[omitted]" : redact(item, depth + 1)]));
  return value;
}
