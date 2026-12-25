// The processor, Data API and ESPN for the iPhone print check: committed captures only (astro/test/fixtures), no secrets.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
const fx = process.argv[2];
const cfb = gunzipSync(readFileSync(`${fx}/game-401752696.json.gz`));
// the page's first read is ESPN's copy of the header, which the processor passes on unchanged
const espn = JSON.stringify({ gamepackageJSON: { header: JSON.parse(cfb).header } });
const mbb = JSON.parse(readFileSync(`${fx}/mbb/game_401820775_api.json`, 'utf8'));
const league = JSON.parse(readFileSync(`${fx}/mbb/dashboards/league_context_2026.json`, 'utf8'));
mbb.shot_league_context = Array.isArray(league) ? league : league.data ?? league.rows;
createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'application/json');
  const table = pathname.match(/^\/v1\/mbb\/(\w+)$/)?.[1];
  const hit = pathname === '/cfb/401752696/process' ? cfb
    : pathname === '/core/college-football/playbyplay' && searchParams.get('gameId') === '401752696' ? espn
    : table && mbb[table] ? JSON.stringify({ data: mbb[table] }) : null;
  console.log(new Date().toISOString().slice(11, 23), hit ? 'HIT ' : 'miss', req.method, req.url.slice(0, 200));
  if (hit) return res.end(hit);
  if (pathname.startsWith('/v1/')) return res.end('{"data":[]}');
  res.statusCode = 404; res.end('{}');
}).listen(5177, '127.0.0.1');
