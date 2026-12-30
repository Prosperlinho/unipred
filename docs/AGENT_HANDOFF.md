# UniPred — Agent Handoff & Change Log

**Last updated:** 2026-12-30
**Repo:** https://github.com/Prosperlinho/unipred
**Live:** https://unipred.site
**Branch:** `main`

> Read this before changing code. It records what was built, why, and the traps that caused outages during the work. If you are an AI agent, also read the **Do not break** section at the end.

---

## 0. TL;DR

- **Stack:** Next.js 16.4.6 (App Router, Turbopack), React 19, Tailwind 4 via `@tailwindcss/turbopack`, Supabase, Paystack, Vercel.
- **Latest commit:** `ef98928` — draft up to 3 markets from one pasted story or link (follow-up docs commit notes the deploy). Working tree clean after docs; `main` in sync with `origin/main`.
- **Current look is intentional:** `app/layout.tsx` uses `next/font/google` (Inter + Playfair Display) and `next.config.ts` keeps its original Turbopack `*.css` rule. **Do not re-add `app/fonts/` and do not "fix" these two files.**
- **Local dev caveat:** on this Windows/OneDrive machine `next dev` can fail downloading Google Fonts. A reliable local site is `npx next build` then `npx next start`.
- **AI drafting is review-first.** Drafts are stored as `pending`; an admin must approve before a market goes live.
- **Two AI entry points:** the daily news scan, and Admin → AI news → **Draft from one story** (up to 3 drafts from one headline, article text or public link).
- **Never read, print, or commit `.env.local`.** It contains service-role and payment keys.


### Current state addendum (2026-12-30)

- Latest migration `0047_dollar_share_value.sql`; migrations through 0047 verified applied.
- Google sign-in enabled with email fallback. UNP live at `/unp`: profit, resolved main-market activity, and earned-balance components; not money, not 1:1 USDC, share of first sponsor-funded pool (unfunded).
- WhatsApp bot live in Kingsmen on Render (spare number, main untouched), reply/tag trading for registered linked accounts, balance DM-only. Bot memory caps/pruning pushed in `f989ca4`; Render Manual Deploy is manual, one tap only.
- Elysium testnet chain 99801 contracts deployed: UniPredMarkets `0x0e013479bf3B69ae03E3290D9D67D62BFb2632De`, SponsorPrizePool `0xf7a66De0189F1D418dc3FdC60f352Aee15DC5C89`. Panel hidden until `NEXT_PUBLIC_ONCHAIN=1`. See `docs/ONCHAIN.md`.
- No real funds yet, no relayer/treasury signer, real Paystack naira to real USDC not built. Do not present testnet figures as real money/revenue.
- Bittensor research layer at `/bittensor`; Chutes inference may label fallback when account balance is $0, Taoswap SN64 data is network data not inference.

---

## 1. What the platform is

UniPred is a campus prediction-market app (AE-FUNAI first, with general/all-university markets). Members buy YES/NO positions with testnet USDC (internal ledger kobo; winning share $100 testnet USDC, price = chance x $100), propose markets, cash out, climb a weekly leaderboard, join rooms, earn task/streak rewards, and receive push notifications. Admins review proposals, manage markets, money settings, sponsors and an AI news queue.

| Area | Technology |
|---|---|
| Web app | Next.js 16.4.6 App Router, React 19, TypeScript |
| Styling | Tailwind CSS 4.3.3 loaded through `@tailwindcss/turbopack` (there is no `postcss.config.*`; the Turbopack rule in `next.config.ts` is the pipeline) |
| Fonts | `next/font/google` — Inter + Playfair Display |
| Database/Auth | Supabase (Postgres + RLS + Auth) |
| Payments | Paystack |
| Push | `web-push` + a service worker |
| Hosting | Vercel, auto-deployed from GitHub `main` |
| Cron | Supabase `pg_cron` + `pg_net` calling a Next.js route |

---

## 2. Current state (2026-12-12)

| Item | Value |
|---|---|
| Branch / HEAD | `main` @ `ef98928` (plus this docs commit) |
| Remote | `origin https://github.com/Prosperlinho/unipred.git` |
| Working tree | clean, in sync with `origin/main` |
| Vercel | deployment for `ef98928` reported **success — Deployment has completed** |
| Live probes | `/` 200, `/login` 200, `/admin` → login |
| Local server | running on `http://localhost:3000` via `npx next start` (restarted on the `ef98928` build) |
| Latest migration | `0034_ai_market_drafts.sql` (applied to the Supabase project used by `.env.local`; `market_drafts` exists) |
| AI provider | Gemini OpenAI-compatible endpoint, model `gemini-3.8-flash` |

> The machine/network can be flaky. Re-verify the live state before assuming any of the above; see §8 for the exact commands.

---

## 3. Change log (this workstream)

Work on AI news drafting began after `f91afec`. Commits, oldest first:

### `5ef7bf4` — AI market ideas from Punch and other news feeds; self-host fonts

- Added the full AI news-drafting feature: news feeds, AI prompt/validation, `market_drafts` queue, admin review UI, cron endpoint, "Draft with AI" box on `/propose`, env/docs/types updates, migration `0034`.
- Also self-hosted Inter/Playfair via `next/font/local` and scoped the Turbopack CSS rule, as an attempted fix for local font-download failures.
- Typecheck, targeted ESLint and `next build` passed (33/33 routes). All 9 feeds fetched.

### `5c8ca91` — Restore original fonts and Tailwind config

- User feedback: the app looked "scattered"; asked to return it to normal.
- Reverted **only** typography/styling: `app/layout.tsx` and `next.config.ts` restored to their `f91afec` versions; removed `app/fonts/` and the Playfair license.
- **Kept the entire AI news feature.** This is the current intended state.
- Lesson: the self-hosted fonts rendered the same, but the user wanted the original setup back. Do not reintroduce this without being asked.

### `bb592df` — Point Gemini example at gemini-3.8-flash

- Google retired `gemini-2.0-flash`; AI calls returned 404 ("model is no longer available").
- Updated the documented Gemini model in `.env.example`.
- Runtime model still comes from the `AI_MODEL` environment variable (Vercel/local), not from the example file.

### `6806f87` — Retry AI requests when the provider is briefly busy

- Gemini returned `503 UNAVAILABLE` ("experiencing high demand"), which aborted a whole scan.
- `lib/ai.ts` now retries `408/425/429/500/502/503/504` up to **3 attempts** with short exponential backoff + jitter, honours `Retry-After` (capped at 8s), retries a network error once, does not repeat a 40s timeout, and shows a friendly "provider is busy" message for 429/503.
- Verification: `tsc --noEmit` and ESLint clean; Vercel deploy success; live pages 200.

### `ef98928` — Draft up to three markets from one pasted story or link

- Admin → AI news now has a **"Draft from one story"** box under the radar. Paste a headline, a few lines of article text, or a public `http(s)` link.
- For a link, `fetchArticleContext()` reads the page's `<title>` / `og:title` and description server-side (12s timeout, 10-minute cache) so the model has real facts without browsing. Unreadable links return a friendly error asking for the text instead.
- `draftMarketsFromStory()` asks for up to **3 different** Yes/No outcomes from the one story, reuses `validateFields()` and drops duplicate questions.
- `draftStoryIntoQueue()` inserts them as `pending` rows with `school_id='all'`, `feed_name='Pasted story'`, and `article_url` set to the link or `''`. It skips questions already in the last 14 days of the queue.
- The review card only renders a source link when `article_url` is a real `http(s)` URL.
- Security: pasted URLs are limited to public hosts (localhost/private ranges blocked) and the action is admin-only.
- No migration needed; `market_drafts` already supports this.
- Verification: `tsc --noEmit`, ESLint and `next build` clean; local routes probed (200/307/403 as expected).

### Earlier platform history (verbatim commit subjects)

```
f91afec  Weekly prize pool follows the leaderboard: top 5 in profit win
0aa4914  Leaderboard: members who traded rank above members with no trades
28c6495  Leaderboard counts cash-outs when they happen and results when markets settle, whatever week the market was created
b68f5fe  Test funds: members get 2 test deposits a day (up to ₦500,000 each), admins unlimited; leaderboard refreshes instantly after results and cash-outs
e0b1ad0  Send any amount by username (no daily caps, ₦1 minimum); update wording
47bc870  General markets for all universities (admin-only), General tab on Markets, easy-to-find Create a market, and a Docs page
a1ed4cf  UniPred loading animation (the U fills lime then cream, glows) for page loads and a new pull-to-refresh
3b8e583  Say "trade" instead of "bet" everywhere users read it (pages, buttons, rules, terms, notifications, wallet history, errors)
5cb5aa2  Tasks & Streak: daily betting streak (7-day ladder) and social tasks paid to the wallet; account dropdown menu; admin rewards panel
3fe1922  Fix turning on notifications (phone already linked to another account, stuck service worker, old keys); official-looking prompt that waits for the app tour
922520b  Admin Money tab: set the starting liquidity for new live-price markets
36e0805  Notifications are compulsory: members must turn on phone notifications to use UniPred (iPhone Safari can continue until installed)
c9bdfef  Shorter pinned sponsor banner, custom bet amounts in the swipe sheet, mobile fixes (short wallet balance in header, portfolio numbers fit, no ₦0 pot on live-price markets)
d5e161e  Pinned sponsor bar uses the full-size sponsor card
f64f595  Pin the sponsor cards under the header on every page (compact swiping card, stays visible while scrolling)
2ad9ae6  Bring back the big swiping sponsor cards (home, markets, leaderboard) and remove the slim sticky sponsor strip
7082a84  Cache leaderboard and prize pool for 60s so busy pages don't hit the database on every view
ed247b7  Keep only the always-visible sponsor bar: remove the old in-page sponsor cards; market page refreshes every 30s
7d497c8  Collapsible To-do sections; gentler auto-refresh; notifications deliver in batches until done
19d561f  Admin organised into tabs (To do, Overview, Markets, Money, Sponsors, Rooms); sponsor carousel at the top of home
38b7ab4  Polymarket-style betting views: price per share, shares and average price, live value and P&L
dfe945b  Always-visible sponsor bar under the header that auto-swipes horizontally
05c9dd2  Cash-out opens halfway through a market; Sponsors page and 'All sponsors' links
ccee07b  House liquidity for new markets (live odds, cash out at the live price); cleared flags stay cleared
ffb8be0  Admin page streams in sections and can't crash; leaderboard lists everyone; rotating sponsor carousel with image compression
79595d3  Fix leaderboard crash (swapped query results); sponsor banners on home, markets and leaderboard
```

Full history: `git log --oneline`.

### Migrations

`supabase/migrations/0001_init.sql` through `0047_dollar_share_value.sql`, applied in numeric order.

---

## 4. AI news drafting — how it works

### 4.1 Flow

```
Admin clicks "Scan news now"        Daily pg_cron (06:00 Lagos)
        │                                   │
        └──────────────┬────────────────────┘
                       ▼
        /api/news/scan  or  scanNews() action
                       ▼
  fetchNews() — 9 public RSS/Atom feeds in parallel (12s timeout each, 10-min cache)
                       ▼
  isMarketable() + shortlistForPrompt() — freshness, title filters, dedupe, balanced across feeds
                       ▼
  dedupe against market_drafts from the last 14 days (by article_url)
                       ▼
  draftMarketsFromNews() — one OpenAI-compatible chat call
                       ▼
  validateFields() — hard rules; bad entries are dropped
                       ▼
  insert rows into market_drafts (status = 'pending', school_id = 'all')
                       ▼
  Admin → AI news queue: Approve & publish / Reject
                       ▼
  Approve: insert an OPEN market via service-role client → mark draft approved
  Reject: mark draft rejected
```

**Nothing is published without an admin click.** The cron only fills the queue.

### 4.1b Draft from one story (pasted headline or link)

This is the second entry point, in the same **Admin → AI news** tab:

```
Admin pastes a headline, article text, or public link
                    ▼
  isHttpUrl() — normal links only; localhost/private hosts rejected
                    ▼
  Link? → fetchArticleContext() reads <title>/og:title + description (12s, 10-min cache)
          If the page can't be read: friendly error asking for the text
                    ▼
  draftMarketsFromStory() — one chat call, up to 3 DIFFERENT Yes/No outcomes
                    ▼
  validateFields() — same hard rules as the news scan; duplicate questions dropped
                    ▼
  dedupe against pending/approved market_drafts from the last 14 days
                    ▼
  insert rows into market_drafts:
    status='pending', school_id='all', feed_name='Pasted story',
    headline=title or pasted text, article_url=link or ''
                    ▼
  Same review queue below: Approve & publish / Reject
```

- Entered through the admin-only `draftStoryMarkets()` server action.
- Text input has no link, so `article_url` is `''` and the review card shows the headline as plain text.
- The model may return 1–3 markets; it is told not to reword the same question and to return none when the story is unsuitable.
- Re-pasting the same story only adds markets that are not already queued.

### 4.2 News sources

Defined in `NEWS_FEEDS` in `lib/news.ts`. Add/remove entries there; no other code change is needed.

| Feed | Category hint | Fallback |
|---|---|---|
| Punch Nigeria | Politics & News | Google News `site:punchng.com` |
| Vanguard Nigeria | Politics & News | Google News |
| The Guardian Nigeria | Politics & News | Google News |
| Premium Times | Politics & News | Google News |
| Channels Television | Politics & News | Google News |
| BBC News Africa | Politics & News | — |
| BBC Sport | Football | — |
| Complete Sports | Football | Google News |
| Techpoint Africa | Tech & Crypto | Google News |

The parser is dependency-free: handles RSS `<item>` and Atom `<entry>`, entities, CDATA, HTML stripping, Atom link attributes, and Google News "publisher suffix" cleanup. A broken feed never blocks the others (`Promise.allSettled`); errors are returned in `errors`.

### 4.3 AI rules and validation

`lib/ai.ts` defines `MARKET_RULES`: Yes/No only, 12–160 chars ending in `?`, one checkable YES condition, official source, a valid category, closes in 1–336 hours, confidence 0–1, one-sentence reviewer reasoning. It forbids death/injury/crime victims/minors/private people/sexual content, already-decided outcomes, unverifiable claims, and vague "will X comment" ideas. The model must return only JSON; code fences are tolerated.

`validateFields()` enforces the limits and drops invalid drafts. Only URLs that came from the input are accepted, and duplicates are skipped.

### 4.4 Files

| File | Responsibility |
|---|---|
| `lib/news.ts` | Feed list, RSS/Atom parsing, fetch/caching, marketability filter, shortlist; `fetchArticleContext()` + `isHttpUrl()` for pasted links |
| `lib/ai.ts` | Prompt rules, OpenAI-compatible call, retries, JSON extraction, field validation; `draftMarketsFromStory()` for one story |
| `lib/marketDrafts.ts` | Orchestrates fetch → shortlist → AI → insert (`ScanResult`); `draftStoryIntoQueue()` for one pasted story |
| `app/actions/news.ts` | Server actions: `scanNews`, `draftStoryMarkets`, `approveDraft`, `rejectDraft`, `draftMarketFields` |
| `app/api/news/scan/route.ts` | Cron endpoint; `maxDuration = 60`; timing-safe secret check |
| `app/admin/NewsPanel.tsx` | Client review queue: scan button, "Draft from one story" box, approve/reject, source link, confidence |
| `app/admin/sections.tsx` | `NewsSection` server wrapper (fetch drafts + feeds + config) |
| `app/admin/page.tsx` | "AI news" tab and pending badge |
| `app/propose/ProposeForm.tsx` | "Draft with AI" box; fills fields for the proposer to review and submit |
| `lib/env.ts` | `aiApiKey`, `aiBaseUrl`, `aiModel`, `isAiConfigured` (only checks the key) |
| `lib/types.ts` | `MarketDraft` and related types |
| `.env.example`, `docs/SETUP.md` | Configuration docs |
| `supabase/migrations/0034_ai_market_drafts.sql` | Table, indexes, RLS, `news_tick()`, pg_cron job |

### 4.5 Environment variables

```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
PAYSTACK_SECRET_KEY=

# AI (any OpenAI-compatible chat-completions API)
AI_API_KEY=
AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
AI_MODEL=gemini-3.8-flash
```

- `isAiConfigured` is true only when `AI_API_KEY` is non-empty; otherwise scanning is disabled and the UI explains why.
- The block above is what this deployment uses (Gemini). `.env.example` deliberately still shows the generic/OpenAI defaults; keep it provider-neutral and put real values only in `.env.local` / Vercel.
- Gemini's OpenAI-compatible base URL is used. `gemini-2.0-flash` is retired; use `gemini-3.8-flash` (or another current Gemini chat model).
- The same three AI variables must exist in **Vercel → Settings → Environment Variables**. Changing an env var requires a redeploy.
- `.env.local` is gitignored. Never print its values.

### 4.6 Database (`0034`)

`public.market_drafts` holds the review queue:

- `status` ∈ `pending | approved | rejected` (default `pending`)
- `question`, `category`, `criteria`, `source`, `school_id` (default `'all'`), `closes_at`
- provenance: `headline`, `article_url`, `feed_name`, `published_at`
- AI notes: `ai_model`, `confidence`, `reasoning`
- review bookkeeping: `created_by`, `reviewed_by`, `reviewed_at`, `market_id`
- indexes on `(status, created_at desc)` and `article_url`
- RLS enabled; admins may `select`; app reads/writes use the service-role client
- `anon` has no access

`approveDraft()` guards against expired drafts (must close >5 minutes in the future) and duplicate live/pending questions, builds a human-readable criteria string with the Lagos closing time, inserts an open `pool` market (`initial_prob = 0.5`, `auto_approved = false`), links the draft to the market, revalidates the layout and dispatches notifications in `after()`.

### 4.7 Cron

Migration `0034` creates `public.news_tick()` and, when available, `pg_cron` + `pg_net`:

- job name `unipred-news`, schedule `0 5 * * *` UTC = **06:00 Africa/Lagos**
- `news_tick()` reads `settings.site_url` (currently `https://unipred.site`) and `app_secrets.cron_secret`, then POSTs to `/api/news/scan` with header `x-cron-secret`
- route compares the secret with `timingSafeEqual`, returns **403** on mismatch, **503** if `AI_API_KEY` is missing, **500** on scan failure
- if `pg_cron`/`pg_net` are unavailable, schedule an external cron hitting the same route with the same header; the secret lives in `app_secrets` (do not rotate one side only)

### 4.8 Testing the feature

1. Admin signs in.
2. Open **Admin → AI news** (`/admin?tab=news`).
3. "Scan news now" should add drafts (or say none were good enough).
4. **Draft from one story**: paste a headline, a few lines of text, or a link. It should add up to 3 drafts with feed name "Pasted story". A text-only story has no clickable source link.
5. Review a draft, then **Approve & publish** or **Reject**.
6. Approved markets appear on `/markets` (General / all universities).
7. Unsigned `POST /api/news/scan` must return 403.

Local scans and story drafting need a non-empty `AI_API_KEY` in `.env.local` and a restart.

---

## 5. Environment quirks (read before running commands)

### 5.1 Shell is PowerShell

- The shell tool runs **PowerShell**; the profile can hang on startup. Prefix commands with `cmd /c` to bypass it.
- Nested quotes break easily (`cmd /c "curl ... \"...\""`). For anything non-trivial, write a `.cmd` or `.cjs` file under `C:\Users\prosp\AppData\Local\Temp\opencode` and run it with `cmd /c`.
- `%` in `curl -w` formats is painful through PowerShell. Worse, `%{http_code}` inside a `.cmd` gets mangled by `cmd` variable expansion ("no URL specified"). Use a small Node `fetch` script in `C:\Users\prosp\AppData\Local\Temp\opencode` for multi-route probes (see §6).
- Avoid inline JS with `>`/regex on the command line; the shell scanner may reject it as a redirect. Write a script file instead.
- Commit messages with spaces/semicolons: use `git commit -F <file>` instead of `-m "..."`.

### 5.2 OneDrive filesystem is slow

- The project lives under `C:\Users\prosp\OneDrive\Desktop\predmarket`.
- First dev compile: ~15–35s. `next build`: ~1–3 minutes. `tsc --noEmit`: 1–3 minutes.
- Next prints "Slow filesystem detected" — normal here, not a failure.
- Commands can appear to hang at startup; give them time. The shell tool may need a larger timeout.

### 5.3 `next dev` and Google Fonts

Symptom in `next dev`:

```
Module not found: Can't resolve '@vercel/turbopack-next/internal/font/google/font'
Connection timed out when requesting https://fonts.gstatic.com/...
GET /login 500
```

Cause: during dev compile, `next/font/google` downloads many font files in parallel; on this connection they time out. Next then references a generated font module that was never created, so every page 500s. This is an **environment/network problem**, not an app bug. Node can often fetch a single font fine.

What was tried and then **reverted at the user's request**:

- scoping the Tailwind Turbopack rule (`condition: { not: "foreign" }`, then `"app/globals.css"`)
- self-hosting the same Inter/Playfair variable fonts with `next/font/local`

**Current intended configuration is the original one** (`next/font/google` + `*.css` Turbopack rule). Do not change it without asking.

Reliable way to get a working local site:

```bat
cmd /c "npx next build"
cmd /c "npx next start"
```

Production builds on Vercel download the fonts successfully.

### 5.4 Network

- Pushes to GitHub sometimes fail with `RPC failed` / `Failed to connect to github.com:443`. **Retry the same push**; it has succeeded on retry before.
- `https://unipred.site` may time out from this machine even when the deployment is fine. The GitHub commit-status API is a reliable alternative (see §8).
- Supabase/network hiccups can appear as `TypeError: fetch failed` during revalidation; usually transient.

### 5.5 No deployment CLIs

- There is no `.vercel` directory, no `vercel` CLI and no `gh` CLI.
- Deployment is the GitHub → Vercel integration: push `main`, then check the commit status.
- Do not run `vercel` or `gh` commands expecting them to exist.

---

## 6. Local development runbook

From the repo root:

```bat
:: fresh install (only when node_modules is missing)
cmd /c "npm install"

:: reliable production-style local server
cmd /c "npx next build"
cmd /c "npx next start"     :: run in the background; serves http://localhost:3000

:: or, only if Google Fonts is reachable
cmd /c "npm run dev"
```

Stop a stale server:

```bat
cmd /c "netstat -ano | findstr :3000 | findstr LISTENING"
cmd /c "taskkill /PID <pid> /T /F"
```

Probe pages (run `curl.exe` directly, without wrapping it in `cmd /c`):

```powershell
curl.exe -s -o NUL -w "%{http_code}" --max-time 60 http://127.0.0.1:3000/login
```

For several routes, write a small Node script. Do **not** use `%{http_code}` inside a `.cmd` file — `cmd` expands it and curl says "no URL specified":

```js
// C:\Users\prosp\AppData\Local\Temp\opencode\probe.cjs
const checks = [
  ["/", "GET", 200],
  ["/login", "GET", 200],
  ["/markets", "GET", 200],
  ["/admin", "GET", 307],
  ["/propose", "GET", 307],
  ["/api/news/scan", "POST", 403],
];
(async () => {
  for (const [path, method, expect] of checks) {
    const res = await fetch(`http://127.0.0.1:3000${path}`, { method, redirect: "manual" });
    const location = res.headers.get("location");
    console.log(`${method} ${path} -> ${res.status}${location ? ` (-> ${location})` : ""}${res.status === expect ? "" : ` expected ${expect}`}`);
  }
})();
```

```bat
cmd /c "node C:\Users\prosp\AppData\Local\Temp\opencode\probe.cjs"
```

Expected when signed out:

| Route | Expected |
|---|---|
| `/` | 200 |
| `/login` | 200 |
| `/markets` | 200 |
| `/admin` | 307 → `/login?next=%2Fadmin` |
| `/propose` | 307 → login |
| `POST /api/news/scan` without secret | 403 |

---

## 7. Verify before pushing

Run at minimum:

```bat
cmd /c "npx tsc --noEmit"
cmd /c "npx eslint <changed files>"
cmd /c "npx next build"
```

Then start the build and probe the routes above. A successful build ends with `Generating static pages (33/33)` and a route table (as of this writing). For styling regressions, confirm the served CSS still contains Tailwind rules (`\.flex\{[^}]*display:flex`, `--font-inter`) and that the HTML links a CSS file.

Do not claim a change works because it typechecks; this codebase has had runtime DB/route bugs that TypeScript cannot see.

---

## 8. Deploy runbook

1. Ensure `git status --short` is clean and checks in §7 pass.
2. Commit (message file avoids shell quoting):
   ```bat
   cmd /c "git add <files> && git commit -F C:\Users\prosp\AppData\Local\Temp\opencode\commit-msg.txt"
   ```
3. Push (retry on connection failure):
   ```bat
   cmd /c "git push origin main"
   ```
4. Check the Vercel deployment through GitHub's status API (short SHA works):
   ```
   https://api.github.com/repos/Prosperlinho/unipred/commits/<sha>/status
   ```
   Look for `"context":"Vercel"`, `"state":"success"`, `"description":"Deployment has completed"`.
5. Probe the live site: `/` and `/login` must return 200; `/admin` must redirect to login.
6. If environment variables changed, trigger a **new redeploy** in Vercel — env changes are only picked up by a new build.
7. Apply database migrations separately (Supabase SQL editor / CLI), in numeric order. `0034` is already applied to the project used by `.env.local`; if production points at a different Supabase project, run it there too.

Rollback: prefer `git revert <sha>` + push (keeps history clear). Do not force-push `main`.

---

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Every page 500s in `next dev`; log shows `@vercel/turbopack-next/internal/font/google/font` | Google Fonts download timeout during dev compile | Use `npx next build` + `npx next start`. **Do not edit layout/config.** |
| App "looks scattered" / wrong font locally | Dev fallback font after a failed font download | Same as above; production build is unaffected. Ask before changing typography. |
| Gemini 404: "model ... is no longer available" | Retired model name | Set `AI_MODEL` to a current model (e.g. `gemini-3.8-flash`) and redeploy |
| Gemini 503: "experiencing high demand" | Provider overload | Retries now absorb brief spikes; wait or switch `AI_MODEL` if persistent |
| "AI is not configured" | `AI_API_KEY` empty/missing | Add it to `.env.local` (restart) and Vercel (redeploy) |
| Cron route returns 403 | `x-cron-secret` mismatch/empty | Ensure `app_secrets.cron_secret` exists and matches; check `settings.site_url` |
| Cron route returns 503 | `AI_API_KEY` missing in that environment | Configure the key and redeploy |
| Scan says no ideas | Feeds returned only stale/unmarketable items, or all were already queued | Try later; check `ScanResult.errors`; add feeds in `NEWS_FEEDS` |
| "That link could not be read" in the story box | The site blocked the bot or returned a non-HTML response | Paste the headline or article text instead; some publishers block server fetches |
| Story box says no market was found | Story is opinion/unsuitable or the model was too strict | Add a few lines of concrete facts and retry; check `AI_MODEL` / provider status |
| `git push` fails with connection/RPC error | Flaky network | Retry the same command |
| `TypeError: fetch failed` during revalidation | Supabase/network hiccup | Usually transient; retry the request |
| Port 3000 already in use | Old dev/start process | `netstat` + `taskkill`, or use another port with `--port` |
| Build or typecheck seems stuck | OneDrive slow filesystem | Wait; increase the shell timeout |

---

## 10. Do not break

1. **Typography/config stay as-is.** `app/layout.tsx` uses `next/font/google`; `next.config.ts` keeps `turbopack.rules["*.css"]`, `allowedDevOrigins`, `outputFileTracingIncludes` for card fonts, and the 4 MB server-action limit. No `app/fonts/` directory.
2. **Secrets stay secret.** Never read/print `.env.local`, never commit it, never put keys in code or docs. `.env.example` holds placeholders only.
3. **Review-first AI.** Scanning and one-story drafting must only insert `pending` drafts. Never auto-publish AI ideas. `school_id` for AI drafts is `'all'`.
4. **Cron is authenticated.** Keep the timing-safe `x-cron-secret` check; never weaken it to a query param or remove it.
5. **Service-role client is server-only.** Never import `lib/supabase/admin` into a client component.
6. **Keep public routes/labels stable.** Users know Admin → AI news, "Scan news now", "Draft from one story", "Approve & publish", "Reject", the General tab, etc. Renaming is a product decision.
7. **Pasted links are untrusted.** Keep `isHttpUrl()` blocking localhost/private hosts, keep a fetch timeout, and never render `article_url` as a link unless it is a real `http(s)` URL.
8. **Migrations are append-only.** Add `0035_...sql`; do not edit an applied migration.
9. **Do not remove the Next.js block in `AGENTS.md`.** `next dev` re-adds it; committing it keeps the tree clean.
10. **Verify runtime, not just types.** Build + route probes before pushing.
11. **Retry flaky network operations** instead of assuming failure; GitHub and the live site are intermittent from this machine.

When adding a news source: edit `NEWS_FEEDS` only, keep a fallback when the publisher blocks RSS, and prefer feeds with real article URLs. When changing AI provider: keep the OpenAI-compatible `/chat/completions` shape and update `.env.example` with placeholders, not keys.

---

## 11. Open items / possible next steps

- Fill `AI_API_KEY` in `.env.local` (the key name exists; confirm it is non-empty) if you want to test scans or the one-story box locally; restart the server afterwards.
- Test **Draft from one story** on the deployed site with an admin account: paste a Punch link and a plain headline, confirm up to 3 pending drafts appear and approve/reject works.
- Confirm Vercel has `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL=gemini-3.8-flash`; redeploy after any change.
- If 503s persist, add an `AI_FALLBACK_MODEL` or switch to a less-loaded Gemini flash model.
- `pg_cron`/`pg_net` are optional; if unavailable on the Supabase plan, use an external scheduler for `/api/news/scan`.
- The project has no automated test suite; build + route probes are the current safety net.
- If the production Supabase project differs from `.env.local`, apply migration `0034` there and verify `market_drafts` + `news_tick()`.

---

## 12. File map (AI feature)

```
app/actions/news.ts                    server actions (scan/one-story/approve/reject/draft)
app/admin/NewsPanel.tsx                review queue UI + "Draft from one story" box
app/admin/sections.tsx                 NewsSection loader
app/admin/page.tsx                     AI news tab + badge
app/api/news/scan/route.ts             cron endpoint (secret + maxDuration)
app/propose/ProposeForm.tsx            "Draft with AI" box
app/propose/page.tsx                   passes AI availability to the form
lib/ai.ts                              prompt, provider call, retries, validation, story markets
lib/env.ts                             AI env + isAiConfigured
lib/marketDrafts.ts                    scan pipeline + one-story inserts
lib/news.ts                            feeds, parser, filters, shortlist, article metadata
lib/types.ts                           MarketDraft and shared types
supabase/migrations/0034_ai_market_drafts.sql
docs/SETUP.md                          setup guide (AI section)
.env.example                           placeholder configuration
```

---

## 13. Quick reference

```bat
:: typecheck / lint / build
cmd /c "npx tsc --noEmit"
cmd /c "npx eslint <files>"
cmd /c "npx next build"

:: local production server
cmd /c "npx next start"

:: git
cmd /c "git status --short"
cmd /c "git log --oneline -5"
cmd /c "git push origin main"

:: deployment status (replace <sha>)
:: https://api.github.com/repos/Prosperlinho/unipred/commits/<sha>/status

:: check env keys without printing values
:: (write a small .cjs that prints only the part before "=" — never the values)
```

If something here is out of date, update this file in the same commit as the change. The next agent will thank you.
