# UniPred Onchain — Elysium

UniPred going onchain on **Elysium** (Kinetiq's Hyperliquid L2, Arbitrum Orbit,
HYPE gas, ~100ms blocks). Phase 1 is **testnet only — no real funds**.

## Networks (verified live 2026-12-22)

| | Testnet (phase 1) | Mainnet (later) |
|---|---|---|
| Chain ID | `99801` (`0x185d9`) | `99901` (`0x1863d`) |
| RPC | `https://testnet-rpc.elysium.kinetiq.xyz` | `https://rpc.elysium.kinetiq.xyz` |
| Explorer | `https://elysium.kinetiq.xyz/testnet-explorer` | `https://elysium.kinetiq.xyz/explorer` |
| Gas | testnet HYPE (faucet) | HYPE bridged 1:1 from HyperEVM |
| USDC | `MockUSDC` we deploy (open faucet) | `0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65` canonical-bridge USDC, 6dp (verified onchain: symbol USDC, decimals 6) |

Note: viem's `elysiumTestnet` preset (chain 1338) is a different, older
network. Always check chain ID 99801 / 99901.

## Contracts (`contracts/contracts/UniPredMarkets.sol`)

One file, no external dependencies, Solidity 0.8.24:

- **`UniPredMarkets`** — constant-product AMM mirroring the live Supabase
  engine (`supabase/migrations/0025_house_liquidity.sql`, `lib/amm.ts`):
  - Owner creates a market seeded 50/50 with house liquidity (complete sets).
  - `buy(id, YES|NO, amount, minShares)` — mints complete sets, swaps through
    x·y=k. `P(YES) = poolNo / (poolYes + poolNo)`. 1% trade fee to fee recipient.
  - `sell(id, side, shares, minNet)` — cash out at the live price (quadratic
    complete-set burn, same math as `sell_shares`).
  - `resolve(id, outcome)` — owner only, only after close time.
  - `claim(id)` — winning onchain share pays exactly **1 mock USDC** (shares are 6dp like USDC). This differs from the live site testnet model since migration 0047, where a winning share pays **$100 testnet USDC** and price = chance x $100; align contract share value before any mainnet/sponsor launch.
  - `withdrawResidual(id, to)` — owner reclaims leftover house liquidity only
    after reserving every outstanding winning share; winners always claim in full.
  - Quotes: `quoteBuy`, `quoteSell`, `priceYesBps`. Reentrancy-guarded.
- **`SponsorPrizePool`** — sponsors `deposit()` USDC; owner `payout()`s the
  weekly top 5 (max 5 winners enforced). Leaderboard stays offchain in
  Supabase; every deposit and payout is verifiable onchain. This is how a
  sponsor funds the first real prize pool transparently.
- **`MockUSDC`** — testnet-only 6dp USDC with open `faucet()`. Never mainnet.

Tests: `contracts/test/UniPredMarkets.test.js` — 12 passing (seed 50/50,
buy/sell/cash-out profit, resolve/claim 1 mock USDC, residual-after-reserve,
unauthorized, slippage/min/closed/oversell/early-resolve edges, solvency,
prize pool top-5 + limits, mock USDC).

```bash
cd contracts && npm install && npm test
```

## Deploy (testnet)

Deployer is a throwaway key outside the repo
(`~/workspace/secrets/unipred-elysium-deployer.json`, mode 600 — never commit
or share it). Address: `0xE3F8Df260dd8027f7226f8A3e1db94a487aA69aB`.

Gas is tiny (0.1 gwei base fee; all three contracts + demo market ≈ 0.0004
testnet HYPE), but testnet HYPE is gated (checked 2026-12-22):
official faucet `testnet.elysium.kinetiq.xyz/faucet` (bot wall / wallet
connect), Quicknode `faucet.quicknode.com/elysium` (needs mainnet balance),
`faucet.zalalena.com/elysium` (0.0001 HYPE/claim, captcha, 60-min cooldown).

**Deployed 2026-12-22.** Funding route that worked: 0.0005 testnet HYPE sent
to the deployer on HyperEVM testnet (998), then 0.00048 bridged 1:1 to
Elysium testnet via `depositEth()` on the testnet Inbox
`0x11178Df40CBf87a4343f4B3F8B09B366ceFA8Ec0` on HyperEVM testnet (derived
onchain from the testnet SequencerInbox `0xb5B1a0AebfFeF819Ec3F8c39a17b5C4E70A001E3`
→ rollup → inbox; bridge matched, not paused). Bridge tx
`0xd4cbef7283725b56d707c92187da6f6d61a703d162f149aab7485a8abb6b93ad`,
landed in ~1 minute.

| Contract | Elysium testnet address |
|---|---|
| UniPredMarkets | `0x0e013479bf3B69ae03E3290D9D67D62BFb2632De` |
| MockUSDC | `0xA228D19c9213cA9994322cDd7Ac2505E76c693a3` |
| SponsorPrizePool | `0xf7a66De0189F1D418dc3FdC60f352Aee15DC5C89` |

Demo market #1 seeded: "Will NELFUND pay student upkeep this month?"
(1,000 mock USDC house liquidity, 7 days) + 500 mock-USDC prize-pool deposit.
Full record: `contracts/deployments.testnet.json`. Redeploy:
`cd contracts && npm run deploy:testnet` (script refuses any chain but 99801).

## Frontend

- `lib/elysium.ts` — chain config, contract env, minimal ABI helpers.
- `components/OnchainPanel.tsx` — connect wallet (adds Elysium testnet),
  mock-USDC faucet, approve, buy YES/NO, claim. Shown on the market page
  **only** when `NEXT_PUBLIC_ONCHAIN=1` and addresses are set, so the live
  Supabase flow is unchanged by default. Balance shows only to the connected
  wallet owner — never in group surfaces.
- Phase 2: passkey wallet (reuse the Pythia pattern — WebAuthn PRF, wallet
  auto-created, fingerprint signs) so students never see seed phrases or HYPE,
  plus WhatsApp bot signing with per-user limits. Bot is unchanged in phase 1.

Vercel env (after deploy, then redeploy):

Addresses are baked into `lib/elysium.ts` as defaults, so the only Vercel
env needed to show the panel is:

```env
NEXT_PUBLIC_ONCHAIN=1
```

## Gas sponsorship plan

Students must never need HYPE. Phase 2 options, in order:
1. **Relayer/paymaster**: UniPred-operated relayer submits trades for passkey
   wallets (session keys with per-user spend limits), paid from a HYPE float.
   At 0.1 gwei a trade costs a fraction of a cent — sponsor covers it.
2. **Session keys + batching** for WhatsApp bot trades (one relayer tx per
   trade, balance DM-only as today).
3. Revisit ERC-4337 paymaster if Elysium tooling matures.

## Mainnet checklist (do not skip)

- [ ] Independent contract review/audit; fuzz the AMM math (buy/sell/claim solvency)
- [ ] Use canonical USDC `0xb47c…0B65`; delete MockUSDC from deploy path
- [ ] Owner → multisig; fee recipient → treasury; resolution policy published
      (who resolves, source of truth, dispute window)
- [ ] Passkey wallet + gas sponsorship live; students never hold HYPE
- [ ] Sponsor prize pool funded with real USDC; payout runbook for weekly top 5
- [ ] Legal/licence check for real-money prediction markets in Nigeria
- [ ] Bridge/liquidity check: USDC + HYPE depth on Elysium, withdrawal path to HyperEVM
- [ ] Monitoring: RPC failover, market-close/resolve alerts, solvency dashboard
