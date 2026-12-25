// One command: start the merchants and the explorer, run the agent, then keep
// the explorer up so you can look at http://localhost:4000. Ctrl+C stops all.
//
//   npm start        (the same as npm run demo)
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./config.mjs";

if (!existsSync(join(ROOT, ".env"))) {
  console.error("No app/.env yet. Run `npm run setup` first.");
  process.exit(1);
}

const children = [];
const start = (file, tag) => {
  const p = spawn(process.execPath, [join(ROOT, "src", file)], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  const out = (d) => process.stdout.write(String(d).replace(/^(?=.)/gm, `[${tag}] `));
  p.stdout.on("data", out);
  p.stderr.on("data", out);
  children.push(p);
  return p;
};
const stopAll = () => children.forEach((c) => c.kill());
process.on("SIGINT", () => { stopAll(); process.exit(0); });

async function waitFor(url) {
  for (let i = 0; i < 60; i++) {
    try { await fetch(url); return; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  throw new Error(`${url} did not start`);
}

start("merchants.mjs", "merchants");
start("explorer.mjs", "explorer");
await Promise.all(["http://localhost:4021", "http://localhost:4022", "http://localhost:4023", "http://localhost:4000"].map(waitFor));

const agent = spawn(process.execPath, [join(ROOT, "src", "agent.mjs")], { cwd: ROOT, stdio: "inherit" });
await new Promise((r) => agent.on("exit", r));
console.log("\nOpen http://localhost:4000 and press Try as demo (or go straight to http://localhost:4000/console/?try=1). Payments appear within a few seconds. Ctrl+C to stop.");
