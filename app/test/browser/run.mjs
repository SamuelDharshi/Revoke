// Runs every browser test against a running console, one after another.
//
//   npm run test:browser                          http://localhost:4000
//   npm run test:browser -- https://revoke-stellar.vercel.app
//
// Start a console first (npm run explorer). Needs Chrome, Chromium or Edge
// (set CHROME to its path if it is not found). Owner and wallet requests are
// answered inside the test browser, so no test signs or sends a transaction,
// on any account. With SHOTS=<folder> set, screenshots are saved there.
// live.mjs (npm run test:live) is not run here: it makes real testnet payments.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { consoleInfo, findChrome } from "./cdp.mjs";

const base = (process.argv[2] || "http://localhost:4000").replace(/\/$/, "");
const here = dirname(fileURLToPath(import.meta.url));
const suites = ["try.mjs", "pages.mjs", "wallet.mjs", "testkey.mjs", "busy.mjs", "a11y.mjs"];

try {
  console.log(`browser: ${findChrome()}`);
  const { account, signing } = await consoleInfo(base);
  console.log(`console: ${base}, Try as demo opens ${account} ${signing
    ? "with this console's own test key (owner actions are intercepted, never sent)"
    : "view only (checks that need this console to sign are skipped)"}\n`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const results = [];
for (const suite of suites) {
  console.log(`== ${suite}`);
  const started = Date.now();
  const run = spawnSync(process.execPath, [join(here, suite), base], { stdio: "inherit" });
  results.push({ suite, ok: run.status === 0, s: Math.round((Date.now() - started) / 1000) });
  console.log("");
}
for (const x of results) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.suite} (${x.s}s)`);
const failed = results.filter((x) => !x.ok).length;
console.log(failed ? `${failed} of ${results.length} suites failed` : `all ${results.length} suites passed`);
process.exit(failed ? 1 : 0);
