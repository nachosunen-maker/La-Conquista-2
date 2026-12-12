/**
 * [P0 2026-12-12] Contrato UI <-> servidor.
 *
 * Toda referencia makeFunctionReference("modulo:funcion") en src/ debe
 * corresponder a una función exportada en convex/modulo.ts (incluidas
 * reexportaciones `export { x, y as z } from "./otro"`). Habría cazado los
 * botones rotos del mapa (startSpyMission, launchArmyMarch, ...) y la
 * referencia muerta kingdoms:completeConstruction.
 *
 * También verifica que la función exportada sea pública (query/mutation/
 * action), no interna: una internalMutation no es invocable desde el cliente.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(__dirname, "..");

function listFiles(dir: string, extensions: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, extensions));
    else if (extensions.some((ext) => entry.endsWith(ext))) out.push(full);
  }
  return out;
}

interface UiReference {
  file: string;
  module: string;
  fn: string;
  kind: string;
}

function collectUiReferences(): UiReference[] {
  const refs: UiReference[] = [];
  const pattern = /makeFunctionReference<\s*["'](query|mutation|action)["']\s*>\(\s*["']([A-Za-z0-9_]+):([A-Za-z0-9_]+)["']\s*\)/g;
  for (const file of listFiles(join(ROOT, "src"), [".ts", ".tsx"])) {
    const text = readFileSync(file, "utf-8");
    for (const match of text.matchAll(pattern)) {
      refs.push({ file: file.slice(ROOT.length + 1), kind: match[1], module: match[2], fn: match[3] });
    }
  }
  return refs;
}

/** Nombres exportados públicamente por un módulo Convex (con reexportaciones). */
function publicExports(moduleName: string, seen = new Set<string>()): Map<string, string> {
  const result = new Map<string, string>(); // nombre exportado -> tipo (query/mutation/action/unknown)
  if (seen.has(moduleName)) return result;
  seen.add(moduleName);
  let text: string;
  try {
    text = readFileSync(join(ROOT, "convex", `${moduleName}.ts`), "utf-8");
  } catch {
    return result;
  }
  // export const nombre = query/mutation/action/internalXxx(...)
  for (const match of text.matchAll(/export const ([A-Za-z0-9_]+)\s*=\s*(query|mutation|action|internalQuery|internalMutation|internalAction)\b/g)) {
    result.set(match[1], match[2]);
  }
  // export { a, b as c } from "./otro"
  for (const match of text.matchAll(/export \{([^}]+)\} from ["']\.\/([A-Za-z0-9_]+)["']/g)) {
    const origin = publicExports(match[2], new Set(seen));
    for (const part of match[1].split(",")) {
      const [source, alias] = part.trim().split(/\s+as\s+/);
      if (source && origin.has(source)) result.set(alias ?? source, origin.get(source)!);
    }
  }
  return result;
}

describe("contrato UI <-> servidor (makeFunctionReference)", () => {
  const refs = collectUiReferences();

  test("hay referencias UI que comprobar", () => {
    expect(refs.length).toBeGreaterThan(40);
  });

  test("toda referencia existe como función pública en convex/", () => {
    const cache = new Map<string, Map<string, string>>();
    const broken: string[] = [];
    for (const ref of refs) {
      if (!cache.has(ref.module)) cache.set(ref.module, publicExports(ref.module));
      const kind = cache.get(ref.module)!.get(ref.fn);
      if (!kind) broken.push(`${ref.file}: ${ref.module}:${ref.fn} no existe`);
      else if (kind.startsWith("internal")) broken.push(`${ref.file}: ${ref.module}:${ref.fn} es interna (${kind}), no invocable desde UI`);
      else if (kind !== ref.kind) broken.push(`${ref.file}: ${ref.module}:${ref.fn} es ${kind} pero la UI la pide como ${ref.kind}`);
    }
    expect(broken).toEqual([]);
  });
});
