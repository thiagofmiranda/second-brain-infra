// Copies the parts of three.js the page imports into public/vendor/three (git-ignored),
// so the page loads nothing from other sites.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";

const src = new URL("../node_modules/three/", import.meta.url);
const out = new URL("../public/vendor/three/", import.meta.url);
if (!existsSync(src)) throw new Error("run npm install first");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(new URL("build/three.module.js", src), new URL("three.module.js", out));
cpSync(new URL("build/three.core.js", src), new URL("three.core.js", out));
for (const dir of ["controls", "postprocessing", "shaders"]) {
  cpSync(new URL(`examples/jsm/${dir}/`, src), new URL(`addons/${dir}/`, out), { recursive: true });
}
console.log("three.js copied to public/vendor/three");
