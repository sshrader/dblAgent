# Dead Man's Switch

Every trade fills the tube with creator fees. Stop buying and it goes off: an agent wallet buys the coin with those fees and burns what it bought, in one transaction. Until a coin is set, the site shows a practice run with made-up trades.

## Set it up on Railway

1. New service from this repo. Add a **volume** mounted at `/data`. Keep it to one replica.
2. Make a **brand-new** wallet for the agent (Phantom: Add account, Create account). Never use your main wallet.
3. Add the variables below. The agent's private key goes straight into Railway. Don't paste it in a chat, a file or this repo.
4. Generate a domain, then open `/admin`.

| Variable | Needed | What it is |
| --- | --- | --- |
| `ADMIN_TOKEN` | yes | A long password you make up for `/admin` |
| `AGENT_SECRET_KEY` | yes | The agent wallet's private key, as Phantom exports it |
| `HELIUS_API_KEY` | yes | Used for devnet and mainnet. Or set `RPC_URL` (mainnet) and `DEVNET_RPC_URL` |
| `CLUSTER` | later | Leave it out for devnet. `mainnet` for real SOL |
| `PUBLIC_URL` | for launch | `https://yourdomain.com` |
| `PINATA_JWT` | for launch | Keeps the coin's picture on IPFS. `PINATA_GATEWAY` is optional |
| `TOKEN_CA`, `TOKEN_NAME`, `TOKEN_SYMBOL` | no | Only to point at a coin that wasn't launched from `/admin` |

Rules you can change, with their defaults: `CLOCK_MINUTES` 10, `MIN_BURN_SOL` 0.02, `TUBE_SOL` 1, `KEY_SECONDS` 30, `KEY_COOLDOWN_MINUTES` 5, `KEY_MIN_TOKENS` 100000, `MAX_BURN_SOL` 1, `DAILY_CAP_SOL` 10, `CLAIM_MIN_SOL` 0.02, `RESERVE_SOL` 0.05, `POLL_SECONDS` 3.

**Everything the agent holds above `RESERVE_SOL` gets burned.** Send it 0.05 to 0.06 SOL for network fees and no more.

## How it stays safe

- The agent only signs claims, and buys that burn exactly what they bought, for this one coin. Anything else is refused (`inspect` in `server/chain.js`).
- Every transaction is rehearsed on Solana first. If the rehearsal would spend more than planned, nothing is sent.
- On mainnet the machine starts paused. It runs only after you press Start on `/admin`.
- It refuses to run on a coin whose creator fees don't go to the agent.
- A burn in flight when the server restarts is looked up afterwards, not repeated.

`npm test` runs the rules and the transactions against a pretend chain. `concepts/` holds the earlier design ideas.
