import { BlockList, isIP } from "node:net";
import { redis } from "./redis.js";

const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const FAILURE_TTL_SECONDS = 30 * 60;
const nonPublicAddresses = new BlockList();
const countryNames = new Intl.DisplayNames(["zh-CN"], { type: "region" });

for (const [address, prefix, family] of [
  ["0.0.0.0", 8, "ipv4"], ["10.0.0.0", 8, "ipv4"], ["100.64.0.0", 10, "ipv4"],
  ["127.0.0.0", 8, "ipv4"], ["169.254.0.0", 16, "ipv4"], ["172.16.0.0", 12, "ipv4"],
  ["192.0.0.0", 24, "ipv4"], ["192.0.2.0", 24, "ipv4"], ["192.168.0.0", 16, "ipv4"],
  ["198.18.0.0", 15, "ipv4"], ["198.51.100.0", 24, "ipv4"], ["203.0.113.0", 24, "ipv4"],
  ["224.0.0.0", 4, "ipv4"], ["240.0.0.0", 4, "ipv4"],
  ["::", 128, "ipv6"], ["::1", 128, "ipv6"],
  ["100::", 64, "ipv6"], ["2001:db8::", 32, "ipv6"], ["fc00::", 7, "ipv6"],
  ["fe80::", 10, "ipv6"], ["ff00::", 8, "ipv6"]
] as const) {
  nonPublicAddresses.addSubnet(address, prefix, family);
}

function isPublicIp(ip: string) {
  const family = isIP(ip);
  return family !== 0 && !ip.toLowerCase().startsWith("::ffff:")
    && !nonPublicAddresses.check(ip, family === 4 ? "ipv4" : "ipv6");
}

type CountryLookup = { ip?: string; country?: string | null; city?: string | null; subdivision?: string | null };

function formatLocation(result: CountryLookup) {
  const code = String(result.country || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  const country = countryNames.of(code) || code;
  const parts = [country, result.subdivision, result.city].map((part) => String(part || "").trim()).filter(Boolean);
  return [...new Set(parts)].join(" ").slice(0, 120) || null;
}

export async function getIpLocations(ips: string[]) {
  const locations = new Map<string, string | null>();
  const publicIps = [...new Set(ips)].filter((ip) => {
    if (isPublicIp(ip)) return true;
    locations.set(ip, isIP(ip) ? "内网地址" : null);
    return false;
  });
  if (!publicIps.length) return locations;

  const cacheKeys = publicIps.map((ip) => `sm:ip-location:v1:${ip}`);
  let cached: Array<string | null>;
  try {
    cached = await redis.mget(...cacheKeys);
  } catch {
    return locations;
  }

  const misses = publicIps.filter((ip, index) => {
    if (cached[index] === null) return true;
    locations.set(ip, cached[index] || null);
    return false;
  });
  if (!misses.length) return locations;

  try {
    // One batch request per page keeps lookups out of the subscription request path.
    const response = await fetch("https://api.country.is/?fields=city,subdivision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(misses),
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) return locations;
    const data = await response.json() as CountryLookup[];
    if (!Array.isArray(data)) return locations;
    const byIp = new Map(data.map((result) => [result.ip, result]));
    const writes = redis.pipeline();
    for (const ip of misses) {
      const result = byIp.get(ip);
      const location = result ? formatLocation(result) : null;
      locations.set(ip, location);
      writes.set(`sm:ip-location:v1:${ip}`, location || "", "EX", location ? CACHE_TTL_SECONDS : FAILURE_TTL_SECONDS);
    }
    await writes.exec();
  } catch {
    // Geolocation is optional: provider or Redis failure must not hide log rows.
  }
  return locations;
}
