import type { Metadata } from "next";
import type { ReactNode } from "react";
import { signOut } from "@/app/actions/auth";
import { Container } from "@/components/Container";
import { PasswordForm } from "@/components/PasswordForm";
import { requireViewer } from "@/lib/auth";
import { getActiveSchools, getSchools } from "@/lib/data";
import { paystack, type Bank } from "@/lib/paystack";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { PayoutAccount } from "@/lib/types";
import { isValidFullName } from "@/lib/identity";
import { LeaderboardToggle, PayoutForm, ProfileForm, SetFullNameForm, WhatsAppLinkForm } from "./SettingsForms";
import { AlertsCard } from "@/components/AppAlerts";
import { AirdropWalletCard } from "./AirdropWalletCard";

export const metadata: Metadata = { title: "Settings · UniPred" };

function Section({ id, title, subtitle, children }: { id: string; title: string; subtitle: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 rounded-2xl border border-line bg-card p-5">
      <h2 className="font-semibold text-white">{title}</h2>
      {subtitle ? <p className="mb-4 text-xs text-muted">{subtitle}</p> : <div className="mb-3" />}
      {children}
    </section>
  );
}

async function loadBanks(): Promise<{ banks: Bank[]; error: string | null }> {
  try {
    return { banks: await paystack.listBanks(), error: null };
  } catch (e) {
    return { banks: [], error: e instanceof Error ? e.message : "Couldn't load the bank list." };
  }
}

export default async function SettingsPage() {
  const viewer = await requireViewer("/settings");
  const supabase = await createClient();

  const [allSchools, activeSchools, { data: account }, bankList, { data: whatsappLink }, walletRow] = await Promise.all([
    getSchools(),
    getActiveSchools(),
    supabase
      .from("payout_accounts")
      .select("bank_code, bank_name, account_number, account_name")
      .eq("user_id", viewer.id)
      .maybeSingle<PayoutAccount>(),
    loadBanks(),
    // Null until migration 0035 is applied; the section still renders.
    createAdminClient().from("whatsapp_links").select("phone").eq("user_id", viewer.id).maybeSingle(),
    // Null until migrations 0042/0043 are applied; the section still renders.
    supabase.from("profiles").select("elysium_address, payout_address, payout_address_source").eq("id", viewer.id).maybeSingle(),
  ]);
  const wallet = (walletRow.data ?? null) as {
    elysium_address: string | null;
    payout_address: string | null;
    payout_address_source: string | null;
  } | null;

  return (
    <Container narrow>
      <h1 className="mb-1 text-xl font-extrabold tracking-tight text-white sm:text-2xl">Settings</h1>
      <p className="mb-6 text-sm text-muted">Signed in as {viewer.email}</p>

      <div className="space-y-4">
        <Section id="profile" title="Profile" subtitle="Username and university.">
          <ProfileForm
            profile={viewer.profile}
            schools={[
              ...activeSchools,
              ...allSchools.filter((sc) => sc.id === viewer.profile.school_id && sc.active === false),
            ]}
          />
        </Section>

        <Section id="payout" title="Payout bank account" subtitle="Must be in your own name.">
          {isValidFullName(viewer.profile.full_name ?? "") ? (
            <PayoutForm banks={bankList.banks} current={account ?? null} banksError={bankList.error} />
          ) : (
            <SetFullNameForm />
          )}
        </Section>

        <Section id="airdrop" title="Wallet and airdrop address" subtitle="Where real USDC or HYPE payouts will be sent.">
          <AirdropWalletCard
            username={viewer.profile.username}
            savedPasskeyAddress={wallet?.elysium_address ?? null}
            savedPayoutAddress={wallet?.payout_address ?? null}
            savedSource={wallet?.payout_address_source ?? null}
          />
        </Section>

        <Section id="whatsapp" title="WhatsApp trading" subtitle="Trade from the WhatsApp group bot.">
          <WhatsAppLinkForm linkedPhone={whatsappLink?.phone ?? null} />
        </Section>

        <Section id="notifications" title="Notifications and app" subtitle="Turn phone alerts on or off, and install UniPred on this phone.">
          <AlertsCard />
        </Section>

        <Section id="privacy" title="Leaderboard" subtitle="Show or hide yourself.">
          <LeaderboardToggle hidden={!!viewer.profile.leaderboard_hidden} />
        </Section>

        <Section id="password" title="Password" subtitle="">
          <PasswordForm />
        </Section>

        <form action={signOut}>
          <button
            type="submit"
            className="w-full rounded-xl border border-line py-3 text-sm font-semibold text-muted transition hover:border-no/50 hover:text-no"
          >
            Log out
          </button>
        </form>
      </div>
    </Container>
  );
}
