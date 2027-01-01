// The practice run shown until a real coin is set: made-up trades, a made-up agent, and quick rules. Nothing here touches Solana.
export const QUICK = { maxMs: 40e3, perBuyMs: 1500, perSolMs: 2500, minBuy: 0.01, minBurn: 0.02, tube: 0.4, keyMs: 12e3, coolMs: 15e3, delayMs: [800, 4000] };
export function makePractice({ onTrade, onSnap, turn, view, rand = Math.random }) {
  let fees = 0.05, mc = 410, off = false, hush = 0, mate = 0, stray = Date.now() + 9e3, id = 0; const wallet = () => Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'[Math.floor(rand() * 55)]).join('') + '…' + String(1000 + Math.floor(rand() * 8999));
  const snap = () => onSnap({ stash: fees, mcSol: mc, mine: true, found: true });
  function one() { if (off) return; const t = Date.now(); if (t > hush) { if (rand() < 0.05) hush = t + 8e3 + rand() * 16e3; const buy = rand() < 0.55, sol = Math.max(0.02, rand() ** 3 * 2.4); mc = Math.max(90, mc * (1 + (buy ? 1 : -1) * sol * 0.012)); fees += sol * 0.006; onTrade({ buy, sol, tokens: 0, who: wallet(), mcSol: mc, at: t }); snap(); }
    const k = view().keys, n = k.filter(Boolean).length; if (n === 1 && !mate) { const mine = k.find(Boolean).who !== 'a visitor'; mate = rand() < (mine ? 0.75 : 0.15) ? t + 2000 + rand() * 6000 : t + 60e3; } if (!n) mate = 0; if (n === 1 && mate && t > mate) { mate = 0; turn('another visitor'); } if (!n && t > stray) { stray = t + 30e3 + rand() * 30e3; turn('a visitor'); }
    setTimeout(one, 250 + rand() * 1300).unref(); }
  return { loop() { snap(); one(); }, stop() { off = true; }, busy: () => false, holds: async () => Infinity, status: () => ({ practice: true }), async fire() { await new Promise((r) => setTimeout(r, 900)); const sol = fees, tokens = (sol / mc) * 1e9; fees = 0; snap(); return [{ sol, tokens, at: Date.now(), sig: 'practice-' + Date.now() + '-' + id++ }]; } };
}
