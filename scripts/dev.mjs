// Local preview: serves public/ and /shared on http://localhost:3000. The backend is the live Supabase function.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize } from 'node:path';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const PORT = Number(process.env.PORT || 3000);
createServer(async (req, res) => {
  let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/\\/g, '/');
  if (path.includes('..')) return res.writeHead(400).end();
  if (path === '/') path = '/index.html';
  const file = path.startsWith('/shared/') ? `..${path}` : `../public${path}`;
  try { const body = await readFile(new URL(file, import.meta.url)); res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }).end(body); }
  catch { res.writeHead(404).end('Not found'); }
}).listen(PORT, () => console.log(`GOATA GPT on http://localhost:${PORT}`));
