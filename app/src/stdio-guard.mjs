// Imported first by the MCP server. Its stdout carries the MCP protocol, so
// anything a library prints with console.log/info/debug/warn goes to stderr.
import { format } from "node:util";

const toStderr = (...args) => process.stderr.write(`${format(...args)}\n`);
console.log = toStderr;
console.info = toStderr;
console.debug = toStderr;
console.warn = toStderr;
