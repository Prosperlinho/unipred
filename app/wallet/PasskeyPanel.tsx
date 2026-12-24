"use client";

import { useEffect, useState, useTransition } from "react";
import { registerElysiumAddress } from "@/app/actions/usdc";
import { ELYSIUM_TESTNET, SELECTORS, elysiumCall, encodeAddress, onchainContracts } from "@/lib/elysium";
import { createPasskeyWallet, passkeyAddress } from "@/lib/passkeyWallet";
import { formatUsdcUnits } from "@/lib/usdc";

export function PasskeyPanel({
  username,
  savedAddress,
  claimableUnits,
}: {
  username: string;
  savedAddress: string | null;
  claimableUnits: number;
}) {
  const [address, setAddress] = useState<string | null>(savedAddress);
  const [onchainUnits, setOnchainUnits] = useState<bigint | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const local = passkeyAddress();
    const target = address ?? local;
    if (!address && local) queueMicrotask(() => setAddress(local));
    if (!target) return;
    elysiumCall(onchainContracts.mockUsdc, SELECTORS.balanceOf + encodeAddress(target))
      .then(setOnchainUnits)
      .catch(() => setOnchainUnits(null));
  }, [address]);

  function create() {
    start(async () => {
      try {
        const { address: created } = await createPasskeyWallet(username);
        const r = await registerElysiumAddress(created);
        setAddress(created);
        setMessage(
          r.ok
            ? "Passkey wallet created and saved to your account. Testnet USDC can now be sent to this address."
            : "Passkey wallet created on this phone. Saving the address needs the database update first.",
        );
      } catch (e) {
        setMessage(e instanceof Error ? e.message : "Passkey creation did not go through.");
      }
    });
  }

  return (
    <section className="mt-4 rounded-3xl border border-line bg-card p-5">
      <h2 className="font-bold text-white">Passkey wallet · Elysium testnet</h2>
      <p className="mt-1 text-sm text-muted">
        Your fingerprint creates your wallet. No seed phrase. Testnet USDC has no real value yet. Real USDC comes
        later with a funded treasury.
      </p>
      {address ? (
        <div className="mt-3 space-y-1 text-sm">
          <p className="break-all font-mono text-xs text-white">{address}</p>
          <p className="text-muted">
            Onchain testnet USDC:{" "}
            <span className="font-bold text-white">
              {onchainUnits === null ? "checking..." : formatUsdcUnits(Number(onchainUnits))}
            </span>
            {" · "}Claimable from deposits and bonuses:{" "}
            <span className="font-bold text-white">{formatUsdcUnits(claimableUnits)}</span>
          </p>
          <a
            href={`${ELYSIUM_TESTNET.explorerUrl}/address/${address}`}
            target="_blank"
            rel="noreferrer"
            className="inline-block text-xs font-semibold text-brand hover:underline"
          >
            View on Elysium testnet explorer
          </a>
          {claimableUnits > 0 && (
            <p className="text-xs text-muted">
              Claimable means recorded for you. It is sent onchain once the testnet relayer is switched on. Nothing
              is lost meanwhile.
            </p>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={create}
          disabled={pending}
          className="mt-3 rounded-full bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50"
        >
          {pending ? "Creating..." : "Create passkey wallet"}
        </button>
      )}
      {message && <p className="mt-3 rounded-xl border border-line bg-bg p-3 text-sm text-white">{message}</p>}
    </section>
  );
}
