// Helpers for the scripts that set up testnet accounts with Node alone
// (quickstart.mjs, hosted-setup.mjs): test XLM from friendbot, and signing,
// sending and waiting for a prepared transaction.
import { TransactionBuilder } from "@stellar/stellar-sdk";
import { PASSPHRASE, server } from "./config.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A stellar.expert testnet link for a transaction ("tx") or a contract ("contract"). */
export const link = (kind, id) => `https://stellar.expert/explorer/testnet/${kind}/${id}`;

/** Test XLM for a new address (friendbot opens it with 10,000). */
export async function friendbot(address) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`https://friendbot.stellar.org/?addr=${address}`);
      if (res.ok) return;
      const text = await res.text();
      if (/already exist/i.test(text)) return;
      throw new Error(`friendbot answered ${res.status}: ${text.slice(0, 160)}`);
    } catch (e) {
      if (attempt >= 4) throw new Error(`could not get test XLM for ${address}: ${e.message}`, { cause: e });
      await sleep(2000 * attempt);
    }
  }
}

/** Sign a prepared transaction with `signer`, send it, and wait for the result. Returns the tx hash. */
export async function signAndSend(xdrB64, signer, what) {
  const tx = TransactionBuilder.fromXDR(xdrB64, PASSPHRASE);
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") throw new Error(`${what}: the network did not take the transaction (${sent.status})`);
  for (let i = 0; i < 60; i++) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") return sent.hash;
    if (got.status === "FAILED") throw new Error(`${what} failed on-chain: ${link("tx", sent.hash)}`);
    await sleep(1000);
  }
  throw new Error(`${what}: no result after 60 seconds: ${link("tx", sent.hash)}`);
}
