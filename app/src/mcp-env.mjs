// Imported by the MCP server before anything loads config.mjs, which fills
// unset variables from app/.env. What the MCP client set is kept apart, so its
// settings are never mixed with the demo's keys from that file.
export const fromClient = {
  account: process.env.REVOKE_CONTRACT || "",
  secret: process.env.AGENT_SECRET || "",
};
