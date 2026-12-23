import { TechnitiumClient } from "../client.js";
import { sanitizeError } from "../sanitize.js";
import { ToolEntry } from "../types.js";
import {
  validateIp,
  validateLogFileName,
  validateRecordType,
  validateStringLength,
} from "../validate.js";

const VALID_RESPONSE_CODES = [
  "NoError",
  "ServerFailure",
  "NxDomain",
  "Refused",
  "FormatError",
  "NotImplemented",
  "BADVERS",
] as const;

const VALID_RESPONSE_CODES_SET = new Set<string>(VALID_RESPONSE_CODES);

const VALID_RESPONSE_TYPES = [
  "Authoritative",
  "Recursive",
  "Cached",
  "Blocked",
  "UpstreamBlocked",
  "CacheBlocked",
] as const;

const VALID_RESPONSE_TYPES_SET = new Set<string>(VALID_RESPONSE_TYPES);

const VALID_QUERY_TYPES = [
  "A",
  "AAAA",
  "CNAME",
  "HTTPS",
  "SVCB",
  "MX",
  "NS",
  "PTR",
  "SOA",
  "SRV",
  "TXT",
  "CAA",
  "DS",
  "DNSKEY",
  "TLSA",
  "ANY",
] as const;

interface QueryLogEntry {
  timestamp?: string;
  clientIpAddress?: string;
  protocol?: string;
  responseType?: string;
  responseRtt?: number;
  rcode?: string;
  qname?: string;
  qtype?: string;
}

function topEntries(
  map: Map<string, number>,
  limit = 15
): Array<{ key: string; count: number }> {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }));
}

function getBaseDomain(qname: string): string {
  const clean = qname.toLowerCase().replace(/\.$/, "");
  const parts = clean.split(".");
  return parts.length >= 2 ? parts.slice(-2).join(".") : clean;
}

export function auditLogTools(client: TechnitiumClient): ToolEntry[] {
  let cachedQueryLogsApp: { name: string; classPath: string } | null = null;

  async function resolveQueryLogsApp(): Promise<{
    name: string;
    classPath: string;
  }> {
    if (cachedQueryLogsApp) return cachedQueryLogsApp;
    try {
      const appsData = (await client.callOrThrow("/api/apps/list")) as {
        apps?: Array<{
          name: string;
          dnsApps?: Array<{ classPath: string; isQueryLogs?: boolean }>;
        }>;
      };
      for (const app of appsData.apps ?? []) {
        const ql = app.dnsApps?.find((d) => d.isQueryLogs);
        if (ql) {
          cachedQueryLogsApp = { name: app.name, classPath: ql.classPath };
          return cachedQueryLogsApp;
        }
      }
    } catch {
      // Fallback below
    }
    return { name: "Query Logs (Sqlite)", classPath: "QueryLogsSqlite.App" };
  }

  return [
    {
      definition: {
        name: "dns_log_summary",
        description:
          "Aggregate and analyze recent DNS query logs in a single call. Auto-detects the installed Query Logs app (Sqlite, MySQL, PostgreSQL, or SQL Server) and returns counts by rcode/responseType/qtype, top clients, top domains & base domains, and RTT latency distribution.",
        inputSchema: {
          type: "object",
          properties: {
            hours: {
              type: "number",
              description: "Lookback window in hours (default: 24, max: 168)",
            },
            responseCode: {
              type: "string",
              enum: [...VALID_RESPONSE_CODES],
              description:
                "Optional filter by response code (e.g. ServerFailure, NxDomain, Refused)",
            },
            responseType: {
              type: "string",
              enum: [...VALID_RESPONSE_TYPES],
              description:
                "Optional filter by response type (e.g. Blocked, Recursive)",
            },
            queryType: {
              type: "string",
              enum: [...VALID_QUERY_TYPES],
              description: "Optional filter by DNS query type",
            },
            clientIp: {
              type: "string",
              description: "Optional filter by client IP address",
            },
            domainSuffix: {
              type: "string",
              description:
                "Optional post-filter keeping only queries equal to or under this domain suffix (e.g. 'example.com')",
            },
            excludeBlocked: {
              type: "boolean",
              description:
                "When true, excludes Blocked/UpstreamBlocked/CacheBlocked entries from aggregation (useful for NXDOMAIN leak scans)",
            },
            maxPages: {
              type: "number",
              description:
                "Max pages of 100 entries to scan (default: 5 = 500 entries, max: 10 = 1000 entries)",
            },
          },
        },
      },
      readonly: true,
      handler: async (args) => {
        const queryLogsApp = await resolveQueryLogsApp();
        const hours = Math.max(1, Math.min(Number(args.hours) || 24, 168));
        const maxPages = Math.max(1, Math.min(Number(args.maxPages) || 5, 10));
        const start = new Date(Date.now() - hours * 3600 * 1000).toISOString();

        const baseParams: Record<string, string> = {
          name: queryLogsApp.name,
          classPath: queryLogsApp.classPath,
          start,
          entriesPerPage: "100",
        };

        if (args.clientIp) {
          baseParams.clientIpAddress = validateIp(args.clientIp as string);
        }
        if (args.queryType) {
          baseParams.qtype = validateRecordType(args.queryType as string);
        }
        if (args.responseCode) {
          const code = args.responseCode as string;
          if (!VALID_RESPONSE_CODES_SET.has(code)) {
            throw new Error(`Invalid response code: ${code}`);
          }
          baseParams.rcode = code;
        }
        if (args.responseType) {
          const rt = args.responseType as string;
          if (!VALID_RESPONSE_TYPES_SET.has(rt)) {
            throw new Error(`Invalid response type: ${rt}`);
          }
          baseParams.responseType = rt;
        }

        const suffix = args.domainSuffix
          ? validateStringLength(
              args.domainSuffix as string,
              253,
              "domainSuffix"
            )
              .trim()
              .toLowerCase()
              .replace(/^\.+|\.+$/g, "")
          : null;
        const excludeBlocked = args.excludeBlocked === true;

        const fetched: QueryLogEntry[] = [];
        let totalMatchingInDb = 0;

        for (let page = 1; page <= maxPages; page++) {
          const data = (await client.callOrThrow("/api/logs/query", {
            ...baseParams,
            pageNumber: String(page),
          })) as { totalEntries?: number; entries?: QueryLogEntry[] };

          if (page === 1) {
            totalMatchingInDb = Number(data.totalEntries) || 0;
          }
          const pageEntries = data.entries ?? [];
          fetched.push(...pageEntries);
          if (pageEntries.length < 100) break;
        }

        const byRcode = new Map<string, number>();
        const byResponseType = new Map<string, number>();
        const byQtype = new Map<string, number>();
        const byClient = new Map<string, number>();
        const byDomain = new Map<string, number>();
        const byBaseDomain = new Map<string, number>();
        const rtts: number[] = [];
        const buckets = {
          "<1ms": 0,
          "1-10ms": 0,
          "10-50ms": 0,
          "50-100ms": 0,
          "100-300ms": 0,
          "300-1000ms": 0,
          ">=1000ms": 0,
        };

        let matched = 0;
        let newest: string | null = null;
        let oldest: string | null = null;

        for (const e of fetched) {
          const rt = e.responseType || "Unknown";
          if (
            excludeBlocked &&
            (rt === "Blocked" ||
              rt === "UpstreamBlocked" ||
              rt === "CacheBlocked")
          ) {
            continue;
          }

          const qname = (e.qname || "").toLowerCase().replace(/\.$/, "");
          if (suffix && qname !== suffix && !qname.endsWith(`.${suffix}`)) {
            continue;
          }

          matched++;
          if (e.timestamp) {
            if (!newest) newest = e.timestamp;
            oldest = e.timestamp;
          }

          const rcode = e.rcode || "Unknown";
          const qtype = e.qtype || "Unknown";
          const clientIp = e.clientIpAddress || "Unknown";

          byRcode.set(rcode, (byRcode.get(rcode) || 0) + 1);
          byResponseType.set(rt, (byResponseType.get(rt) || 0) + 1);
          byQtype.set(qtype, (byQtype.get(qtype) || 0) + 1);
          byClient.set(clientIp, (byClient.get(clientIp) || 0) + 1);
          if (qname) {
            const key = `${qname} (${qtype})`;
            byDomain.set(key, (byDomain.get(key) || 0) + 1);
            const base = getBaseDomain(qname);
            byBaseDomain.set(base, (byBaseDomain.get(base) || 0) + 1);
          }

          const rtt = Number(e.responseRtt ?? 0);
          if (!Number.isNaN(rtt)) {
            rtts.push(rtt);
            if (rtt < 1) buckets["<1ms"]++;
            else if (rtt < 10) buckets["1-10ms"]++;
            else if (rtt < 50) buckets["10-50ms"]++;
            else if (rtt < 100) buckets["50-100ms"]++;
            else if (rtt < 300) buckets["100-300ms"]++;
            else if (rtt < 1000) buckets["300-1000ms"]++;
            else buckets[">=1000ms"]++;
          }
        }

        rtts.sort((a, b) => a - b);
        const pct = (p: number) =>
          rtts.length > 0
            ? Number(
                rtts[
                  Math.min(rtts.length - 1, Math.floor((p / 100) * rtts.length))
                ].toFixed(2)
              )
            : 0;
        const avgRtt =
          rtts.length > 0
            ? Number(
                (rtts.reduce((acc, v) => acc + v, 0) / rtts.length).toFixed(2)
              )
            : 0;

        return JSON.stringify(
          {
            queryLogsApp: queryLogsApp.name,
            windowHours: hours,
            start,
            totalMatchingInDb,
            scannedEntries: fetched.length,
            matchedAfterPostFilters: matched,
            truncated: fetched.length < totalMatchingInDb,
            timeRange: { oldest, newest },
            byRcode: Object.fromEntries(byRcode),
            byResponseType: Object.fromEntries(byResponseType),
            byQtype: Object.fromEntries(
              [...byQtype.entries()].sort((a, b) => b[1] - a[1])
            ),
            latencyMs: {
              count: rtts.length,
              avg: avgRtt,
              p50: pct(50),
              p95: pct(95),
              max:
                rtts.length > 0
                  ? Number(rtts[rtts.length - 1].toFixed(2))
                  : 0,
              buckets,
            },
            topClients: topEntries(byClient),
            topBaseDomains: topEntries(byBaseDomain),
            topQueries: topEntries(byDomain),
          },
          null,
          2
        );
      },
    },
    {
      definition: {
        name: "dns_server_logs",
        description:
          "List Technitium text server log files or read the tail of a log file (with optional case-insensitive keyword filter like 'ERROR', 'Cluster', 'DNSSEC'). Useful for diagnosing server, cluster, and app errors.",
        inputSchema: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["list", "tail"],
              description:
                "'list' to list available log files, 'tail' to read recent lines (default: 'tail')",
            },
            fileName: {
              type: "string",
              description:
                "Log file name (e.g. '2026-12-22'). Omit in 'tail' mode to read the latest log file.",
            },
            lines: {
              type: "number",
              description:
                "Number of trailing lines to return in 'tail' mode (default: 50, max: 200)",
            },
            contains: {
              type: "string",
              description:
                "Optional case-insensitive substring filter applied before taking the tail",
            },
          },
        },
      },
      readonly: true,
      handler: async (args) => {
        const action = (args.action as string) || "tail";
        if (action !== "list" && action !== "tail") {
          throw new Error(`Invalid action: ${action}. Use 'list' or 'tail'.`);
        }

        const listData = (await client.callOrThrow("/api/logs/list")) as {
          logFiles?: Array<{ fileName: string; size: string }>;
        };
        const logFiles = listData.logFiles ?? [];

        if (action === "list") {
          return JSON.stringify({ count: logFiles.length, logFiles }, null, 2);
        }

        let targetFile: string;
        if (args.fileName) {
          targetFile = validateLogFileName(args.fileName as string);
        } else if (logFiles.length > 0) {
          targetFile = validateLogFileName(logFiles[0].fileName);
        } else {
          return JSON.stringify({ error: "No server log files found" }, null, 2);
        }

        const maxLines = Math.max(1, Math.min(Number(args.lines) || 50, 200));
        const filter = args.contains
          ? validateStringLength(
              args.contains as string,
              100,
              "contains"
            ).toLowerCase()
          : null;

        const raw = await client.callRawTextGet("/api/logs/download", {
          fileName: targetFile,
          limit: "0",
        });

        const allLines = raw.split(/\r?\n/).filter((l) => l.length > 0);
        const filtered = filter
          ? allLines.filter((l) => l.toLowerCase().includes(filter))
          : allLines;
        const tail = filtered.slice(-maxLines).map((l) => sanitizeError(l));

        return JSON.stringify(
          {
            fileName: targetFile,
            totalLines: allLines.length,
            matchedLines: filtered.length,
            returnedLines: tail.length,
            filter: filter ?? undefined,
            lines: tail,
          },
          null,
          2
        );
      },
    },
  ];
}
