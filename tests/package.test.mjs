import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

describe("package artifact", () => {
  it("packs only runtime artifacts and package metadata", () => {
    const result = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: repoRoot,
      encoding: "utf8"
    });

    assert.equal(result.status, 0, result.stderr);
    const [pack] = JSON.parse(result.stdout);
    assert.deepEqual(
      pack.files.map((file) => file.path).sort(),
      [
        "README.md",
        "SECURITY.md",
        "dist/index.d.ts",
        "dist/index.js",
        "package.json"
      ].sort()
    );
  });
});
