const DOMAIN_RE = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)$/;
const IPV6_RE = /^(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$|^::$|^(?:[0-9a-fA-F]{1,4}:)*::(?:[0-9a-fA-F]{1,4}:)*[0-9a-fA-F]{1,4}$/;

export function validateDomain(domain: string): string {
  if (!domain || typeof domain !== "string") {
    throw new Error("Domain name is required");
  }
  const trimmed = domain.trim().toLowerCase();
  if (trimmed.length > 253) {
    throw new Error("Domain name exceeds maximum length of 253 characters");
  }
  if (!DOMAIN_RE.test(trimmed)) {
    throw new Error("Invalid domain name format");
  }
  return trimmed;
}

export function validateIp(ip: string): string {
  if (!ip || typeof ip !== "string") {
    throw new Error("IP address is required");
  }
  const trimmed = ip.trim();
  if (!IPV4_RE.test(trimmed) && !IPV6_RE.test(trimmed)) {
    throw new Error("Invalid IP address format");
  }
  return trimmed;
}

export function validateIpOrHostname(value: string): string {
  if (!value || typeof value !== "string") {
    throw new Error("Server address is required");
  }
  const trimmed = value.trim();
  if (IPV4_RE.test(trimmed) || IPV6_RE.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("https://")) {
    return trimmed;
  }
  if (DOMAIN_RE.test(trimmed) && trimmed.length <= 253) {
    return trimmed;
  }
  throw new Error("Invalid server address: must be IP, hostname, or https:// URL");
}

const VALID_RECORD_TYPES = new Set([
  "A", "AAAA", "CNAME", "HTTPS", "SVCB", "MX", "NS", "PTR", "SOA", "SRV",
  "TXT", "CAA", "DS", "DNSKEY", "TLSA", "SSHFP", "NAPTR", "APP", "FWD", "ANY",
]);

export function validateRecordType(type: string): string {
  if (!type || typeof type !== "string") {
    throw new Error("Record type is required");
  }
  const upper = type.trim().toUpperCase();
  if (!VALID_RECORD_TYPES.has(upper)) {
    throw new Error(`Invalid record type: ${upper}`);
  }
  return upper;
}

const VALID_PERIODS = new Set([
  "LastHour", "LastDay", "LastWeek", "LastMonth", "LastYear",
]);

export function validatePeriod(period: string): string {
  if (!VALID_PERIODS.has(period)) {
    throw new Error(`Invalid period: ${period}. Valid: ${[...VALID_PERIODS].join(", ")}`);
  }
  return period;
}

const VALID_PROTOCOLS = new Set(["Udp", "Tcp", "Tls", "Https", "Quic"]);

export function validateProtocol(protocol: string): string {
  if (!VALID_PROTOCOLS.has(protocol)) {
    throw new Error(`Invalid protocol: ${protocol}`);
  }
  return protocol;
}

const VALID_ZONE_TYPES = new Set(["Primary", "Secondary", "Stub", "Forwarder"]);

export function validateZoneType(type: string): string {
  if (!VALID_ZONE_TYPES.has(type)) {
    throw new Error(`Invalid zone type: ${type}`);
  }
  return type;
}

export function validateStringLength(value: string, maxLength: number, fieldName: string): string {
  if (typeof value !== "string") {
    throw new Error(`${fieldName} must be a string`);
  }
  if (value.length > maxLength) {
    throw new Error(`${fieldName} exceeds maximum length of ${maxLength}`);
  }
  return value;
}

export function validateIsoDate(value: string, fieldName: string): string {
  if (!value || typeof value !== "string") {
    throw new Error(`${fieldName} must be an ISO 8601 date string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > 40 || Number.isNaN(Date.parse(trimmed))) {
    throw new Error(`Invalid ISO 8601 date for ${fieldName}`);
  }
  return new Date(trimmed).toISOString();
}

const LOG_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;

export function validateLogFileName(fileName: string): string {
  if (!fileName || typeof fileName !== "string") {
    throw new Error("Log fileName is required");
  }
  const trimmed = fileName.trim();
  if (
    trimmed.length > 100 ||
    trimmed.includes("..") ||
    !LOG_FILENAME_RE.test(trimmed)
  ) {
    throw new Error("Invalid log fileName format");
  }
  return trimmed;
}
