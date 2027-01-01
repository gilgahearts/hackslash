# 創発型ビルド・連鎖戦闘システム

> 状態: **初期実装済み**（2027-01-01）。実装範囲と補完仕様は [implementation-notes.md](implementation-notes.md)、検証結果は [balance-report.md](balance-report.md) を参照。  
> 作成: 2027-01-01

## 目的

装備の数値を積み上げるだけでなく、プレイヤーが組み合わせたルール同士の相互作用から、予想外の強さ・戦闘展開が生まれるハクスラを設計する。

中心思想は「装備を強くするのではなく、強さが生まれる仕組みを作る」。

## 文書構成

| 文書 | 内容 |
|---|---|
| [system-overview.md](system-overview.md) | 設計思想、戦闘体験、システム全体像 |
| [links-and-meta-rules.md](links-and-meta-rules.md) | 基本効果、通常リンク、メタルール、ユニークリンク |
| [battle-resolution.md](battle-resolution.md) | イベント駆動の戦闘解決、因果ログ、決定論・安全制御 |
| [trigger-system.md](trigger-system.md) | 基本イベント、条件判定、集計トリガー、再現性、50種のトリガープリセット |\n| [action-point-system.md](action-point-system.md) | パーティ共有AP、消費・回復、優先順位、処理規則、ログ・テスト |
| [progression-and-capacity.md](progression-and-capacity.md) | 序盤導入、成長、ビルド容量と枠制限 |
| [open-questions.md](open-questions.md) | 未決事項、既存設計との整合・検証課題 |

## 重要な位置づけ

本設計は2027-01-01に初期実装され、既存のリアルタイム自動戦闘を置き換えた。
ただし全仕様の実装ではなく、共通条件・集計で表現できる範囲の初期実装である。
未実装範囲（トリガー50種の全実装、リンク自由構築UI、優先順位編集など）は
implementation-notes.md に明記する。

## 設計原則

1. ビルドの価値は数値だけでなく、攻撃形状・連鎖・敵への対処・戦場の展開に現れる。
2. 効果の発動理由と因果関係を追跡できる。
3. 組み合わせの発見を成長の中心に置き、恒久的な倍率上昇に偏らない。
4. 連鎖の強さと同時に、暴走・無限ループ・処理量を制御する。
5. プレイヤー向けの制約は少数にし、内部安全制御と混同しない。
6. 未実装を実装済みに見せない。初期実装範囲を明記する。
