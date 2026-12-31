# Prototypes

ゲーム本体から独立した、仕様・操作感・挙動検証用の試作を置くディレクトリです。

## 一覧

- [movement-ai-logic.html](./movement-ai-logic.html) — 近接突撃、遠距離維持、機動戦闘、定位置迎撃の移動AI比較
- [arena-build-demo.html](./arena-build-demo.html) — アリーナ型自動戦闘、メイン移動AI、スキル範囲・連鎖、所持品、自動ラン目標のスマホ向け体験版
- [legacy-text-battle.ts](./legacy-text-battle.ts) — 旧テキスト自動戦闘。現行方向と別ゲームのため参照資料として凍結

## 運用ルール

- 1つの試作につき、原則1つのHTMLファイルとして完結させる
- ゲーム本体のコードとは独立させる
- READMEに目的と確認できる内容を記載する
- 採用した仕様はゲーム本体へ反映し、試作は検証履歴として残す
