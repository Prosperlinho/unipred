# UniPred

Prediction markets built for everyone, campus-rooted. Live at
[unipred.site](https://unipred.site).

Traders pick YES or NO, see the chance percent first, choose an amount, and
collect if right. Markets run on an AMM seeded 50/50; prices move with
trades. UNP points reward realised profit and resolved-market activity and
decide each trader's share of the first sponsor-funded pool. A WhatsApp bot
lets a group converse with UniPred and trade by reply or tag. Balances are
testnet USDC for now; nothing here is real money yet.

## Bittensor research layer (new, 2026-12-27)

Built for the 2026 Bittensor Global Hackathon, Track 3 (Build with Bittensor
Subnets). **Disclosure: UniPred itself is a pre-existing project.** The new
work for this hackathon is the Bittensor research layer described here,
added 2026-12-27; only that new work should be judged.

The research layer sits beside the markets and does not change market
structure (same AMM, YES/NO and UNP). It helps a trader research before
trading, at [`/bittensor`](https://unipred.site/bittensor):

- **Taoswap API (live SN64 data)** — free, no-key Bittensor data proving the
  Chutes subnet is live: identity, alpha price, emission share, holders,
  active miners, latest trade and daily candle. This is subnet data, not
  Chutes model inference.
- **Desearch (SN22)** — web search that verifies a headline against live
  sources before a market is drafted on it.
- **Chutes (SN64)** — OpenAI-compatible inference that drafts a fair YES/NO
  market (question, exact YES condition, official settling source) and
  explains in plain words what moves the chance percent.
- **Synth (SN50)** — probabilistic 24h price forecast (median and p35–p65
  range) for BTC, ETH, SOL and gold markets.

Three modes: draft a market, verify a headline, explain the chance. Every
answer names what actually answered. The Taoswap SN64 proof is live with no
key; if Chutes inference cannot answer (for example a zero-balance account)
the written answer stays a clearly labelled fallback instead of pretending a
model replied. `GET /api/bittensor` returns the live proof and status. Code: `lib/bittensor.ts`, `app/bittensor/page.tsx`,
`app/api/bittensor/route.ts`. Setup and costs: `docs/BITTENSOR.md`.

## Stack

Next.js, Supabase (auth, Postgres, row-level security), Paystack for naira
deposits, Anthropic/Gemini for market drafting and the WhatsApp bot, Elysium
testnet contracts for the onchain phase. Deployed on Vercel.

## Run locally

```bash
npm install
cp .env.example .env.local   # fill in your own keys
npm run dev
```

Open http://localhost:3000. See `docs/SETUP.md` for the full setup,
`docs/ONCHAIN.md` for the Elysium contracts, and `docs/BITTENSOR.md` for the
research layer keys.
