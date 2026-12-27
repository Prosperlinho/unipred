# Bittensor research layer

New work added 2026-12-27 for the 2026 Bittensor Global Hackathon, Track 3
(Build with Bittensor Subnets). UniPred is a pre-existing project; this
layer is the new integration and the part to judge. It does not change
market structure.

Live page: https://unipred.site/bittensor
API: `GET /api/bittensor?q=<topic>&mode=draft|verify|explain`

## Subnets used

| Subnet | Role | Endpoint | Auth |
| --- | --- | --- | --- |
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

Never put these in chat or in `NEXT_PUBLIC_` variables. Each subnet is
optional: without its key that part is skipped and the page labels the
answer as fallback. Desearch + Chutes are the cheap pair to switch on
first; Synth is the expensive one and only matters for crypto price
markets.

## Honest limits

- No key, no subnet: the fallback text is local and says so on the page.
- Synth forecasts are probability distributions, not promises; the page
  shows median and range, never a single "correct" price.
- Research output is information, not financial advice.
- Costs above were read from public docs/pricing pages on 2026-12-27 and
  can change; check the console before topping up.
