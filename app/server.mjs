// Vercel's entry point. Vercel recognises an Express app in a server.mjs that
// imports express, runs its default export as one function and serves
// public/ from its CDN. There the app runs with no keys (see "Hosted" in
// src/explorer.mjs). Locally, use `npm run explorer`.
import express from "express"; // the import Vercel looks for
import app from "./src/explorer.mjs";

void express;
export default app;
