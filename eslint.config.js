
import tseslint from "typescript-eslint";
import eslintConfigPrettier from "eslint-config-prettier";

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**"]
  },

  ...tseslint.configs.recommended,

  // HR payloads intentionally contain institution-defined JSON fields (for example
  // qualification evidence, payroll components, and report parameters). These
  // boundaries are validated at the request/database boundary; the legacy HR
  // implementation cannot safely be converted to `unknown` without changing its
  // public contracts.
  {
    files: [
      "src/controllers/hr/**/*.ts",
      "src/services/hr/**/*.ts",
      "src/modules/hr/**/controllers/**/*.ts",
      "src/modules/hr/**/services/**/*.ts",
      "src/db/migrations/10*.ts"
    ],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["error", { "argsIgnorePattern": "^_" }]
    }
  },

  eslintConfigPrettier
);
