// npm run lint: ESLint's recommended rules for the server, CLI and tests
// (Node) and for the pages' scripts in public/ (browser).
import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["data/**", ".vercel/**"] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: { ...globals.node } },
    rules: {
      "no-empty": ["error", { allowEmptyCatch: true }], // catch {} is used on purpose, for best-effort clean-up
      "no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  { files: ["public/**/*.js"], languageOptions: { globals: { ...globals.browser } } },
];
