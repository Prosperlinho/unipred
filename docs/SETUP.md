# UniPred setup: Supabase + Paystack (test mode)

About 20 minutes. You need a Supabase account and a Paystack account. Both are free to start.

## 1. Create the Supabase project

1. Go to https://supabase.com/dashboard and click **New project**. Pick a region close to Nigeria (e.g. *West EU (London)* or *Central EU (Frankfurt)*), and set a strong database password.
2. When it's ready, open **SQL Editor → New query** and run these files **in order**, pasting each one and clicking **Run**:
   1. `supabase/migrations/0001_init.sql` (tables, security rules, money functions)
   2. `supabase/migrations/0002_schools.sql` (the university list)
   3. `supabase/migrations/0003_all_universities.sql` (all 330 NUC-approved universities)
   4. `supabase/migrations/0004_templates_autoapprove_referrals.sql` (rule template, auto-approval, naira wording, referrals)
   5. `supabase/migrations/0005_pool_betting.sql` (pool trading: UniPred never risks its own money)
   6. Every later migration in order (`0006` … `0047_dollar_share_value.sql`) in order. Later migrations add WhatsApp bot/rooms (0035-0040), UNP (0041, 0044), testnet USDC display (0042), payout address/withdrawals (0043, 0045), sponsor placements (0046), and $100 winning share (0047).
   7. *(optional)* `supabase/optional_starter_markets.sql`: opens 6 sample markets. Change `v_school` at the top to your launch university first.
3. Open **Authentication → URL Configuration**:
   - **Site URL**: `https://unipred.site`
   - **Redirect URLs**: add only `https://unipred.site/**` and `http://localhost:3000/**`. Don't add wildcard Vercel addresses like `https://unipred-*.vercel.app/**`: anyone can create a Vercel project with that prefix, and it would be allowed to receive login links
4. Open **Authentication → Sign In / Providers → Email** and make sure **Confirm email** is on. For Google sign-in, enable Google provider with your own OAuth client, Site URL `https://unipred.site`, redirect `https://unipred.site/auth/confirm`; email fallback stays on.
5. Open **Project Settings → API Keys** (or **API**) and copy:
   - Project URL → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon` / publishable key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `service_role` / secret key → `SUPABASE_SERVICE_ROLE_KEY` (**keep this secret**)

> Supabase's built-in email sender is limited to a few emails per hour. Before launch, add your own SMTP in **Authentication → Emails → SMTP Settings** (Resend, Brevo, Zoho, etc.).

## 2. Paystack (test mode)

1. Sign up at https://dashboard.paystack.com. You can use test mode before your business is verified.
2. Make sure the toggle at the top says **Test Mode**.
3. **Settings → API Keys & Webhooks**:
   - Copy the **Test Secret Key** (`sk_test_...`) → `PAYSTACK_SECRET_KEY`
   - Set **Test Webhook URL** to `https://unipred.site/api/paystack/webhook`
4. **Settings → Preferences → Transfers**: turn off "Confirm transfers with OTP" so admin payouts don't need an OTP each time.

Test card for deposits: `4084 0840 8408 4081`, any future expiry, CVV `408`, PIN `0000`, OTP `123456`.

## 3. Add the keys

**Locally:** copy `.env.example` to `.env.local` and fill in the four values, then `npm run dev`.

**On Vercel:** Project → **Settings → Environment Variables**, add the same four keys for Production and Preview, then redeploy.

## 4. Make yourself admin

Sign up on the site with your own email and confirm it. Then in Supabase **SQL Editor** run:

```sql
update public.profiles set is_admin = true where username = 'YOUR_USERNAME';
```

Log out and back in. You'll see **Admin** in the header.

## How money moves

| Action | What happens |
| --- | --- |
| Deposit | Paystack checkout → verified server-side and by webhook → wallet credited once |
| Trade | Pool trading (`place_bet` internally): the amount leaves the wallet and goes into the market's YES or NO pool |
| Resolve | Admin picks YES/NO → each correct trader gets their amount back + a share of the other pool (in proportion to their amount), minus UniPred's fee on that profit (`settings.pool_fee_bps`, default 10%) |
| No other side | Nobody traded on the other side → correct traders get their amount back. Nobody traded on the correct side → everyone is refunded |
| Cancel | Admin cancels → every amount is refunded |
| Withdraw | User requests → amount is held → admin approves → Paystack transfer → webhook marks it paid (or refunds on failure) |

UniPred never puts its own money into a market, so there is no liquidity to fund and no risk per market: it only
ever pays winners out of the losing side's money, and keeps its fee from that.

Every balance change is written to the `ledger` table with the balance after it, so you can audit any wallet.

Change the fee and limits any time:

```sql
-- pool_fee_bps: UniPred's cut of the profit (1000 = 10%)
update public.settings set pool_fee_bps = 1000, min_trade_kobo = 10000,
  min_deposit_kobo = 10000, min_withdrawal_kobo = 100000 where id = 1;
```

Auto-approval of student proposals (on by default):

```sql
-- auto_daily_cap: max auto-approved markets per 24h across everyone; extra ones wait for admin
-- max_proposals_per_day: per student
update public.settings set auto_approve = true, auto_daily_cap = 30, max_proposals_per_day = 3 where id = 1;

-- Turn auto-approval off (everything waits in Admin):
update public.settings set auto_approve = false where id = 1;
```

Add a university:

```sql
insert into public.schools (id, name, short_name, state, ownership)
values ('ksu', 'Kogi State University', 'KSU', 'Kogi', 'State');
```

## AI market ideas from news (optional)

UniPred can read Punch and other RSS feeds, ask an AI to draft Yes/No markets, and put the ideas in
**Admin → AI news** for review. **Nothing is published automatically.** An admin taps **Approve & publish**
or **Reject** on each draft.

1. Add an AI key to `.env.local` / Vercel (any OpenAI-compatible provider):

   ```bash
   AI_API_KEY=your-key
   AI_BASE_URL=https://api.openai.com/v1
   AI_MODEL=gpt-4o-mini
   ```

   OpenRouter, Groq and Gemini's compatibility endpoint also work — see `.env.example` for the URLs.

2. Run `supabase/migrations/0034_ai_market_drafts.sql`. It creates `market_drafts` and schedules a
   daily scan at 06:00 Lagos time via pg_cron (if pg_cron + pg_net are enabled on your project).

3. Open **Admin → AI news → Scan news now**. Drafts appear with the source headline, the proposed
   question, the YES rule, the confirming source and the AI's confidence. Edit nothing? Approve it, or
   reject it and scan again later.

The feeds live in `lib/news.ts` (`NEWS_FEEDS`): Punch, Vanguard, The Guardian Nigeria, Premium Times,
Channels TV, BBC Africa, BBC Sport, Complete Sports and Techpoint Africa. Add or remove entries there.

If pg_cron isn't available, call the endpoint from any scheduler:

```bash
curl -X POST https://unipred.site/api/news/scan -H "x-cron-secret: YOUR_CRON_SECRET"
```

Get the secret from Supabase: `select value from public.app_secrets where key = 'cron_secret';`.

Proposers with access also get a **Draft with AI** box on `/propose`: paste a headline or idea and the
form is filled in for them to check and submit.

## Before going live with real naira

- Get the gaming licence(s) your lawyer advises (state-level since the Nov 2024 Supreme Court ruling; FSGRN's URC for multiple states).
- Get Paystack's written approval for this product category on your account.
- Add identity verification (BVN/NIN) before withdrawals.
- Then swap `PAYSTACK_SECRET_KEY` to the `sk_live_...` key and set the **Live** webhook URL.


## Current product state (2026-12-30)

- User-facing balances are testnet USDC. Internal ledger remains kobo.
  A winning share pays $100 testnet USDC; price = chance x $100.
- UNP at `/unp` rewards net realised profit, resolved main-market activity,
  and earned balance above the free cap. UNP is not money, not 1:1 USDC,
  and only sets a share of the first sponsor-funded pool (not funded yet).
- WhatsApp bot runs separately on Render from `bot/`; website pushes must
  not redeploy it. Deploy bot changes manually, one Manual Deploy only.
  Balance is DM-only; group trading is by reply/tag for linked accounts.
- Elysium testnet contracts and SponsorPrizePool are in `docs/ONCHAIN.md`.
  Onchain panel is hidden until `NEXT_PUBLIC_ONCHAIN=1` in Vercel + redeploy.
- Nothing is sent onchain yet: no relayer/treasury signer. Wallet withdrawal
  approval only marks paid for manual sending. Real Paystack naira to real
  USDC is not built and must not be promised.
