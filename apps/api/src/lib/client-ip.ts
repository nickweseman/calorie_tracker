import type { FastifyRequest } from 'fastify';

/**
 * The real client address. Every request reaches us from cloudflared on
 * loopback, so the socket address is useless for rate limiting. Cloudflare's
 * CF-Connecting-IP is only believed when the peer is loopback (i.e. the
 * tunnel), so a direct client can't spoof it.
 */
export function clientIp(req: FastifyRequest): string {
  const peer = req.socket.remoteAddress ?? '';
  const loopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const cf = req.headers['cf-connecting-ip'];
  if (loopback && typeof cf === 'string' && cf.trim()) return cf.trim();
  return req.ip;
}
