import {lookup} from 'node:dns/promises';
import {request} from 'node:https';
import {isIP} from 'node:net';
export function webhookUrl(raw: string): URL {
  const u = new URL(raw);
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.hash ||
    (u.port && u.port !== '443') ||
    raw.length > 2048 ||
    u.hostname.endsWith('.local') ||
    u.hostname === 'localhost' ||
    u.hostname.startsWith('[') ||
    (isIP(u.hostname) && !publicIPv4(u.hostname))
  )
    throw Error('webhook.destination');
  return u;
}
/** IPv4 egress only in v1. Reject private, loopback, link-local, documentation and reserved ranges. */
export function publicIPv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a = 0, b = 0, c = 0] = ip.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 2) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}
export async function sendWebhookRequest(
  url: string,
  headers: Record<string, string | number>,
  body: string,
  check?: 'discord' | 'telegram',
): Promise<number> {
  const u = webhookUrl(url);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const addresses = await Promise.race([
    lookup(u.hostname, {family: 4, all: true}),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('webhook.timeout')), 5000);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
  if (!addresses.length || addresses.some(a => !publicIPv4(a.address))) throw Error('webhook.destination');
  const address = addresses[0]!.address;
  return new Promise((resolve, reject) => {
    const req = request(
      u,
      {
        method: 'POST',
        agent: false,
        family: 4,
        servername: u.hostname,
        lookup: (_host, _options, callback) => callback(null, address, 4),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'Pactaris-Webhook/1',
          ...headers,
        },
      },
      response => {
        const code = response.statusCode ?? 500;
        if (!check || code < 200 || code >= 300) {
          response.destroy();
          resolve(code);
          return;
        }
        let bytes = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 65536) {
            response.destroy();
            resolve(502);
          } else chunks.push(chunk);
        });
        response.once('error', reject);
        response.once('end', () => {
          try {
            const x = JSON.parse(Buffer.concat(chunks).toString()) as {ok?: boolean; id?: string};
            resolve((check === 'telegram' ? x.ok === true : typeof x.id === 'string') ? code : 502);
          } catch {
            resolve(502);
          }
        });
      },
    );
    const timeout = setTimeout(() => req.destroy(Error('webhook.timeout')), 5000);
    req.once('close', () => clearTimeout(timeout));
    req.once('error', reject);
    req.end(body);
  });
}
