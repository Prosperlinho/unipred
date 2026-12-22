/**
 * UniPred onchain — Elysium (Kinetiq Hyperliquid L2) chain config.
 * Phase 1 is TESTNET ONLY (chain 99801, MockUSDC, no real funds).
 * The onchain panel renders only when NEXT_PUBLIC_ONCHAIN=1, so the live
 * Supabase testnet flow is unchanged by default. See docs/ONCHAIN.md.
 */

export const ELYSIUM_TESTNET = {
  chainId: 99801,
  chainIdHex: "0x185d9",
  name: "Elysium Testnet",
  rpcUrl: "https://testnet-rpc.elysium.kinetiq.xyz",
  explorerUrl: "https://elysium.kinetiq.xyz/testnet-explorer",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
} as const;

export const ELYSIUM_MAINNET = {
  chainId: 99901,
  chainIdHex: "0x1863d",
  name: "Elysium",
  rpcUrl: "https://rpc.elysium.kinetiq.xyz",
  explorerUrl: "https://elysium.kinetiq.xyz/explorer",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  // Canonical-bridge USDC on Elysium mainnet (verified onchain 2026-12-22:
  // symbol USDC, 6 decimals). NOT used in phase 1.
  usdc: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
} as const;

export const onchainEnabled = process.env.NEXT_PUBLIC_ONCHAIN === "1";

/** Testnet contracts deployed 2026-12-22 (docs/ONCHAIN.md); env can override. */
export const onchainContracts = {
  markets: process.env.NEXT_PUBLIC_ELYSIUM_MARKETS ?? "0x0e013479bf3B69ae03E3290D9D67D62BFb2632De",
  mockUsdc: process.env.NEXT_PUBLIC_ELYSIUM_MOCK_USDC ?? "0xA228D19c9213cA9994322cDd7Ac2505E76c693a3",
  prizePool: process.env.NEXT_PUBLIC_ELYSIUM_PRIZE_POOL ?? "0xf7a66De0189F1D418dc3FdC60f352Aee15DC5C89",
  demoMarketId: Number(process.env.NEXT_PUBLIC_ELYSIUM_DEMO_MARKET_ID ?? "1"),
};

export const onchainConfigured =
  onchainEnabled && onchainContracts.markets.startsWith("0x") && onchainContracts.mockUsdc.startsWith("0x");

// Minimal ABI encoding helpers (no extra dependency for phase 1).
const pad = (hex: string) => hex.replace(/^0x/, "").padStart(64, "0");
export const encodeUint = (n: bigint | number) => pad(BigInt(n).toString(16));
export const encodeAddress = (a: string) => pad(a.toLowerCase());

export const SELECTORS = {
  priceYesBps: "0xf35b3552", // priceYesBps(uint256)
  buy: "0x9b29429d", // buy(uint256,uint8,uint256,uint256)
  sell: "0x66f390e5", // sell(uint256,uint8,uint256,uint256)
  claim: "0x379607f5", // claim(uint256)
  yesShares: "0x578efbe9", // yesShares(uint256,address)
  noShares: "0xcaec3f78", // noShares(uint256,address)
  faucet: "0x57915897", // faucet(uint256)
  approve: "0x095ea7b3", // approve(address,uint256)
  balanceOf: "0x70a08231", // balanceOf(address)
} as const;

/** Read-only eth_call against the public Elysium testnet RPC. */
export async function elysiumCall(to: string, data: string): Promise<bigint> {
  const res = await fetch(ELYSIUM_TESTNET.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
  });
  const json = (await res.json()) as { result?: string; error?: { message?: string } };
  if (!json.result) throw new Error(json.error?.message ?? "Elysium RPC call failed");
  return BigInt(json.result);
}

export const formatUsdc = (units: bigint) =>
  (Number(units) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
