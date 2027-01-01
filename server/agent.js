// The live machine: watches the coin, keeps the tube's level, claims fees, and does the buying and burning.
import { connect, readSnap, places, tradesIn, claimSteps, buyBurnSteps, makeSender, settled, held, PublicKey, SOL } from './chain.js';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export function makeAgent({ url, cluster, key, mint, cfg, store, onTrade = () => {}, onSnap = () => {}, onLate = () => {}, log = () => {}, rand = Math.random, open = connect }) {
  const m = new PublicKey(mint), me = key.publicKey, at = places(m, me), want = { mint: m }; let conn = null, send = null, snap = null, err = '', last = null, mark = '', quiet = 0, queue = [], busy = false, spent = store.read('spend') || [], stop = false, okAt = 0;
  const today = () => { const t = Date.now(); spent = spent.filter((x) => t - x.at < 864e5); return spent.reduce((n, x) => n + x.sol, 0); };
  const free = (s) => Math.max(0, s.balance - cfg.reserve * SOL);
  async function look() { const s = readSnap(await conn.getMultipleAccountsInfo([at.agent, at.vault, at.curve, at.wsol, at.pool], 'confirmed'), me); snap = s; okAt = Date.now(); onSnap({ ...s, stash: Math.max(0, s.balance + s.unclaimed - cfg.reserve * SOL) / SOL }); return s; }
  async function start() { conn = await open(url, cluster); send = makeSender({ conn, key, priority: cfg.priority, log }); await pickUp(); await look(); }
  // A burn that was on its way when the server stopped is looked up, so the list stays complete and nothing is sent twice.
  async function pickUp() { const p = store.read('pending'); if (!p) return; log('checking a transaction from before the restart'); for (;;) { const r = await settled(conn, p.sig, p.last); if (r) { if (r === 'ok' && p.kind === 'burn') { spent.push({ at: p.at, sol: p.sol }); store.write('spend', spent); onLate(await result(p)); } break; } await wait(2500); } store.write('pending', null); }
  const result = async (p) => { let sol = p.sol; for (let i = 0; i < 4; i++) { const tx = await conn.getTransaction(p.sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }).catch(() => null); if (tx) { const t = tradesIn(tx, m).find((x) => x.buy && x.who === me.toBase58()); if (t) sol = t.sol; break; } await wait(1200); } return { sig: p.sig, sol, tokens: p.tokens, at: p.at, why: p.why }; };
  async function run(kind, steps, w, note) { let p; const sig = await send(steps, { ...want, kind, ...w }, (s, l) => { p = { sig: s, last: l, kind, at: Date.now(), ...note }; store.write('pending', p); }).catch((e) => { if (e.dead) store.write('pending', null); throw e; }); store.write('pending', null); return { ...p, sig }; }
  async function claim() { const s = snap; if (s.unclaimed < cfg.claimMin * SOL) return false; const r = await run('claim', await claimSteps(conn, m, me, s), {}, {}); log('claimed', (s.unclaimed / SOL).toFixed(5), 'SOL', r.sig); await look(); return true; }
  /** Empties the tube. Bigger amounts go in two or three uneven buys with short gaps, so they're harder to trade around. */
  async function fire(why) {
    while (busy) await wait(200); busy = true; const done = [];
    try {
      await look(); if (!snap.mine) throw new Error("This coin's creator fees don't go to the agent."); if (snap.unclaimed >= 0.002 * SOL) { const c = cfg.claimMin; cfg.claimMin = 0.002; try { await claim(); } finally { cfg.claimMin = c; } }
      let left = Math.min(free(snap), cfg.maxBurn * SOL, Math.max(0, cfg.dayCap - today()) * SOL); if (left < Math.min(cfg.minBurn * 0.5, 0.01) * SOL) throw new Error(cfg.dayCap - today() < 0.01 ? "Today's spending limit is used up." : 'There is nothing to burn yet.');
      const n = left > 0.3 * SOL ? 3 : left > 0.1 * SOL ? 2 : 1;
      for (let i = 0; i < n; i++) {
        if (stop) break; const lam = Math.floor(i === n - 1 ? left : (left / (n - i)) * (0.7 + rand() * 0.6)); left -= lam; const b = await buyBurnSteps(conn, m, me, lam), p = await run('burn', b.steps, { amount: b.amount, lamports: lam }, { sol: lam / SOL, tokens: Number(b.amount) / 1e6, why });
        spent.push({ at: Date.now(), sol: lam / SOL }); store.write('spend', spent); done.push(await result(p)); log('burned', (Number(b.amount) / 1e6).toFixed(0), 'coins for', (lam / SOL).toFixed(4), 'SOL', p.sig); if (i < n - 1) await wait(1500 + rand() * 5000);
      }
      return done;
    } catch (e) { throw Object.assign(e, { done }); } finally { busy = false; look().catch(() => {}); }
  }
  // New trades are only asked for when the price has moved, which keeps the RPC bill small.
  async function trades(first) {
    const where = snap.complete ? at.pool : at.curve, l = await conn.getSignaturesForAddress(where, { limit: first ? 12 : 60, ...(last && last.where === where.toBase58() ? { until: last.sig } : {}) }, 'confirmed');
    if (l.length) last = { where: where.toBase58(), sig: l[0].signature }; queue.push(...l.filter((x) => !x.err).reverse().map((x) => ({ sig: x.signature, at: (x.blockTime || Date.now() / 1000) * 1000, old: !!first, tries: 0 }))); if (queue.length > 120) queue = queue.slice(-120);
    const now = queue.splice(0, 30), got = []; for (let i = 0; i < now.length; i += 6) got.push(...(await Promise.all(now.slice(i, i + 6).map((q) => conn.getTransaction(q.sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }).catch(() => null)))));
    now.forEach((q, i) => { if (!got[i]) { if (++q.tries < 6) queue.push(q); return; } tradesIn(got[i], m).forEach((t) => onTrade({ ...t, sig: q.sig, at: q.at, old: q.old, own: t.who === me.toBase58() })); });
  }
  async function loop() {
    let first = true, claimAt = 0;
    while (!stop) {
      try { if (!conn) await start(); else if (!busy) await look(); err = '';
        const moved = snap.mark !== mark || snap.complete; if (snap.found && (first || moved || queue.length)) { const was = mark; mark = snap.mark; await trades(first).catch((e) => { mark = was; throw e; }); first = false; quiet = 0; } else quiet++;
        if (!busy && cfg.running() && snap.mine && Date.now() > claimAt && snap.unclaimed >= cfg.claimMin * SOL) { busy = true; claimAt = Date.now() + 8000; try { await claim(); } catch (e) { claimAt = Date.now() + 60e3; log('claim failed:', e.message); } finally { busy = false; } }
      } catch (e) { err = String(e.message || e).slice(0, 200); log('watching failed:', err); await wait(4000); }
      await wait(quiet > 120 ? cfg.pollMs * 2 : cfg.pollMs);
    }
  }
  return { loop, fire, stop() { stop = true; }, busy: () => busy, holds: (w) => held(conn, w, m), conn: () => conn, status: () => ({ err, okAt, balance: snap ? snap.balance / SOL : null, unclaimed: snap ? snap.unclaimed / SOL : null, found: snap ? snap.found : null, mine: snap ? snap.mine : null, complete: snap ? snap.complete : null, today: today(), dayCap: cfg.dayCap }) };
}
