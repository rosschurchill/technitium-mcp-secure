import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "./config.js";
import { TechnitiumClient, READONLY_ENDPOINTS } from "./client.js";
import { sanitizeError, sanitizeResponse } from "./sanitize.js";
import { getAllTools } from "./tools/index.js";

const ENV_KEYS = [
  "TECHNITIUM_URL",
  "TECHNITIUM_TOKEN",
  "TECHNITIUM_TOKEN_FILE",
  "TECHNITIUM_PASSWORD",
  "TECHNITIUM_USER",
  "TECHNITIUM_READONLY",
  "TECHNITIUM_ALLOW_HTTP",
  "TECHNITIUM_TIMEOUT_MS",
];

function saveEnv(): Record<string, string | undefined> {
  const saved: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  return saved;
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
}

describe("config validation & env hygiene", () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = saveEnv();
  });

  afterEach(() => {
    restoreEnv(saved);
  });

  it("purges sensitive env vars and sets default timeout", () => {
    process.env.TECHNITIUM_URL = "https://dns.example.com:53443";
    process.env.TECHNITIUM_TOKEN = "super-secret-token";
    const cfg = loadConfig();
    assert.equal(cfg.readonly, false);
    assert.equal(cfg.timeoutMs, 15_000);
    assert.equal(process.env.TECHNITIUM_TOKEN, undefined, "Token env must be purged");
  });

  it("enables readonly mode when TECHNITIUM_READONLY=true", () => {
    process.env.TECHNITIUM_URL = "https://dns.example.com:53443";
    process.env.TECHNITIUM_TOKEN = "super-secret-token";
    process.env.TECHNITIUM_READONLY = "true";
    const cfg = loadConfig();
    assert.equal(cfg.readonly, true);
  });

  it("blocks plain HTTP unless TECHNITIUM_ALLOW_HTTP=true", () => {
    process.env.TECHNITIUM_URL = "http://192.0.2.10:5380";
    process.env.TECHNITIUM_TOKEN = "super-secret-token";
    assert.throws(() => loadConfig(), /uses HTTP/);
  });

  it("rejects embedded credentials in TECHNITIUM_URL", () => {
    process.env.TECHNITIUM_URL = "https://admin:pass@dns.example.com:53443";
    process.env.TECHNITIUM_TOKEN = "super-secret-token";
    assert.throws(() => loadConfig(), /embedded credentials/);
  });

  it("clamps TECHNITIUM_TIMEOUT_MS to [1000, 60000]", () => {
    process.env.TECHNITIUM_URL = "https://dns.example.com:53443";
    process.env.TECHNITIUM_TOKEN = "super-secret-token";
    process.env.TECHNITIUM_TIMEOUT_MS = "100";
    assert.equal(loadConfig().timeoutMs, 1_000);

    process.env.TECHNITIUM_URL = "https://dns.example.com:53443";
    process.env.TECHNITIUM_TOKEN = "super-secret-token";
    process.env.TECHNITIUM_TIMEOUT_MS = "999999";
    assert.equal(loadConfig().timeoutMs, 60_000);
  });
});

describe("TechnitiumClient secret isolation & defense-in-depth", () => {
  it("keeps token and password isolated in private fields", () => {
    const client = new TechnitiumClient({
      url: "https://dns.example.com:53443",
      user: "admin",
      token: "my-ultra-secret-token-value",
      password: "my-ultra-secret-password",
      readonly: true,
      allowHttp: false,
      timeoutMs: 15_000,
    });

    const serialized = JSON.stringify(client);
    assert(!serialized.includes("my-ultra-secret-token-value"));
    assert(!serialized.includes("my-ultra-secret-password"));
    assert(!Object.keys(client).includes("sessionToken"));
    assert(!Object.keys(client).includes("config"));

    client.clearToken();
  });

  it("blocks write endpoints in HTTP client layer when readonly=true", async () => {
    const client = new TechnitiumClient({
      url: "https://dns.example.com:53443",
      user: "admin",
      token: "dummy",
      readonly: true,
      allowHttp: false,
      timeoutMs: 5_000,
    });

    for (const writeEndpoint of [
      "/api/zones/delete",
      "/api/zones/create",
      "/api/zones/records/delete",
      "/api/settings/set",
      "/api/cache/flush",
      "/api/apps/uninstall",
      "/api/blocked/flush",
    ]) {
      assert(!READONLY_ENDPOINTS.has(writeEndpoint));
      await assert.rejects(
        () => client.call(writeEndpoint),
        /blocked in read-only mode/
      );
      await assert.rejects(
        () => client.callRawText(writeEndpoint),
        /blocked in read-only mode/
      );
      await assert.rejects(
        () => client.callRawTextGet(writeEndpoint),
        /blocked in read-only mode/
      );
    }
  });
});

describe("response & error sanitization", () => {
  it("redacts TSIG sharedSecret, connectionString, and inline passwords", () => {
    const cleaned = sanitizeResponse({
      tsigKeys: [
        {
          keyName: "cluster-catalog.cluster.example.com",
          sharedSecret: "dGVzdC10c2lnLXNoYXJlZC1zZWNyZXQtZm9yLXVuaXQtdGVzdA==",
          algorithmName: "hmac-sha256",
        },
      ],
      config: {
        connectionString: "Server=127.0.0.1;Uid=dns;Pwd=SuperSecret123;Database=dns;",
        note: "Password=InlineSecret;User=abc",
      },
      stackTrace: "Error at line 1",
    }) as Record<string, unknown>;

    const keys = cleaned.tsigKeys as Array<Record<string, unknown>>;
    assert.equal(keys[0].sharedSecret, "[REDACTED]");
    const cfg = cleaned.config as Record<string, unknown>;
    assert.equal(cfg.connectionString, "[REDACTED]");
    assert.equal(cfg.note, "Password=[REDACTED];User=abc");
    assert.equal(cleaned.stackTrace, undefined);
  });

  it("redacts paths and hex tokens in errors", () => {
    const err = sanitizeError(
      "Failed reading C:\\Users\\alice\\secret.token with a1b2c3d4e5f60718293a4b5c6d7e8f90"
    );
    assert(!err.includes("alice"));
    assert(!err.includes("a1b2c3d4e5f60718293a4b5c6d7e8f90"));
  });
});

describe("readonly tool filtering", () => {
  it("hides all write tools when readonly=true", () => {
    const client = new TechnitiumClient({
      url: "https://dns.example.com:53443",
      user: "admin",
      token: "dummy",
      readonly: true,
      allowHttp: false,
      timeoutMs: 15_000,
    });
    const all = getAllTools(client);
    const ro = all.filter((t) => t.readonly);
    assert.equal(ro.length, 18);
    const names = new Set(ro.map((t) => t.definition.name));
    assert(!names.has("dns_delete_zone"));
    assert(!names.has("dns_set_settings"));
    assert(!names.has("dns_uninstall_app"));
  });
});
