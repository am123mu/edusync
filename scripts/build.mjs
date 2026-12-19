// Builds the static site into dist/.
// SUPABASE_URL and SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY) come from the
// environment; without them the site runs as a browser-only demo.
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

const out = "dist";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of ["index.html", "app.js", "styles.css", "platform.css"]) cpSync(`src/${f}`, `${out}/${f}`);

await build({
  entryPoints: ["src/platform.js"],
  bundle: true,
  format: "esm",
  target: "es2020",
  minify: true,
  outfile: `${out}/platform.js`,
});

const url = process.env.SUPABASE_URL || "";
const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || "";
writeFileSync(
  `${out}/config.js`,
  `window.EDUSYNC_CONFIG = ${JSON.stringify({ supabaseUrl: url, supabaseAnonKey: key })};\n`,
);
console.log(url ? `Built dist/ for ${url}` : "Built dist/ in demo mode (no SUPABASE_URL set)");
