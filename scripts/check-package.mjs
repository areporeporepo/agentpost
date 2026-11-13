import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8" }),
);
for (const { path, size } of pack.files) {
  assert.match(
    path,
    /^(dist\/[a-z-]+\.js|README\.md|SECURITY\.md|LICENSE|package\.json)$/,
    `Unexpected published file: ${path}`,
  );
  assert.ok(size < 500_000, `Oversized artifact: ${path}`);
}
assert.ok(pack.files.some((file) => file.path === "dist/cli.js"));
assert.ok(!pack.files.some((file) => /\.map$|\.env|private|secret|config\.json/.test(file.path)));
console.log(`Package checked: ${pack.files.length} allowlisted files, no maps or private state.`);
