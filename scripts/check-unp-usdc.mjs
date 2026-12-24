// End-to-end logic checks for UNP, testnet USDC, address and passkey wallet.
// Run: node --experimental-strip-types scripts/check-unp-usdc.mjs
import assert from "node:assert";
const { calculateUnp } = await import("../lib/unp.ts");
const { koboToUsdc, formatTestnetUsdc } = await import("../lib/usdc.ts");
const { validatePayoutAddress, checksumAddress } = await import("../lib/address.ts");
const { addressFromPrivateKey, keccak256 } = await import("../lib/passkeyWallet.ts");

// UNP USDC scale: N2M profit = 1,430 UNP, not 2,000,000
assert.equal(calculateUnp({profitKobo:200000000,resolvedMarkets:0,balanceKobo:0,freeFundsKobo:0,hasTraded:true}).profitUnp,1430);
// UNP: profit-first, cap, no-trade zero, excluded zero, loss profit zero
assert.equal(calculateUnp({profitKobo:500000,resolvedMarkets:5,balanceKobo:70000000,freeFundsKobo:50000000,hasTraded:true}).totalUnp,142);
assert.equal(calculateUnp({profitKobo:-200000,resolvedMarkets:2,balanceKobo:50000000,freeFundsKobo:50000000,hasTraded:true}).totalUnp,50);
assert.equal(calculateUnp({profitKobo:0,resolvedMarkets:0,balanceKobo:50000000,freeFundsKobo:0,hasTraded:false}).totalUnp,0);
assert.equal(calculateUnp({profitKobo:100000,resolvedMarkets:1,balanceKobo:60000000,freeFundsKobo:50000000,hasTraded:true,excluded:true}).totalUnp,0);
// Welcome bonus alone: balance equals free funds, no trades
assert.equal(calculateUnp({profitKobo:0,resolvedMarkets:0,balanceKobo:50000000,freeFundsKobo:50000000,hasTraded:true}).totalUnp,0);

// USDC conversion at 1398.16: ₦500,000 bonus is about $357.61
assert.ok(Math.abs(koboToUsdc(50000000) - 357.61) < 0.01);
assert.equal(formatTestnetUsdc(50000000), "$357.61");
assert.equal(koboToUsdc(0), 0);

// Address validation + EIP-55 checksum
const known = "0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe";
assert.equal(checksumAddress(known.toLowerCase()), known);
assert.deepEqual(validatePayoutAddress(known), {ok:true,address:known});
assert.equal(validatePayoutAddress(known.toLowerCase()).ok, true);
assert.equal(validatePayoutAddress("0x123").ok, false);
assert.equal(validatePayoutAddress("de0B295669a9FD93d5F28D9Ec85E40f4cb697BAe").ok, false);
assert.equal(validatePayoutAddress("0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAf").ok, false); // bad checksum

// Passkey wallet derivation vectors
const one = new Uint8Array(32); one[31] = 1;
assert.equal(addressFromPrivateKey(one), "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf");
assert.equal(Buffer.from(keccak256(new Uint8Array())).toString("hex"),
  "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");

console.log("UNP/USDC/address/passkey checks pass");
