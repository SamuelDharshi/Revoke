// The test key wallet (public/wallet.js) in headless Chrome. Owner and wallet
// requests are intercepted (see cdp.mjs), so nothing is sent: the page's own
// signing code signs a transaction and an authorization made here, and this
// script checks both signatures. Also: the key's refusals (another network,
// another address), the create page and the console offering it when no
// wallet is installed, its key panel, forgetting it, and the phone header.
// Last, the Create page's agent key kept in this browser: on a console with
// the test shop it buys as the owner's own agent (the account is faked here,
// and the page's signature is checked), and elsewhere it is not offered.
//
//   node test/browser/testkey.mjs [base-url]      (default http://localhost:4000)
import { Account, Keypair, Networks, Operation, TransactionBuilder, hash } from "@stellar/stellar-sdk";
import { consoleInfo, launch, reporter, sleep } from "./cdp.mjs";

const base = (process.argv[2] || "http://localhost:4000").replace(/\/$/, "");
const r = reporter();
const { check } = r;
let page;
try {
  const { account: TRY, config: cfg, state: tryState } = await consoleInfo(base);
  console.log(`${base}: test key wallet (no wallet extension; Try as demo opens ${TRY})`);
  // Section 6 fakes an account that the test key owns, with an allowance for
  // this browser's agent key; friendbot is answered here too.
  let fake = null; // { owner, agent } while the Create page should see the fake account
  const funded = [];
  page = await launch({
    patterns: ["*/api/friendbot", "*/api/state*"],
    handle: (p) => {
      const url = new URL(p.request.url);
      if (url.pathname === "/api/friendbot") {
        funded.push(JSON.parse(p.request.postData || "{}").address);
        return { body: { exists: true, xlm: "100000000000" } };
      }
      if (!fake || url.searchParams.get("account") !== TRY) return null;
      const grant = { ...(tryState.agents || []).find((a) => a.grant)?.grant, expires_at: String(Math.floor(Date.now() / 1000) + 86400) };
      return { body: { ...tryState, owner: fake.owner, guardian: cfg.watcher || tryState.guardian, frozen: false, agents: fake.agent ? [{ agent: fake.agent, grant, spent: "0" }] : [] } };
    },
  });
  const { js, until } = page;
  const toast = () => js(`document.getElementById("toast")?.innerText || ""`);
  const walletText = () => js(`document.getElementById("wallet").innerText`);
  await page.size(1280, 900);
  await page.go(`${base}/console/create.html`);
  await js(`localStorage.clear(); sessionStorage.clear()`);
  await page.go(`${base}/console/create.html`);

  // 1. The create page offers it next to Varial, and makes a key on the first click.
  check(await until(`!!document.querySelector('[data-act="connect-testkey"]')`, 20000), "create page: offers a test key");
  check(await js(`!!document.querySelector('[data-act="connect"]')`), "create page: Varial's Connect wallet is still there");
  await js(`document.querySelector('[data-act="connect-testkey"]').click()`);
  check(await until(`document.getElementById("step-wallet").classList.contains("done")`, 20000), "create page: step 1 done with the test key", await toast());
  const address = await js(`document.querySelector("#wallet .wallet-on")?.title || ""`);
  const secret = await js(`localStorage.getItem("revoke-test-key") || ""`);
  check(/^G[A-Z2-7]{55}$/.test(address) && Keypair.fromSecret(secret).publicKey() === address, "create page: the header shows the key kept in this browser", address);
  check((await toast()).includes("Test key ready"), "create page: says the key signs at once", await toast());
  check(await js(`!!document.querySelector('[data-act="copy-key"]') && !!document.querySelector('[data-act="forget-key"]')`), "create page: copy and forget buttons");
  check(/anyone who can use this browser/i.test(await js(`document.getElementById("step-wallet").innerText`)), "create page: warns who can use the key");

  // 2. Its signatures are real: a transaction and an authorization made here, checked here.
  const tx = new TransactionBuilder(new Account(address, "41"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "50" })).setTimeout(60).build();
  const signed = await js(`import("/wallet.js").then((m) => m.testKey.signTransaction(${JSON.stringify(tx.toXDR())}, "${Networks.TESTNET}", "${address}"))`);
  const back = TransactionBuilder.fromXDR(signed, Networks.TESTNET);
  check(back.signatures.length === 1 && Keypair.fromPublicKey(address).verify(back.hash(), back.signatures[0].signature), "signing: the transaction carries a valid signature by the test key");
  const preimage = Buffer.from("an authorization preimage stands in here").toString("base64");
  const sig = await js(`import("/wallet.js").then((m) => m.testKey.signAuthEntry("${preimage}", "${Networks.TESTNET}", "${address}"))`);
  check(Keypair.fromPublicKey(address).verify(hash(Buffer.from(preimage, "base64")), Buffer.from(sig, "base64")), "signing: the authorization signature is over sha256(preimage)");
  const refusal = (expr) => js(`import("/wallet.js").then((m) => ${expr}).then(() => "signed", (e) => e.message)`);
  check(/testnet only/.test(await refusal(`m.testKey.signTransaction(${JSON.stringify(tx.toXDR())}, "${Networks.PUBLIC}", "${address}")`)), "signing: refuses another network");
  check(/not this browser's test key/.test(await refusal(`m.testKey.signAuthEntry("${preimage}", "${Networks.TESTNET}", "${Keypair.random().publicKey()}")`)), "signing: refuses another address");

  // 3. Disconnecting keeps the key (it may own an account); forgetting takes two clicks.
  await js(`document.querySelector('[data-act="disconnect"]').click()`);
  await sleep(500);
  check(await js(`localStorage.getItem("revoke-test-key") === ${JSON.stringify(secret)}`), "disconnect: the key stays in this browser");

  // 4. The console: no wallet installed, so the message offers the test key.
  // A hosted console catches up with the chain on the first request, which can take a while.
  const loaded = () => until(`/Testnet/.test(document.getElementById("status")?.innerText || "") && !!document.querySelector('#wallet [data-wallet="connect"]')`, 60000);
  await page.go(`${base}/console/?try=1`);
  check(await loaded(), "console: the shared account loads", await js(`document.getElementById("status")?.innerText`));
  await js(`document.querySelector('#wallet [data-wallet="connect"]').click()`);
  check(await until(`document.getElementById("toast").innerText.includes("No Stellar wallet found")`, 20000), "console: no wallet found", await toast());
  check(await js(`!!document.querySelector('#toast [data-wallet-pick="testkey"]')`), "console: the message offers the test key");
  await js(`document.querySelector('#toast [data-wallet-pick="testkey"]').click()`);
  check(await until(`document.getElementById("wallet").innerText.includes(${JSON.stringify(address.slice(0, 6))})`, 45000), "console: connects the same test key", await walletText());
  check((await walletText()).includes("not the owner"), "console: it is not the owner of the shared account", await walletText());
  check(await js(`!!document.querySelector('[data-testkey="panel"]')`), "console: the header has a test key button");
  await js(`document.querySelector('[data-testkey="panel"]').click()`);
  check(/testnet only/.test(await toast()) && /anyone who can use this browser/i.test(await toast()), "key panel: testnet only, and who can use it", await toast());
  await page.shot("testkey_console", 900);
  await js(`document.querySelector('#toast [data-testkey="forget"]').click()`);
  check(await js(`!!localStorage.getItem("revoke-test-key")`), "forget: the first click keeps the key");
  await js(`document.querySelector('#toast [data-testkey="forget"]').click()`);
  check(await until(`!localStorage.getItem("revoke-test-key")`, 5000), "forget: the second click deletes it");
  check((await walletText()).includes("Connect wallet"), "forget: disconnected");
  check(page.calls.length === 0, "no owner or wallet request was made", JSON.stringify(page.calls));

  // 5. Phone header with the test key connected.
  await page.size(390, 844, true);
  await page.go(`${base}/console/?try=1`);
  await loaded();
  await js(`document.querySelector('#wallet [data-wallet="connect"]').click()`);
  await until(`!!document.querySelector('#toast [data-wallet-pick="testkey"]')`, 20000);
  await js(`document.querySelector('#toast [data-wallet-pick="testkey"]').click()`);
  await until(`!!document.querySelector('[data-testkey="panel"]')`, 45000);
  check(await js(`document.documentElement.scrollWidth <= innerWidth`), "phone: no sideways scroll with the test key connected");
  await page.shot("testkey_phone", 844);

  // 6. "Try your agent now": an agent key kept in this browser buys from the test shop as the owner's own agent.
  await page.size(1280, 900);
  const owner = Keypair.fromSecret(await js(`localStorage.getItem("revoke-test-key")`)).publicKey();
  fake = { owner, agent: null };
  await page.go(`${base}/console/create.html?account=${TRY}`);
  await until(`document.getElementById("step-create").classList.contains("done")`, 30000);
  if (!cfg.shop) {
    check(await js(`!document.querySelector('[data-act="make-agent"]') && !document.querySelector('[data-try-agent]')`), "agent key: not offered on a console without the test shop");
  } else {
    check(await until(`!!document.querySelector('[data-act="make-agent"]') && !document.querySelector('[data-act="make-agent"]').disabled`, 20000), "agent key: the agent step offers one in this browser");
    check(/clearing this site's data deletes it/.test(await js(`document.getElementById("step-agent").innerText`)), "agent key: says where it is kept");
    await js(`document.querySelector('[data-act="make-agent"]').click()`);
    check(await until(`document.getElementById("toast").innerText.includes("agent key is ready")`, 20000), "agent key: made", await toast());
    const agent = await js(`document.querySelector('[data-form="agent"] input[name="agent"]').value`);
    const agentSecret = await js(`localStorage.getItem("revoke-agent-key") || ""`);
    check(/^G[A-Z2-7]{55}$/.test(agent) && Keypair.fromSecret(agentSecret).publicKey() === agent && agent !== owner, "agent key: a new key, kept in this browser, filled in as the agent", agent);
    check(funded.includes(agent), "agent key: test XLM asked for it, so it exists on Stellar", JSON.stringify(funded));
    check(await js(`!document.querySelector('[data-try-agent]')`), "agent key: no buy buttons before it has an allowance");
    // Now the account has an allowance for it.
    fake = { owner, agent };
    await page.go(`${base}/console/create.html?account=${TRY}`);
    check(await until(`document.querySelectorAll('[data-try-agent] [data-act="buy"]').length === ${cfg.shop.items.length}`, 30000), "last step: a buy button for each item in the shop");
    check(!cfg.watcher || /watcher freezes the account/.test(await js(`document.querySelector('[data-try-agent]').innerText`)), "last step: warns that 3 payments in a minute get the account frozen");
    const preimage = Buffer.from("the account's authorization stands in here").toString("base64");
    const weather = cfg.shop.items.find((x) => x.id === "weather");
    let answer = { ok: true, item: weather, tx: "ab".repeat(32), body: { city: "Chennai", temperatureC: 31, conditions: "clear sky", windKmh: 9 } };
    page.reply = (path) => (path === "/api/wallet/agentpay/prepare" ? { entry: "ENTRY", expiration: 4242, preimage, networkPassphrase: Networks.TESTNET } : answer);
    page.calls.length = 0;
    const buy = async (item) => {
      await js(`document.querySelector('[data-act="buy"][data-item="${item}"]').click()`);
      await until(`!!document.querySelector("[data-buy-result]")?.innerText && !document.querySelector('[data-act="buy"]').disabled`, 20000);
      return js(`document.querySelector("[data-buy-result]").innerText`);
    };
    const paid = await buy("weather");
    const finish = page.calls.find((c) => c.path === "/api/wallet/agentpay/finish")?.body || {};
    check(page.calls[0]?.path === "/api/wallet/agentpay/prepare" && page.calls[0].body.agent === agent && page.calls[0].body.account === TRY && page.calls[0].body.item === "weather", "buy: asks the console to build the payment for this account and agent", JSON.stringify(page.calls[0]));
    check(finish.entry === "ENTRY" && finish.expiration === 4242 && Keypair.fromPublicKey(agent).verify(hash(Buffer.from(preimage, "base64")), Buffer.from(finish.signature || "", "base64")), "buy: the agent key signs sha256(preimage), and only the signature leaves the page");
    check(!JSON.stringify(page.calls).includes(agentSecret), "buy: the agent's secret never leaves the page");
    check(/^Paid 0\.1 XLM to Merchant A/.test(paid) && /Chennai/.test(paid), "buy: says what was paid and what the agent got", paid);
    answer = { ok: false, refused: true, item: cfg.shop.items.find((x) => x.id === "data"), error: "this merchant is not on the agent's allowed list" };
    const refused = await buy("data");
    check(/Refused by the contract: this merchant is not on the agent's allowed list/.test(refused) && /No money moved/.test(refused) && !/Every visitor/.test(refused), "buy: a refusal says why, without the shared-account hint", refused);
    await page.size(1280, 2600);
    await page.shot("testkey_try_agent", 2600);
    await page.size(1280, 900);
  }
  fake = null;

  check(page.errors.length === 0, "no exceptions or console errors", page.errors.join(" | "));
} catch (e) {
  check(false, "harness", e.message);
} finally {
  await page?.close();
  console.log(r.failures ? `${r.failures} FAILED` : `ALL PASS${r.skipped ? ` (${r.skipped} skipped)` : ""}`);
  process.exit(r.failures ? 1 : 0);
}
