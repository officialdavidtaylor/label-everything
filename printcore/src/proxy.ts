import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline } from 'node:stream/promises';

export async function proxyApp(req: IncomingMessage, res: ServerResponse, upstream: URL) {
  const path = req.url ?? '/app/';
  const request = upstream.protocol === 'https:' ? httpsRequest : httpRequest;
  await new Promise<void>((resolve, reject) => {
    const proxy = request(upstream, {
      path,
      method: req.method,
      headers: {
        'accept-encoding': req.headers['accept-encoding'] ?? 'identity',
        ...(req.headers['if-none-match'] && { 'if-none-match': req.headers['if-none-match'] }),
        ...(req.headers['if-modified-since'] && { 'if-modified-since': req.headers['if-modified-since'] }),
      },
    }, (response) => {
      const headers = { 'x-content-type-options': 'nosniff' } as Record<string, string | string[]>;
      for (const name of ['cache-control', 'content-encoding', 'content-length', 'content-type', 'etag',
        'last-modified', 'vary', 'content-security-policy', 'referrer-policy', 'service-worker-allowed']) {
        const value = response.headers[name];
        if (value !== undefined) headers[name] = value;
      }
      res.writeHead(response.statusCode ?? 502, headers);
      void pipeline(response, res).then(resolve, reject);
    });
    proxy.setTimeout(10_000, () => proxy.destroy(new Error('PWA upstream timed out')));
    proxy.on('error', reject);
    res.once('close', () => proxy.destroy());
    proxy.end();
  });
}
