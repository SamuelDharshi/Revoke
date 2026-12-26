// The console's wallet flow in headless Chrome, with a stand-in wallet: the
// Varial library (/vendor/varial-sdk.js) is replaced by a fake that signs
// nothing real, and owner and wallet requests are intercepted (see cdp.mjs),
// so nothing is signed or sent. The fake connects as the shared test account's
// real owner address (read from the console), so the console treats it as the
// owner: not installed, wrong network, connect, Freeze and Grant through the
// wallet, Take out through a one-time key (Varial signs only for its own
// address, so it refuses the account's authorization), reconnecting on reload,
// switching accounts in the wallet, disconnecting, opening the account a
// wallet owns, and the phone header.
//
//   node test/browser/wallet.mjs [base-url]      (default http://localhost:4000)
import { createHash } from "node:crypto";
import { Account, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { consoleInfo, launch, reporter, sleep } from "./cdp.mjs";

const base = (process.argv[2] || "http://localhost:4000").replace(/\/$/, "");
const r = reporter();
const { check, skip } = r;
let page;
try {
  const { account: TRY, signing, state, local } = await consoleInfo(base);
  const OWNER = state.owner;
  const GUARDIAN = state.guardian;
  const AGENT = state.agents?.[0]?.agent;
  if (!OWNER || !GUARDIAN || !AGENT) throw new Error(`the console did not report the owner, guardian and an agent of ${TRY}`);
  console.log(`${base}: ${TRY}, ${signing ? "with this console's own test key" : "view only"}; the stand-in wallet uses its owner ${OWNER.slice(0, 6)}…`);

  // The fake wallet keeps its behaviour in sessionStorage, so it survives reloads.
  const FAKE = `(() => {
    const ss = (k, d) => sessionStorage.getItem(k) ?? d;
    const log = (x) => { const a = JSON.parse(ss("fake-log", "[]")); a.push(x); sessionStorage.setItem("fake-log", JSON.stringify(a)); };
    window.freighterApi = {
      isConnected: async () => ({ isConnected: ss("fake-installed", "1") === "1" }),
      isAllowed: async () => ({ isAllowed: ss("fake-allowed", "0") === "1" }),
      requestAccess: async () => { sessionStorage.setItem("fake-allowed", "1"); log("requestAccess"); return { address: ss("fake-addr", "${OWNER}") }; },
      getAddress: async () => ({ address: ss("fake-allowed", "0") === "1" ? ss("fake-addr", "${OWNER}") : "" }),
      getNetworkDetails: async () => ss("fake-net", "test") === "test"
        ? { network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" }
        : { network: "PUBLIC", networkPassphrase: "Public Global Stellar Network ; September 2015" },
      disconnect: async () => { sessionStorage.setItem("fake-allowed", "0"); log("disconnect"); return {}; },
      signTransaction: async (xdr, opts) => { log({ sign: xdr, opts }); return { signedTxXdr: "SIGNED:" + xdr, signerAddress: opts.address }; },
      // Varial signs authorizations only for its own address, so it refuses a
      // withdrawal's, which is for the account: answer the way it does.
      signAuthEntry: async (preimage, opts) => { log({ auth: preimage, opts }); return { error: { message: "Signing this authorization is not possible at the moment." } }; },
    };
  })();`;
  let vendorLoads = 0;
  const funded = []; // addresses the page asked friendbot for (answered here)
  let refuseTakeout = false; // while set, the server refuses to finish a take-out
  page = await launch({
    patterns: ["*/vendor/varial-sdk.js", "*/api/friendbot"],
    handle: (p) => {
      if (p.request.url.endsWith("/api/friendbot")) {
        funded.push(JSON.parse(p.request.postData || "{}").address);
        return { body: { exists: true, xlm: "100000000000" } };
      }
      if (!p.request.url.endsWith("/vendor/varial-sdk.js")) return null;
      vendorLoads++;
      return { body: FAKE, type: "text/javascript" };
    },
  });
  // The transaction the server would hand the one-time key to sign: any valid one will do.
  const toSign = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" })).setTimeout(0).build().toXDR();
  page.reply = (path) => (path === "/api/wallet/prepare" ? { xdr: "UNSIGNED", networkPassphrase: Networks.TESTNET }
    : path === "/api/wallet/withdraw/prepare" ? { id: "test", preimage: "AAAA", networkPassphrase: Networks.TESTNET }
      : path === "/api/wallet/takeout/prepare" ? { entry: "ENTRY", expiration: 4242, preimage: "AAAA", networkPassphrase: Networks.TESTNET }
        : path === "/api/wallet/takeout/finish" ? (refuseTakeout ? { status: 400, body: { error: "the account refused the one-time key" } } : { xdr: toSign, networkPassphrase: Networks.TESTNET })
          : { tx: "cd".repeat(32) });
  const signedBy = (xdr, key) => {
    try {
      const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
      return tx.signatures.length === 1 && Keypair.fromPublicKey(key).verify(tx.hash(), tx.signatures[0].signature);
    } catch {
      return false;
    }
  };
  const { js, until } = page;
  const go = async (path) => {
    await page.go(base + path);
    await until(`!!document.querySelector("#tiles .tile, #agents table, #wallet button")`, 30000);
    await sleep(600);
  };
  const toast = () => js(`document.getElementById("toast").innerText`);
  const walletText = () => js(`document.getElementById("wallet").innerText`);
  const fakeLog = () => js(`JSON.parse(sessionStorage.getItem("fake-log") || "[]")`);
  const calls = page.calls;

  await page.size(1280, 900);
  await go("/console/?try=1");
  await js(`localStorage.clear(); sessionStorage.clear()`);
  calls.length = 0;
  vendorLoads = 0;
  await go("/console/?try=1");

  // 1. Starts disconnected, without loading the wallet library.
  check((await walletText()).includes("Connect wallet"), "header shows Connect wallet");
  check(vendorLoads === 0, "wallet library not loaded before the user asks");

  // 2. Not installed.
  await js(`sessionStorage.setItem("fake-installed", "0")`);
  await js(`document.querySelector('[data-wallet="connect"]').click()`);
  check(await until(`document.getElementById("toast").innerText.includes("No Stellar wallet found")`), "no extension: says no wallet found", await toast());
  check(await js(`!!document.querySelector("#toast a[href='https://varialwallet.com/']")`), "no extension: links varialwallet.com");
  await js(`sessionStorage.setItem("fake-installed", "1")`);

  // 3. Wrong network.
  await js(`sessionStorage.setItem("fake-net", "pub")`);
  await js(`document.querySelector('[data-wallet="connect"]').click()`);
  check(await until(`document.getElementById("toast").innerText.includes("Switch it to Testnet")`), "mainnet wallet: asks to switch to Testnet", await toast());
  check((await walletText()).includes("Connect wallet"), "mainnet wallet: stays disconnected");
  await js(`sessionStorage.setItem("fake-net", "test")`);

  // 4. Connect as the owner.
  await js(`document.querySelector('[data-wallet="connect"]').click()`);
  check(await until(`document.getElementById("wallet").innerText.includes("owner")`), "connected: shows the owner role", await walletText());
  check((await walletText()).includes(OWNER.slice(0, 4)), "connected: shows the address");
  check((await toast()).includes("signed in your wallet"), "connected: toast explains signing", await toast());

  // 5. Freeze goes prepare -> wallet signs -> submit, and never through a server key.
  calls.length = 0;
  await js(`document.getElementById("freeze").click()`);
  await js(`document.getElementById("freeze").click()`);
  check(await until(`document.getElementById("toast").innerText.includes("confirmed")`), "freeze: confirmed (intercepted)", await toast());
  const prep = calls.find((c) => c.path === "/api/wallet/prepare");
  const sub = calls.find((c) => c.path === "/api/wallet/submit");
  check(prep && prep.body.action === "freeze" && prep.body.source === OWNER && prep.header === "1", "freeze: prepare sent with the owner's address", JSON.stringify(prep));
  const sig = (await fakeLog()).find((x) => x.sign);
  check(sig && sig.sign === "UNSIGNED" && sig.opts.address === OWNER && sig.opts.networkPassphrase.startsWith("Test SDF"), "freeze: the wallet was asked to sign the prepared transaction", JSON.stringify(sig));
  check(sub && sub.body.xdr === "SIGNED:UNSIGNED", "freeze: the signed transaction is relayed", JSON.stringify(sub));
  check(!calls.some((c) => c.path.startsWith("/api/owner/")), "freeze: no server-key route used");
  check((await toast()).includes("signed in your wallet"), "freeze: toast says signed in your wallet");

  // 5b. Take out with Varial, which signs only for its own address: a key made
  // in the page gets test XLM, the wallet approves a one-time allowance for it
  // (only to the owner's own address), the key moves the money, and the wallet
  // approves removing the allowance. Every request is answered here.
  calls.length = 0;
  await js(`(() => { const f = document.getElementById("money"); f.amount.value = "1"; })()`);
  await js(`document.getElementById("withdraw").click()`);
  await js(`document.getElementById("withdraw").click()`);
  check(await until(`document.getElementById("toast").innerText.includes("Took out 1")`, 30000), "take out: done through a one-time key (intercepted)", await toast());
  const grant = calls.find((c) => c.path === "/api/wallet/prepare" && c.body.action === "grant");
  const KEY = grant?.body.agent;
  check(/^G[A-Z2-7]{55}$/.test(KEY || "") && KEY !== OWNER, "take out: a new one-time key, not the owner", KEY);
  check(funded.length === 1 && funded[0] === KEY, "take out: friendbot funds the one-time key for its fee", JSON.stringify(funded));
  check(grant.body.source === OWNER && JSON.stringify(grant.body.merchants) === JSON.stringify([`${OWNER}:1`]) && grant.body.budget === "1" &&
    grant.body.perCall === "1" && grant.body.maxCalls === 1 && grant.body.days === 1, "take out: the wallet is asked for an allowance only to the owner's own address, 1 at most, once, for one day", JSON.stringify(grant.body));
  const tprep = calls.find((c) => c.path === "/api/wallet/takeout/prepare");
  const tfin = calls.find((c) => c.path === "/api/wallet/takeout/finish");
  check(tprep?.body.agent === KEY && tprep.body.amount === "1" && tprep.body.account === TRY, "take out: prepared for the one-time key and this account", JSON.stringify(tprep?.body));
  const sigOk = (() => {
    try {
      return Keypair.fromPublicKey(KEY).verify(createHash("sha256").update(Buffer.from("AAAA", "base64")).digest(), Buffer.from(tfin.body.signature, "base64"));
    } catch {
      return false;
    }
  })();
  check(tfin?.body.agent === KEY && tfin.body.entry === "ENTRY" && tfin.body.expiration === 4242 && sigOk, "take out: the one-time key signed the authorization in the page", JSON.stringify(tfin?.body));
  const subs = calls.filter((c) => c.path === "/api/wallet/submit");
  check(subs.length === 3 && subs[0].body.xdr === "SIGNED:UNSIGNED" && signedBy(subs[1].body.xdr, KEY) && subs[2].body.xdr === "SIGNED:UNSIGNED",
    "take out: allowance and removal signed in the wallet, the transfer by the one-time key", JSON.stringify(subs.map((c) => String(c.body.xdr).slice(0, 20))));
  const revoke = calls.find((c) => c.path === "/api/wallet/prepare" && c.body.action === "revoke");
  check(revoke?.body.agent === KEY && revoke.body.source === OWNER, "take out: the wallet is asked to remove the one-time allowance", JSON.stringify(revoke?.body));
  const at = (c) => calls.indexOf(c);
  check(at(grant) < at(tprep) && at(tprep) < at(tfin) && at(tfin) < at(revoke), "take out: allowance, then the transfer, then the removal", JSON.stringify(calls.map((c) => c.body?.action || c.path)));
  check(!(await fakeLog()).some((x) => x.auth), "take out: the wallet is never asked to sign the account's authorization");
  check(!calls.some((c) => c.path.startsWith("/api/owner/") || c.path.startsWith("/api/wallet/withdraw/")), "take out: no server-key route, no owner-signed withdrawal", JSON.stringify(calls.map((c) => c.path)));
  check(/allowance removed/.test(await toast()), "take out: says the allowance was removed", await toast());
  await page.shot("wallet-take-out");

  // 5c. The transfer is refused after the allowance was approved: the money
  // stays, and the wallet is still asked to remove the allowance.
  calls.length = 0;
  refuseTakeout = true;
  await sleep(4500); // let the confirm click from 5b expire
  await js(`document.getElementById("withdraw").click()`);
  await js(`document.getElementById("withdraw").click()`);
  check(await until(`document.getElementById("toast").innerText.includes("could not move the money")`, 30000), "take out refused: says the key could not move the money", await toast());
  check((await toast()).includes("stays in the account") && (await toast()).includes("The one-time allowance was removed"), "take out refused: the money stays and the allowance was removed", await toast());
  check(calls.some((c) => c.path === "/api/wallet/prepare" && c.body.action === "revoke") && calls.filter((c) => c.path === "/api/wallet/submit").length === 2,
    "take out refused: only the allowance and its removal were sent", JSON.stringify(calls.map((c) => c.body?.action || c.path)));
  refuseTakeout = false;

  // 6. A reload reconnects without a prompt.
  const asked = (await fakeLog()).filter((x) => x === "requestAccess").length;
  await go("/console/");
  check(await until(`document.getElementById("wallet").innerText.includes("owner")`), "reload: reconnects quietly");
  check((await fakeLog()).filter((x) => x === "requestAccess").length === asked, "reload: no new access prompt");

  // 7. Accounts switched inside the wallet.
  await js(`sessionStorage.setItem("fake-addr", "${AGENT}")`);
  check(await until(`document.getElementById("wallet").innerText.includes("not the owner")`, 9000), "switch in wallet: the agent is not the owner", await walletText());
  await js(`sessionStorage.setItem("fake-addr", "${GUARDIAN}")`);
  check(await until(`document.getElementById("wallet").innerText.includes("guardian")`, 9000), "switch in wallet: shows guardian", await walletText());
  await js(`sessionStorage.setItem("fake-addr", "${OWNER}")`);
  await until(`document.getElementById("wallet").innerText.includes("owner") && !document.getElementById("wallet").innerText.includes("not")`, 9000);

  // 8. Grant from the agents page through the wallet.
  await go("/console/agents.html");
  await until(`document.getElementById("wallet").innerText.includes("owner")`);
  calls.length = 0;
  await js(`(() => { const f = document.getElementById("grant"); f.agent.value = "${AGENT}"; f.merchants.value = "${state.agents[0].grant?.merchants?.[0]?.[0] || GUARDIAN}:5"; f.budget.value = "10"; f.perCall.value = "2"; f.requestSubmit(); })()`);
  check(await until(`document.getElementById("toast").innerText.includes("confirmed")`), "grant: confirmed (intercepted)", await toast());
  const gp = calls.find((c) => c.path === "/api/wallet/prepare");
  check(gp && gp.body.action === "grant" && gp.body.agent === AGENT && gp.body.budget === "10" && gp.body.merchants?.length === 1 && gp.body.source === OWNER, "grant: prepare carries the allowance", JSON.stringify(gp?.body));
  check(!calls.some((c) => c.path.startsWith("/api/owner/")), "grant: no server-key route used");

  // 9. Disconnect. With its own test key the console signs again; view only, it refuses.
  await js(`document.querySelector('[data-wallet="disconnect"]').click()`);
  check((await walletText()).includes("Connect wallet"), "disconnect: back to Connect wallet");
  check(await until(`JSON.parse(sessionStorage.getItem("fake-log") || "[]").includes("disconnect")`), "disconnect: wallet access dropped too");
  calls.length = 0;
  if (signing) {
    check((await toast()).includes("its own test key"), "disconnect: says the console's test key signs now", await toast());
    await go("/console/");
    check((await walletText()).includes("Connect wallet"), "disconnect: stays disconnected after reload");
    await js(`document.getElementById("unfreeze").click()`);
    check(await until(`document.getElementById("toast").innerText.includes("confirmed")`), "no wallet: unfreeze confirmed with the console's test key (intercepted)", await toast());
    check((await toast()).includes("signed by this console's test key"), "no wallet: toast names the console's test key", await toast());
    check(calls.some((c) => c.path === "/api/owner/unfreeze") && !calls.some((c) => c.path.startsWith("/api/wallet/")), "no wallet: used the console's own route");
  } else {
    check((await toast()).startsWith("Wallet disconnected") && !(await toast()).includes("test key"), "disconnect: plain message, no test key here", await toast());
    await go("/console/");
    check((await walletText()).includes("Connect wallet"), "disconnect: stays disconnected after reload");
    await js(`document.getElementById("unfreeze").click()`);
    check(await until(`document.getElementById("toast").innerText.includes("view only")`), "no wallet: unfreeze refused, view only", await toast());
    check(calls.length === 0, "no wallet: nothing sent", JSON.stringify(calls));
  }

  // 9b. No account open: connecting the owner's wallet opens the account it owns.
  await js(`localStorage.removeItem("revoke-account")`);
  await go("/console/");
  check((await js(`document.getElementById("status").innerText`)).includes("No account open"), "chooser: no account open");
  await page.clickNav(`#chooser [data-wallet="connect"]`);
  await until(`location.search.includes("account=")`, 8000);
  if (await js(`location.search.includes("account=${TRY}")`)) {
    check(true, "chooser: connecting the owner's wallet opens its account");
    check(await until(`document.getElementById("wallet").innerText.includes("owner")`), "chooser: then reconnects quietly as owner", await walletText());
    // 9c. Exit with the owner's wallet still connected stays on the choice.
    await until(`!!document.querySelector("[data-exit-try]")`);
    await page.clickNav(`[data-exit-try]`);
    await sleep(3000); // time for the quiet reconnect to (not) open the account again
    check(await js(`location.pathname === "/console/" && !location.search`), "exit with wallet connected: stays on /console/", await js("location.href"));
    check((await js(`document.getElementById("status").innerText`)).includes("No account open"), "exit with wallet connected: the choice stays");
    check((await walletText()).includes(OWNER.slice(0, 4)), "exit with wallet connected: wallet still connected", await walletText());
  } else if (!local) {
    skip("chooser: connecting the owner's wallet opens its account", "a hosted copy remembers accounts per server instance, and this request reached another one");
  } else {
    check(false, "chooser: connecting the owner's wallet opens its account", await js("location.href"));
  }
  await js(`document.querySelector('[data-wallet="disconnect"]')?.click()`);

  // 10. Phone header, connected and not.
  await page.size(390, 844, true);
  await go("/console/?try=1");
  check(await js(`document.documentElement.scrollWidth <= innerWidth`), "phone: no sideways scroll (disconnected)");
  await js(`document.querySelector('[data-wallet="connect"]').click()`);
  await until(`document.getElementById("wallet").innerText.includes("owner")`);
  check(await js(`document.documentElement.scrollWidth <= innerWidth`), "phone: no sideways scroll (connected)");
  await page.shot("wallet_phone_owner", 844);

  check(page.errors.length === 0, "no exceptions or console errors", page.errors.join(" | "));
} catch (e) {
  check(false, "harness", e.message);
} finally {
  await page?.close();
  console.log(r.failures ? `${r.failures} FAILED` : `ALL PASS${r.skipped ? ` (${r.skipped} skipped)` : ""}`);
  process.exit(r.failures ? 1 : 0);
}
