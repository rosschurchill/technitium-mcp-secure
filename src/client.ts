import { Config } from "./config.js";
import { TechnitiumResponse } from "./types.js";
import { audit } from "./audit.js";

export const READONLY_ENDPOINTS: ReadonlySet<string> = new Set([
  "/api/dashboard/stats/get",
  "/api/settings/get",
  "/api/user/checkForUpdate",
  "/api/dnsClient/resolve",
  "/api/zones/list",
  "/api/zones/options/get",
  "/api/zones/export",
  "/api/zones/records/get",
  "/api/zones/dnssec/properties/get",
  "/api/zones/dnssec/viewDS",
  "/api/blocked/list",
  "/api/allowed/list",
  "/api/cache/list",
  "/api/logs/query",
  "/api/logs/list",
  "/api/logs/download",
  "/api/apps/list",
  "/api/apps/listStoreApps",
  "/api/apps/config/get",
]);

export class TechnitiumClient {
  #token: string | null = null;
  #staticToken: string | null = null;
  #password: string | null = null;
  private readonly baseUrl: string;
  private readonly user: string;
  public readonly readonly: boolean;
  private readonly timeoutMs: number;
  private authInFlight: Promise<void> | null = null;

  constructor(config: Config) {
    this.baseUrl = config.url;
    this.user = config.user;
    this.readonly = config.readonly;
    this.timeoutMs = config.timeoutMs;
    if (config.token) {
      this.#staticToken = config.token;
      this.#token = config.token;
    }
    if (config.password) {
      this.#password = config.password;
    }
  }

  private assertEndpointAllowed(endpoint: string): void {
    if (this.readonly && !READONLY_ENDPOINTS.has(endpoint)) {
      audit.logSecurity(
        "readonly_endpoint_blocked",
        `Blocked write endpoint ${endpoint} in read-only mode`
      );
      throw new Error(`Endpoint ${endpoint} is blocked in read-only mode`);
    }
  }

  private async authenticate(): Promise<void> {
    if (this.#staticToken) {
      this.#token = this.#staticToken;
      audit.logAuth("token_loaded", true);
      return;
    }

    if (!this.#password) {
      throw new Error("No token or password configured");
    }

    const body = new URLSearchParams({
      user: this.user,
      pass: this.#password,
    });

    const resp = await fetch(`${this.baseUrl}/api/user/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const data = (await resp.json()) as TechnitiumResponse;

    if (data.status !== "ok" || !data.response) {
      audit.logAuth("login", false, data.errorMessage);
      throw new Error("Authentication failed");
    }

    this.#token = data.response.token as string;
    audit.logAuth("login", true);
  }

  private async ensureAuth(): Promise<void> {
    if (this.#token) return;

    // Mutex: if auth is already in-flight, wait for it
    if (this.authInFlight) {
      await this.authInFlight;
      return;
    }

    this.authInFlight = this.authenticate().finally(() => {
      this.authInFlight = null;
    });
    await this.authInFlight;
  }

  async call(
    endpoint: string,
    params: Record<string, string> = {}
  ): Promise<TechnitiumResponse> {
    this.assertEndpointAllowed(endpoint);
    await this.ensureAuth();

    const result = await this.doCall(endpoint, params);

    if (result.status === "invalid-token") {
      this.#token = null;
      audit.logAuth("token_expired", false);
      await this.ensureAuth();
      return this.doCall(endpoint, params);
    }

    return result;
  }

  private async doCall(
    endpoint: string,
    params: Record<string, string>
  ): Promise<TechnitiumResponse> {
    const body = new URLSearchParams({
      ...params,
      token: this.#token!,
    });

    const resp = await fetch(`${this.baseUrl}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    return (await resp.json()) as TechnitiumResponse;
  }

  async callOrThrow(
    endpoint: string,
    params: Record<string, string> = {}
  ): Promise<Record<string, unknown>> {
    const result = await this.call(endpoint, params);

    if (result.status !== "ok") {
      throw new Error(
        result.errorMessage || `API error: ${result.status}`
      );
    }

    return result.response || {};
  }

  async callRawText(
    endpoint: string,
    params: Record<string, string> = {}
  ): Promise<string> {
    this.assertEndpointAllowed(endpoint);
    await this.ensureAuth();

    const body = new URLSearchParams({
      ...params,
      token: this.#token!,
    });

    const resp = await fetch(`${this.baseUrl}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const text = await resp.text();

    // Check if it's actually a JSON error response
    try {
      const json = JSON.parse(text) as TechnitiumResponse;
      if (json.status === "invalid-token") {
        this.#token = null;
        audit.logAuth("token_expired", false);
        await this.ensureAuth();
        const retryBody = new URLSearchParams({
          ...params,
          token: this.#token!,
        });
        const retryResp = await fetch(`${this.baseUrl}${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: retryBody.toString(),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        return retryResp.text();
      }
      if (json.status !== "ok") {
        throw new Error(json.errorMessage || `API error: ${json.status}`);
      }
    } catch (e) {
      if (e instanceof SyntaxError) {
        // Not JSON — this is the raw text response we want
        return text;
      }
      throw e;
    }

    return text;
  }

  async callRawTextGet(
    endpoint: string,
    params: Record<string, string> = {}
  ): Promise<string> {
    this.assertEndpointAllowed(endpoint);
    await this.ensureAuth();

    const qs = new URLSearchParams({
      ...params,
      token: this.#token!,
    });

    const resp = await fetch(`${this.baseUrl}${endpoint}?${qs.toString()}`, {
      method: "GET",
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const text = await resp.text();

    try {
      const json = JSON.parse(text) as TechnitiumResponse;
      if (json.status === "invalid-token") {
        this.#token = null;
        audit.logAuth("token_expired", false);
        await this.ensureAuth();
        const retryQs = new URLSearchParams({
          ...params,
          token: this.#token!,
        });
        const retryResp = await fetch(
          `${this.baseUrl}${endpoint}?${retryQs.toString()}`,
          { method: "GET", signal: AbortSignal.timeout(this.timeoutMs) }
        );
        return retryResp.text();
      }
      if (json.status !== "ok") {
        throw new Error(json.errorMessage || `API error: ${json.status}`);
      }
    } catch (e) {
      if (e instanceof SyntaxError) {
        return text;
      }
      throw e;
    }

    return text;
  }

  clearToken(): void {
    this.#token = null;
    this.#staticToken = null;
    this.#password = null;
  }
}
