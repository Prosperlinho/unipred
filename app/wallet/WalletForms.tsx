"use client";

import { ArrowDownToLine, ArrowUpFromLine, Loader2 } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { requestWithdrawal, startDeposit } from "@/app/actions/wallet";
import { FormMessage, inputCls } from "@/components/forms";
import { useUI } from "@/context/UIContext";
import { formatMoney, formatNaira, usdToKobo, koboToUsd } from "@/lib/format";
import type { PayoutAccount } from "@/lib/types";
import { validatePayoutAddress } from "@/lib/address";
import { passkeyAddress } from "@/lib/passkeyWallet";

const QUICK = [1, 5, 10, 25];

function AmountInput({
  id,
  value,
  onChange,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-lg font-semibold text-muted">$</span>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        min="0"
        step="0.01"
        placeholder="0"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputCls} py-3 pl-8 text-lg font-semibold tabular-nums`}
      />
    </div>
  );
}

export function DepositForm({ minKobo }: { minKobo: number }) {
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const kobo = usdToKobo(Number.parseFloat(amount) || 0);

  const submit = () => {
    setError(null);
    startTransition(async () => {
      const res = await startDeposit(kobo);
      if (!res.ok) return setError(res.error);
      window.location.href = res.value;
    });
  };

  return (
    <div className="space-y-3">
      <label htmlFor="deposit-amount" className="block text-xs font-semibold text-white">
        Amount to add (testnet USDC)
      </label>
      <AmountInput id="deposit-amount" value={amount} onChange={setAmount} disabled={pending} />
      <div className="grid grid-cols-4 gap-2">
        {QUICK.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => setAmount(String(q))}
            className="rounded-lg border border-line bg-bg py-1.5 text-xs font-semibold text-white hover:bg-card-2"
          >
            ${q}
          </button>
        ))}
      </div>
      {error && <FormMessage error={error} />}
      <button
        type="button"
        onClick={submit}
        disabled={pending || kobo < minKobo}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 font-bold text-black transition hover:brightness-110 disabled:cursor-not-allowed disabled:bg-card-2 disabled:text-muted"
      >
        {pending ? <Loader2 className="size-4 animate-spin" /> : <ArrowDownToLine className="size-4" />}
        {pending ? "Opening Paystack..." : kobo >= minKobo ? `Pay ${formatMoney(kobo)} (${formatNaira(kobo)} via Paystack)` : `Minimum ${formatMoney(minKobo)}`}
      </button>
      <p className="text-center text-[11px] text-muted">Card, bank transfer or USSD via Paystack.</p>
    </div>
  );
}

export function WithdrawForm({
  minKobo,
  balanceKobo,
  account,
  savedWalletAddress,
}: {
  minKobo: number;
  balanceKobo: number;
  account: PayoutAccount | null;
  savedWalletAddress: string | null;
}) {
  const { toast } = useUI();
  const [destination, setDestination] = useState<"wallet" | "bank">("wallet");
  const [address, setAddress] = useState(savedWalletAddress ?? "");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const kobo = usdToKobo(Number.parseFloat(amount) || 0);
  const checked = address.trim() ? validatePayoutAddress(address) : null;
  const addressError = checked && !checked.ok ? checked.error : null;
  const blocker =
    kobo > balanceKobo
      ? "More than your balance"
      : kobo > 0 && kobo < minKobo
        ? `Minimum ${formatMoney(minKobo)}`
        : destination === "wallet" && !checked?.ok
          ? "Enter a valid wallet address"
          : destination === "bank" && !account
            ? "Add a bank account first"
            : null;

  const useMyWallet = () => {
    const mine = savedWalletAddress ?? passkeyAddress();
    if (mine) setAddress(mine);
    else setError("No saved wallet address yet. Paste an address, or create your wallet below.");
  };

  const submit = () => {
    setError(null);
    startTransition(async () => {
      const res =
        destination === "wallet" && checked?.ok
          ? await requestWithdrawal(kobo, { type: "wallet", address: checked.address })
          : await requestWithdrawal(kobo, { type: "bank" });
      if (!res.ok) return setError(res.error);
      setAmount("");
      toast(
        destination === "wallet"
          ? "Withdrawal requested. Testnet USDC will be sent to that wallet after review."
          : "Withdrawal requested. We'll send it to your bank after review.",
      );
    });
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2" role="tablist" aria-label="Withdraw destination">
        {(["wallet", "bank"] as const).map((d) => (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={destination === d}
            onClick={() => setDestination(d)}
            className={`rounded-xl border px-3 py-2.5 text-sm font-bold ${destination === d ? "border-brand bg-brand text-black" : "border-line bg-bg text-white"}`}
          >
            {d === "wallet" ? "Wallet address" : "Bank"}
          </button>
        ))}
      </div>

      {destination === "wallet" ? (
        <div className="space-y-2">
          <label htmlFor="withdraw-address" className="block text-xs font-semibold text-white">
            Send USDC to this wallet address
          </label>
          <input
            id="withdraw-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="0x..."
            autoComplete="off"
            spellCheck={false}
            inputMode="text"
            className={`${inputCls} py-3 font-mono text-sm`}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={useMyWallet} className="rounded-full border border-line px-3 py-1.5 text-xs font-bold text-white">
              Use my wallet
            </button>
            {checked?.ok && <span className="text-xs font-semibold text-yes">Address checks out.</span>}
          </div>
          {addressError && <p className="text-xs text-no">{addressError}</p>}
          <p className="rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-xs text-amber-100">
            Testnet USDC only, no real value yet. Check the address carefully. A wrong address cannot be reversed.
          </p>
        </div>
      ) : account ? (
        <div className="rounded-xl bg-bg px-3 py-2 text-xs">
          <p className="text-muted">Paying out to</p>
          <p className="font-semibold text-white">
            {account.account_name} · {account.bank_name} ••{account.account_number.slice(-4)}
          </p>
        </div>
      ) : (
        <div className="space-y-2 text-sm">
          <p className="text-muted">Add the bank account you want to be paid into first.</p>
          <Link href="/settings#payout" className="inline-block rounded-xl border border-line px-4 py-2 font-semibold text-white hover:bg-card-2">
            Add payout account
          </Link>
        </div>
      )}

      <label htmlFor="withdraw-amount" className="block text-xs font-semibold text-white">
        Amount to withdraw (testnet USDC)
      </label>
      <AmountInput id="withdraw-amount" value={amount} onChange={setAmount} disabled={pending} />
      <button
        type="button"
        onClick={() => setAmount(koboToUsd(balanceKobo).toFixed(2))}
        className="text-xs font-semibold text-brand hover:underline"
      >
        Withdraw everything ({formatMoney(Math.floor(balanceKobo / 100) * 100)})
      </button>
      {error && <FormMessage error={error} />}
      <button
        type="button"
        onClick={submit}
        disabled={pending || kobo <= 0 || !!blocker}
        className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/40 py-3 font-bold text-white transition hover:border-white hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {pending ? <Loader2 className="size-4 animate-spin" /> : <ArrowUpFromLine className="size-4" />}
        {pending ? "Requesting..." : (blocker ?? (kobo > 0 ? `Withdraw ${formatMoney(kobo)}` : "Enter an amount"))}
      </button>
      <p className="text-center text-[11px] text-muted">The amount is held from your balance while we review it.</p>
    </div>
  );
}
