import { keccak256 } from "@/lib/passkeyWallet";

/** EIP-55 checksummed form of a 0x address. */
export function checksumAddress(address: string): string {
  const lower = address.toLowerCase().replace(/^0x/, "");
  const hash = [...keccak256(new TextEncoder().encode(lower))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  let out = "0x";
  for (let i = 0; i < lower.length; i++) {
    out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

/**
 * Validates a payout address. All-lowercase or all-uppercase is accepted
 * and returned checksummed. Mixed case must pass the EIP-55 checksum,
 * which catches most copy errors before money is sent to a wrong address.
 */
export function validatePayoutAddress(input: string): { ok: true; address: string } | { ok: false; error: string } {
  const value = input.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
    return { ok: false, error: "That address is not valid. It should start with 0x and have 40 characters after it." };
  }
  const checksummed = checksumAddress(value);
  const body = value.slice(2);
  const mixed = /[a-f]/.test(body) && /[A-F]/.test(body);
  if (mixed && value !== checksummed) {
    return { ok: false, error: "That address fails its checksum. One character may be wrong. Copy it again from your wallet." };
  }
  return { ok: true, address: checksummed };
}
