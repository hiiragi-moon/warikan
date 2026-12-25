#!/usr/bin/env node
// Design Token の直書きを検出する。規約は DESIGN.md。
//   node .claude/skills/design-system/scripts/lint-tokens.mjs [file ...]   既定は index.html
//   --hook  Claude Code の PostToolUse フックとして stdin の JSON から対象ファイルを読む
import { readFileSync, existsSync } from "node:fs";
import { basename } from "node:path";

const DYNAMIC = new Set(["--kb", "--c", "--n"]); // JS が実行時に入れる値
// プロパティごとに、参照してよいトークンの系統
const ALLOWED = [
  [/^font-size$/, ["text"]],
  [/^border(-[a-z]+)*-radius$/, ["radius", "space"]],
  [/^(padding|margin)(-[a-z]+)*$|^(row-|column-)?gap$|^(top|right|bottom|left|inset)$/, ["space", "size", "kb"]],
  [/^(min-|max-)?(width|height)$/, ["size", "space", "hairline", "line", "text", "leading", "n"]],
  [/^line-height$/, ["leading", "space"]],
  [/^letter-spacing$/, ["tracking"]],
  [/^box-shadow$/, ["shadow", "line", "c"]],
  [/^outline-offset$/, ["space"]],
];
const LENGTH = /(?<![\w.#-])(\d*\.?\d+)(px|rem|em|pt)\b/;
const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?)\(|(?<![\w-])(white|black|red|blue|green|gr[ae]y|orange|pink|purple)(?![\w-])/;

function lineAt(text, index) {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}
const blank = s => s.replace(/[^\n]/g, " ");

/** CSS を宣言の列にする: { selector, prop, value, index, inRoot } */
function declarations(css) {
  const out = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") {
      stack.push(css.slice(start, i).trim());
      start = i + 1;
    } else if (ch === "}" || ch === ";") {
      const chunk = css.slice(start, i);
      const colon = chunk.indexOf(":");
      const selector = stack[stack.length - 1] || "";
      if (colon > 0 && stack.length && !selector.startsWith("@media")) {
        const lead = chunk.length - chunk.trimStart().length;
        out.push({
          selector,
          prop: chunk.slice(0, colon).trim(),
          value: chunk.slice(colon + 1).trim(),
          index: start + lead,
          inRoot: selector === ":root",
        });
      }
      if (ch === "}") stack.pop();
      start = i + 1;
    }
  }
  return out;
}

function lintFile(file) {
  const text = readFileSync(file, "utf8");
  const problems = [];
  const add = (index, rule, msg) => problems.push({ line: lineAt(text, index), rule, msg });
  const isCss = file.endsWith(".css");

  const styles = isCss
    ? [{ body: text, offset: 0 }]
    : [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => ({ body: m[1], offset: m.index + m[0].indexOf(m[1]) }));

  const defined = new Set();
  const all = [];
  for (const { body, offset } of styles) {
    const css = body.replace(/\/\*[\s\S]*?\*\//g, blank);
    for (const d of declarations(css)) all.push({ ...d, index: d.index + offset });
  }
  for (const d of all) if (d.prop.startsWith("--")) defined.add(d.prop);

  for (const d of all) {
    const where = `${d.selector} { ${d.prop}: ${d.value} }`;
    for (const m of d.value.matchAll(/var\(\s*(--[\w-]+)/g)) {
      if (!defined.has(m[1]) && !DYNAMIC.has(m[1])) add(d.index, "undefined-token", `未定義のトークン ${m[1]} — ${where}`);
    }
    if (d.inRoot) {
      const px = parseFloat(d.value);
      if (/^--space-/.test(d.prop) && px % 2 !== 0) add(d.index, "token-scale", `${d.prop} は 4px グリッド（最小 2px）に乗せる`);
      if (/^--text-/.test(d.prop) && px < 11) add(d.index, "token-scale", `${d.prop} が HIG の最小 11px を下回っている`);
      if (d.prop === "--size-control" && px < 44) add(d.index, "token-scale", "--size-control は 44px 以上（HIG のタップ領域）");
      continue;
    }
    if (d.prop.startsWith("--")) {
      if (!/^var\(--[\w-]+\)$/.test(d.value)) add(d.index, "local-token", `:root の外で値を持つトークンを定義しない — ${where}`);
      continue;
    }
    if (LENGTH.test(d.value)) add(d.index, "raw-length", `寸法の直書き。:root のトークンを使う — ${where}`);
    if (COLOR.test(d.value)) add(d.index, "raw-color", `色の直書き。:root のトークンを使う — ${where}`);
    // 左端だけの色付きボーダー（アクセント線）は使わない。区切り線（--sep）と透明だけ許可
    if (/^border-(left|inline-start)(-color)?$/.test(d.prop)) {
      const colors = [...d.value.matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]).filter(t => !/^--(hairline|line|space)/.test(t));
      if (colors.some(t => t !== "--sep")) add(d.index, "accent-border", `左端の色付きボーダーは使わない。状態は文字か点で示す — ${where}`);
    }
    const rule = ALLOWED.find(([re]) => re.test(d.prop));
    if (rule) {
      for (const m of d.value.matchAll(/var\(\s*--([a-z0-9]+)/g)) {
        if (!rule[1].includes(m[1])) add(d.index, "wrong-token", `${d.prop} に --${m[1]}-* は使えない（使えるのは ${rule[1].map(p => "--" + p + "-*").join(" / ")}）— ${where}`);
      }
      const bare = d.value.replace(/var\([^()]*\)/g, "").replace(/env\([^()]*\)/g, "");
      if (/^(font-size|border(-[a-z]+)*-radius)$/.test(d.prop) && /\d*\.?\d+%|[1-9]/.test(bare)) {
        add(d.index, "raw-value", `${d.prop} はトークンのみで指定する — ${where}`);
      }
    }
  }

  if (!isCss) {
    for (const m of text.matchAll(/<(?!meta|link)[a-z][^>]*\sstyle\s*=/gi)) add(m.index, "inline-style", "HTML に style 属性を書かない");
    for (const m of text.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
      const base = m.index + m[0].indexOf(m[1]);
      const js = m[1];
      const scan = (re, rule, msg) => { for (const h of js.matchAll(re)) add(base + h.index, rule, msg + " — " + h[0].trim().slice(0, 60)); };
      scan(/["'`][^"'`\n]*?(?<![\w.])\d*\.?\d+(px|rem|pt)\b/g, "js-raw-length", "JS に寸法を直書きしない（クラスか CSS 変数で渡す）");
      scan(/\bicon\(\s*[^(),]+,\s*\d/g, "js-icon-size", "アイコンの大きさは ICON.xs〜xl で指定する");
      scan(/\.style\.(fontSize|padding\w*|margin\w*|borderRadius|gap|minHeight|minWidth)\s*=/g, "js-inline-style", "JS から寸法を直接設定しない（クラスを切り替える）");
      scan(/\b(fontSize|padding(Top|Bottom|Left|Right)?|margin(Top|Bottom|Left|Right)?|borderRadius)\s*:/g, "js-inline-style", "style オブジェクトで寸法を指定しない（クラスを使う）");
    }
  }
  return problems;
}

/* ── 実行 ── */
const args = process.argv.slice(2);
const hook = args.includes("--hook");
let files = args.filter(a => !a.startsWith("--"));

if (hook) {
  let input = {};
  try { input = JSON.parse(readFileSync(0, "utf8")); } catch { /* stdin なし */ }
  const f = input?.tool_input?.file_path;
  files = f && /\.(html|css)$/.test(f) && existsSync(f) ? [f] : [];
  if (!files.length) process.exit(0);
}
if (!files.length) files = ["index.html"];

let total = 0;
const lines = [];
for (const file of files) {
  for (const p of lintFile(file)) {
    total++;
    lines.push(`${basename(file)}:${p.line}  [${p.rule}] ${p.msg}`);
  }
}
if (total) {
  const out = lines.join("\n") + `\n\n✗ Design Token 違反 ${total} 件。DESIGN.md の「トークン」を読み、:root の既存トークンに置き換えること。`;
  (hook ? console.error : console.log)(out);
  process.exit(hook ? 2 : 1);
}
console.log(`✓ Design Token 違反なし (${files.map(f => basename(f)).join(", ")})`);
