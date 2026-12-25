// 描画後のページを検査する。ブラウザ内で読み込んで使う（開発サーバー上のみ）。
//   const m = await import("/.claude/skills/design-system/scripts/audit.mjs");
//   m.seed();   // サンプルデータを入れて再読み込み（"empty" で空の状態）
//   await m.audit();  // いま見えている画面を検査して結果を返す
//   await m.tour();   // 全画面を順に開いて audit() をまとめて実行する
const KEY_TXNS = "seisan_txns";
const KEY_GOALS = "seisan_goals";
const isLocal = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

const pad = n => String(n).padStart(2, "0");
const monthOf = offset => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + offset); return d.getFullYear() + "-" + pad(d.getMonth() + 1); };

/** 検査用のサンプルデータを入れる。localhost 以外では何もしない。 */
export function seed(kind = "sample") {
  if (!isLocal()) return "localhost 以外ではデータを書き換えません";
  if (kind === "empty") {
    localStorage.removeItem(KEY_TXNS);
    localStorage.removeItem(KEY_GOALS);
    location.reload();
    return "空の状態にしました";
  }
  const cats = ["食費(スーパー)", "食費(コンビニ)", "食費(外食)", "娯楽", "買い物", "その他"];
  const notes = ["", "", "ランチ", "映画", "日用品をまとめ買いしたときの長いメモの例です", ""];
  const txns = [];
  let id = 1;
  for (let off = -5; off <= 0; off++) {
    if (off === -3) continue; // 記録のない月も混ぜる
    const today = new Date().getDate();
    const n = off === 0 ? 7 : 4 + ((off + 6) % 3);
    for (let i = 0; i < n; i++) {
      const day = off === 0 ? Math.max(1, today - Math.floor(i / 2)) : 3 + i * 4;
      txns.push({
        id: id++,
        paidBy: i % 3 === 0 ? "彼女" : "自分",
        category: cats[(i + off + 6) % cats.length],
        amount: [1280, 540, 6800, 3200, 12480, 980, 123456][i % 7] + (off + 5) * 300,
        date: monthOf(off) + "-" + pad(Math.min(day, 28)),
        note: notes[i % notes.length],
        split: ["half", "half", "me", "her"][i % 4],
      });
    }
  }
  const goals = { [monthOf(0)]: 250000, [monthOf(-1)]: 10000 }; // 先月は超過の状態
  localStorage.setItem(KEY_TXNS, JSON.stringify(txns));
  localStorage.setItem(KEY_GOALS, JSON.stringify(goals));
  location.reload();
  return "サンプルデータを入れました（今月は目標内、先月は超過、4か月前は記録なし）";
}

function tokenValues(prefix) {
  const out = new Map();
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of rules) {
      if (rule.selectorText !== ":root") continue;
      for (const name of rule.style) if (name.startsWith(prefix)) out.set(name, parseFloat(rule.style.getPropertyValue(name)));
    }
  }
  return out;
}

const describe = el => {
  const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : "";
  const label = (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 14);
  return el.tagName.toLowerCase() + cls + (label ? ` "${label}"` : "");
};
// 横に送れる領域（overflow-x: auto / scroll）の中身は、画面の外に続いていてよい
const inScroller = el => {
  for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
    if (["auto", "scroll"].includes(getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth + 1) return true;
  }
  return false;
};
const hasOwnText = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());

/** レイアウトのずれ（CLS）。load はそのページで最初に audit() を呼ぶまで、later はそれ以降。
    操作の直後 0.5 秒は数えない。スクリプトの .click() は操作と見なされないので later は参考値。 */
function layoutShift() {
  const cutoff = (window.__auditCutoff ??= performance.now());
  return new Promise(resolve => {
    const sum = { load: 0, later: 0 };
    const take = list => { for (const en of list) if (!en.hadRecentInput) sum[en.startTime <= cutoff ? "load" : "later"] += en.value; };
    try {
      const po = new PerformanceObserver(list => take(list.getEntries()));
      po.observe({ type: "layout-shift", buffered: true });
      setTimeout(() => { take(po.takeRecords()); po.disconnect(); resolve({ load: +sum.load.toFixed(3), later: +sum.later.toFixed(3) }); }, 60);
    } catch { resolve(null); }
  });
}

/** いま表示されている画面を検査する。issues が空なら合格。 */
export async function audit() {
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const textSizes = new Set(tokenValues("--text-").values());
  const hit = tokenValues("--size-control").get("--size-control") || 44;
  const issues = [];
  const add = (type, el, detail) => issues.push({ type, el: describe(el), detail });
  let offscreen = 0;
  let covered = 0;

  if (document.documentElement.scrollWidth > vw + 1) {
    issues.push({ type: "横スクロール", el: "html", detail: `内容の幅 ${document.documentElement.scrollWidth}px が画面幅 ${vw}px を超えている` });
  }

  const dialogs = [...document.querySelectorAll("[role=dialog], [role=alertdialog], dialog[open]")].filter(d => d.getBoundingClientRect().height > 0);
  if (dialogs.length > 1) issues.push({ type: "モーダルの重なり", el: dialogs.map(describe).join(" + "), detail: `${dialogs.length} 枚が同時に開いている。1枚にまとめる` });

  for (const el of document.querySelectorAll("button button, a button, button a, [role=button] button, [role=button] a")) {
    add("行の中のボタン", el, "押せる行の中に別のボタンがある。行全体を1つの操作にする");
  }

  const shift = await layoutShift();
  if (shift && shift.load > 0.01) issues.push({ type: "レイアウトのずれ", el: "html", detail: `読み込み時の CLS ${shift.load}。後から入る要素の場所を先に確保する` });

  const edges = new Map();
  const appLeft = (document.querySelector(".app") || document.body).getBoundingClientRect().left;

  for (const el of document.body.querySelectorAll("*")) {
    if (["SCRIPT", "STYLE"].includes(el.tagName) || el.closest("svg")) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;

    if ((r.left < -1 || r.right > vw + 1) && !inScroller(el)) add("はみ出し", el, `左 ${Math.round(r.left)} / 右 ${Math.round(r.right)}（画面幅 ${vw}）`);

    if (hasOwnText(el)) {
      const fs = parseFloat(cs.fontSize);
      if (fs < 11) add("文字が小さい", el, `${fs}px（最小 11px）`);
      else if (!textSizes.has(fs)) add("規定外の文字サイズ", el, `${fs}px は --text-* にない`);
      if (el.scrollWidth > el.clientWidth + 1 && cs.overflow !== "visible" && cs.textOverflow !== "ellipsis" && el.tagName !== "INPUT") {
        add("文字の切れ", el, `内容 ${el.scrollWidth}px / 表示 ${el.clientWidth}px`);
      }
      if (cs.textAlign !== "center" && r.top < vh && r.bottom > 0) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const left = Math.round(range.getBoundingClientRect().left - appLeft);
        if (left < vw * 0.4) edges.set(left, (edges.get(left) || 0) + 1);
      }
    }

    if (el.matches("button, [role=button], a[href], input, select, textarea") && !el.disabled) {
      if (r.bottom <= 0 || r.top >= vh) { offscreen++; continue; }
      // スクロール領域の端で一部が隠れている部品は測れないので数えない
      let clipped = false;
      for (let n = el.parentElement; n && n !== document.body && !clipped; n = n.parentElement) {
        const o = getComputedStyle(n);
        if (o.overflowY === "visible" && o.overflowX === "visible") continue;
        const c = n.getBoundingClientRect();
        clipped = r.top < c.top - 1 || r.bottom > c.bottom + 1 || r.left < c.left - 1 || r.right > c.right + 1;
      }
      if (clipped) { covered++; continue; }
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      // own: 自分に当たる / overlay: 固定バーなどの下に隠れている / miss: 別の要素に当たる
      const probe = (x, y) => {
        if (x < 0 || y < 0 || x >= vw || y >= vh) return "own";
        const t = document.elementFromPoint(x, y);
        if (t && (el.contains(t) || t.closest("label")?.contains(el))) return "own";
        for (let n = t; n && n !== document.body; n = n.parentElement) {
          if (n.contains(el)) break;
          if (["fixed", "sticky"].includes(getComputedStyle(n).position)) return "overlay";
        }
        return "miss";
      };
      const half = hit / 2 - 1;
      const got = [probe(cx, cy), probe(cx - half, cy), probe(cx + half, cy), probe(cx, cy - half), probe(cx, cy + half)];
      if (got.includes("overlay")) { covered++; continue; }
      const w = got[1] === "own" && got[2] === "own";
      const h = got[3] === "own" && got[4] === "own";
      if (got[0] !== "own" || !w || !h) add("タップ領域が狭い", el, `見た目 ${Math.round(r.width)}×${Math.round(r.height)}px。${hit}px 四方に届いていない（${!w ? "横" : ""}${!w && !h ? "・" : ""}${!h ? "縦" : ""}）`);
    }
  }

  return {
    viewport: `${vw}×${vh}`,
    scheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    ok: issues.length === 0,
    layoutShift: shift,
    issues,
    // 左揃えの文字が始まる位置（.app の左端から）。基準線は 16 / 32 / 64 が中心になる。
    leftEdges: Object.fromEntries([...edges].sort((a, b) => b[1] - a[1]).slice(0, 8)),
    skipped: { 画面外の操作部品: offscreen, 一部が隠れている操作部品: covered },
  };
}

/** 全画面を順に開いて audit() をまとめて実行する。読み込み直後、何も操作せずに呼ぶ。
    結果は画面ごとに "ok" か issues。見た目の確認（スクリーンショット）の代わりにはならない。 */
export async function tour() {
  const out = {};
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const rec = async name => { const r = await audit(); out[name] = r.ok ? "ok" : r.issues; out.viewport = r.viewport + " " + r.scheme; };
  const tab = i => document.querySelectorAll(".tab")[i].click();
  const esc = async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await wait(600); };
  const bottom = () => { const b = document.querySelector(".sheet-body"); if (b) b.scrollTop = b.scrollHeight; };

  await wait(500);
  for (const [i, name] of [[0, "ホーム"], [1, "分析"], [2, "目標"]]) {
    tab(i);
    window.scrollTo(0, 0); await rec(name + "・上");
    window.scrollTo(0, document.body.scrollHeight); await rec(name + "・下");
  }
  window.scrollTo(0, 0);
  document.querySelector(".fab").click(); await wait(700);
  await rec("支出を追加・上"); bottom(); await rec("支出を追加・下"); await esc();
  tab(0);
  const row = document.querySelector(".row[role=button]");
  if (row) {
    row.click(); await wait(700); bottom();
    document.querySelector(".danger-row")?.click(); await wait(200);
    await rec("支出を編集・削除の確認"); await esc();
  }
  tab(2);
  document.querySelector(".goal-card .btn").click(); await wait(700);
  await rec("目標のシート"); await esc();
  tab(0); window.scrollTo(0, 0);
  return out;
}
