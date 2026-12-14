// ══════════════════════════════════════════════════════════════════════
// Client IP resolution behind Nginx (+ optional Cloudflare)
// Express (trust proxy = 1) yields the address Nginx saw. When that is a
// Cloudflare edge, the visitor's address is in CF-Connecting-IP. The header
// is only trusted when the peer is really Cloudflare, so a client hitting
// the origin directly cannot spoof it to dodge rate limits.
// ══════════════════════════════════════════════════════════════════════

import net from 'net';
import { Request } from 'express';

// https://www.cloudflare.com/ips/ (extend with CLOUDFLARE_IP_RANGES, comma separated CIDRs)
const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
];

const cloudflare = new net.BlockList();
for (const cidr of [...CLOUDFLARE_RANGES, ...(process.env.CLOUDFLARE_IP_RANGES || '').split(',')]) {
  const [addr, prefix] = cidr.trim().split('/');
  if (!addr || !prefix) continue;
  const type = net.isIPv6(addr) ? 'ipv6' : net.isIPv4(addr) ? 'ipv4' : null;
  if (type) cloudflare.addSubnet(addr, parseInt(prefix, 10), type);
}

function normalize(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

export function isCloudflareIp(ip: string): boolean {
  const clean = normalize(ip);
  if (net.isIPv4(clean)) return cloudflare.check(clean, 'ipv4');
  if (net.isIPv6(clean)) return cloudflare.check(clean, 'ipv6');
  return false;
}

/** Best-effort real visitor IP. */
export function getClientIp(req: Request): string {
  const peer = normalize(String(req.ip || req.socket?.remoteAddress || ''));
  const cfHeader = req.headers['cf-connecting-ip'];
  if (typeof cfHeader === 'string' && peer && isCloudflareIp(peer)) {
    const candidate = normalize(cfHeader.trim());
    if (net.isIP(candidate)) return candidate;
  }
  return peer || 'unknown';
}
