// x402 "exact" client scheme for a Revoke account paying through a Zipper delegate.
//
// Same steps as the official @x402/stellar client (build the SEP-41 transfer,
// simulate, sign the payer's auth entry, re-simulate) with one difference: the
// official client then asks the SDK which signatures are still missing, and the
// SDK only looks at the account's own signature slot. Under Zipper that slot is
// meant to stay empty (the proof is the delegate's signature), so instead we
// check that every auth entry for the payer carries a signed delegate.
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { getEstimatedLedgerCloseTimeSeconds } from "@x402/stellar";
import { Address, contract, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { PASSPHRASE, RPC_URL } from "./config.mjs";
import { explainRejection } from "./explain.mjs";
import { view as accountView } from "./accounts.mjs";

function delegatesSigned(tx, payer) {
  const payerSc = new Address(payer).toScAddress().toXdr("base64");
  const op = tx.built.operations[0];
  let found = 0;
  for (const e of op.auth ?? []) {
    const c = e.credentials;
    if (c.type !== "sorobanCredentialsAddressWithDelegates") continue;
    if (c.addressWithDelegates.addressCredentials.address.toXdr("base64") !== payerSc) continue;
    const ds = c.addressWithDelegates.delegates;
    if (ds.length === 0 || ds.some((d) => d.signature.type === "scvVoid")) return false;
    found++;
  }
  return found > 0;
}

export class RevokeExactStellarScheme extends ExactStellarScheme {
  async createPaymentPayload(x402Version, req) {
    this.validateCreateAndSignPaymentInput(req);
    if (!req.extra?.areFeesSponsored) throw new Error("Exact scheme requires areFeesSponsored");
    const payer = this.signer.address;
    const server = new rpc.Server(RPC_URL);
    const latest = (await server.getLatestLedger()).sequence;
    // Same ledger-time estimate the facilitator uses, so the signature never
    // outlives what the facilitator will accept.
    const ledgerSeconds = await getEstimatedLedgerCloseTimeSeconds(req.network, { url: RPC_URL });
    const maxLedger = latest + Math.ceil((req.maxTimeoutSeconds ?? 60) / ledgerSeconds);

    const tx = await contract.AssembledTransaction.build({
      contractId: req.asset,
      method: "transfer",
      args: [
        nativeToScVal(payer, { type: "address" }),
        nativeToScVal(req.payTo, { type: "address" }),
        nativeToScVal(req.amount, { type: "i128" }),
      ],
      networkPassphrase: PASSPHRASE,
      rpcUrl: RPC_URL,
      parseResultXdr: (r) => r,
    });
    if (rpc.Api.isSimulationError(tx.simulation)) {
      throw new Error(`simulation failed: ${tx.simulation.error}`);
    }
    await tx.signAuthEntries({
      address: payer,
      signAuthEntry: this.signer.signAuthEntry,
      authorizeEntry: this.signer.authorizeEntry,
      expiration: maxLedger,
    });
    // Re-simulate with the signed entries: this runs Revoke's __check_auth,
    // so a payment that breaks the owner's policy fails here.
    await tx.simulate();
    if (rpc.Api.isSimulationError(tx.simulation)) {
      // Read the paying account's own state (it may not be the one in app/.env).
      const why = await explainRejection(this.signer.agent, req.asset, req.payTo, req.amount, (m, a) => accountView(this.signer.address, m, a));
      throw new Error(`Revoke refused the payment: ${why}`);
    }
    if (!delegatesSigned(tx, payer)) throw new Error("delegate signature missing");
    return { x402Version, payload: { transaction: tx.built.toXdr() } };
  }
}
