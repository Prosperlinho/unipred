"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { registerElysiumAddress, savePayoutAddress } from "@/app/actions/usdc";
import { validatePayoutAddress } from "@/lib/address";
import { createPasskeyWallet, passkeyAddress, unlockPasskeyWallet } from "@/lib/passkeyWallet";

export function AirdropWalletCard({
  username,
  savedPasskeyAddress,
  savedPayoutAddress,
  savedSource,
}: {
  username: string;
  savedPasskeyAddress: string | null;
  savedPayoutAddress: string | null;
  savedSource: string | null;
}) {
  const [passkey, setPasskey] = useState<string | null>(savedPasskeyAddress);
  const [payout, setPayout] = useState<string | null>(savedPayoutAddress);
  const [source, setSource] = useState<string | null>(savedSource);
  const [external, setExternal] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const local = passkeyAddress();
    if (!passkey && local) queueMicrotask(() => setPasskey(local));
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function createWallet() {
    start(async () => {
      try {
        const { address } = await createPasskeyWallet(username);
        const r = await registerElysiumAddress(address);
        setPasskey(address);
        if (!payout) {
          setPayout(address);
          setSource("passkey");
        }
        setMessage(
          r.ok
            ? "Wallet created with your passkey. This address is now your payout address."
            : "Wallet created on this phone. Saving needs the database update first.",
        );
      } catch (e) {
        setMessage(e instanceof Error ? e.message : "Wallet creation did not go through.");
      }
    });
  }

  function saveExternal() {
    const checked = validatePayoutAddress(external);
    if (!checked.ok) {
      setMessage(checked.error);
      return;
    }
    if (!confirmed) {
      setMessage("Tick the confirmation first. A wrong address can lose your payout for good.");
      return;
    }
    start(async () => {
      const r = await savePayoutAddress(checked.address, "external");
      if (r.ok) {
        setPayout(checked.address);
        setSource("external");
        setExternal("");
        setConfirmed(false);
        setMessage("Mainnet payout address saved.");
      } else {
        setMessage(r.error);
      }
    });
  }

  function usePasskeyAsPayout() {
    if (!passkey) return;
    start(async () => {
      const r = await savePayoutAddress(passkey, "passkey");
      if (r.ok) {
        setPayout(passkey);
        setSource("passkey");
        setMessage("Your passkey wallet is now your payout address.");
      } else setMessage(r.error);
    });
  }

  function exportKey() {
    start(async () => {
      try {
        const { privateKey } = await unlockPasskeyWallet();
        const hex = "0x" + [...privateKey].map((b) => b.toString(16).padStart(2, "0")).join("");
        setExported(hex);
        if (hideTimer.current) clearTimeout(hideTimer.current);
        hideTimer.current = setTimeout(() => setExported(null), 30_000);
      } catch (e) {
        setMessage(e instanceof Error ? e.message : "Export did not go through.");
      }
    });
  }

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(`${label} copied.`);
    } catch {
      setMessage("Copy did not work on this phone. Press and hold the text to copy it.");
    }
  };

  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>Create your wallet with your fingerprint, or paste an address you already own.</li>
        <li>That address receives real USDC or HYPE when airdrop and leaderboard payouts are sent.</li>
        <li>Testnet balance is for practice. Mainnet payout address is where real value goes. Same address format, different networks.</li>
      </ol>

      <div className="rounded-2xl border border-line bg-bg p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">Passkey wallet</p>
        {passkey ? (
          <>
            <p className="mt-1 break-all font-mono text-xs text-white">{passkey}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => copy(passkey, "Wallet address")} className="rounded-full border border-line px-3 py-1.5 text-xs font-bold text-white">
                Copy address
              </button>
              {payout !== passkey && (
                <button type="button" onClick={usePasskeyAsPayout} disabled={pending} className="rounded-full border border-line px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50">
                  Use as payout address
                </button>
              )}
            </div>
          </>
        ) : (
          <button type="button" onClick={createWallet} disabled={pending} className="mt-2 rounded-full bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50">
            {pending ? "Creating..." : "Create wallet with passkey"}
          </button>
        )}
      </div>

      <div className="rounded-2xl border border-brand/30 bg-brand/5 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">Mainnet payout address</p>
        {payout ? (
          <>
            <p className="mt-1 break-all font-mono text-xs text-white">{payout}</p>
            <p className="mt-1 text-xs text-muted">
              Source: {source === "external" ? "address you pasted" : "your passkey wallet"}. Real USDC or HYPE
              payouts go here on Elysium mainnet.
            </p>
            <button type="button" onClick={() => copy(payout, "Payout address")} className="mt-2 rounded-full border border-line px-3 py-1.5 text-xs font-bold text-white">
              Copy payout address
            </button>
          </>
        ) : (
          <p className="mt-1 text-sm text-amber-300">No payout address yet. Add one so you do not miss a distribution.</p>
        )}
        <div className="mt-4 space-y-2">
          <label htmlFor="payout_address" className="block text-xs font-semibold text-white">
            Or paste your own Elysium mainnet address
          </label>
          <input
            id="payout_address"
            value={external}
            onChange={(e) => setExternal(e.target.value)}
            placeholder="0x..."
            autoComplete="off"
            spellCheck={false}
            className="w-full rounded-xl border border-line bg-card px-3 py-2.5 font-mono text-sm text-white placeholder:text-muted focus:border-brand focus:outline-none"
          />
          <label className="flex items-start gap-2 text-xs text-muted">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
            I checked this address. I know a wrong address can lose my payout for good, and UniPred cannot reverse it.
          </label>
          <button type="button" onClick={saveExternal} disabled={pending || !external.trim()} className="rounded-full bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50">
            Save payout address
          </button>
        </div>
      </div>

      {passkey && (
        <details className="rounded-2xl border border-line bg-bg p-4">
          <summary className="cursor-pointer text-sm font-bold text-white">Advanced: export private key</summary>
          <p className="mt-2 text-xs text-amber-300">
            Honest advice: most people should not export. Anyone with this key owns the wallet and everything in it.
            UniPred never sees it and cannot recover it for you. Only export to move to another wallet app, then store
            it offline. Never send it to anyone, including UniPred support.
          </p>
          {!exported ? (
            <button type="button" onClick={exportKey} disabled={pending} className="mt-3 rounded-full border border-amber-400/40 px-4 py-2 text-sm font-bold text-amber-200 disabled:opacity-50">
              Confirm with passkey and show key
            </button>
          ) : (
            <div className="mt-3 space-y-2">
              <p className="break-all rounded-xl bg-black/40 p-3 font-mono text-xs text-white">{exported}</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => copy(exported, "Private key")} className="rounded-full border border-line px-3 py-1.5 text-xs font-bold text-white">
                  Copy key
                </button>
                <button type="button" onClick={() => setExported(null)} className="rounded-full border border-line px-3 py-1.5 text-xs font-bold text-white">
                  Hide now
                </button>
              </div>
              <p className="text-[11px] text-muted">Hides itself in 30 seconds.</p>
            </div>
          )}
        </details>
      )}

      {message && <p className="rounded-xl border border-line bg-card p-3 text-sm text-white">{message}</p>}
    </div>
  );
}
