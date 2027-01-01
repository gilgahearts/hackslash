import type { CombatConfig } from './config';

export type Side = 'party' | 'enemy';
export type Element = 'physical' | 'fire' | 'poison' | 'lightning' | 'ice' | 'arcane';
export type StatusId = 'burn' | 'poison' | 'freeze' | 'shock' | 'stun' | 'haste' | 'slow' | 'weaken' | 'vulnerable';
export type LinkTier = 'generic' | 'special' | 'unique' | 'meta';
export type MetaKind = 'accumulation' | 'chain' | 'state' | 'interaction';

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type EventType =
  | 'BattleStarted' | 'WaveStarted' | 'BattleEnded'
  | 'ApRoundStarted' | 'ApSpent' | 'ApGained' | 'EffectFizzled'
  | 'ActionStarted' | 'ActionEnded' | 'ActionCancelled'
  | 'AttackHit' | 'DamageDealt' | 'CriticalHit' | 'EnemyKilled' | 'UnitDied'
  | 'StatusApplied' | 'StatusDamage' | 'StatusRemoved' | 'StatusResisted'
  | 'ShieldGained' | 'ShieldBroken' | 'Healed' | 'EnergyGained' | 'EnergySpent'
  | 'TriggerActivated' | 'TriggerRejected' | 'EffectExecuted'
  | 'ChainStarted' | 'ChainEnded' | 'ChainStopped'
  | 'SummonCreated' | 'SummonDestroyed' | 'EnemySpawned'
  | 'MetaRuleActivated' | 'RuleModified' | 'GuardRedirected';

export interface UnitSnapshot {
  id: string;
  name: string;
  side: Side;
  hp: number;
  maxHp: number;
  hpRatio: number;
  statuses: StatusId[];
  shield: number;
  energy: number;
  row: number; // 0=前列 1=中列 2=後列。距離条件の基礎
}

export interface CombatEvent {
  eventId: string;
  sequence: number;
  eventType: EventType;
  simulationTime: number;
  sourceId: string; // 装備・リンク・効果・ユニット等の発生源
  actorId: string; // 実行主体ユニット（なければ空文字）
  targetId: string | null;
  sourceTags: string[];
  chainId: string;
  rootEventId: string;
  parentEventId: string | null;
  depth: number;
  wave: number;
  targetSnapshot: UnitSnapshot | null;
  actorSnapshot: UnitSnapshot | null;
  payload: Record<string, JsonValue>;
}

export interface StatusInstance {
  id: StatusId;
  stacks: number;
  expiresAt: number;
  nextTickAt: number;
  potency: number; // DoTの1tick量など
  sourceId: string;
  sourceUnitId: string;
}

export interface UnitSpec {
  id: string;
  name: string;
  side: Side;
  role: string;
  maxHp: number;
  attack: number;
  defense: number;
  speed: number;
  critChance: number;
  row: number;
  tags: string[];
  element: Element;
  resistances?: Partial<Record<Element, number>>; // 0..1 軽減率
  statusImmunities?: StatusId[];
  initialAtb?: number;
  initialShield?: number;
  isSummon?: boolean;
  ownerId?: string;
  summonExpiresAt?: number;
}

export interface Unit extends Required<Omit<UnitSpec, 'resistances' | 'statusImmunities' | 'initialAtb' | 'initialShield' | 'isSummon' | 'ownerId' | 'summonExpiresAt'>> {
  hp: number;
  atb: number;
  shield: number;
  energy: number;
  alive: boolean;
  statuses: StatusInstance[];
  resistances: Partial<Record<Element, number>>;
  statusImmunities: StatusId[];
  isSummon: boolean;
  ownerId: string | null;
  summonExpiresAt: number | null;
  actionCount: number;
  nextDamageMultiplier: number; // 次回攻撃強化（消費型）
  damageReduction: number; // 0..0.8
  guarding: boolean;
}

// ---- 条件 ----
export type CompareOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'notContains';

export type Condition =
  | { kind: 'all'; conditions: Condition[] }
  | { kind: 'any'; conditions: Condition[] }
  | { kind: 'not'; condition: Condition }
  | { kind: 'field'; field: string; op: CompareOp; value: JsonValue }
  | { kind: 'tag'; tag: string; present: boolean }
  | { kind: 'targetStatus'; status: StatusId; present: boolean }
  | { kind: 'actorStatus'; status: StatusId; present: boolean }
  | { kind: 'targetHpRatio'; op: 'lt' | 'lte' | 'gt' | 'gte'; value: number }
  | { kind: 'actorHpRatio'; op: 'lt' | 'lte' | 'gt' | 'gte'; value: number }
  | { kind: 'enemyCount'; op: 'lt' | 'lte' | 'gt' | 'gte' | 'eq'; value: number }
  | { kind: 'allyCount'; op: 'lt' | 'lte' | 'gt' | 'gte' | 'eq'; value: number }
  | { kind: 'distance'; op: 'lt' | 'lte' | 'gt' | 'gte'; value: number } // row差
  | { kind: 'chainDepth'; op: 'lt' | 'lte' | 'gt' | 'gte'; value: number }
  | { kind: 'apAtLeast'; value: number }
  | { kind: 'actorEnergyAtLeast'; value: number }
  | { kind: 'actorSide'; side: Side }
  | { kind: 'targetSide'; side: Side }
  | { kind: 'targetIsSummon'; value: boolean }
  | { kind: 'actorIsSummon'; value: boolean };

export type AggregationMethod =
  | 'count' | 'consecutive' | 'withinTime' | 'uniqueTarget' | 'sameTarget'
  | 'differentTag' | 'accumulate' | 'threshold';

export interface AggregationDef {
  method: AggregationMethod;
  count: number; // 閾値（accumulate/thresholdでは量）
  withinSeconds?: number;
  field?: string; // accumulate対象のpayloadフィールド
  tagField?: string; // differentTagで見るタグ群: 'sourceTags' 固定が既定
  chainScope: 'same_chain' | 'any_chain';
  resetOnTrigger: boolean;
}

export interface TriggerDef {
  eventTypes: EventType[];
  condition?: Condition;
  aggregation?: AggregationDef;
  cooldownSeconds?: number;
  oncePerChain?: boolean;
  priority: number; // 小さいほど先
  excludeOwnEffectEvents?: boolean; // 自リンクの効果が生んだイベントでは再発火しない
}

// ---- 効果 ----
export type TargetSelector =
  | 'eventTarget' | 'eventActor' | 'self' | 'lowestHpEnemy' | 'highestHpEnemy'
  | 'randomEnemy' | 'allEnemies' | 'allAllies' | 'lowestHpAlly' | 'randomAlly'
  | 'enemiesNearEventTarget' | 'otherEnemies';

export type EffectKind =
  | 'damage' | 'applyStatus' | 'gainAp' | 'gainEnergy' | 'spendEnergyDamage'
  | 'heal' | 'shield' | 'summon' | 'extraAttack' | 'counter'
  | 'detonateStatus' | 'spreadStatus' | 'convertStatus' | 'pull'
  | 'amplifyNext' | 'copyEffect' | 'branchEffect' | 'replayEffect'
  | 'modifyRule' | 'reviveSummon' | 'atbBoost' | 'cleanse';

export interface EffectDef {
  id: string;
  name: string;
  kind: EffectKind;
  apCost: number;
  tags: string[];
  target: TargetSelector;
  params: Record<string, JsonValue>;
}

export interface LinkDef {
  id: string;
  name: string;
  desc: string;
  tier: LinkTier;
  capacityCost: number;
  trigger: TriggerDef;
  effects: EffectDef[];
  sourceItemId?: string; // 由来装備個体（寄与追跡用）
  sourceLabel?: string;
}

export interface MetaRuleDef {
  id: string;
  name: string;
  desc: string;
  metaKind: MetaKind;
  capacityCost: number;
  mode: 'instant' | 'persistent';
  trigger: TriggerDef;
  effects: EffectDef[];
  // persistent: 発動後、対象リンク群のAPコストや威力を戦闘中変更する
  ruleChange?: { apCostDelta: number; damageMultiplier: number; durationSeconds: number | null };
}

export interface ApState {
  current: number;
  base: number;
  max: number;
  round: number;
  roundEndsAt: number;
  gainedThisRound: number;
  gainLimitPerRound: number;
  totalSpent: number;
  totalGained: number;
  totalOverflow: number;
  fizzleCount: number;
}

export interface ChainState {
  chainId: string;
  rootEventId: string;
  eventCount: number;
  effectCount: number;
  maxDepth: number;
  stoppedReason: string | null;
  startedAt: number;
}

export interface BattleAnalysis {
  totalDamageByParty: number;
  totalDamageByEnemies: number;
  damageByUnit: Record<string, number>;
  damageByEffect: Record<string, number>;
  damageByLink: Record<string, number>;
  healingByUnit: Record<string, number>;
  shieldByUnit: Record<string, number>;
  triggerActivations: Record<string, number>;
  effectExecutions: Record<string, number>;
  apSpent: number;
  apGained: number;
  apOverflow: number;
  apFizzles: number;
  chainCount: number;
  maxChainDepth: number;
  maxChainEvents: number;
  summonDamage: number;
  statusDamage: number;
  kills: number;
  chainStopReasons: Record<string, number>;
}

export interface BattleState {
  config: CombatConfig;
  seed: number;
  time: number;
  wave: number;
  phase: 'fighting' | 'finished';
  outcome: 'victory' | 'defeat' | null;
  units: Unit[];
  links: LinkDef[];
  metaRules: MetaRuleDef[];
  ap: ApState;
  events: CombatEvent[];
  analysis: BattleAnalysis;
  // 内部状態
  sequence: number;
  chainCounter: number;
  attackCounter: number;
  summonCounter: number;
  queue: CombatEvent[];
  activeChain: ChainState | null;
  processedEventIds: Set<string>;
  triggerRuntime: Record<string, TriggerRuntime>;
  metaRuntime: Record<string, TriggerRuntime>;
  activeRuleChanges: ActiveRuleChange[];
  lastEffectByChain: Record<string, { effect: EffectDef; linkId: string; actorId: string; targetId: string | null }>;
  waveStartedAt: number;
}

export interface TriggerRuntime {
  lastFiredAt: number;
  firedChains: Set<string>;
  aggregationEvents: { time: number; targetId: string | null; tags: string[]; value: number; chainId: string }[];
  consecutive: number;
  lastTargetId: string | null;
  totalActivations: number;
}

export interface ActiveRuleChange {
  metaRuleId: string;
  apCostDelta: number;
  damageMultiplier: number;
  expiresAt: number | null;
}

export function emptyAnalysis(): BattleAnalysis {
  return {
    totalDamageByParty: 0, totalDamageByEnemies: 0,
    damageByUnit: {}, damageByEffect: {}, damageByLink: {},
    healingByUnit: {}, shieldByUnit: {},
    triggerActivations: {}, effectExecutions: {},
    apSpent: 0, apGained: 0, apOverflow: 0, apFizzles: 0,
    chainCount: 0, maxChainDepth: 0, maxChainEvents: 0,
    summonDamage: 0, statusDamage: 0, kills: 0, chainStopReasons: {},
  };
}

export function snapshotOf(unit: Unit): UnitSnapshot {
  return {
    id: unit.id, name: unit.name, side: unit.side,
    hp: Math.max(0, Math.round(unit.hp)), maxHp: unit.maxHp,
    hpRatio: unit.maxHp > 0 ? Math.max(0, unit.hp) / unit.maxHp : 0,
    statuses: unit.statuses.map((s) => s.id),
    shield: Math.round(unit.shield), energy: Math.round(unit.energy), row: unit.row,
  };
}
