import { TechnitiumClient } from "../client.js";
import { ToolEntry } from "../types.js";
import { validatePeriod } from "../validate.js";

export function dashboardTools(client: TechnitiumClient): ToolEntry[] {
  return [
    {
      definition: {
        name: "dns_get_stats",
        description:
          "Get DNS query statistics for a time period. Returns total queries, cached, blocked, failure counts, plus top clients, top domains, and top blocked domains.",
        inputSchema: {
          type: "object",
          properties: {
            period: {
              type: "string",
              enum: [
                "LastHour",
                "LastDay",
                "LastWeek",
                "LastMonth",
                "LastYear",
              ],
              description: "Time period for stats (default: LastDay)",
            },
          },
        },
      },
      readonly: true,
      handler: async (args) => {
        const period = args.period
          ? validatePeriod(args.period as string)
          : "LastDay";
        const data = await client.callOrThrow("/api/dashboard/stats/get", {
          type: period,
        });
        const stats = data.stats as Record<string, unknown>;
        const topClients = data.topClients as unknown[];
        const topDomains = data.topDomains as unknown[];
        const topBlocked = data.topBlockedDomains as unknown[];

        return JSON.stringify(
          { stats, topClients, topDomains, topBlockedDomains: topBlocked },
          null,
          2
        );
      },
    },
    {
      definition: {
        name: "dns_health_check",
        description:
          "Quick health check of the DNS server. Returns version, uptime, cluster status, cache utilization, zones/blocklist counts, forwarder config, blocking status, and last hour stats.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      readonly: true,
      handler: async () => {
        const [settings, stats] = await Promise.all([
          client.callOrThrow("/api/settings/get"),
          client.callOrThrow("/api/dashboard/stats/get", {
            type: "LastHour",
          }),
        ]);

        const s = stats.stats as Record<string, number>;
        const totalQueries = s.totalQueries || 0;
        const failures = s.totalServerFailure || 0;
        const failureRate =
          totalQueries > 0
            ? ((failures / totalQueries) * 100).toFixed(2)
            : "0.00";

        const rawNodes = Array.isArray(settings.clusterNodes)
          ? (settings.clusterNodes as Array<Record<string, unknown>>)
          : [];
        const clusterNodes = rawNodes.map((n) => ({
          name: n.name,
          type: n.type,
          state: n.state,
          version: n.version,
          upSince: n.upSince,
          ...(n.lastSeen ? { lastSeen: n.lastSeen } : {}),
          ...(n.configLastSynced ? { configLastSynced: n.configLastSynced } : {}),
        }));

        const cachedEntries = s.cachedEntries || 0;
        const cacheMax = Number(settings.cacheMaximumEntries) || 0;
        const cacheUsagePct =
          cacheMax > 0 ? `${((cachedEntries / cacheMax) * 100).toFixed(1)}%` : null;

        return JSON.stringify(
          {
            version: settings.version,
            uptimestamp: settings.uptimestamp,
            dnsServerDomain: settings.dnsServerDomain,
            cluster: {
              initialized: Boolean(settings.clusterInitialized),
              domain: settings.clusterDomain ?? null,
              nodes: clusterNodes,
            },
            forwarders: settings.forwarders,
            forwarderProtocol: settings.forwarderProtocol,
            dnssecValidation: settings.dnssecValidation,
            enableBlocking: settings.enableBlocking,
            zones: s.zones || 0,
            blockListZones: s.blockListZones || 0,
            cache: {
              entries: cachedEntries,
              maximumEntries: cacheMax,
              usage: cacheUsagePct,
            },
            lastHour: {
              totalQueries,
              noError: s.totalNoError || 0,
              nxDomain: s.totalNxDomain || 0,
              serverFailures: failures,
              refused: s.totalRefused || 0,
              failureRate: `${failureRate}%`,
              blocked: s.totalBlocked || 0,
              cached: s.totalCached || 0,
              dropped: s.totalDropped || 0,
            },
          },
          null,
          2
        );
      },
    },
    {
      definition: {
        name: "dns_check_update",
        description:
          "Check if a newer version of Technitium DNS Server is available.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      readonly: true,
      handler: async () => {
        const data = await client.callOrThrow("/api/user/checkForUpdate");
        return JSON.stringify(data, null, 2);
      },
    },
  ];
}
