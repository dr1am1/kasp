export const MAX_DISPLAY_TEXT = 512;
export const MAX_LIMITATION_TEXT = 256;
export const MAX_MARKDOWN_BYTES = 128 * 1024;

const ANSI_ESCAPE =
  /(?:\u001B|\u009B)(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g;
const FORMAT_AND_CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
const SCRIPT_STYLE_BLOCK =
  /<(script|style)\b[^>]{0,256}>[^<]{0,4096}<\/\1>/giu;
const HTML_TAG = /<\/?[A-Za-z][^>]{0,256}>/gu;
const MARKDOWN_LINK = /!?\[[^\]\n]{0,256}\]\([^)\n]{0,1024}\)/gu;
const URL_TOKEN =
  /\b[a-z][a-z0-9+.-]{1,31}:\/\/[^\s<>"'`]+|\bwww\.[^\s<>"'`]+|\bmailto:[^\s<>"'`]+/giu;
const WINDOWS_PATH = /\b[A-Za-z]:[\\/][^\s<>"'`]*/gu;
const UNC_PATH = /\\\\[^\s\\]+(?:\\[^\s\\]+)+/gu;
const POSIX_PATH =
  /\/(?:Users|home|root|tmp|var|etc|opt|mnt|proc|sys|dev|srv|data|app|workspace|private|Volumes)\/[^\s]*/gu;
const GENERIC_POSIX_PATH =
  /(?<![\w.-])\/+(?:[A-Za-z0-9._~@%+-]+\/)+[A-Za-z0-9._~@%+-]+/gu;
const CREDENTIAL =
  /\b(?:authorization|token|access[_-]?token|refresh[_-]?token|session[_-]?token|auth[_-]?token|secret|password|passwd|credential|cookie|api[_-]?key|private[_-]?key)\b\s*[:=]\s*(?:(?:Basic|Bearer|Token)\s+)?[^\s,;]+/giu;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu;
const TOKEN_SHAPE =
  /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b|\b0x[0-9a-fA-F]{16,}\b|\b[A-Fa-f0-9]{40,}\b/gu;
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu;
const MARKDOWN_SPECIAL = /[\\`*_{}[\]()#+\-.!|~^]/;
const HTML_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
});
const EVIDENCE_POINTER_ROOTS = new Set([
  "adapter",
  "budgetLimits",
  "capabilityMatrix",
  "draft",
  "paymentSourcePolicy",
  "policy",
  "proposedTerms",
  "reportedSource",
  "targetVersion",
  "trust",
  "ttlLimitSeconds",
]);
const POINTER_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

function truncateCodePoints(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  if (maxLength <= 3) {
    return Array.from(value).slice(0, Math.max(0, maxLength)).join("");
  }
  const cut = Array.from(value).slice(0, Math.max(0, maxLength - 3)).join("");
  return `${cut}...`;
}

/**
 * Removes rendering hazards and sensitive shapes from untrusted display text.
 * The result is safe as plain JSON text; Markdown callers must also escape it.
 */
export function sanitizePlainText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") {
    return "";
  }
  const scanLimit = Math.max(1024, maxLength * 8);
  let text =
    value.length > scanLimit
      ? value.slice(0, scanLimit).replace(/[\uD800-\uDBFF]$/u, "")
      : value;
  text = text.replace(ANSI_ESCAPE, " ");
  text = text.replace(FORMAT_AND_CONTROL, " ");
  text = text.replace(SCRIPT_STYLE_BLOCK, " [redacted-html] ");
  text = text.replace(HTML_TAG, " [redacted-html] ");
  text = text.replace(MARKDOWN_LINK, " [redacted-link] ");
  text = text.replace(URL_TOKEN, " [redacted-url] ");
  text = text.replace(WINDOWS_PATH, " [redacted-path] ");
  text = text.replace(UNC_PATH, " [redacted-path] ");
  text = text.replace(POSIX_PATH, " [redacted-path] ");
  text = text.replace(GENERIC_POSIX_PATH, "[redacted-path]");
  text = text.replace(BEARER, " [redacted-credential] ");
  text = text.replace(CREDENTIAL, " [redacted-credential] ");
  text = text.replace(TOKEN_SHAPE, " [redacted-credential] ");
  text = text.replace(EMAIL, " [redacted-email] ");
  text = text.replace(/\]\(/gu, "] (");
  text = text.replace(/\s+/gu, " ").trim();
  return truncateCodePoints(text, maxLength);
}

/** Escapes HTML and Markdown so untrusted text cannot open links or markup. */
export function escapeMarkdown(value: string): string {
  let escaped = "";
  for (const character of value) {
    const entity = HTML_ENTITIES[character];
    if (entity !== undefined) {
      escaped += entity;
    } else if (MARKDOWN_SPECIAL.test(character)) {
      escaped += `\\${character}`;
    } else {
      escaped += character;
    }
  }
  return escaped;
}

export function sanitizeMarkdownText(value: unknown, maxLength: number): string {
  return escapeMarkdown(sanitizePlainText(value, maxLength));
}

/**
 * Controlled evidence paths are JSON-Pointer-like field references, not
 * filesystem paths. Only known KASP roots and safe segments are accepted.
 */
export function sanitizeEvidencePath(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length > 512) {
    return fallback;
  }
  const parts = value.split("/");
  if (parts[0] !== "" || parts.length < 2 || parts.length > 17) {
    return fallback;
  }
  const segments = parts.slice(1);
  const root = segments[0];
  if (
    root === undefined ||
    !EVIDENCE_POINTER_ROOTS.has(root) ||
    !segments.every(
      (segment) => segment.length > 0 && POINTER_SEGMENT.test(segment),
    )
  ) {
    return fallback;
  }
  const normalized = `/${segments.join("/")}`;
  return normalized.length <= 256 ? normalized : fallback;
}

export function sanitizeMarkdownEvidencePath(
  value: unknown,
  fallback: string,
): string {
  return escapeMarkdown(sanitizeEvidencePath(value, fallback));
}
