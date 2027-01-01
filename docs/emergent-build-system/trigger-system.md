# トリガー・イベント・条件判定システム

> 状態: **初期実装済み**（50種全実装ではない。範囲は implementation-notes.md）
> 作成: 2027-01-01
> 関連: [battle-resolution.md](battle-resolution.md)、[links-and-meta-rules.md](links-and-meta-rules.md)

## 1. 目的

「攻撃命中」のような広すぎるトリガーを、再現可能なイベントと明示的な条件の組み合わせに分解する。トリガーを固定イベント名の大量追加で表現せず、共通イベントを条件・集計ルールで評価することで、組み合わせの幅と実装の一貫性を両立する。

本書は設計案であり、現行ゲームの戦闘仕様を変更する実装指示ではない。既存Phase0の「ゲームプレイと数値を変更しない」方針を維持する。

## 2. 用語と責務

| 用語 | 責務 |
|---|---|
| Event | 戦闘中に実際に起きた事実。例：攻撃命中 |
| Event Payload | その事実を判定するための属性・スナップショット |
| Condition | Eventや戦闘状態に対する判定式 |
| Trigger | Event種別、Condition、集計条件、スコープをまとめた発動定義 |
| Effect | Trigger成立後に実行する処理 |
| Aggregation | 複数イベントを回数・時間・対象数などで集計する処理 |

Eventは事実を記録し、Triggerはその事実に反応する。両者を同一視しない。

## 3. 基本アーキテクチャ

1. Combat Engineが状態遷移を解決する。
2. 状態遷移の確定点で構造化Eventを発行する。
3. Trigger EvaluatorがEventを受け取る。
4. Event属性・対象状態スナップショット・戦闘状態をConditionで評価する。
5. 必要ならAggregation Stateを更新し、閾値成立を判定する。
6. 成立したTriggerからEffectを起動する。
7. Trigger成立理由を含めて因果Eventを記録する。

描画・ログ・演出は判定結果を参照するだけとし、Triggerの成立に影響させない。

## 4. 基本イベント分類

初期のイベント種別候補。必要に応じて増やすが、攻撃タグなどの属性違いだけでEvent Typeを増やさない。

| Event Type | 発行タイミング | 主なPayload |
|---|---|---|
| AttackStarted | 攻撃開始が確定 | attackId、attackTags、actorId |
| AttackHit | 攻撃の命中判定が成立 | attackId、attackTags、targetId、distance、hitIndex |
| DamageDealt | ダメージ適用量が確定 | rawDamage、finalDamage、damageType、absorbedAmount |
| CriticalOccurred | クリティカル成立 | chance/roll結果、attackId、targetId |
| EnemyKilled | 敵の撃破が確定 | targetId、killerId、overkill、targetStateAtDeath |
| StatusApplied | 状態異常の付与が確定 | statusId、stacks、duration、targetId |
| StatusTriggered | DoT等の状態異常効果が発生 | statusId、damage、targetId |
| StatusRemoved | 状態異常が解除 | statusId、reason、targetId |
| ResourceChanged | リソース変化が確定 | resourceId、before、delta、after、cause |
| PlayerDamaged | プレイヤーへのダメージ適用確定 | sourceId、damage、damageType |
| ShieldChanged | シールド変化が確定 | before、delta、after、break flag |
| SummonCreated | 召喚生成確定 | summonId、summonTags、ownerId |
| SummonDestroyed | 召喚消滅確定 | summonId、reason、ownerId |
| EnemySpawned | 敵の出現確定 | enemyId、enemyTags、position |
| ChainStarted / ChainEnded | 連鎖の開始・終了確定 | chainId、rootEventId |

### 命中・ダメージ・撃破の区別

- AttackHit：命中判定が成立した事実。ダメージが0でも発行し得る。
- DamageDealt：実際にHP等へ適用されたダメージ量が確定した事実。シールド吸収分とHP適用分は必要に応じて分離する。
- EnemyKilled：HPが撃破条件に達し、撃破状態への遷移が確定した事実。

1回の攻撃で複数の敵に当たった場合、原則として対象ごとにAttackHitを発行する。同一攻撃であることはattackIdで追跡する。多段攻撃はhitIndexで区別する。

## 5. Event Payloadと再現性

共通Eventの概念構造：

```ts
type CombatEvent = {
  eventId: string;
  eventType: EventType;
  sequence: number;

  sourceId: string;
  actorId: string;
  targetId?: string;

  sourceTags: string[];
  payload: Record<string, unknown>;

  chainId: string;
  parentEventId?: string;
  depth: number;

  runId: string;
  waveId: string;
  simulationTime: number;
};
```

Event固有のPayloadは型安全な判別Unionとして実装することを推奨する。上記Record型は概念説明用であり、最終実装型ではない。

### 攻撃命中Payloadの例

```ts
type AttackHitPayload = {
  attackId: string;
  attackTags: string[]; // direct, projectile, explosion, pierce, homing 等
  damageType?: string;
  isCritical: boolean;

  hitIndex: number;
  hitCount?: number;

  distanceAtHit: number;
  sourcePositionAtHit: Vector2;
  targetPositionAtHit: Vector2;
  targetFacingAtHit?: number;

  targetStateAtHit: string[];
  targetHpRatioBeforeHit?: number;
};
```

- 判定に使う距離・位置・対象状態は、命中時点の値を保存する。後から現在状態を参照して過去の命中条件を評価しない。
- sourceTags / attackTagsは安定したID体系にする。表示名をロジック判定に使わない。
- Eventの順序はsequenceで固定し、配列列挙順や描画タイミングに依存させない。
- simulationTimeはゲーム内の論理時間。アニメーション速度や実時間のフレームレートに依存させない。
- Eventに含める値は、同じBuildSnapshot・RunContext・Seed・バージョンで再生成できるものに限定する。

## 6. Condition体系

Conditionは以下の基本演算子を組み合わせる。

| 分類 | 代表演算子 | 例 |
|---|---|---|
| 属性 | eq / neq / contains / notContains | attackTagsにexplosionを含む |
| 数値 | gt / gte / lt / lte / between | distanceAtHit <= 5 |
| 状態 | hasStatus / lacksStatus / stateIs | 命中時に燃焼中 |
| 対象 | sameTarget / targetTypeIs | 同じ敵への命中 |
| 発生源 | sourceTypeIs / sourceTagIs | 召喚ユニット由来 |
| 論理 | all / any / not | AかつB、AまたはB |

ConditionGroupはall / any / notをサポートする。初期のプレイヤー向けUIでは任意の式編集を公開せず、定義済みプリセットを提示する。

例：「燃焼中の敵に、距離5以内からクリティカル命中」

```json
{
  "eventType": "AttackHit",
  "conditions": {
    "all": [
      { "field": "isCritical", "op": "eq", "value": true },
      { "field": "distanceAtHit", "op": "lte", "value": 5 },
      { "field": "targetStateAtHit", "op": "contains", "value": "burn" }
    ]
  }
}
```

## 7. 集計条件（Aggregation）

単発Eventでは表現できない条件を共通集計器で扱う。

| 方式 | 意味 | 例 |
|---|---|---|
| Count | イベント数 | 5回命中 |
| Consecutive | 連続成立回数 | 3回連続命中 |
| WithinTime | 論理時間窓内の回数 | 3秒以内に5回命中 |
| UniqueTarget | 対象のユニーク数 | 3体に命中 |
| SameTarget | 同一対象への回数 | 同じ敵に5回命中 |
| DifferentType | 異なるタグ／効果種別数 | 3種類の効果が発生 |
| Accumulate | 数値の累積 | 累積ダメージ1000 |
| Threshold | 状態値の閾値 | エネルギー100到達 |

Aggregationの定義には、必ず次のスコープを明示する。

- owner：どのTrigger / Link / Buildが集計を所有するか
- targetScope：same_target / any_target / self
- chainScope：same_chain / any_chain
- timeWindow：論理時間での集計窓（必要な場合）
- resetPolicy：成功時・時間切れ・対象変更・連鎖終了など、いつリセットするか

例：「3秒以内に異なる敵を5体撃破」

```json
{
  "eventType": "EnemyKilled",
  "aggregation": {
    "method": "UniqueTarget",
    "count": 5,
    "within": 3,
    "targetScope": "any_target",
    "chainScope": "same_chain",
    "resetPolicy": "window_expired"
  }
}
```

時間窓はsimulationTimeで評価し、実時間・描画フレームに依存させない。Consecutiveの「連続」は、何を割り込みとして扱うか（同じ対象以外の命中、別Event、時間経過など）を定義ごとに明記する。

## 8. Trigger Definition

```ts
type TriggerDefinition = {
  id: string;
  name: string;
  eventType: EventType;
  conditions?: ConditionGroup;
  aggregation?: AggregationDefinition;

  scope: {
    target: "self" | "same_target" | "any_target";
    chain: "same_chain" | "any_chain";
  };

  cooldown?: number; // simulationTime基準
  oncePerChain?: boolean;
};
```

これは概念型。実装では条件フィールドをEvent Typeごとの型付きSchemaで制約し、無効な組み合わせをデータ検証で拒否する。

## 9. トリガープリセット候補50種

難度は実装・テストの複雑さを示す目安であり、効果の強さやレアリティではない。

- D1：単一Eventの検知
- D2：属性・単純な状態・対象条件の参照
- D3：履歴・時間窓・複数Eventの集計
- D4：連鎖構造・循環・複数システムの関係解析

### 攻撃系

| ID | 名称 | 成立条件 | 難度 |
|---|---|---|---|
| T01 | 初撃 | 戦闘中の最初のAttackHit | D3 |
| T02 | 連続命中 | 同一対象への連続AttackHit | D3 |
| T03 | 多段命中 | 同一attackIdの複数hitIndex | D2 |
| T04 | クリティカル命中 | isCritical=trueのAttackHit | D1 |
| T05 | 直撃 | directタグのAttackHit | D1 |
| T06 | 爆発命中 | explosionタグのAttackHit | D1 |
| T07 | 貫通命中 | pierceタグのAttackHit | D1 |
| T08 | 追尾命中 | homingタグのAttackHit | D1 |
| T09 | 至近距離命中 | distanceAtHitが閾値以下 | D2 |
| T10 | 遠距離命中 | distanceAtHitが閾値以上 | D2 |
| T11 | 弱点命中 | 命中時の対象弱点条件と攻撃属性が一致 | D2 |
| T12 | 背面命中 | 命中方向とtargetFacingAtHitから背面判定 | D3 |
| T13 | 側面命中 | 命中方向とtargetFacingAtHitから側面判定 | D3 |
| T14 | 複数敵同時命中 | 同一attackIdのユニーク対象数が閾値以上 | D3 |
| T15 | 異種攻撃連続 | 時間窓内に異なるattackTagsで命中 | D3 |

### 敵・撃破系

| ID | 名称 | 成立条件 | 難度 |
|---|---|---|---|
| T16 | 敵撃破 | EnemyKilled発生 | D1 |
| T17 | 連続撃破 | 論理時間窓内に撃破回数が閾値到達 | D3 |
| T18 | 最後の敵撃破 | 撃破後にWave内の生存敵が0 | D2 |
| T19 | ボス撃破 | EnemyKilled対象がBossタグを持つ | D1 |
| T20 | 瀕死の敵を撃破 | 撃破直前HP割合が閾値以下 | D2 |
| T21 | 状態異常中の敵を撃破 | targetStateAtDeathに指定状態が存在 | D2 |
| T22 | 複数敵同時撃破 | 同一解決単位／attackIdで複数撃破 | D3 |
| T23 | 敵出現 | EnemySpawned発生 | D1 |
| T24 | 敵密集 | 指定範囲内の生存敵数が閾値以上 | D2 |
| T25 | 敵孤立 | 指定範囲内の他の生存敵数が閾値以下 | D2 |

### 状態異常系

| ID | 名称 | 成立条件 | 難度 |
|---|---|---|---|
| T26 | 状態異常付与 | StatusApplied発生 | D1 |
| T27 | 燃焼ダメージ | StatusTriggeredのstatusIdがburn | D1 |
| T28 | 毒ダメージ | StatusTriggeredのstatusIdがpoison | D1 |
| T29 | 凍結成立 | StatusAppliedのstatusIdがfreeze | D1 |
| T30 | 感電成立 | StatusAppliedのstatusIdがshock | D1 |
| T31 | 状態異常重複 | 同一対象に異なる状態異常が複数存在 | D2 |
| T32 | 状態異常蓄積 | 指定statusのstack / buildupが閾値到達 | D2 |
| T33 | 状態異常解除 | StatusRemoved発生 | D1 |

### リソース・防御系

| ID | 名称 | 成立条件 | 難度 |
|---|---|---|---|
| T34 | エネルギー獲得 | ResourceChangedのenergy deltaが正 | D1 |
| T35 | エネルギー消費 | ResourceChangedのenergy deltaが負 | D1 |
| T36 | エネルギー満タン | energy afterが上限に到達 | D1 |
| T37 | エネルギー超過 | 上限を超える獲得要求が発生 | D2 |
| T38 | プレイヤー被弾 | PlayerDamaged発生 | D1 |
| T39 | シールド破壊 | ShieldChangedで正値から0以下へ遷移 | D1 |
| T40 | 瀕死状態 | プレイヤーHP割合が閾値以下 | D2 |
| T41 | 回復超過 | 回復要求量が不足HP量を超える | D2 |

### 連鎖・複合系

| ID | 名称 | 成立条件 | 難度 |
|---|---|---|---|
| T42 | 連鎖開始 | ChainStarted発生 | D2 |
| T43 | 連鎖回数到達 | 同一chainIdの対象Event数が閾値到達 | D3 |
| T44 | 連鎖終了 | ChainEnded発生 | D2 |
| T45 | 異種効果連鎖 | 同一chainId内の異なるeffectTag数が閾値到達 | D3 |
| T46 | 効果再発動 | 同一effectIdが時間窓内に複数回発生 | D3 |
| T47 | 循環成立 | 明示的に定義されたresource/effect cycleが成立 | D4 |
| T48 | 召喚成功 | SummonCreated発生 | D1 |
| T49 | 召喚撃破 | SummonDestroyed発生 | D1 |
| T50 | 複数システム接続 | 同一chain内で異なるsystemTag間の因果接続が成立 | D4 |

補足：
- T01「初撃」は戦闘全体・Wave・攻撃主体のどの範囲で最初かを実装前に選ぶ。上表では戦闘中を仮定。
- T18「最後の敵撃破」はEnemyKilledの後にWave生存敵数を確認する状態条件であり、Event発行時点を固定する。
- T37「エネルギー超過」は上限で丸めたafter値だけでは検知できない。上限適用前のrequestedDelta / overflowAmountをResourceChanged Payloadに含める。
- T41「回復超過」も実回復量だけでは判定できない。requestedHealingとactualHealingを記録する。
- T47 / T50は一般的なイベント数カウントだけで成立させない。循環やシステム間接続の定義を別途固定する。

## 10. 攻撃命中を丸めないための設計

AttackHitを「攻撃が当たった」という単一のプレイヤー向けトリガーだけにしない。命中Eventの属性を組み合わせて、次のような別プリセットを成立させる。

- 近距離 × クリティカル
- 遠距離 × 貫通
- 背面 × 直撃
- 爆発 × 燃焼中の対象
- 同一対象 × 連続命中
- 異なる対象 × 同一攻撃で同時命中
- 移動中の対象 × 追尾攻撃
- 防御中の対象 × シールド貫通タグ
- 異なる攻撃タグ × 短時間内の連続命中

ただし、条件を増やすだけでなく、ゲーム内で条件を観測可能にすること。背面・側面・移動中などを採用するには、敵の向きや移動状態が戦闘モデルに存在し、判定時点の値が取得できる必要がある。現行戦闘に存在しない概念を、データだけ先行して必須仕様にしない。

## 11. 発動スコープと再発火制御

Triggerごとに少なくとも以下を定義する。

- 対象スコープ：self / same_target / any_target
- 連鎖スコープ：same_chain / any_chain
- 集計所有者：TriggerまたはLinkのインスタンス
- クールダウン：simulationTime基準
- oncePerChain：同一chain内の一度限りか
- source除外：自身が生成したEventを再検知するか
- 再演・複製Eventの扱い：元Eventとの関係と再発火可否

初期の安全方針：
- すべてのEventはsourceId / parentEventId / chainIdを持つ。
- Triggerは自身のEffectが生成したEventを検知できるか明示する。
- Unique固有の再発火除外を設定できる。
- 深度・総Event数・キュー長などのChain Budgetはプレイヤー向けBuild Capacityと分離する。
- 上限到達時にEventを黙って破棄しない。抑止理由を診断ログに残す。

## 12. テスト方針

### Unit Test
- Event Typeごとの発行タイミングとPayload。
- Conditionの各演算子、all / any / not。
- 距離・対象状態がEvent発生時点のSnapshotで評価されること。
- AggregationのCount / Consecutive / WithinTime / UniqueTarget / Accumulate。
- 集計スコープとresetPolicy。
- 上限前のoverflowAmount / requestedHealingが記録されること。
- 無効なEvent TypeとConditionの組み合わせが拒否されること。

### Integration Test
- AttackHit → DamageDealt → EnemyKilledの順序と親子関係。
- 爆発由来のAttackHitが通常攻撃と区別されること。
- 同一attackIdの多段・複数対象命中。
- 連鎖EventがTriggerを起動し、その原因が追跡できること。
- 再演Eventの再発火除外。
- 同じSeed・Build・RunContextで同一Event列が再現されること。

### Acceptance
- 同じ条件でTrigger成立・不成立が決定論的に一致する。
- ログやアニメーション速度の変更で成立結果が変わらない。
- プレイヤー向け名称から成立条件を説明できる。
- 条件判定の理由をログ・デバッグ画面で追跡できる。

## 13. 段階的な実装順

1. 基本EventとPayload、確定タイミングを定義。
2. 単一EventのCondition評価（属性・数値・状態・発生源）。
3. Event時点Snapshotの保存と再現テスト。
4. Aggregation（Count / SameTarget / UniqueTarget / WithinTime）。
5. Trigger scope、cooldown、oncePerChain、再発火制御。
6. D3の履歴・複合条件。
7. D4の循環・システム間接続解析。

初期実装ではD1・D2を優先し、D3・D4は独立プロトタイプで成立条件と負荷を検証してから統合する。

## 14. 未決事項

- distanceの計測方式（中心間距離、当たり判定距離、射程比）。
- 背面・側面の角度閾値と敵の向きモデル。
- 同時命中・同時撃破をまとめる解決単位。
- Consecutiveの割り込み・リセット条件。
- 状態異常のstackとbuildupの共通表現。
- 循環成立・複数システム接続の正式なグラフ定義。
- Triggerプリセットのプレイヤー向け解放・編集UI。
- 現行リアルタイム戦闘で取得可能な情報と追加コスト。

