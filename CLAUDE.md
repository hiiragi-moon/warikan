# Seisan（warikan）

2人用の割り勘・精算アプリ。`index.html` 1枚（CSS・JS 内包、ビルドなし）。データは `localStorage`。

## UI を作る・直すとき（必須）

1. 先に Skill `design-system` を使う。`DESIGN.md` を読んでから書く。
2. 寸法・角丸・文字サイズ・色は `index.html` の `:root` のトークンだけを使う。`:root` の外に px や色を書かない。
3. 編集後は `node .claude/skills/design-system/scripts/lint-tokens.mjs` を通す（HTML / CSS の編集時にフックでも自動実行される）。
4. 完了と言う前に、実際に描画してスクリーンショットを撮り、揃え・余白・階層・モバイル表示を確認する。問題は報告だけで終わらせず直す。

## 起動

プレビューの `seisan`（`.claude/launch.json`、`http://localhost:4173/index.html`）。
