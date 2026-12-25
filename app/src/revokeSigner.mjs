// Makes the Revoke smart account the x402 payer, with the agent's key signing
// as a Zipper (Protocol 27) delegate. The agent never holds the funds: it can
// only sign, and the Revoke contract's __check_auth decides whether that
// signature is allowed to move money.
import { authorizeEntry, buildWithDelegatesEntry } from "@stellar/stellar-sdk";
import { PASSPHRASE } from "./config.mjs";

/**
 * @param {import("@stellar/stellar-sdk").Keypair} agent  the agent's delegate key
 * @param {string} account  the Revoke contract (C...) that holds the funds
 */
export function revokeSigner(agent, account) {
  const agentAddress = agent.publicKey();
  return {
    address: account,
    agent: agentAddress,
    // Never used: authorizeEntry below does the signing.
    signAuthEntry: async () => {
      throw new Error("revokeSigner signs through authorizeEntry only");
    },
    // Called by the SDK for each auth entry belonging to `account`.
    authorizeEntry: async (entry, _sign, validUntilLedgerSeq) => {
      const delegated = buildWithDelegatesEntry({
        entry,
        validUntilLedgerSeq,
        delegates: [{ address: agentAddress }],
      });
      return authorizeEntry(delegated, agent, validUntilLedgerSeq, PASSPHRASE, agentAddress);
    },
  };
}
