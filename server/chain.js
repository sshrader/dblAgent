// Everything that touches Solana: reading the coin, and building, checking and sending the agent's own transactions.
import { createRequire } from 'node:module';
const need = createRequire(import.meta.url);
const W = need('@solana/web3.js'), T = need('@solana/spl-token'), P = need('@pump-fun/pump-sdk'), A = need('@pump-fun/pump-sdk/swap'), BN = need('bn.js'), b58 = need('bs58');
const { PublicKey, Keypair, ComputeBudgetProgram: CB, SystemProgram } = W, { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } = T, { PUMP_SDK, OnlinePumpSdk } = P, { PUMP_AMM_SDK, OnlinePumpAmmSdk } = A;
export const SOL = 1e9, RENT_FLOOR = 890880; // lamports an empty fee vault keeps
export { Keypair, PublicKey };
const GENESIS = { mainnet: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const big = (v) => BigInt(v.toString());

/** Reads the agent's key: a Phantom export (base58), or a JSON list of 64 numbers. Errors never repeat what was given. */
export function readKey(raw) {
  const s = String(raw || '').trim(); if (!s) return null;
  try { const b = s[0] === '[' ? Uint8Array.from(JSON.parse(s)) : b58.decode(s); if (b.length !== 64) throw 0; return Keypair.fromSecretKey(Uint8Array.from(b)); } catch (e) { throw new Error("AGENT_SECRET_KEY can't be read. It should be the private key Phantom exports."); }
}

// ---- reading ----
export const places = (mint, agent) => ({ agent, vault: P.creatorVaultPda(agent), curve: P.bondingCurvePda(mint), wsol: T.getAssociatedTokenAddressSync(NATIVE_MINT, P.ammCreatorVaultPda(agent), true, TOKEN_PROGRAM_ID), pool: P.canonicalPumpPoolPda(mint) });
// Newer pools keep the creator's fee on the pool itself until somebody sweeps it.
const poolFee = (info) => { const d = info && Buffer.from(info.data); return d && d.length >= 287 ? { n: Number(d.readBigUInt64LE(279)), who: new PublicKey(d.subarray(211, 243)) } : null; };
export function readSnap([me, vault, curveInfo, wsol, pool], agent) {
  const curve = curveInfo ? PUMP_SDK.decodeBondingCurve(curveInfo) : null, pf = poolFee(pool);
  const inVault = vault ? Math.max(0, vault.lamports - RENT_FLOOR) : 0, onCurve = curve && curve.creator.equals(agent) ? Number((curve.creatorFee || 0).toString()) : 0, onPool = pf && pf.who.equals(agent) ? pf.n : 0;
  const inAmm = wsol && wsol.owner.equals(TOKEN_PROGRAM_ID) && wsol.data.length >= 72 ? Number(Buffer.from(wsol.data).readBigUInt64LE(64)) : 0;
  const live = curve && !curve.complete && !curve.virtualTokenReserves.isZero();
  return { balance: me ? me.lamports : 0, onCurve, onPool, unclaimed: inVault + onCurve + onPool + inAmm, curve, found: !!curve, complete: !!(curve && curve.complete), pool: !!pool, mine: !!(curve && curve.creator.equals(agent)), creator: curve ? curve.creator.toBase58() : '', mark: curve ? `${curve.virtualQuoteReserves}:${curve.virtualTokenReserves}:${curve.complete}` : '', mcSol: live ? (Number(curve.virtualQuoteReserves) / Number(curve.virtualTokenReserves)) * Number(curve.tokenTotalSupply) / SOL : null };
}

const disc = { curve: [189, 219, 127, 211, 78, 230, 97, 238], buy: [103, 244, 82, 31, 44, 245, 119, 119], sell: [62, 47, 55, 10, 165, 3, 220, 42] }, same = (d, x) => x.every((b, i) => d[i] === b);
/** The trades of this coin inside one transaction. pump.fun writes them as events in the inner instructions. */
export function tradesIn(tx, mint) {
  if (!tx || !tx.meta || tx.meta.err) return []; const out = [], pool = P.canonicalPumpPoolPda(mint);
  const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses });
  for (const g of tx.meta.innerInstructions || []) for (const ix of g.instructions) {
    const pid = keys.get(ix.programIdIndex); if (!pid || !(pid.equals(P.PUMP_PROGRAM_ID) || pid.equals(P.PUMP_AMM_PROGRAM_ID))) continue;
    let d; try { d = Buffer.from(b58.decode(ix.data)).subarray(8); } catch (e) { continue; } if (d.length < 40) continue;
    try {
      if (same(d, disc.curve)) { const e = PUMP_SDK.decodeTradeEventBc(d.subarray(8)); if (!e.mint.equals(mint)) continue; const sol = Number(e.solAmount.isZero() ? e.quoteAmount : e.solAmount), vq = Number(e.virtualSolReserves.isZero() ? e.virtualQuoteReserves : e.virtualSolReserves); out.push({ buy: e.isBuy, sol: sol / SOL, tokens: Number(e.tokenAmount) / 1e6, who: e.user.toBase58(), mcSol: (vq / Number(e.virtualTokenReserves)) * 1e6 }); }
      else if (pid.equals(P.PUMP_AMM_PROGRAM_ID) && same(d, disc.buy)) { const e = PUMP_SDK.decodeBuyEventAmm(d.subarray(8)); if (!e.pool.equals(pool)) continue; out.push({ buy: true, sol: Number(e.userQuoteAmountIn) / SOL, tokens: Number(e.baseAmountOut) / 1e6, who: e.user.toBase58(), mcSol: ((Number(e.poolQuoteTokenReserves) + Number(e.virtualQuoteReserves || 0)) / Number(e.poolBaseTokenReserves)) * 1e6 }); }
      else if (pid.equals(P.PUMP_AMM_PROGRAM_ID) && same(d, disc.sell)) { const e = PUMP_SDK.decodeSellEventAmm(d.subarray(8)); if (!e.pool.equals(pool)) continue; out.push({ buy: false, sol: Number(e.userQuoteAmountOut) / SOL, tokens: Number(e.baseAmountIn) / 1e6, who: e.user.toBase58(), mcSol: ((Number(e.poolQuoteTokenReserves) + Number(e.virtualQuoteReserves || 0)) / Number(e.poolBaseTokenReserves)) * 1e6 }); }
    } catch (e) { /* an event this version can't read is skipped */ }
  }
  return out;
}

// ---- building ----
export async function claimSteps(conn, mint, agent, snap) {
  const q = { payer: agent, mint, quoteMint: NATIVE_MINT, quoteTokenProgram: TOKEN_PROGRAM_ID }, out = [];
  if (snap.onCurve > 0) out.push(await PUMP_SDK.sweepCreatorFeeInstruction({ ...q, creator: agent }));
  if (snap.onPool > 0) out.push(await PUMP_SDK.sweepPoolCreatorFeeInstruction({ ...q, coinCreator: agent }));
  out.push(...(await new OnlinePumpSdk(conn).collectCoinCreatorFeeInstructions(agent, agent))); return out;
}
const burnStep = (mint, agent, amount, program) => T.createBurnCheckedInstruction(T.getAssociatedTokenAddressSync(mint, agent, true, program), mint, agent, big(amount), 6, [], program);
const SLIP = 3; // percent
/** Buys with at most `lamports` and burns exactly what was bought, in one transaction. Either both happen or neither. */
export async function buyBurnSteps(conn, mint, agent, lamports) {
  const online = new OnlinePumpSdk(conn), budget = new BN(Math.floor((lamports * 100) / (100 + SLIP)));
  const program = (await conn.getAccountInfo(mint)).owner; if (!program.equals(TOKEN_PROGRAM_ID) && !program.equals(TOKEN_2022_PROGRAM_ID)) throw new Error('That address is not a coin.');
  const st = await online.fetchBuyState(mint, agent, program); let amount, steps;
  if (!st.bondingCurve.complete) {
    const [global, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig().catch(() => null)]);
    amount = P.getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: st.bondingCurve.tokenTotalSupply, bondingCurve: st.bondingCurve, amount: budget, quoteMint: NATIVE_MINT }); if (amount.lten(0)) throw new Error('The curve sold out. Waiting for the coin to move to its pool.');
    steps = await PUMP_SDK.buyV2Instructions({ global, ...st, mint, user: agent, amount, quoteAmount: budget, slippage: SLIP, tokenProgram: program });
  } else {
    const s = await new OnlinePumpAmmSdk(conn).swapSolanaState(P.canonicalPumpPoolPda(mint), agent), pool = s.pool;
    amount = A.buyQuoteInput({ quote: budget, slippage: SLIP, baseReserve: s.poolBaseAmount, quoteReserve: s.poolQuoteAmount, virtualQuoteReserves: pool.virtualQuoteReserves, baseMintAccount: s.baseMintAccount, baseMint: s.baseMint, coinCreator: pool.coinCreator, creator: pool.creator, feeConfig: s.feeConfig, globalConfig: s.globalConfig, quoteMint: pool.quoteMint, isMayhemMode: pool.isMayhemMode, creatorFeeBps: pool.creatorFeeBps }).base;
    steps = await PUMP_AMM_SDK.buyInstructions(s, amount, new BN(lamports));
  }
  return { amount, steps: [...steps, burnStep(mint, agent, amount, program)] };
}

/** Refuses any transaction of the agent's that isn't a claim, or a buy and burn of this coin. */
export function inspect(steps, { agent, mint, kind, amount, lamports }) {
  const no = (w) => { throw new Error('The agent refused to sign: ' + w); }, wsol = T.getAssociatedTokenAddressSync(NATIVE_MINT, agent, true, TOKEN_PROGRAM_ID); let burned = 0, trades = 0, sent = 0n;
  for (const ix of steps) {
    const id = ix.programId, d = Buffer.from(ix.data), k = ix.keys.map((x) => x.pubkey); if (ix.keys.some((x) => x.isSigner && !x.pubkey.equals(agent))) no('somebody else would have to sign.');
    if (id.equals(CB.programId)) continue;
    if (id.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) { if (d.length > 1 || (d.length && d[0] > 1)) no('an unexpected token account step.'); continue; }
    if (id.equals(SystemProgram.programId)) { if (d.length !== 12 || d.readUInt32LE(0) !== 2 || !k[0].equals(agent) || !k[1].equals(wsol)) no('SOL would go somewhere else.'); sent += d.readBigUInt64LE(4); continue; }
    if (id.equals(TOKEN_PROGRAM_ID) || id.equals(TOKEN_2022_PROGRAM_ID)) {
      if (d[0] === 17 && k[0].equals(wsol)) continue; // refresh its own wrapped SOL
      if (d[0] === 9 && k[0].equals(wsol) && k[1].equals(agent)) continue; // unwrap back to itself
      if (d[0] === 15 && kind === 'burn' && k[1].equals(mint) && d.readBigUInt64LE(1) === big(amount)) { burned++; continue; }
      no('an unexpected token step.');
    }
    if (id.equals(P.PUMP_PROGRAM_ID) || id.equals(P.PUMP_AMM_PROGRAM_ID)) { if (kind === 'burn' && !k.some((x) => x.equals(mint)) && d.length > 8) no('a trade of a different coin.'); trades++; continue; }
    no('an unknown program.');
  }
  if (kind === 'burn' ? burned !== 1 || !trades : burned) no('the steps are not the expected ones.'); if (sent > BigInt(lamports || 0)) no('it would spend more than planned.');
}

// ---- sending ----
export function makeSender({ conn, key, priority = 100000, log = () => {} }) {
  const agent = key.publicKey;
  const pack = (steps, units, blockhash) => { const tx = new W.VersionedTransaction(new W.TransactionMessage({ payerKey: agent, recentBlockhash: blockhash, instructions: [CB.setComputeUnitLimit({ units }), CB.setComputeUnitPrice({ microLamports: priority }), ...steps] }).compileToV0Message()); if (tx.serialize().length > 1232) throw new Error('That transaction is too big.'); return tx; };
  /** Checks, rehearses, signs and sends. onSent(sig) runs before it leaves, so a crash can't lose track of it. */
  return async function send(steps, want, onSent = () => {}) {
    inspect(steps, { ...want, agent });
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed'), before = await conn.getBalance(agent, 'confirmed');
    const sim = (await conn.simulateTransaction(pack(steps, 600000, blockhash), { sigVerify: false, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [agent.toBase58()] } })).value;
    if (sim.err) throw new Error('Solana rejected the rehearsal: ' + JSON.stringify(sim.err) + ' ' + (sim.logs || []).slice(-2).join(' | ').slice(0, 300));
    const after = sim.accounts && sim.accounts[0] ? sim.accounts[0].lamports : null, most = (want.lamports || 0) + 6e6; // rent for a token account, plus fees
    if (after == null || before - after > most) throw new Error('The rehearsal would spend more than planned, so nothing was sent.');
    const tx = pack(steps, Math.min(600000, Math.ceil((sim.unitsConsumed || 400000) * 1.25) + 5000), blockhash); tx.sign([key]);
    const raw = tx.serialize(), sig = b58.encode(tx.signatures[0]); await onSent(sig, lastValidBlockHeight);
    for (let i = 0; ; i++) {
      if (i % 3 === 0) await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch((e) => { if (i === 0) log('send will retry:', e.message); });
      await wait(1200); const r = await settled(conn, sig, lastValidBlockHeight, i % 6 === 5); if (r === 'ok') return sig; if (r) throw Object.assign(new Error(r === 'expired' ? 'It expired before it landed, so nothing happened.' : 'It failed on Solana: ' + r), { sig, dead: true });
    }
  };
}
/** 'ok', 'expired', an error text, or '' while there's no answer yet. Only ever says expired once it can no longer land. */
export async function settled(conn, sig, lastValid, old = true) {
  let st; try { st = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: old })).value[0]; } catch (e) { return ''; }
  if (st && st.err) return JSON.stringify(st.err); if (st && /confirmed|finalized/.test(st.confirmationStatus)) return 'ok'; if (st || !old) return '';
  let h; try { h = await conn.getBlockHeight('confirmed'); } catch (e) { return ''; } if (h <= lastValid + 20) return '';
  try { st = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0]; } catch (e) { return ''; } return st ? (st.err ? JSON.stringify(st.err) : 'ok') : 'expired';
}
export async function connect(url, cluster) {
  const conn = new W.Connection(url, { commitment: 'confirmed', disableRetryOnRateLimit: true }), g = await conn.getGenesisHash();
  if (cluster === 'mainnet' ? g !== GENESIS.mainnet : g === GENESIS.mainnet) throw new Error(`The RPC address isn't ${cluster}. Check RPC_URL and CLUSTER.`); return conn;
}
/** How many of this coin a wallet holds. */
export async function held(conn, wallet, mint) { const r = await conn.getParsedTokenAccountsByOwner(new PublicKey(wallet), { mint }); return r.value.reduce((n, a) => n + Number(a.account.data.parsed.info.tokenAmount.uiAmount || 0), 0); }

/** Reads a launch back from the chain: this coin, these details, and this wallet named as the one that gets the creator fees. */
export async function checkLaunch(conn, sig, mint, agent, uri) {
  let tx = null; for (let i = 0; i < 12 && !tx; i++) { tx = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }).catch(() => null); if (!tx) await wait(1500); }
  if (!tx) throw new Error("Solana doesn't show that launch yet. Try again in a few seconds."); if (tx.meta && tx.meta.err) throw new Error('That launch failed on Solana.');
  const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses });
  const made = tx.transaction.message.compiledInstructions.find((ix) => keys.get(ix.programIdIndex).equals(P.PUMP_PROGRAM_ID) && same(ix.data, [214, 144, 76, 236, 95, 139, 49, 180]) && keys.get(ix.accountKeyIndexes[0]).equals(mint)); if (!made) throw new Error("That transaction didn't launch this coin.");
  const d = Buffer.from(made.data); if (uri && !d.includes(Buffer.from(uri))) throw new Error('That launch used different details.'); if (!d.includes(agent.toBuffer())) throw new Error("That launch doesn't pay its creator fees to the agent, so the machine can't run on it."); return true;
}
