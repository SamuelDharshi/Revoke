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

/** Every wallet the console knows, Varial first. */
export const WALLETS = [varial];
export const walletById = (id) => WALLETS.find((w) => w.id === id) || varial;
