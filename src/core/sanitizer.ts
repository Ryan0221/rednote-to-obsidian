import { XhsImportError } from "./errors";

/**
 * Extracts the raw JavaScript object literal assigned to `window.__INITIAL_STATE__`
 * using balanced-brace scanning (no regex lookbehind).
 */
export function extractInitialStateRaw(html: string): string {
  const marker = "window.__INITIAL_STATE__";
  const markerIndex = html.indexOf(marker);
  if (markerIndex === -1) {
    throw new XhsImportError(
      "PARSE_ERROR",
      "Could not find window.__INITIAL_STATE__ in HTML response.",
      {
        userAction:
          "The page did not return note data. Try re-copying the share link or adding an optional cookie.",
      }
    );
  }

  const equalsIndex = html.indexOf("=", markerIndex + marker.length);
  if (equalsIndex === -1) {
    throw new XhsImportError(
      "PARSE_ERROR",
      "Malformed window.__INITIAL_STATE__ assignment."
    );
  }

  const startBrace = html.indexOf("{", equalsIndex);
  if (startBrace === -1) {
    throw new XhsImportError(
      "PARSE_ERROR",
      "Could not locate opening brace of window.__INITIAL_STATE__."
    );
  }

  let depth = 0;
  let inString = false;
  let quoteChar = "";
  let escaped = false;

  for (let i = startBrace; i < html.length; i++) {
    const ch = html[i];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === quoteChar) {
        inString = false;
        quoteChar = "";
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = true;
      quoteChar = ch;
      continue;
    }

    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return html.slice(startBrace, i + 1);
      }
    }
  }

  throw new XhsImportError(
    "PARSE_ERROR",
    "Unterminated window.__INITIAL_STATE__ object."
  );
}

/**
 * Sanitizes non-JSON JavaScript expressions (`undefined`, `new Map(...)`, `new Set(...)`, `new Date(...)`)
 * outside of string literals so `JSON.parse()` succeeds without corrupting note text.
 */
export function sanitizeInitialStateJson(raw: string): string {
  const out: string[] = [];
  let i = 0;
  const len = raw.length;

  while (i < len) {
    const ch = raw[i];

    // Copy string literals verbatim
    if (ch === '"') {
      const start = i;
      i++;
      let escaped = false;
      while (i < len) {
        const c = raw[i];
        if (escaped) {
          escaped = false;
        } else if (c === "\\") {
          escaped = true;
        } else if (c === '"') {
          i++;
          break;
        }
        i++;
      }
      out.push(raw.slice(start, i));
      continue;
    }

    // Check for `undefined` identifier outside strings
    if (ch === "u" && raw.startsWith("undefined", i)) {
      const prev = i > 0 ? raw[i - 1] : "";
      const next = i + 9 < len ? raw[i + 9] : "";
      if (!isIdentChar(prev) && !isIdentChar(next)) {
        out.push("null");
        i += 9;
        continue;
      }
    }

    // Check for `new Map(...)`, `new Set(...)`, `new Date(...)`
    if (ch === "n" && raw.startsWith("new", i)) {
      const prev = i > 0 ? raw[i - 1] : "";
      const afterNew = i + 3 < len ? raw[i + 3] : "";
      if (!isIdentChar(prev) && /\s/.test(afterNew)) {
        const rest = raw.slice(i);
        const ctorMatch = rest.match(/^new\s+(Map|Set|Date)\s*\(/);
        if (ctorMatch) {
          const ctorName = ctorMatch[1];
          const openParenIndex = i + ctorMatch[0].length - 1;
          const closeParenIndex = findMatchingParen(raw, openParenIndex);
          if (closeParenIndex !== -1) {
            if (ctorName === "Map") {
              out.push("{}");
            } else if (ctorName === "Set") {
              out.push("[]");
            } else {
              out.push("null");
            }
            i = closeParenIndex + 1;
            continue;
          }
        } else {
          // Handle `new Map` / `new Set` / `new Date` without parens
          const bareMatch = rest.match(/^new\s+(Map|Set|Date)\b/);
          if (bareMatch) {
            const ctorName = bareMatch[1];
            out.push(ctorName === "Map" ? "{}" : ctorName === "Set" ? "[]" : "null");
            i += bareMatch[0].length;
            continue;
          }
        }
      }
    }

    out.push(ch);
    i++;
  }

  return out.join("");
}

function isIdentChar(ch: string): boolean {
  return ch !== "" && /[a-zA-Z0-9_$]/.test(ch);
}

function findMatchingParen(str: string, openIndex: number): number {
  let depth = 0;
  let inString = false;
  let quoteChar = "";
  let escaped = false;

  for (let i = openIndex; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quoteChar) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quoteChar = ch;
      continue;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * Extracts and parses `window.__INITIAL_STATE__` from SSR HTML.
 */
export function parseInitialState(html: string): Record<string, unknown> {
  const raw = extractInitialStateRaw(html);
  const sanitized = sanitizeInitialStateJson(raw);
  try {
    const parsed = JSON.parse(sanitized);
    if (!parsed || typeof parsed !== "object") {
      throw new Error("Parsed state is not an object");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new XhsImportError(
      "PARSE_ERROR",
      `Failed to parse sanitized __INITIAL_STATE__: ${err instanceof Error ? err.message : String(err)}`,
      {
        userAction: "Xiaohongshu returned an unexpected page format.",
      }
    );
  }
}
