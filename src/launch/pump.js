// The pump.fun launch: your coin and your first buy in one transaction, with the agent named as creator.
// That needs a lookup table, set up once per wallet.
import { AddressLookupTableProgram, ComputeBudgetProgram, Keypair, PublicKey, Transaction, TransactionMessage, VersionedTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { NATIVE_MINT } from '@solana/spl-token';
import { PUMP_SDK, OnlinePumpSdk, getBuyTokenAmountFromSolAmount } from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import { inspectPump } from './guard-pump.js';
import { signInTime, explorerTx, message, open, phase, sendAndPoll, signAndSend, wait } from './common.js';

const MAX_TX_BYTES = 1232;
const COST_PER_COIN = 0.03; // rough rent and network fees for one launch, in SOL
const LUT_CHUNK = 18;

// The agent's wallet is named as the creator, so every creator fee goes to it. Your wallet pays for the launch and owns the first buy.
export async function instructionsFor({ global, feeConfig, userKey, creator, mint, coin, lamports }) {
  const base = { global, mint, name: coin.name, symbol: coin.symbol, uri: coin.uri, creator, user: userKey, mayhemMode: false };
  if (!lamports.gtn(0)) return [await PUMP_SDK.createV2Instruction(base)];
  // A brand new coin has no curve yet, so the first buy is priced against a fresh one.
  const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: lamports, quoteMint: NATIVE_MINT });
  if (amount.lten(0)) throw new Error('That first buy returns no tokens. Try a larger amount.');
  return PUMP_SDK.createV2AndBuyV2Instructions(Object.assign({ amount, quoteAmount: lamports, slippage: 1 }, base));
}

function keysOf(ixs) {
  const out = new Set();
  for (const ix of ixs) { out.add(ix.programId.toBase58()); for (const k of ix.keys) out.add(k.pubkey.toBase58()); }
  return out;
}

// Addresses that stay the same from one coin to the next, which is what the lookup table holds. Found by building for two
// throwaway coins. The program picks fee accounts at random, so try until the second coin picks the same ones as the first.
async function sharedAddresses(args) {
  const sample = () => instructionsFor(Object.assign({}, args, { mint: Keypair.generate().publicKey, lamports: new BN(1000000), coin: { name: 'x', symbol: 'x', uri: 'x' } }));
  const first = keysOf(await sample());
  let best = [];
  for (let i = 0; i < 120; i++) {
    const other = keysOf(await sample());
    const both = [...first].filter((k) => other.has(k) && k !== args.userKey.toBase58());
    if (both.length > best.length) best = both;
  }
  return best;
}

const tableKeyName = (cfg, userKey) => 'pad-lut:' + cfg.label + ':' + userKey.toBase58();
const savedTable = (cfg, userKey) => { try { return localStorage.getItem(tableKeyName(cfg, userKey)); } catch (e) { return null; } };
const saveTable = (cfg, userKey, addr) => { try { localStorage.setItem(tableKeyName(cfg, userKey), addr); } catch (e) { /* only a convenience */ } };

// Finds or builds this wallet's lookup table. Building it takes a wallet approval or two, the first time only.
async function lookupTable({ step, cfg, conn, wallet, userKey, args }) {
  let table = null;
  const saved = savedTable(cfg, userKey);
  if (saved) {
    try { table = (await conn.getAddressLookupTable(new PublicKey(saved))).value; } catch (e) { table = null; }
    // Only a table this wallet controls is trusted, so an altered saved value cannot swap in someone else's.
    if (table && !(table.state.authority && table.state.authority.equals(userKey))) table = null;
  }
  const keys = await sharedAddresses(args);
  const have = new Set(table ? table.state.addresses.map((x) => x.toBase58()) : []);
  const missing = keys.filter((k) => !have.has(k));
  // A saved table made for other random fee accounts is still good: launches are rebuilt until they pick ones it holds.
  if (table && missing.length <= 4) { step('Lookup table')('ok', 'Using your saved table'); return table; }

  let tableKey = table ? table.key : null;
  for (let i = 0; i < missing.length; i += LUT_CHUNK) {
    const n = ' ' + (i / LUT_CHUNK + 1) + ' of ' + Math.ceil(missing.length / LUT_CHUNK);
    for (let attempt = 0; ; attempt++) {
      const tx = new Transaction(), creating = !tableKey || (!table && i === 0);
      if (creating) {
        // A node a little behind can refuse the newest slot, so use a finalized one and go older on a retry.
        const slot = Math.max(0, (await conn.getSlot('finalized')) - attempt * 24);
        const [ix, addr] = AddressLookupTableProgram.createLookupTable({ authority: userKey, payer: userKey, recentSlot: slot });
        tx.add(ix); tableKey = addr;
      }
      tx.add(AddressLookupTableProgram.extendLookupTable({ payer: userKey, authority: userKey, lookupTable: tableKey, addresses: missing.slice(i, i + LUT_CHUNK).map((k) => new PublicKey(k)) }));
      try { await signAndSend(step, conn, cfg, wallet, userKey, tx, 'lookup table (one time)' + n); break; }
      catch (e) { if (!creating || attempt >= 3 || !/not a recent slot|invalid instruction data/i.test(message(e))) throw e; await wait(1000); }
    }
    saveTable(cfg, userKey, tableKey.toBase58()); // remembered early, so a declined second step is picked up next time
  }
  for (let i = 0; i < 20; i++) {
    const t = (await conn.getAddressLookupTable(tableKey)).value;
    if (t && missing.every((k) => t.state.addresses.some((x) => x.toBase58() === k))) { await wait(2500); return t; }
    await wait(1000);
  }
  throw new Error('The lookup table was created but is not readable yet. Press Launch again in a few seconds.');
}

// Builds the launch, rebuilding until its randomly picked fee accounts are ones the table holds.
async function buildCoin({ args, mint, table, priority, blockhash }) {
  const pre = [ComputeBudgetProgram.setComputeUnitLimit({ units: 500000 })];
  if (priority) pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority }));
  for (let i = 0; i < 150; i++) {
    const instructions = pre.concat(await instructionsFor(Object.assign({ mint: mint.publicKey }, args)));
    try {
      const tx = new VersionedTransaction(new TransactionMessage({ payerKey: args.userKey, recentBlockhash: blockhash, instructions }).compileToV0Message(table ? [table] : []));
      if (tx.serialize().length > MAX_TX_BYTES) continue;
      inspectPump(tx.message, tx.message.getAccountKeys({ addressLookupTableAccounts: table ? [table] : [] }), { user: args.userKey, creator: args.creator, mint: mint.publicKey, name: args.coin.name, symbol: args.coin.symbol, uri: args.coin.uri, lamports: args.lamports });
      return tx;
    } catch (e) { if (!/overrun|too large|range/i.test(message(e))) throw e; }
  }
  throw new Error('This launch is too large for one transaction. Try a shorter name.');
}

// Returns { ok, unknown, mint, signature, error }.
export async function launch({ cluster, wallet, user, agent, coin }, step) {
  const userKey = new PublicKey(user), creator = new PublicKey(agent), lamports = new BN(Math.round(coin.buySol * LAMPORTS_PER_SOL));
  const { cfg, conn, global, feeConfig } = await phase(step, 'Network and wallet', async (done) => {
    const { cfg, conn } = await open(cluster), online = new OnlinePumpSdk(conn);
    const [global, bal] = await Promise.all([online.fetchGlobal(), conn.getBalance(userKey)]);
    let feeConfig = null; try { feeConfig = await online.fetchFeeConfig(); } catch (e) { /* the quote also works without it */ }
    const need = coin.buySol * 1.03 + COST_PER_COIN;
    if (bal / LAMPORTS_PER_SOL < need) throw new Error('This wallet has ' + (bal / LAMPORTS_PER_SOL).toFixed(3) + ' SOL and the launch needs about ' + need.toFixed(3) + ' SOL.');
    done('ok', cfg.label + ', ' + (bal / LAMPORTS_PER_SOL).toFixed(3) + ' SOL available');
    return { cfg, conn, global, feeConfig };
  });
  const args = { global, feeConfig, userKey, creator }, table = lamports.gtn(0) ? await lookupTable({ step, cfg, conn, wallet, userKey, args }) : null, mint = Keypair.generate();
  const tx = await phase(step, 'Build $' + coin.symbol, async (done) => { const t = await buildCoin({ args: { ...args, coin, lamports }, mint, table, priority: cfg.priority, blockhash: (await conn.getLatestBlockhash('confirmed')).blockhash }); done('ok', 'one transaction, checked, fees go to the agent'); return t; });
  await phase(step, 'Rehearsal', async (done) => {
    let sim = null;
    for (let i = 0; i < 6; i++) { sim = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true }); if (!sim.value.err) break; await wait(1500); } // a new lookup table can take a moment
    if (sim.value.err) throw new Error('Solana rejected it: ' + JSON.stringify(sim.value.err) + '. ' + (sim.value.logs || []).slice(-4).join(' | '));
    done('ok', 'Solana accepts it');
  });
  const { signed, latest } = await phase(step, 'Approve it in your wallet', async (done) => { const a = await signInTime(conn, (blockhash) => { tx.message.recentBlockhash = blockhash; tx.signatures = tx.signatures.map(() => new Uint8Array(64)); return wallet.signTransaction(tx); }, (t) => done('run', t)); a.signed.sign([mint]); done('ok', 'approved'); return a; });
  const done = step('Launch $' + coin.symbol), res = { ok: false, unknown: false, mint: mint.publicKey.toBase58(), signature: '', error: '' };
  try { res.signature = await sendAndPoll(conn, signed.serialize(), latest.lastValidBlockHeight); res.ok = true; done('ok', 'live', explorerTx(cfg, res.signature)); }
  catch (e) { res.error = message(e); res.signature = e.signature || ''; res.unknown = !!e.signature && !e.failed; done('err', res.error, res.signature ? explorerTx(cfg, res.signature) : ''); }
  return res;
}
