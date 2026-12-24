/**
 * Passkey wallet for Elysium testnet.
 * Registering a passkey auto-creates an EVM wallet. The private key is
 * encrypted with a key derived from the passkey (WebAuthn PRF) and only
 * decrypted after a passkey assertion. The address is registered on the
 * UniPred account so testnet USDC can be sent to it. No seed phrase.
 * Pure secp256k1 + Keccak-256 below, no extra dependency.
 */
const STORE_KEY = "unipred:passkey-wallet:v1";
const PRF_SALT = new TextEncoder().encode("unipred-passkey-wallet-v1");

type Stored = { credentialId: string; address: string; iv: string; ciphertext: string };

const b64 = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function passkeyAddress(): string | null {
  try {
    return (JSON.parse(window.localStorage.getItem(STORE_KEY) ?? "null") as Stored | null)?.address ?? null;
  } catch {
    return null;
  }
}

// --- secp256k1 address derivation ---
const P = BigInt("0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f");
const N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const GX = BigInt("0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
const GY = BigInt("0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8");
const mod = (a: bigint) => ((a % P) + P) % P;
function modInv(a: bigint): bigint {
  let [oldR, r] = [mod(a), P];
  let [oldS, s] = [BigInt(1), BigInt(0)];
  while (r !== BigInt(0)) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  return mod(oldS);
}
type Point = { x: bigint; y: bigint } | null;
function add(p: Point, q: Point): Point {
  if (!p) return q;
  if (!q) return p;
  if (p.x === q.x && mod(p.y + q.y) === BigInt(0)) return null;
  const m =
    p.x === q.x && p.y === q.y
      ? mod(BigInt(3) * p.x * p.x * modInv(BigInt(2) * p.y))
      : mod((q.y - p.y) * modInv(q.x - p.x));
  const x = mod(m * m - p.x - q.x);
  return { x, y: mod(m * (p.x - x) - p.y) };
}
export function addressFromPrivateKey(priv: Uint8Array): string {
  let k = BigInt(0);
  for (const b of priv) k = (k << BigInt(8)) | BigInt(b);
  k = k % N;
  if (k === BigInt(0)) throw new Error("Invalid wallet key");
  let result: Point = null;
  let addend: Point = { x: GX, y: GY };
  while (k > BigInt(0)) {
    if (k & BigInt(1)) result = add(result, addend);
    addend = add(addend, addend);
    k >>= BigInt(1);
  }
  if (!result) throw new Error("Invalid wallet key");
  const pub = new Uint8Array(64);
  const put = (v: bigint, off: number) => {
    const hex = v.toString(16).padStart(64, "0");
    for (let i = 0; i < 32; i++) pub[off + i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  };
  put(result.x, 0);
  put(result.y, 32);
  const hash = keccak256(pub);
  return "0x" + [...hash.slice(12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// --- Keccak-256 (original Keccak padding, not SHA3) ---
const RC = [
  BigInt("0x0000000000000001"), BigInt("0x0000000000008082"), BigInt("0x800000000000808a"), BigInt("0x8000000080008000"),
  BigInt("0x000000000000808b"), BigInt("0x0000000080000001"), BigInt("0x8000000080008081"), BigInt("0x8000000000008009"),
  BigInt("0x000000000000008a"), BigInt("0x0000000000000088"), BigInt("0x0000000080008009"), BigInt("0x000000008000000a"),
  BigInt("0x000000008000808b"), BigInt("0x800000000000008b"), BigInt("0x8000000000008089"), BigInt("0x8000000000008003"),
  BigInt("0x8000000000008002"), BigInt("0x8000000000000080"), BigInt("0x000000000000800a"), BigInt("0x800000008000000a"),
  BigInt("0x8000000080008081"), BigInt("0x8000000000008080"), BigInt("0x0000000080000001"), BigInt("0x8000000080008008"),
];
const RHO = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const PI = [0, 10, 20, 5, 15, 16, 1, 11, 21, 6, 7, 17, 2, 12, 22, 23, 8, 18, 3, 13, 14, 24, 9, 19, 4];
const MASK = (BigInt(1) << BigInt(64)) - BigInt(1);
const rotl = (v: bigint, n: number) => (n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & MASK);

export function keccak256(data: Uint8Array): Uint8Array {
  const rate = 136;
  const state = new Array<bigint>(25).fill(BigInt(0));
  const padded = new Uint8Array(Math.ceil((data.length + 1) / rate) * rate);
  padded.set(data);
  padded[data.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = BigInt(0);
      for (let j = 7; j >= 0; j--) lane = (lane << BigInt(8)) | BigInt(padded[off + i * 8 + j]);
      state[i] ^= lane;
    }
    for (let round = 0; round < 24; round++) {
      const c = Array.from({ length: 5 }, (_, x) => state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20]);
      const d = Array.from({ length: 5 }, (_, x) => c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1));
      for (let i = 0; i < 25; i++) state[i] ^= d[i % 5];
      const b = new Array<bigint>(25).fill(BigInt(0));
      for (let i = 0; i < 25; i++) b[PI[i]] = rotl(state[i], RHO[i]);
      for (let y = 0; y < 5; y++)
        for (let x = 0; x < 5; x++)
          state[x + 5 * y] = b[x + 5 * y] ^ (~b[((x + 1) % 5) + 5 * y] & b[((x + 2) % 5) + 5 * y] & MASK);
      state[0] ^= RC[round];
    }
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = state[i];
    for (let j = 0; j < 8; j++) {
      out[i * 8 + j] = Number(lane & BigInt("0xff"));
      lane >>= BigInt(8);
    }
  }
  return out;
}

// --- WebAuthn PRF wallet ---
async function aesKey(prfOutput: ArrayBuffer): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", prfOutput, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: PRF_SALT, info: new TextEncoder().encode("wallet-key") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function prfFrom(results: unknown): ArrayBuffer {
  const prf = (results as { prf?: { results?: { first?: ArrayBuffer } } })?.prf;
  if (!prf?.results?.first)
    throw new Error("This browser does not support passkey wallet security yet. Try Chrome on Android or Safari 18+.");
  return prf.results.first;
}

export async function createPasskeyWallet(username: string): Promise<{ address: string }> {
  if (!window.PublicKeyCredential) throw new Error("Passkeys are not supported in this browser.");
  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "UniPred", id: window.location.hostname },
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: username || "unipred-user",
        displayName: username || "UniPred user",
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error("Passkey creation was cancelled.");
  const prf = prfFrom(credential.getClientExtensionResults());
  const priv = crypto.getRandomValues(new Uint8Array(32));
  const address = addressFromPrivateKey(priv);
  const key = await aesKey(prf);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, priv as BufferSource);
  const stored: Stored = { credentialId: b64(credential.rawId), address, iv: b64(iv), ciphertext: b64(ciphertext) };
  window.localStorage.setItem(STORE_KEY, JSON.stringify(stored));
  return { address };
}

/** Passkey confirmation, then the wallet key for signing. Call before every transaction. */
export async function unlockPasskeyWallet(): Promise<{ address: string; privateKey: Uint8Array }> {
  const raw = window.localStorage.getItem(STORE_KEY);
  if (!raw) throw new Error("No passkey wallet on this device yet.");
  const stored = JSON.parse(raw) as Stored;
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: window.location.hostname,
      allowCredentials: [{ type: "public-key", id: unb64(stored.credentialId) as BufferSource }],
      userVerification: "required",
      extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!assertion) throw new Error("Passkey confirmation was cancelled.");
  const key = await aesKey(prfFrom(assertion.getClientExtensionResults()));
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(stored.iv) as BufferSource },
    key,
    unb64(stored.ciphertext) as BufferSource,
  );
  return { address: stored.address, privateKey: new Uint8Array(plain) };
}
