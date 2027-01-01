// The rules, with no blockchain in them: the clock, the two keys, and when the tube goes off.
// Time and luck are passed in, so the tests can control both.
export const RULES = {
  maxMs: 10 * 60e3, // the most time the clock can hold
  perBuyMs: 30e3, perSolMs: 60e3, // what one buy adds: a fixed part, plus a part for its size
  minBuy: 0.01, // smaller buys don't count, in SOL
  minBurn: 0.02, // nothing goes off with less than this in the tube
  tube: 1, // a full tube goes off by itself
  keyMs: 30e3, coolMs: 5 * 60e3, // how long one key stays turned, and how long both stay locked after any burn
  delayMs: [5e3, 60e3], // the surprise between "armed" and the drop
  retryMs: [30e3, 5 * 60e3],
};
const PHASES = { paused: 'paused', firing: 'firing', armed: 'armed', waiting: 'waiting', ticking: 'ticking' };

export function makeSwitch({ rules = {}, now = Date.now, rand = Math.random, fire, saved = null, save = () => {}, tell = () => {}, log = () => {}, paused = false }) {
  const R = { ...RULES, ...rules }, t0 = now();
  const S = { zeroAt: t0 + R.maxMs, left: null, paused, burns: [], totals: { sol: 0, tokens: 0, count: 0 }, ...(saved || {}) };
  // After a restart nobody could have bought in time, so the clock gets at least a minute.
  if (saved && !S.paused) S.zeroAt = Math.max(S.zeroAt, t0 + Math.min(60e3, R.maxMs));
  if (S.paused && S.left == null) S.left = R.maxMs;
  let stash = 0, armedAt = 0, reason = '', firing = false, coolUntil = 0, retryAt = 0, fails = 0, keys = [null, null];
  const keep = () => save({ zeroAt: S.zeroAt, left: S.left, paused: S.paused, burns: S.burns.slice(0, 200), totals: S.totals });
  const ready = () => stash >= R.minBurn;
  const phase = () => (firing ? PHASES.firing : S.paused ? PHASES.paused : armedAt ? PHASES.armed : now() >= S.zeroAt ? PHASES.waiting : PHASES.ticking);

  function trade({ buy, sol, own }) {
    // The agent's own buys never wind the clock, or it would keep itself from ever going off.
    if (own || !buy || sol < R.minBuy || firing || armedAt) return false;
    const add = R.perBuyMs + sol * R.perSolMs;
    if (S.paused) S.left = Math.min(R.maxMs, S.left + add);
    else S.zeroAt = Math.min(now() + R.maxMs, Math.max(S.zeroAt, now()) + add);
    return true;
  }
  function expire() { const t = now(); let gone = false; keys = keys.map((k) => { if (k && k.until <= t) { gone = true; return null; } return k; }); if (gone) tell('keys'); }
  function whyNot(who) {
    if (S.paused) return 'The machine is paused.';
    if (firing || armedAt) return 'It is already going off.';
    if (now() < coolUntil) return `Both keys are locked for ${Math.ceil((coolUntil - now()) / 1000)} more seconds.`;
    if (now() < retryAt) return 'The agent is trying again. Give it a minute.';
    if (!ready()) return `The tube needs at least ${R.minBurn} SOL first.`;
    if (who && keys.some((k) => k && k.who === who)) return 'You already turned a key. It takes somebody else to turn the other one.';
    return '';
  }
  function turn(who) {
    expire(); const no = whyNot(who); if (no) return { error: no };
    const i = keys[0] ? 1 : 0; keys[i] = { who, until: now() + R.keyMs }; tell('keys');
    if (keys[1 - i]) { go('keys'); return { key: i + 1, fired: true }; }
    return { key: i + 1, fired: false };
  }
  function tick() {
    if (firing) return; expire(); if (S.paused || now() < retryAt) return;
    if (armedAt) { if (now() >= armedAt) go(reason); return; }
    const why = stash >= R.tube ? 'full' : now() >= S.zeroAt && ready() ? 'quiet' : ''; if (!why) return;
    reason = why; armedAt = now() + R.delayMs[0] + rand() * (R.delayMs[1] - R.delayMs[0]); tell('armed');
  }
  async function go(why) {
    const who = keys.filter(Boolean).map((k) => k.who); firing = true; armedAt = 0; keys = [null, null]; tell('firing');
    let done = [], err = null; try { done = (await fire(why)) || []; } catch (e) { err = e; done = e.done || []; }
    for (const b of done) add({ ...b, why, who: why === 'keys' ? who : undefined });
    firing = false;
    if (done.length) { fails = 0; retryAt = 0; S.zeroAt = now() + R.maxMs; coolUntil = now() + R.coolMs; }
    else { fails++; retryAt = now() + Math.min(R.retryMs[1], R.retryMs[0] * 2 ** (fails - 1)); }
    if (err) log('burn stopped:', err.message);
    if (S.paused) S.left = R.maxMs;
    keep(); tell(done.length ? 'burned' : 'failed');
  }
  function add(b) { if (b.sig && S.burns.some((x) => x.sig === b.sig)) return false; S.burns.unshift(b); S.totals.sol += b.sol; S.totals.tokens += b.tokens; S.totals.count++; return true; }
  return {
    R, trade, turn, tick, phase, whyNot,
    setStash(v) { stash = v; }, record(b) { if (add(b)) { keep(); tell('burned'); } },
    pause(on) { if (on === S.paused) return; if (on) { S.left = Math.max(0, S.zeroAt - now()); S.paused = true; armedAt = 0; keys = [null, null]; } else { S.paused = false; S.zeroAt = now() + Math.max(60e3, S.left || 0); S.left = null; retryAt = 0; fails = 0; } keep(); tell('paused'); },
    fireNow() { const no = whyNot(); if (no) return { error: no }; go('team'); return { ok: true }; },
    keep, hold(ms) { if (!S.paused) S.zeroAt += ms; if (armedAt) armedAt += ms; },
    view() { const t = now(); return { phase: phase(), leftMs: S.paused ? S.left : Math.max(0, S.zeroAt - t), maxMs: R.maxMs, stash, tube: R.tube, minBurn: R.minBurn, keyMs: R.keyMs, keys: keys.map((k) => (k && k.until > t ? { who: k.who, leftMs: k.until - t } : null)), coolMs: Math.max(0, coolUntil - t), retrying: t < retryAt, totals: S.totals, burns: S.burns.slice(0, 40) }; },
  };
}
