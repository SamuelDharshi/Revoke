// An x402 facilitator for Stellar that also accepts Zipper delegated
// credentials (SOROBAN_CREDENTIALS_ADDRESS_WITH_DELEGATES).
//
// It reuses the official @x402/stellar facilitator for everything (payload
// parsing, asset / recipient / exact-amount checks, simulation, fee ceiling,
// simulated transfer-event check, fee-sponsored settlement) and replaces only
// the auth-entry check, which in @x402/stellar 2.34 rejects delegated
// credentials as "unsupported_credential_type".
//
// Because verification simulates the transaction with the signed auth entries,
// the Revoke contract's __check_auth runs before settlement: a payment that
// breaks the owner's policy fails here, before anything reaches the chain.
import { ExactStellarScheme } from "@x402/stellar/exact/facilitator";
import { x402Facilitator } from "@x402/core/facilitator";
import { createEd25519Signer } from "@x402/stellar";
import { Address, xdr } from "@stellar/stellar-sdk";
import { NETWORK, RPC_URL } from "./config.mjs";

const EXPIRY_TOLERANCE = 2;

function invalid(reason, payer) {
  return { isValid: false, invalidReason: reason, payer };
}

function signed(sig) {
  return sig && sig.type !== "scvVoid";
}

export class DelegatedExactStellarScheme extends ExactStellarScheme {
  // A smart-account payer may emit its own bookkeeping events from
  // __check_auth (Revoke emits `spend`). Set aside events emitted by the payer
  // contract itself; every other event still goes through the original check,
  // which requires exactly one matching token transfer.
  validateSimulationEvents(events, fromAddress, toAddress, expectedAmount, expectedAsset) {
    const others = (events ?? []).filter((d) => {
      const id = d.event?.contractId;
      if (!id || d.event.type.name !== "contract") return true;
      const emitter = Address.fromScAddress(xdr.ScAddress.scAddressTypeContract(id)).toString();
      return emitter !== fromAddress;
    });
    return super.validateSimulationEvents(others, fromAddress, toAddress, expectedAmount, expectedAsset);
  }

  validateAuthEntries(invokeOp, facilitatorAddresses, fromAddress, maxLedger) {
    if (!invokeOp.auth?.length) {
      return invalid("invalid_exact_stellar_payload_no_auth_entries", fromAddress);
    }
    let payerSigned = false;
    for (const entry of invokeOp.auth) {
      const c = entry.credentials;
      const kind = c.type;
      let addr, delegates = [];
      if (kind === "sorobanCredentialsAddress") addr = c.address;
      else if (kind === "sorobanCredentialsAddressV2") addr = c.addressV2;
      else if (kind === "sorobanCredentialsAddressWithDelegates") {
        addr = c.addressWithDelegates.addressCredentials;
        delegates = c.addressWithDelegates.delegates;
      } else {
        return invalid("invalid_exact_stellar_payload_unsupported_credential_type", fromAddress);
      }
      const who = Address.fromScAddress(addr.address).toString();
      if (facilitatorAddresses.has(who)) {
        return invalid("invalid_exact_stellar_payload_facilitator_in_auth", fromAddress);
      }
      if (addr.signatureExpirationLedger > maxLedger + EXPIRY_TOLERANCE) {
        return invalid("invalid_exact_stellar_signature_expiration_too_far", fromAddress);
      }
      if (entry.rootInvocation.subInvocations.length > 0) {
        return invalid("invalid_exact_stellar_payload_has_subinvocations", fromAddress);
      }
      for (const d of delegates) {
        const da = Address.fromScAddress(d.address).toString();
        if (facilitatorAddresses.has(da)) {
          return invalid("invalid_exact_stellar_payload_facilitator_in_auth", fromAddress);
        }
        if (!signed(d.signature)) {
          return invalid("invalid_exact_stellar_payload_unexpected_pending_signatures", fromAddress);
        }
      }
      // A contract account with delegates carries its proof in the delegate
      // signatures; a plain account carries it in its own signature.
      const ok = delegates.length > 0 || signed(addr.signature);
      if (!ok) return invalid("invalid_exact_stellar_payload_unexpected_pending_signatures", fromAddress);
      if (who === fromAddress) payerSigned = true;
    }
    if (!payerSigned) {
      return invalid("invalid_exact_stellar_payload_missing_payer_signature", fromAddress);
    }
    return undefined;
  }
}

/** A local x402 facilitator that x402ResourceServer can use directly. */
export function makeFacilitator(facilitatorKeypair) {
  const signer = createEd25519Signer(facilitatorKeypair.secret(), NETWORK);
  const scheme = new DelegatedExactStellarScheme([signer], {
    rpcConfig: { url: RPC_URL },
    // A smart account's __check_auth costs more than a plain G-account
    // transfer, so the default 50,000-stroop ceiling is too low. The
    // facilitator pays this fee, not the agent.
    maxTransactionFeeStroops: 1_000_000,
  });
  const f = new x402Facilitator().register(NETWORK, scheme);
  return {
    verify: (p, r) => f.verify(p, r),
    settle: (p, r) => f.settle(p, r),
    getSupported: async () => f.getSupported(),
  };
}
