import { readFileSync, statSync } from "node:fs";

export interface Config {
  url: string;
  user: string;
  token?: string;
  password?: string;
  readonly: boolean;
  allowHttp: boolean;
  timeoutMs: number;
}

export function loadConfig(): Config {
  const rawUrl = process.env.TECHNITIUM_URL;
  if (!rawUrl || !rawUrl.trim()) {
    throw new Error(
      "TECHNITIUM_URL environment variable is required (e.g. https://192.168.1.100:5380)"
    );
  }

  const cleanUrl = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    throw new Error("TECHNITIUM_URL must be a valid http:// or https:// URL");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("TECHNITIUM_URL must use https:// or http:// protocol");
  }

  if (parsed.username || parsed.password) {
    throw new Error("TECHNITIUM_URL must not contain embedded credentials");
  }

  const allowHttp = process.env.TECHNITIUM_ALLOW_HTTP === "true";

  if (parsed.protocol === "http:" && !allowHttp) {
    throw new Error(
      "TECHNITIUM_URL uses HTTP (insecure). Set TECHNITIUM_ALLOW_HTTP=true to override, or use HTTPS."
    );
  }

  if (parsed.protocol === "http:" && allowHttp) {
    console.error(
      "[technitium-mcp] WARNING: Using HTTP - credentials transmitted in plaintext"
    );
  }

  // Token priority: env token > token file > password
  let token = process.env.TECHNITIUM_TOKEN?.trim() || undefined;

  if (!token && process.env.TECHNITIUM_TOKEN_FILE) {
    const tokenFile = process.env.TECHNITIUM_TOKEN_FILE.trim();
    try {
      const stat = statSync(tokenFile);
      if (process.platform !== "win32") {
        const mode = stat.mode & 0o777;
        if (mode & 0o077) {
          console.error(
            `[technitium-mcp] WARNING: Token file ${tokenFile} has loose permissions (${mode.toString(8)}). Should be 0600.`
          );
        }
      }
      token = readFileSync(tokenFile, "utf-8").trim();
    } catch (err) {
      throw new Error(`Cannot read token file: ${(err as Error).message}`);
    }
  }

  const password = process.env.TECHNITIUM_PASSWORD?.trim() || undefined;
  const user = process.env.TECHNITIUM_USER?.trim() || "admin";
  const readonly = process.env.TECHNITIUM_READONLY === "true";

  // Timeout bounded to [1s, 60s] (default: 15s)
  let timeoutMs = 15_000;
  const rawTimeout = process.env.TECHNITIUM_TIMEOUT_MS;
  if (rawTimeout) {
    const parsedTimeout = Number.parseInt(rawTimeout, 10);
    if (!Number.isNaN(parsedTimeout)) {
      timeoutMs = Math.min(60_000, Math.max(1_000, parsedTimeout));
    }
  }

  // Clear sensitive env vars from process immediately
  delete process.env.TECHNITIUM_TOKEN;
  delete process.env.TECHNITIUM_TOKEN_FILE;
  delete process.env.TECHNITIUM_PASSWORD;

  if (!token && !password) {
    throw new Error(
      "Set TECHNITIUM_TOKEN, TECHNITIUM_TOKEN_FILE, or TECHNITIUM_PASSWORD"
    );
  }

  return { url: cleanUrl, user, token, password, readonly, allowHttp, timeoutMs };
}
