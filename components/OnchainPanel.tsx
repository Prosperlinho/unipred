"use client";

/**
 * UniPred onchain panel (Elysium testnet, phase 1).
 * Renders only when NEXT_PUBLIC_ONCHAIN=1 and contract addresses are set,
 * so the live site is unchanged by default. MockUSDC only — no real funds.
 * Balance is shown only to the connected wallet owner, never in group surfaces.
 */
import { useCallback, useEffect, useState } from "react";
import {
  ELYSIUM_TESTNET,
  SELECTORS,
  elysiumCall,
  encodeAddress,
  encodeUint,
  formatUsdc,
  onchainConfigured,
  onchainContracts,
} from "@/lib/elysium";

type EthProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
};

function provider(): EthProvider | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { ethereum?: EthProvider }).ethereum ?? null;
}

export function OnchainPanel() {
  const [priceBps, setPriceBps] = useState<number | null>(null);
  const [account, setAccount] = useState<string>("");
  const [usdc, setUsdc] = useState<bigint | null>(null);
  const [yes, setYes] = useState<bigint | null>(null);
  const [no, setNo] = useState<bigint | null>(null);
  const [amount, setAmount] = useState("10");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const { markets, mockUsdc, demoMarketId } = onchainContracts;

  const fetchState = useCallback(async () => {
    const p = await elysiumCall(markets, SELECTORS.priceYesBps + encodeUint(demoMarketId));
    const next: { price: number; usdc?: bigint; yes?: bigint; no?: bigint } = { price: Number(p) };
    if (account) {
      next.usdc = await elysiumCall(mockUsdc, SELECTORS.balanceOf + encodeAddress(account));
      next.yes = await elysiumCall(markets, SELECTORS.yesShares + encodeUint(demoMarketId) + encodeAddress(account));
      next.no = await elysiumCall(markets, SELECTORS.noShares + encodeUint(demoMarketId) + encodeAddress(account));
    }
    return next;
  }, [account, markets, mockUsdc, demoMarketId]);

  const refresh = useCallback(() => {
    if (!onchainConfigured) return;
    fetchState()
      .then((s) => {
        setPriceBps(s.price);
        if (s.usdc !== undefined) setUsdc(s.usdc);
        if (s.yes !== undefined) setYes(s.yes);
        if (s.no !== undefined) setNo(s.no);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not read Elysium testnet"));
  }, [fetchState]);

  useEffect(() => { refresh(); }, [refresh]);

  if (!onchainConfigured) return null;

  async function send(to: string, data: string, label: string) {
    const eth = provider();
    if (!eth || !account) { setError("Connect a wallet first"); return; }
    setBusy(label); setError("");
    try {
      await eth.request({ method: "eth_sendTransaction", params: [{ from: account, to, data }] });
      setTimeout(refresh, 2500);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Transaction rejected");
    } finally { setBusy(""); }
  }

  async function connect() {
    const eth = provider();
    if (!eth) { setError("No wallet found — install MetaMask or use the UniPred passkey wallet (coming phase 2)"); return; }
    setBusy("connect"); setError("");
    try {
      try {
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: ELYSIUM_TESTNET.chainIdHex }] });
      } catch {
        await eth.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: ELYSIUM_TESTNET.chainIdHex,
            chainName: ELYSIUM_TESTNET.name,
            rpcUrls: [ELYSIUM_TESTNET.rpcUrl],
            blockExplorerUrls: [ELYSIUM_TESTNET.explorerUrl],
            nativeCurrency: ELYSIUM_TESTNET.nativeCurrency,
          }],
        });
      }
      const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      setAccount(accounts[0] ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Connect failed");
    } finally { setBusy(""); }
  }

  const amountUnits = BigInt(Math.max(0, Math.floor(Number(amount || "0") * 1e6)));

  return (
    <section className="rounded-2xl border border-line bg-card p-4 text-sm">
      <p className="font-semibold text-white">Onchain · Elysium testnet</p>
      <p className="mt-1 text-muted">
        Same AMM, onchain. Mock USDC only — no real funds.
        {priceBps !== null && <> YES price {(priceBps / 100).toFixed(1)}%.</>}
      </p>
      {!account ? (
        <button onClick={connect} disabled={busy !== ""} className="mt-3 rounded-xl bg-yes px-4 py-2 font-semibold text-black disabled:opacity-50">
          {busy === "connect" ? "Connecting…" : "Connect wallet"}
        </button>
      ) : (
        <div className="mt-3 space-y-3">
          <p className="text-muted">
            {account.slice(0, 6)}…{account.slice(-4)}
            {usdc !== null && <> · {formatUsdc(usdc)} mock USDC</>}
            {yes !== null && no !== null && <> · YES {formatUsdc(yes)} · NO {formatUsdc(no)} shares</>}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal"
              className="w-24 rounded-xl border border-line bg-transparent px-3 py-2 text-white" aria-label="USDC amount"
            />
            <button disabled={busy !== ""} className="rounded-xl bg-yes px-3 py-2 font-semibold text-black disabled:opacity-50"
              onClick={() => send(markets, SELECTORS.buy + encodeUint(demoMarketId) + encodeUint(0) + encodeUint(amountUnits) + encodeUint(0), "buyYes")}>
              Buy YES
            </button>
            <button disabled={busy !== ""} className="rounded-xl bg-no px-3 py-2 font-semibold text-black disabled:opacity-50"
              onClick={() => send(markets, SELECTORS.buy + encodeUint(demoMarketId) + encodeUint(1) + encodeUint(amountUnits) + encodeUint(0), "buyNo")}>
              Buy NO
            </button>
            <button disabled={busy !== ""} className="rounded-xl border border-line px-3 py-2 font-semibold text-white disabled:opacity-50"
              onClick={() => send(mockUsdc, SELECTORS.faucet + encodeUint(BigInt(1000) * BigInt(1000000)), "faucet")}>
              Get 1,000 mock USDC
            </button>
            <button disabled={busy !== ""} className="rounded-xl border border-line px-3 py-2 font-semibold text-white disabled:opacity-50"
              onClick={() => send(mockUsdc, SELECTORS.approve + encodeAddress(markets) + encodeUint(BigInt(2) ** BigInt(256) - BigInt(1)), "approve")}>
              Approve USDC
            </button>
            <button disabled={busy !== ""} className="rounded-xl border border-line px-3 py-2 font-semibold text-white disabled:opacity-50"
              onClick={() => send(markets, SELECTORS.claim + encodeUint(demoMarketId), "claim")}>
              Claim winnings
            </button>
          </div>
          <p className="text-xs text-muted">First time: Get mock USDC → Approve → Buy. You also need testnet HYPE for gas.</p>
        </div>
      )}
      {busy && <p className="mt-2 text-muted">Sending {busy}… confirm in wallet.</p>}
      {error && <p className="mt-2 text-no">{error}</p>}
      <a className="mt-3 inline-block text-xs text-muted underline" href={`${ELYSIUM_TESTNET.explorerUrl}/address/${markets}`} target="_blank" rel="noreferrer">
        View contract on Elysium testnet explorer
      </a>
    </section>
  );
}
