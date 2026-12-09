// Strict SSRF URL and Header Sanitization Guards for Backend Proxies

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;

  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && nums[2] === 0) return true; // 192.0.0.0/24
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrLocalHostname(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return true;
  }

  // Integer / hex / octal shorthand IP forms (e.g., 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true;
  }
  const dottedParts = host.split('.');
  if (dottedParts.length === 4 && dottedParts.every((p) => /^0\d+|^0x/i.test(p) || /^\d+$/.test(p))) {
    // Disallow octal/hex IPv4 components explicitly
    if (dottedParts.some((p) => (p.length > 1 && p.startsWith('0')) || /^0x/i.test(p))) {
      return true;
    }
    if (isPrivateIpv4(host)) return true;
  }

  // IPv6 loopback, unspecified, link-local, unique-local, IPv4-mapped
  if (host.includes(':')) {
    if (host === '::' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
    const v4Mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (v4Mapped && isPrivateIpv4(v4Mapped[1])) return true;
  }

  return false;
}

export function validateExternalHttpUrl(rawUrl: string): URL {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('URL is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS URLs are allowed.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Embedded credentials in URLs are not allowed.');
  }

  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error('Private, loopback, or internal network hostnames cannot be fetched.');
  }

  return parsed;
}

export function sanitizeOutgoingHeaders(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return out;
  }

  const forbidden = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'cookie']);
  for (const [rawKey, rawVal] of Object.entries(input as Record<string, unknown>)) {
    const key = String(rawKey).trim();
    if (!key || !/^[A-Za-z0-9-]+$/.test(key)) continue;
    if (forbidden.has(key.toLowerCase())) continue;

    const val = String(rawVal ?? '');
    if (/[\r\n]/.test(val)) {
      throw new Error(`Invalid newline character in header "${key}".`);
    }
    out[key] = val;
  }
  return out;
}

export async function fetchWithSsrfProtection(
  rawUrl: string,
  init: RequestInit,
  maxRedirects = 3
): Promise<Response> {
  let currentUrl = validateExternalHttpUrl(rawUrl);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const resp = await fetch(currentUrl.toString(), {
      ...init,
      redirect: 'manual',
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location) {
        return resp;
      }
      const nextUrl = new URL(location, currentUrl);
      currentUrl = validateExternalHttpUrl(nextUrl.toString());
      continue;
    }

    return resp;
  }

  throw new Error('Too many HTTP redirects.');
}
