const secret = /^(?:authorization|cookie|credentials?|password|private[_-]?key|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token)$/i;
export function redactText(value: string): string {
  return value.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[private key redacted]")
    .replace(/\bBearer\s+[^\s"']+/gi, "Bearer [redacted]")
    .replace(/(["']?\b(?:authorization|cookie|credentials?|private[_-]?key|api[_-]?key|(?:access|refresh|id)[_-]?token|client[_-]?secret|code[_-]?verifier|password|secret|token)["']?(?:\s*[:=]\s*|\s+))(["'])(?:\\.|(?!\2)[^\\\r\n])*\2/gi, "$1$2[redacted]$2")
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

/** Ephemeral reviewer input preserves code/diffs needed to judge side effects; never use this for logs. */
export function reviewData(value: unknown): string {
  const text = JSON.stringify(value, (key, item: unknown) => {
    if (secret.test(key) || key === "rawOutput") return "[redacted]";
    return typeof item === "string" ? redactText(item) : item;
  });
  if (Buffer.byteLength(text, "utf8") > 262144) throw new Error("The approval review input is larger than 256 KiB. Start a new Pi context with the current goal and restrictions.");
  return text;
}
