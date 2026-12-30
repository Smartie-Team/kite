import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAst } from "vite";

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));

interface Used { keys: Map<string, string>; counted: Map<string, string>; built: string[] }
/** Every text in the source that goes through tr, trx, translate or plural, and the file it's in. */
export function wordsInSource(dir = "src"): Used {
  const used: Used = { keys: new Map(), counted: new Map(), built: [] };
  for (const file of files(dir)) {
    const visit = (n: any): void => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) return n.forEach(visit);
      const quasis = (t: any): string[] => t.quasis.map((q: any) => q.value.cooked as string);
      if (n.type === "TaggedTemplateExpression" && ["tr", "trx"].includes(n.tag.name)) used.keys.set(quasis(n.quasi).reduce((all, p, i) => `${all}{${i - 1}}${p}`), file);
      if (n.type === "CallExpression" && n.callee.name === "translate" && !file.endsWith("i18n.ts")) {
        const a = n.arguments[0];
        if (a.type === "TemplateLiteral") used.built.push(quasis(a).join("*"));
        else if (a.type === "Literal") used.keys.set(a.value, file);
      }
      if (n.type === "CallExpression" && n.callee.name === "plural") {
        const words = (w: any): void => (w.type === "Literal" ? void used.counted.set(w.value, file) : w.type === "ConditionalExpression" ? (words(w.consequent), words(w.alternate)) : undefined);
        words(n.arguments[1]);
      }
      for (const k in n) if (k !== "type") visit(n[k]);
    };
    visit(parseAst(readFileSync(file, "utf8"), { lang: file.endsWith("x") ? "tsx" : "ts" }, file).body);
  }
  return used;
}
