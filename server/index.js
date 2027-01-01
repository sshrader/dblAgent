import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createHash, randomBytes } from 'node:crypto'; import { gzipSync } from 'node:zlib';
import { ROOT, DIR, env, num, SIG, isAddr, store, ip, host, sameSite, out, oops, body, many, admin, signed } from './web.js'; import { makeSwitch } from './switch.js'; import { makePractice, QUICK } from './practice.js'; import { makeDetails } from './coin.js'; import { readKey, checkLaunch, connect, PublicKey } from './chain.js'; import { makeAgent } from './agent.js';
const log = (...a) => console.log(new Date().toISOString(), ...a), MAIN = env('CLUSTER') === 'mainnet', NET = MAIN ? 'mainnet' : 'devnet', book = store('site-' + NET), PUB = path.join(ROOT, 'public');
const helius = /^[\w-]{20,}$/.test(env('HELIUS_API_KEY')) ? `https://${NET}.helius-rpc.com/?api-key=${env('HELIUS_API_KEY')}` : '', given = MAIN ? env('RPC_URL') : env('DEVNET_RPC_URL'), URL_RPC = /^https?:\/\//.test(given) ? given : helius || `https://api.${MAIN ? 'mainnet-beta' : 'devnet'}.solana.com`;
let key = null, keyErr = ''; try { key = readKey(env('AGENT_SECRET_KEY')); } catch (e) { keyErr = e.message; log(keyErr); } delete process.env.AGENT_SECRET_KEY; // read once, then gone from the settings this process can see
const hide = (s) => String(s).replace(/api-key=[\w-]+/g, 'api-key=…').replaceAll(URL_RPC, 'the RPC');
const LIMITS = { reserve: num('RESERVE_SOL', 0.05, 0.02, 5), maxBurn: num('MAX_BURN_SOL', 1, 0.01, 50), dayCap: num('DAILY_CAP_SOL', 10, 0.01, 1000), claimMin: num('CLAIM_MIN_SOL', 0.02, 0.005, 5), pollMs: num('POLL_SECONDS', 3, 2, 60) * 1000, priority: Math.round(num('PRIORITY_FEE', 100000, 0, 5e6)) };
const RULES = { maxMs: num('CLOCK_MINUTES', 10, 1, 1440) * 60e3, minBurn: num('MIN_BURN_SOL', 0.02, 0.01, 10), tube: Math.min(LIMITS.maxBurn, num('TUBE_SOL', 1, 0.02, 50)), keyMs: num('KEY_SECONDS', 30, 10, 300) * 1000, coolMs: num('KEY_COOLDOWN_MINUTES', 5, 0, 1440) * 60e3 }, KEY_MIN = num('KEY_MIN_TOKENS', 100000, 0, 1e9);

// ---- the machine: real once a coin is set, a practice run until then ----
let coin = null, box = null, agent = null, usd = 0, mcSol = null, trades = [];
const readCoin = () => { const s = book.read('coin'), ca = env('TOKEN_CA'); if (isAddr(ca)) return { name: env('TOKEN_NAME') || "Dead Man's Switch", symbol: env('TOKEN_SYMBOL').replace(/^\$/, '') || 'COIN', ...(s && s.mint === ca ? s : {}), mint: ca, fixed: true }; return s && isAddr(s.mint) ? s : null; };
const short = (a) => (isAddr(a) ? a.slice(0, 4) + '…' + a.slice(-4) : a.startsWith('v:') ? 'a visitor' : a);
function build() {
  if (agent) agent.stop(); coin = readCoin(); trades = []; mcSol = null; let live = null; const tell = () => push();
  const seen = (t) => { box.trade(t); if (t.mcSol) mcSol = t.mcSol; trades.unshift({ buy: t.buy, sol: t.sol, who: short(t.who), own: !!t.own, mc: t.mcSol || null, at: t.at }); trades = trades.slice(0, 14); if (!t.old) cast('trade', trades[0]); };
  if (!coin) { box = makeSwitch({ rules: QUICK, tell, log: () => {}, fire: (w) => live.fire(w) }); live = makePractice({ turn: (w) => box.turn(w), view: () => box.view(), onTrade: seen, onSnap: (s) => { box.setStash(s.stash); mcSol = s.mcSol; } }); agent = live; live.loop(); return; }
  const files = store('coin-' + coin.mint), me = files;
  // Real money waits for you to press Start on /admin. Devnet starts by itself.
  box = makeSwitch({ rules: RULES, paused: MAIN, saved: files.read('switch'), save: (v) => me.write('switch', v), tell, log: (...a) => log(...a.map(hide)), fire: (w) => { if (!live) throw new Error('AGENT_SECRET_KEY is missing.'); return live.fire(w); } });
  if (!key) { agent = null; box.pause(true); return; }
  live = makeAgent({ url: URL_RPC, cluster: NET, key, mint: coin.mint, cfg: { ...LIMITS, minBurn: RULES.minBurn, running: () => !box.view().phase.startsWith('paused') }, store: files, log: (...a) => log(...a.map(hide)), onTrade: (t) => { if (t.old) { trades.unshift({ buy: t.buy, sol: t.sol, who: short(t.who), own: !!t.own, mc: t.mcSol, at: t.at }); trades = trades.slice(0, 14); mcSol = t.mcSol; } else seen(t); }, onSnap: (s) => { box.setStash(s.stash); if (s.mcSol) mcSol = s.mcSol; }, onLate: (b) => box.record(b) });
  agent = live; live.loop();
}
const nice = (b) => ({ ...b, who: b.who ? b.who.map(short) : undefined, sig: String(b.sig).startsWith('practice') ? '' : b.sig });
function state() { const v = box.view(); return { ...v, keys: v.keys.map((k) => k && { ...k, who: short(k.who) }), burns: v.burns.slice(0, 25).map(nice), practice: !coin, blind: blind(), cluster: NET, coin: coin && { mint: coin.mint, name: coin.name, symbol: coin.symbol, img: coin.img || '' }, agent: key ? key.publicKey.toBase58() : '', keyMin: coin ? KEY_MIN : 0, mc: mcSol, usd, trades, watching: room.size, rules: { minutes: box.R.maxMs / 60e3, perBuy: box.R.perBuyMs / 1000, perSol: box.R.perSolMs / 1000, minBuy: box.R.minBuy, max: LIMITS.maxBurn, day: LIMITS.dayCap } }; }

// ---- everyone watching gets the same picture at the same moment ----
const room = new Set(), cast = (ev, d) => { const t = `event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`; for (const s of room) s.write(t); }; let due = null; const push = () => { if (!due) due = setTimeout(() => { due = null; cast('state', state()); }, 60); };
setInterval(() => cast('state', state()), 4000).unref(); // While the agent can't see Solana it can't see buys either, so the clock is held rather than run out unfairly.
const blind = () => { if (!coin || !agent) return false; const s = agent.status(); return Date.now() - (s.okAt || 0) > 30e3 && !agent.busy(); }; let ticked = Date.now();
setInterval(() => { const t = Date.now(), gap = t - ticked; ticked = t; try { if (blind()) return box.hold(gap); box.tick(); } catch (e) { log('tick failed:', e.message); } }, 250);
async function price() { try { const j = await (await fetch('https://api.dexscreener.com/tokens/v1/solana/So11111111111111111111111111111111111111112', { signal: AbortSignal.timeout(8000) })).json(), p = (j || []).filter((x) => x.baseToken && x.baseToken.symbol === 'SOL' && /^USD/.test(x.quoteToken.symbol)).sort((a, b) => (b.liquidity ? b.liquidity.usd : 0) - (a.liquidity ? a.liquidity.usd : 0))[0]; if (p && +p.priceUsd > 1) usd = +p.priceUsd; } catch (e) { /* the page shows SOL instead */ } }

// ---- holding a key: prove a wallet once, then turning is one tap ----
const asked = new Map(), inside = new Map(), words = (w, n) => `Dead Man's Switch\n\nSign in to hold a key. This is free and sends no transaction.\n\nWallet: ${w}\nCode: ${n}`;
setInterval(() => { const t = Date.now(); for (const m of [asked, inside]) for (const [k, v] of m) if (v.until < t) m.delete(k); }, 60e3).unref();
const KEYS = {
  async ask(q) { const w = String((await body(q)).wallet || ''); if (!isAddr(w)) throw oops(400, "That isn't a wallet."); if (asked.size > 5000) throw oops(503, 'Busy right now. Try again in a minute.'); const n = randomBytes(12).toString('hex'); asked.set(n, { w, until: Date.now() + 180e3 }); return { code: n, text: words(w, n) }; },
  async in(q) { const b = await body(q), a = asked.get(String(b.code)); asked.delete(String(b.code)); if (!a || a.until < Date.now()) throw oops(401, 'That took too long. Try again.'); if (!signed(a.w, words(a.w, String(b.code)), b.signature)) throw oops(401, "The signature didn't match."); const t = randomBytes(24).toString('hex'); inside.set(t, { w: a.w, until: Date.now() + 12 * 3600e3 }); return { pass: t }; },
  async turn(q) {
    const b = await body(q); if (!coin) { const r = box.turn('v:' + createHash('sha256').update(ip(q) + (q.headers['user-agent'] || '')).digest('hex').slice(0, 16)); if (r.error) throw oops(409, r.error); return r; }
    const who = inside.get(String(b.pass)); if (!who || who.until < Date.now()) throw oops(401, 'Connect your wallet first.'); const no = box.whyNot(who.w); if (no) throw oops(409, no); if (KEY_MIN > 0) { let n; try { n = await agent.holds(who.w); } catch (e) { throw oops(503, "Solana didn't answer. Try again."); } if (n < KEY_MIN) throw oops(403, `Key holders need at least ${KEY_MIN.toLocaleString('en-US')} $${coin.symbol}. This wallet has ${Math.floor(n).toLocaleString('en-US')}.`); }
    const r = box.turn(who.w); if (r.error) throw oops(409, r.error); return r;
  },
};

// ---- the office ----
const jobs = new Map();
const OFFICE = {
  async state() { const st = agent ? agent.status() : {}, warn = []; if (keyErr) warn.push(keyErr); else if (!key) warn.push("AGENT_SECRET_KEY isn't set in Railway, so the machine can't claim or burn."); if (!fs.existsSync('/data') && !env('DATA_DIR')) warn.push("There's no volume at /data. The burn list and this coin would be forgotten on every deploy."); if (MAIN && URL_RPC.includes('api.mainnet-beta')) warn.push('RPC_URL or HELIUS_API_KEY is missing. Solana’s public server is too slow for this.'); if (!env('PINATA_JWT')) warn.push("PINATA_JWT isn't set, so the coin's picture would live on this site only."); if (st.mine === false && st.found) warn.push("This coin's creator fees don't go to the agent. The machine can't run on it."); if (st.err) warn.push('The agent has trouble reading Solana: ' + hide(st.err)); let bal = st.balance; if (bal == null && key) { try { bal = (await (await connect(URL_RPC, NET)).getBalance(key.publicKey)) / 1e9; } catch (e) { warn.push("Solana didn't answer: " + hide(e.message)); } } if (key && bal != null && bal < LIMITS.reserve) warn.push(`The agent needs SOL for network fees. Send it ${(LIMITS.reserve - bal).toFixed(3)} SOL.`); return { net: NET, agent: key ? key.publicKey.toBase58() : '', balance: bal ?? null, unclaimed: st.unclaimed ?? null, today: st.today ?? 0, limits: LIMITS, rules: RULES, keyMin: KEY_MIN, warn, coin, phase: box.view().phase, url: host(this.q), maxBuy: 5 }; },
  async start() { if (!coin) throw oops(400, 'There is no coin yet.'); if (!key) throw oops(400, 'Set AGENT_SECRET_KEY first.'); const st = agent.status(); if (st.mine !== true) throw oops(400, "The agent hasn't confirmed that this coin pays it. Wait a few seconds."); box.pause(false); return {}; },
  async pause() { box.pause(true); return {}; }, async fire() { const r = box.fireNow(); if (r.error) throw oops(409, r.error); return r; },
  async details(q, b) { const d = await makeDetails(b, host(q)); jobs.set(d.id, d); return d; },
  async launched(q, b) { if (!key) throw oops(400, 'Set AGENT_SECRET_KEY first.'); if (!isAddr(b.mint) || !SIG.test(String(b.signature))) throw oops(400, 'Check the coin address and the transaction.'); const d = jobs.get(String(b.id)) || null; await checkLaunch(await connect(URL_RPC, NET), b.signature, new PublicKey(b.mint), key.publicKey, d && d.uri).catch((e) => { throw oops(422, hide(e.message)); }); book.write('coin', { mint: b.mint, signature: b.signature, name: d ? d.name : String(b.name || 'Coin').slice(0, 32), symbol: d ? d.symbol : String(b.symbol || 'COIN').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 10), img: d ? d.img : '', at: Date.now() }); build(); push(); return {}; },
  async forget() { if (coin && coin.fixed) throw oops(400, 'TOKEN_CA is set in Railway. Remove it there.'); book.write('coin', null); build(); push(); return {}; },
};
const RPC_OK = new Set(['getGenesisHash', 'getBalance', 'getAccountInfo', 'getMultipleAccounts', 'getLatestBlockhash', 'getBlockHeight', 'getSlot', 'simulateTransaction', 'sendTransaction', 'getSignatureStatuses', 'getMinimumBalanceForRentExemption', 'getEpochInfo']);
async function relay(q, s) { admin(q); const b = await body(q, 200e3); if (!RPC_OK.has(b.method)) throw oops(400, 'That call is not allowed.'); let r, t; try { r = await fetch(URL_RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: b.id ?? 1, method: b.method, params: Array.isArray(b.params) ? b.params : [] }), signal: AbortSignal.timeout(20000) }); t = await r.text(); } catch (e) { throw oops(502, "Solana didn't answer."); } out(s, r.status === 429 ? 429 : 200, t); }

// ---- pages and files ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg' }, files = new Map();
function file(q, s, f) { if (!files.has(f)) { const raw = fs.readFileSync(f); files.set(f, { raw, gz: /\.(js|css|svg)$/.test(f) ? gzipSync(raw) : null, tag: '"' + createHash('sha256').update(raw).digest('hex').slice(0, 20) + '"' }); } const a = files.get(f), t = TYPES[path.extname(f)], h = { ETag: a.tag, Vary: 'Accept-Encoding', 'Cache-Control': f.endsWith('.woff2') ? 'public, max-age=31536000, immutable' : 'no-cache' }; if (q.headers['if-none-match'] === a.tag) return out(s, 304, '', t, h); return a.gz && /gzip/.test(q.headers['accept-encoding'] || '') ? out(s, 200, a.gz, t, { ...h, 'Content-Encoding': 'gzip' }) : out(s, 200, a.raw, t, h); }
const home = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
const server = http.createServer(async (q, s) => {
  const p = new URL(q.url, 'http://x').pathname; let m;
  try {
    if (p === '/') return out(s, 200, home.replaceAll('{{HOST}}', host(q).replace(/[<>"&]/g, '')), TYPES['.html']); if (p === '/admin') return out(s, 200, fs.readFileSync(path.join(PUB, 'admin.html')), TYPES['.html'], { 'X-Robots-Tag': 'noindex' });
    if (p === '/api/health') return out(s, 200, { ok: true, net: NET, live: !!coin, phase: box.view().phase }); if (p === '/api/state') return out(s, 200, state());
    if (p === '/api/live') { if (room.size > 3000 || [...room].filter((x) => x.from === ip(q)).length >= 12) return out(s, 429, { error: 'Too many tabs.' }); s.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' }); s.from = ip(q); room.add(s); s.write(`retry: 3000\nevent: state\ndata: ${JSON.stringify(state())}\n\n`); q.on('close', () => room.delete(s)); return; }
    if ((m = /^\/(images|meta)\/([a-f0-9]{16})\.(png|json)$/.exec(p))) { const f = path.join(DIR, m[1], m[2] + '.' + m[3]); return fs.existsSync(f) ? out(s, 200, fs.readFileSync(f), m[3] === 'png' ? 'image/png' : 'application/json; charset=utf-8', { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' }) : out(s, 404, { error: 'Not here.' }); }
    if (p.startsWith('/api/')) {
      if (q.method !== 'POST') throw oops(405, 'Use POST.'); if (!sameSite(q)) throw oops(403, 'Wrong site.');
      if ((m = /^\/api\/key\/(\w+)$/.exec(p)) && Object.hasOwn(KEYS, m[1])) { if (many('key:' + ip(q), 40, 600e3)) throw oops(429, 'That is a lot of tries. Wait a few minutes.'); return out(s, 200, await KEYS[m[1]](q)); }
      if ((m = /^\/api\/admin\/(\w+)$/.exec(p)) && Object.hasOwn(OFFICE, m[1])) { admin(q); const b = await body(q, 2e6); return out(s, 200, { ok: true, ...(await OFFICE[m[1]].call({ q }, q, b)) }); }
      if (p === '/api/rpc/' + NET) return await relay(q, s); throw oops(404, 'Not here.');
    }
    if (p === '/launch.js') { const f = path.join(ROOT, 'dist', 'launch.js'); return fs.existsSync(f) ? file(q, s, f) : out(s, 404, 'Run npm run build.', 'text/plain'); }
    const f = path.normalize(path.join(PUB, p)); if (TYPES[path.extname(f)] && path.extname(f) !== '.html' && f.startsWith(PUB + path.sep) && fs.existsSync(f)) return file(q, s, f); return out(s, 404, 'Nothing here.', 'text/plain; charset=utf-8');
  } catch (e) { const known = typeof e.code === 'number'; if (!known) log('error', p, hide(e.message)); if (!s.headersSent) out(s, known ? e.code : 500, { error: known ? e.message : 'Something broke here. Try again.' }); }
});
build(); server.listen(env('PORT') || 3000, () => { log("Dead Man's Switch on", server.address().port, NET, coin ? coin.mint : 'practice run', key ? 'agent ' + key.publicKey.toBase58() : 'no agent key'); price(); setInterval(price, 300e3).unref(); });
for (const g of ['SIGTERM', 'SIGINT']) process.on(g, async () => { if (agent) agent.stop(); for (let i = 0; i < 40 && agent && agent.busy(); i++) await new Promise((r) => setTimeout(r, 200)); if (coin) box.keep(); process.exit(0); });
