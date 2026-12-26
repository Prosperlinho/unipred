"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { registerElysiumAddress } from "@/app/actions/usdc";
import { ELYSIUM_TESTNET } from "@/lib/elysium";
import { createPasskeyWallet, passkeyAddress } from "@/lib/passkeyWallet";

export function PasskeyPanel({
  username,
  savedAddress,
}: {
  username: string;
  savedAddress: string | null;
}) {
  const [address, setAddress] = useState<string | null>(savedAddress);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const local = passkeyAddress();
    if (!address && local) queueMicrotask(() => setAddress(local));
  }, [address]);

  function create() {
    start(async () => {
      try {
        const { address: created } = await createPasskeyWallet(username);
        const r = await registerElysiumAddress(created);
        setAddress(created);
        setMessage(
          r.ok
            ? "Wallet created and saved to your account."
            : "Wallet created on this phone. Saving the address needs the database update first.",
        );
      } catch (e) {
        setMessage(e instanceof Error ? e.message : "Wallet creation did not go through.");
      }
    });
  }

  async function copyAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = address;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <section className="mt-4 rounded-3xl border border-line bg-card p-5">
      <h2 className="font-bold text-white">Your wallet</h2>
      {address ? (
        <div className="mt-3 space-y-1 text-sm">
          <div className="flex items-start gap-2 rounded-2xl bg-bg p-3">
            <p className="min-w-0 flex-1 break-all font-mono text-xs leading-5 text-white">{address}</p>
            <button
              type="button"
              onClick={copyAddress}
              aria-label="Copy wallet address"
              className="flex shrink-0 items-center gap-1 rounded-full bg-brand px-3 py-1.5 text-xs font-bold text-black active:scale-95"
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <a
            href={`${ELYSIUM_TESTNET.explorerUrl}/address/${address}`}
            target="_blank"
            rel="noreferrer"
            className="inline-block text-xs font-semibold text-brand hover:underline"
          >
            View on explorer
          </a>
        </div>
      ) : (
        <button
          type="button"
          onClick={create}
          disabled={pending}
          className="mt-3 rounded-full bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50"
        >
          {pending ? "Creating..." : "Create wallet"}
        </button>
      )}
      {message && <p className="mt-3 rounded-xl border border-line bg-bg p-3 text-sm text-white">{message}</p>}
    </section>
  );
}
