import { defineConfig } from "tsup";

export default defineConfig({
  clean: true,
  dts: false,
  onSuccess: "tsc --project tsconfig.build.json",
  entry: ["src/index.ts", "src/react.tsx", "src/timestamp.ts", "src/sleep-timer.ts", "src/positions.ts"],
  external: ["react", "react/jsx-runtime"],
  format: ["esm", "cjs"],
  sourcemap: true,
  target: "es2022",
});
