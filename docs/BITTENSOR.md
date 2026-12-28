# Bittensor research layer

New work added 2026-12-27 for the 2026 Bittensor Global Hackathon, Track 3
(Build with Bittensor Subnets). UniPred is a pre-existing project; this
layer is the new integration and the part to judge. It does not change
market structure.

Live page: https://unipred.site/bittensor
Proof API: `GET /api/bittensor` (live Taoswap SN64 data + service status)
Research API: `GET /api/bittensor?q=<topic>&mode=draft|verify|explain`

## Subnets used

| Subnet / source | Role | Endpoint | Auth |
| --- | --- | --- | --- |
| Taoswap API (SN64 data) | Live Chutes subnet identity, alpha price, emission, holders, miners, latest trade, daily candle | `GET https://api.taoswap.org/v2/subnets/64/`, `GET /trades/?netuid=64&page_size=1`, `GET /subnet-price-history/?netuid=64&resolution=D&limit=2` | None, free, no account |
| Desearch SN22 | Headline verification, live sources | `POST https://api.desearch.ai/search` | `Authorization: <key>` |
| Chutes SN64 | Draft markets, explain chance | `POST https://llm.chutes.ai/v1/chat/completions` | `Authorization: Bearer <key>` |
| Synth SN50 | 24h probabilistic price forecast | `GET https://api.synthdata.co/insights/prediction-percentiles?asset=BTC` | `Authorization: Apikey <key>` |

## Keys (server only, add in Vercel yourself)

```bash
DESEARCH_API_KEY=   # console.desearch.ai — usage based, about $0.003 per default search; signup credit reported
CHUTES_API_KEY=     # chutes.ai/app/api — prepaid per-token balance, cheapest models from about $0.04/$0.15 per 1M tokens
CHUTES_MODEL=google/gemma-4-26B-A4B-it-TEE
SYNTH_API_KEY=      # synthdata.co — paid plans reported from $49/month; optional
```

Never put these in chat or in `NEXT_PUBLIC_` variables. Taoswap needs no
key and always supplies the live SN64 data proof. Each key-gated service is
optional: without a working key/account that part is skipped and the page
labels the written answer as fallback. A Chutes key being present does not
prove inference works; the API surfaces the provider error (for example a
402 zero-balance response) and keeps `fallback: true` until a model answer
actually returns.

## Honest limits

- Taoswap is live Bittensor subnet data, not Chutes inference and not a
  model answer. It is labelled that way on the page and in the API
  (`kind: "live-subnet-data"`).
- No working inference account, no model answer: the fallback text is local
  and says so on the page, beside the live Taoswap proof.
- Synth forecasts are probability distributions, not promises; the page
  shows median and range, never a single "correct" price.
- Research output is information, not financial advice.
- Costs above were read from public docs/pricing pages on 2026-12-27 and
  can change; check the console before topping up.
