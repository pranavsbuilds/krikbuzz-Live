import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      ".next/**",
      "dist/**",
      "node_modules/**",
      "next-env.d.ts",
      ".android/**",
      ".gradle/**",
      ".gemini/**",
      "upload/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended
);
