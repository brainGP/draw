import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as shaders from "../src/render/shaders/index.generated";

const dir = join(__dirname, "..", "src", "render", "shaders");

describe("shader string pipeline", () => {
  it("generated module is up to date with the .vert/.frag sources", () => {
    expect(() =>
      execFileSync(
        process.execPath,
        [join(__dirname, "..", "scripts", "build-shaders.mjs"), "--check"],
        { stdio: "pipe" },
      ),
    ).not.toThrow();
  });

  it("exports one GLSL ES 3.00 string per source file", () => {
    const sources = readdirSync(dir).filter((f) => /\.(vert|frag)$/.test(f));
    const exported = Object.entries(shaders);
    expect(exported).toHaveLength(sources.length);
    for (const [name, src] of exported) {
      expect(typeof src, name).toBe("string");
      expect(src.startsWith("#version 300 es\n"), name).toBe(true);
    }
  });

  it("fragment shaders declare a float precision", () => {
    for (const [name, src] of Object.entries(shaders)) {
      if (name.endsWith("Frag")) expect(src, name).toMatch(/precision (highp|mediump) float;/);
    }
  });
});
