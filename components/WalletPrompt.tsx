"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { registerElysiumAddress } from "@/app/actions/usdc";
import { createPasskeyWallet, passkeyAddress } from "@/lib/passkeyWallet";

const DISMISS_KEY = "unipred:wallet-prompt-dismissed";
const WEEK = 7 * 24 * 60 * 60 * 1000;

/**
 * One-time wallet prompt for returning email users without a wallet.
 * Dismissible, returns after a week or before a trade attempt, and never
 * blocks trading or the existing balance.
 */
export function WalletPrompt({ username, hasWallet }: { username: string; hasWallet: boolean }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(hasWallet);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (done || passkeyAddress()) return;
    const dismissed = Number(window.localStorage.getItem(DISMISS_KEY) ?? 0);
    if (Date.now() - dismissed > WEEK) queueMicrotask(() => setOpen(true));
    const onTrade = () => {
      if (!passkeyAddress()) setOpen(true);
    };
    window.addEventListener("unipred:trade-attempt", onTrade);
    return () => window.removeEventListener("unipred:trade-attempt", onTrade);
  }, [done]);

  if (done || !open) return null;

  function later() {
    window.localStorage.setItem(DISMISS_KEY, String(Date.now()));
    setOpen(false);
  }

  function create() {
    start(async () => {
      try {
        const { address } = await createPasskeyWallet(username);
        const r = await registerElysiumAddress(address);
        setMessage(
          r.ok
            ? `Wallet created. ${address.slice(0, 8)}...${address.slice(-6)} is your payout address.`
            : "Wallet created on this phone. Saving the address needs the database update first.",
        );
        setDone(true);
        setTimeout(() => setOpen(false), 2500);
      } catch (e) {
        setMessage(e instanceof Error ? e.message : "Wallet creation did not go through.");
      }
    });
  }

  return (
    <div className="fixed inset-x-3 bottom-20 z-50 mx-auto max-w-md rounded-3xl border border-brand/40 bg-card p-5 shadow-2xl md:bottom-6" role="dialog" aria-label="Create your wallet">
      <h2 className="font-extrabold text-white">Create your wallet</h2>
      <p className="mt-1 text-sm text-muted">
        One fingerprint creates your Elysium wallet. Airdrop and leaderboard payouts in real USDC or HYPE will go to
        this address. Your balance and trading keep working either way.
      </p>
      {message && <p className="mt-3 rounded-xl border border-line bg-bg p-3 text-sm text-white">{message}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={create} disabled={pending} className="rounded-full bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50">
          {pending ? "Creating..." : "Create wallet with passkey"}
        </button>
        <Link href="/settings#airdrop" onClick={later} className="rounded-full border border-line px-4 py-2 text-sm font-bold text-white">
          Paste my own address
        </Link>
        <button type="button" onClick={later} className="rounded-full px-4 py-2 text-sm font-semibold text-muted">
          Later
        </button>
      </div>
    </div>
  );
}
