// The Stellar wallets the console can sign with, each behind the same small
// interface, so the pages do not depend on one wallet's API:
//
//   available()                      is the wallet in this browser?
//   allowed()                        did the user already let this site connect?
//   connect(quiet)                   ask for the address (quiet: only if allowed before)
//   network()                        { passphrase, name } the wallet is on
//   address()                        the address it uses now, or null
//   signTransaction(xdr, net, addr)  → signed transaction XDR
//   signAuthEntry(preimage, net, addr) → base64 signature of sha256(preimage)
//   disconnect()
//
// Varial (the Stellar Development Foundation's wallet, formerly Freighter) is
// loaded from /vendor/varial-sdk.js only when the user asks to connect.
// The test key (testKey below) needs no wallet: a new testnet key, made and
// kept in this browser, for trying Revoke without installing anything.
export const TESTNET = "Test SDF Network ; September 2015";

const fail = (r, what) => {
  throw new Error(r?.error?.message || r?.error || what);
};

let varialLoad;
function varialApi() {
  if (window.freighterApi) return Promise.resolve(window.freighterApi);
  varialLoad ??= new Promise((ok, no) => {
    const el = document.createElement("script");
    el.src = "/vendor/varial-sdk.js";
    el.onload = () => (window.freighterApi ? ok(window.freighterApi) : no(new Error("Wallet library did not load")));
    el.onerror = () => {
      varialLoad = null;
      no(new Error("Wallet library did not load"));
    };
    document.head.append(el);
  });
  return varialLoad;
}

const varial = {
  id: "varial",
  name: "Varial",
  site: "https://varialwallet.com/",
  async available() {
    return Boolean((await (await varialApi()).isConnected()).isConnected);
  },
  async allowed() {
    return Boolean((await (await varialApi()).isAllowed()).isAllowed);
  },
  async connect(quiet) {
    const api = await varialApi();
    const got = quiet ? await api.getAddress() : await api.requestAccess();
    if (got.error || !got.address) fail(got, "The wallet did not share an account");
    return got.address;
  },
  async network() {
    const n = await (await varialApi()).getNetworkDetails();
    return { passphrase: n.networkPassphrase, name: n.network };
  },
  async address() {
    return (await (await varialApi()).getAddress()).address || null;
  },
  async signTransaction(xdr, networkPassphrase, address) {
    const r = await (await varialApi()).signTransaction(xdr, { networkPassphrase, address });
    if (r.error || !r.signedTxXdr) fail(r, "The wallet did not sign");
    return r.signedTxXdr;
  },
  async signAuthEntry(preimage, networkPassphrase, address) {
    const r = await (await varialApi()).signAuthEntry(preimage, { networkPassphrase, address });
    if (r.error || !r.signedAuthEntry) fail(r, "The wallet did not sign the authorization");
    // Newer builds return base64; some older Freighter builds returned a serialized Buffer.
    const s = r.signedAuthEntry;
    return Array.isArray(s?.data) ? btoa(String.fromCharCode(...s.data)) : s;
  },
  disconnect() {
    window.freighterApi?.disconnect?.().catch(() => {}); // also drop this site's access in the wallet
  },
};

// ---- a test key kept in this browser ----
// A new Stellar key, made in this page and kept in this browser's local
// storage, so anyone can try Revoke on testnet without installing a wallet.
// It signs for testnet only, and anyone who can use this browser profile can
// use it. The Stellar SDK's browser build signs; it is loaded from
// /vendor/stellar-sdk.js only when the test key is used.
const TEST_KEY = "revoke-test-key";
let sdkLoad;
function stellarSdk() {
  if (window.StellarSdk) return Promise.resolve(window.StellarSdk);
  sdkLoad ??= new Promise((ok, no) => {
    const el = document.createElement("script");
    el.src = "/vendor/stellar-sdk.js";
    el.onload = () => (window.StellarSdk ? ok(window.StellarSdk) : no(new Error("The signing library did not load")));
    el.onerror = () => {
      sdkLoad = null;
      no(new Error("The signing library did not load"));
    };
    document.head.append(el);
  });
  return sdkLoad;
}
const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));

export const testKey = {
  id: "testkey",
  name: "this browser's test key",
  asks: false, // it signs at once: there is no wallet window to approve in
  async available() {
    return true;
  },
  async allowed() {
    return Boolean(localStorage.getItem(TEST_KEY));
  },
  /** The key; `make` creates one if this browser has none yet. */
  async keypair(make = false) {
    const S = await stellarSdk();
    let secret = localStorage.getItem(TEST_KEY);
    if (!secret) {
      if (!make) throw new Error("This browser has no test key");
      secret = S.Keypair.random().secret();
      localStorage.setItem(TEST_KEY, secret);
    }
    return S.Keypair.fromSecret(secret);
  },
  async connect(quiet) {
    return (await this.keypair(!quiet)).publicKey();
  },
  async network() {
    return { passphrase: TESTNET, name: "TESTNET" };
  },
  async address() {
    return localStorage.getItem(TEST_KEY) ? (await this.keypair()).publicKey() : null;
  },
  /** The key, after checking that it is asked to sign for testnet and for its own address. */
  async signer(networkPassphrase, address) {
    if (networkPassphrase !== TESTNET) throw new Error("The test key signs for Stellar testnet only");
    const kp = await this.keypair();
    if (address && address !== kp.publicKey()) throw new Error("That address is not this browser's test key");
    return kp;
  },
  async signTransaction(xdr, networkPassphrase, address) {
    const kp = await this.signer(networkPassphrase, address);
    const tx = (await stellarSdk()).TransactionBuilder.fromXDR(xdr, networkPassphrase);
    tx.sign(kp);
    return tx.toXDR();
  },
  async signAuthEntry(preimage, networkPassphrase, address) {
    const kp = await this.signer(networkPassphrase, address);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", fromBase64(preimage)));
    return toBase64(kp.sign(hash));
  },
  disconnect() {
    // The key stays: it may be the only owner key of an account made with it.
  },
  /** The secret key, so its owner can use it elsewhere (for example the CLI). */
  secret() {
    return localStorage.getItem(TEST_KEY);
  },
  /** Delete the key from this browser. */
  forget() {
    localStorage.removeItem(TEST_KEY);
  },
};

/**
 * A Stellar key that lives only in this page's memory, for one task: it is
 * never saved, and its secret never leaves this function. Taking money out
 * with Varial uses one (see takeOutOnce in console.js).
 */
export async function oneTimeKey() {
  const S = await stellarSdk();
  const kp = S.Keypair.random();
  return {
    publicKey: () => kp.publicKey(),
    /** The base64 signature of sha256(preimage), for a Soroban authorization. */
    async signPreimage(preimage) {
      return toBase64(kp.sign(new Uint8Array(await crypto.subtle.digest("SHA-256", fromBase64(preimage)))));
    },
    /** Sign a testnet transaction that this key sends. */
    signTransaction(xdr) {
      const tx = S.TransactionBuilder.fromXDR(xdr, TESTNET);
      tx.sign(kp);
      return tx.toXDR();
    },
  };
}

const AGENT_KEY = "revoke-agent-key";
/**
 * An agent key kept in this browser, so an owner can watch their own
 * allowance at work: it buys from the console's test shop, paying from the
 * owner's account. It is not a wallet: it signs only the account's
 * authorization for one payment, which the console builds and checks
 * (src/shop.mjs). Its secret never leaves this browser.
 */
export const agentKey = {
  has: () => Boolean(localStorage.getItem(AGENT_KEY)),
  /** Its address; `make` creates the key if this browser has none yet. */
  async address(make = false) {
    const S = await stellarSdk();
    let secret = localStorage.getItem(AGENT_KEY);
    if (!secret) {
      if (!make) return null;
      secret = S.Keypair.random().secret();
      localStorage.setItem(AGENT_KEY, secret);
    }
    return S.Keypair.fromSecret(secret).publicKey();
  },
  /** The base64 signature of sha256(preimage), for a Soroban authorization. */
  async signPreimage(preimage) {
    const secret = localStorage.getItem(AGENT_KEY);
    if (!secret) throw new Error("This browser has no agent key");
    const kp = (await stellarSdk()).Keypair.fromSecret(secret);
    return toBase64(kp.sign(new Uint8Array(await crypto.subtle.digest("SHA-256", fromBase64(preimage)))));
  },
  /** Delete the key from this browser. */
  forget() {
    localStorage.removeItem(AGENT_KEY);
  },
};

/** Every wallet the console knows, Varial first. */
export const WALLETS = [varial, testKey];
export const walletById = (id) => WALLETS.find((w) => w.id === id) || varial;
