import { DEFAULT_COMBAT_CONFIG, effectiveSpeed, type CombatConfig } from './config';
import { evaluateCondition, newTriggerRuntime, updateAggregation } from './conditions';
import { Rng, hashSeedFor } from '../domain/rng';
import {
  emptyAnalysis, snapshotOf,
  type BattleState, type CombatEvent, type EffectDef, type Element, type EventType,
  type JsonValue, type LinkDef, type MetaRuleDef, type Side, type StatusId,
  type TargetSelector, type TriggerRuntime, type Unit, type UnitSpec,
} from './types';

// ---------------------------------------------------------------------------
// ATB・共有AP・イベント駆動連鎖エンジン（DOM非依存・決定論）
//
// 補完仕様（docs/emergent-build-system/implementation-notes.md にも記録）:
// - ATBゲージ最大1000。速度100で毎秒200増加し約5秒で行動可能。
// - 初期ゲージは spawn ストリームで味方0〜300 / 敵0〜250（召喚は400固定）。
// - 行動後はゲージから1000を引く（超過分は繰り越し、上限200）。
// - 同時刻に複数行動可能なら 超過ゲージ降順 → 速度降順 → ID昇順。
// - スタン中はゲージ停止。死亡でゲージ0・未実行行動はキャンセル。
// - APラウンドは8秒固定周期。境界と行動可能が同時ならAP回復を先に処理。
// - 連鎖解決はシミュレーション時間を進めないため、境界は連鎖完了後に来る。
// ---------------------------------------------------------------------------

interface EngineInternals {
  rejectedKeys: Set<string>;
  draining: boolean;
  depth: number;
  chainEndEmitted: boolean;
  combatRng: Rng;
  spawnRng: Rng;
}
const internals = new WeakMap<BattleState, EngineInternals>();
function inner(state: BattleState): EngineInternals {
  const found = internals.get(state);
  if (!found) throw new Error('battle state not initialized');
  return found;
}

export interface CreateBattleOptions {
  seed: number;
  party: UnitSpec[];
  enemies: UnitSpec[];
  links: LinkDef[];
  metaRules: MetaRuleDef[];
  config?: Partial<CombatConfig>;
  wave?: number;
}

function makeUnit(spec: UnitSpec, spawnRng: Rng): Unit {
  const initialAtb = spec.initialAtb ?? (spec.isSummon ? 400 : Math.floor(spawnRng.range(0, spec.side === 'party' ? 300 : 250)));
  return {
    id: spec.id, name: spec.name, side: spec.side, role: spec.role,
    maxHp: spec.maxHp, attack: spec.attack, defense: spec.defense, speed: spec.speed,
    critChance: spec.critChance, row: spec.row, tags: [...spec.tags], element: spec.element,
    hp: spec.maxHp, atb: initialAtb, shield: spec.initialShield ?? 0, energy: 0,
    alive: true, statuses: [],
    resistances: spec.resistances ?? {}, statusImmunities: spec.statusImmunities ?? [],
    isSummon: spec.isSummon ?? false, ownerId: spec.ownerId ?? null,
    summonExpiresAt: spec.summonExpiresAt ?? null,
    actionCount: 0, nextDamageMultiplier: 1, damageReduction: 0, guarding: false,
  };
}

export function createBattle(opts: CreateBattleOptions): BattleState {
  const config: CombatConfig = { ...DEFAULT_COMBAT_CONFIG, ...(opts.config ?? {}) };
  const spawnRng = new Rng(hashSeedFor(opts.seed, 'spawn'));
  const state: BattleState = {
    config, seed: opts.seed, time: 0, wave: opts.wave ?? 1,
    phase: 'fighting', outcome: null,
    units: [...opts.party, ...opts.enemies].map((s) => makeUnit(s, spawnRng)),
    links: opts.links, metaRules: opts.metaRules,
    ap: {
      current: config.apBase, base: config.apBase, max: config.apMax,
      round: 1, roundEndsAt: config.apRoundSeconds,
      gainedThisRound: 0, gainLimitPerRound: config.apGainLimitPerRound,
      totalSpent: 0, totalGained: 0, totalOverflow: 0, fizzleCount: 0,
    },
    events: [], analysis: emptyAnalysis(),
    sequence: 0, chainCounter: 0, attackCounter: 0, summonCounter: 0,
    queue: [], activeChain: null, processedEventIds: new Set(),
    triggerRuntime: {}, metaRuntime: {}, activeRuleChanges: [],
    lastEffectByChain: {}, waveStartedAt: 0,
  };
  internals.set(state, {
    rejectedKeys: new Set(),
    draining: false, depth: 0, chainEndEmitted: false,
    combatRng: new Rng(hashSeedFor(opts.seed, 'combat')),
    spawnRng,
  });
  for (const link of state.links) state.triggerRuntime[link.id] = newTriggerRuntime();
  for (const meta of state.metaRules) state.metaRuntime[meta.id] = newTriggerRuntime();
  withChain(state, 'battle', '', () => {
    emit(state, {
      eventType: 'BattleStarted', sourceId: 'battle', actorId: '', targetId: null,
      sourceTags: ['battle'], payload: { wave: state.wave, ap: state.ap.current },
    });
    emit(state, {
      eventType: 'ApRoundStarted', sourceId: 'ap', actorId: '', targetId: null,
      sourceTags: ['ap'], payload: { round: 1, apBefore: 0, apAfter: state.ap.current, apBase: config.apBase },
    });
    for (const unit of state.units.filter((u) => u.side === 'enemy')) {
      emit(state, {
        eventType: 'EnemySpawned', sourceId: unit.id, actorId: unit.id, targetId: unit.id,
        sourceTags: ['spawn', unit.role], payload: { role: unit.role, row: unit.row },
      });
    }
  });
  return state;
}

export function unitById(state: BattleState, id: string | null): Unit | undefined {
  return id ? state.units.find((u) => u.id === id) : undefined;
}
export function aliveUnits(state: BattleState, side?: Side): Unit[] {
  return state.units.filter((u) => u.alive && (side === undefined || u.side === side));
}

interface EmitInput {
  eventType: EventType;
  sourceId: string;
  actorId: string;
  targetId: string | null;
  sourceTags: string[];
  payload: Record<string, JsonValue>;
  parentEventId?: string | null;
  depth?: number;
  diagnostic?: boolean; // トリガー評価対象にしない（拒否ログ等）
}

const DIAGNOSTIC_TYPES: ReadonlySet<EventType> = new Set([
  'TriggerRejected', 'EffectFizzled', 'ChainStopped', 'ActionCancelled', 'GuardRedirected',
]);

export function emit(state: BattleState, input: EmitInput): CombatEvent {
  const it = inner(state);
  const chain = state.activeChain;
  state.sequence += 1;
  const actor = unitById(state, input.actorId);
  const target = unitById(state, input.targetId);
  const event: CombatEvent = {
    eventId: `ev-${state.sequence}`,
    sequence: state.sequence,
    eventType: input.eventType,
    simulationTime: Math.round(state.time * 1000) / 1000,
    sourceId: input.sourceId,
    actorId: input.actorId,
    targetId: input.targetId,
    sourceTags: [...input.sourceTags],
    chainId: chain?.chainId ?? 'chain-0',
    rootEventId: chain?.rootEventId ?? '',
    parentEventId: input.parentEventId ?? null,
    depth: input.depth ?? it.depth,
    wave: state.wave,
    targetSnapshot: target ? snapshotOf(target) : null,
    actorSnapshot: actor ? snapshotOf(actor) : null,
    payload: input.payload,
  };
  if (chain && chain.rootEventId === '') chain.rootEventId = event.eventId;
  if (chain) {
    chain.eventCount += 1;
    chain.maxDepth = Math.max(chain.maxDepth, event.depth);
  }
  state.events.push(event);
  const diagnostic = input.diagnostic ?? DIAGNOSTIC_TYPES.has(input.eventType);
  if (!diagnostic) state.queue.push(event);
  return event;
}

function withChain<T>(state: BattleState, sourceId: string, actorId: string, fn: () => T): T {
  if (state.activeChain) return fn(); // 連鎖中の入れ子は同じチェーンに属する
  const it = inner(state);
  state.chainCounter += 1;
  const chainId = `chain-${state.chainCounter}`;
  state.activeChain = {
    chainId, rootEventId: '', eventCount: 0, effectCount: 0,
    maxDepth: 0, stoppedReason: null, startedAt: state.time,
  };
  it.chainEndEmitted = false;
  it.rejectedKeys.clear();
  it.depth = 0;
  state.analysis.chainCount += 1;
  try {
    emit(state, {
      eventType: 'ChainStarted', sourceId, actorId, targetId: null,
      sourceTags: ['chain'], payload: { chainId },
    });
    const result = fn();
    drainQueue(state);
    if (!it.chainEndEmitted) {
      it.chainEndEmitted = true;
      it.depth = 1;
      emit(state, {
        eventType: 'ChainEnded', sourceId, actorId, targetId: null,
        sourceTags: ['chain'],
        payload: {
          chainId,
          eventCount: state.activeChain.eventCount,
          maxDepth: state.activeChain.maxDepth,
          stoppedReason: state.activeChain.stoppedReason,
        },
      });
      drainQueue(state); // ChainEnded由来の効果も同じチェーン内で解決する
    }
    return result;
  } finally {
    const chain = state.activeChain;
    if (chain) {
      state.analysis.maxChainDepth = Math.max(state.analysis.maxChainDepth, chain.maxDepth);
      state.analysis.maxChainEvents = Math.max(state.analysis.maxChainEvents, chain.eventCount);
    }
    state.activeChain = null;
    it.depth = 0;
  }
}

function chainBudgetExceeded(state: BattleState): string | null {
  const chain = state.activeChain;
  if (!chain) return null;
  if (chain.eventCount >= state.config.maxEventsPerChain) return 'max_events_per_chain';
  if (chain.effectCount >= state.config.maxEffectExecutionsPerChain) return 'max_effects_per_chain';
  if (state.queue.length >= state.config.maxQueueLength) return 'max_queue_length';
  return null;
}

function stopChain(state: BattleState, reason: string, parent: CombatEvent): void {
  const chain = state.activeChain;
  if (!chain || chain.stoppedReason) return;
  chain.stoppedReason = reason;
  state.analysis.chainStopReasons[reason] = (state.analysis.chainStopReasons[reason] ?? 0) + 1;
  state.queue = [];
  emit(state, {
    eventType: 'ChainStopped', sourceId: 'chain-budget', actorId: parent.actorId,
    targetId: parent.targetId, sourceTags: ['chain', 'budget'],
    parentEventId: parent.eventId, depth: parent.depth,
    payload: { reason, chainId: chain.chainId, eventCount: chain.eventCount },
    diagnostic: true,
  });
}

function drainQueue(state: BattleState): void {
  const it = inner(state);
  if (it.draining) return;
  it.draining = true;
  try {
    while (state.queue.length > 0) {
      const budget = chainBudgetExceeded(state);
      if (budget) {
        stopChain(state, budget, state.queue[0]);
        break;
      }
      const event = state.queue.shift()!;
      if (state.processedEventIds.has(event.eventId)) continue; // 同一イベント重複処理防止
      state.processedEventIds.add(event.eventId);
      evaluateTriggers(state, event);
      if (state.phase === 'finished') { state.queue = []; break; }
    }
  } finally {
    it.draining = false;
  }
}

// ---------------------------------------------------------------------------
// トリガー評価と効果実行
// ---------------------------------------------------------------------------

interface RuleEntry {
  kind: 'link' | 'meta';
  id: string;
  name: string;
  trigger: LinkDef['trigger'];
  effects: EffectDef[];
  runtime: TriggerRuntime;
  meta?: MetaRuleDef;
  link?: LinkDef;
}

function ruleEntries(state: BattleState): RuleEntry[] {
  const entries: RuleEntry[] = [
    ...state.links.map((link): RuleEntry => ({
      kind: 'link', id: link.id, name: link.name, trigger: link.trigger,
      effects: link.effects, runtime: state.triggerRuntime[link.id], link,
    })),
    ...state.metaRules.map((meta): RuleEntry => ({
      kind: 'meta', id: meta.id, name: meta.name, trigger: meta.trigger,
      effects: meta.effects, runtime: state.metaRuntime[meta.id], meta,
    })),
  ];
  // 決定論的順序: 優先度 → 定義ID
  return entries.sort((a, b) => a.trigger.priority - b.trigger.priority || a.id.localeCompare(b.id));
}

function evaluateTriggers(state: BattleState, event: CombatEvent): void {
  // AP獲得イベントから同種のAP獲得を再発動させない（設計書の明示規則）
  for (const entry of ruleEntries(state)) {
    if (state.phase === 'finished') return;
    const trigger = entry.trigger;
    if (!trigger.eventTypes.includes(event.eventType)) continue;
    // メタルールはメタルール自身の発動イベントでは発動しない（無制限階層化防止）
    if (entry.kind === 'meta' && (event.eventType === 'MetaRuleActivated' || event.eventType === 'RuleModified')) continue;
    if (trigger.excludeOwnEffectEvents && event.sourceId === entry.id) {
      rejectTrigger(state, entry, event, 'own_effect_excluded');
      continue;
    }
    if (event.eventType === 'ApGained' && entry.effects.some((e) => e.kind === 'gainAp')) {
      rejectTrigger(state, entry, event, 'ap_gain_retrigger_excluded');
      continue;
    }
    if (entry.meta?.mode === 'persistent'
      && state.activeRuleChanges.some((c) => c.metaRuleId === entry.id)) {
      rejectTrigger(state, entry, event, 'persistent_already_active');
      continue;
    }
    if (trigger.oncePerChain && entry.runtime.firedChains.has(event.chainId)) {
      rejectTrigger(state, entry, event, 'once_per_chain');
      continue;
    }
    if (trigger.cooldownSeconds !== undefined
      && state.time - entry.runtime.lastFiredAt < trigger.cooldownSeconds) {
      rejectTrigger(state, entry, event, 'cooldown');
      continue;
    }
    if (trigger.condition && !evaluateCondition(trigger.condition, event, state)) {
      rejectTrigger(state, entry, event, 'condition_not_met');
      continue;
    }
    if (trigger.aggregation && !updateAggregation(trigger.aggregation, entry.runtime, event)) {
      rejectTrigger(state, entry, event, 'aggregation_not_reached');
      continue;
    }
    activateRule(state, entry, event);
  }
}

function rejectTrigger(state: BattleState, entry: RuleEntry, event: CombatEvent, reason: string): void {
  // 条件不成立は大量に出るため、同一チェーン×同一ルール×同一理由は1回だけ記録する。
  const key = `${event.chainId}:${entry.id}:${reason}`;
  const it = inner(state);
  if (it.rejectedKeys.has(key)) return;
  it.rejectedKeys.add(key);
  emit(state, {
    eventType: 'TriggerRejected', sourceId: entry.id, actorId: event.actorId,
    targetId: event.targetId, sourceTags: ['trigger', reason],
    parentEventId: event.eventId, depth: event.depth,
    payload: { ruleId: entry.id, ruleName: entry.name, reason, triggerEventType: event.eventType },
    diagnostic: true,
  });
}

function activateRule(state: BattleState, entry: RuleEntry, event: CombatEvent): void {
  const it = inner(state);
  entry.runtime.lastFiredAt = state.time;
  entry.runtime.firedChains.add(event.chainId);
  entry.runtime.totalActivations += 1;
  state.analysis.triggerActivations[entry.id] = (state.analysis.triggerActivations[entry.id] ?? 0) + 1;
  const prevDepth = it.depth;
  it.depth = event.depth + 1;
  try {
    emit(state, {
      eventType: entry.kind === 'meta' ? 'MetaRuleActivated' : 'TriggerActivated',
      sourceId: entry.id, actorId: event.actorId, targetId: event.targetId,
      sourceTags: ['trigger', entry.kind, ...(entry.meta ? [entry.meta.metaKind, entry.meta.mode] : [])],
      parentEventId: event.eventId,
      payload: {
        ruleId: entry.id, ruleName: entry.name,
        triggerEventType: event.eventType,
        sourceItemId: entry.link?.sourceItemId ?? null,
      },
    });
    if (entry.meta?.mode === 'persistent' && entry.meta.ruleChange) {
      const change = entry.meta.ruleChange;
      state.activeRuleChanges.push({
        metaRuleId: entry.meta.id,
        apCostDelta: change.apCostDelta,
        damageMultiplier: change.damageMultiplier,
        expiresAt: change.durationSeconds === null ? null : state.time + change.durationSeconds,
      });
      emit(state, {
        eventType: 'RuleModified', sourceId: entry.id, actorId: event.actorId,
        targetId: null, sourceTags: ['meta', 'persistent'],
        parentEventId: event.eventId,
        payload: {
          ruleId: entry.id, apCostDelta: change.apCostDelta,
          damageMultiplier: change.damageMultiplier,
          durationSeconds: change.durationSeconds,
        },
      });
    }
    // 効果は定義順に逐次実行し、その時点のAP残量で判定する
    let anyExecuted = false;
    let allNoTarget = entry.effects.length > 0;
    for (const effect of entry.effects) {
      const result = executeEffect(state, effect, {
        ruleId: entry.id, ruleName: entry.name, triggerEvent: event,
        sourceItemId: entry.link?.sourceItemId ?? null,
      });
      if (result === 'executed') anyExecuted = true;
      if (result !== 'no_valid_target') allNoTarget = false;
      if (state.phase === 'finished') break;
    }
    if (!anyExecuted && allNoTarget) {
      // 対象が居なかっただけなら、クールダウンとoncePerChainは消費しない
      entry.runtime.lastFiredAt = -Infinity;
      entry.runtime.firedChains.delete(event.chainId);
    }
  } finally {
    it.depth = prevDepth;
  }
}

export interface EffectContext {
  ruleId: string;
  ruleName: string;
  triggerEvent: CombatEvent;
  sourceItemId: string | null;
  apAlreadyPaid?: boolean;
  depthOverride?: number;
  // 複製・分岐・再演が参照する「直前の効果」。自分自身で上書きされる前に捕捉する
  previousEffect?: { effect: EffectDef; linkId: string; actorId: string; targetId: string | null } | null;
  targetOverrideId?: string | null;
}

export type EffectResult = 'executed' | 'no_valid_target' | 'insufficient_ap' | 'stopped';

function currentApCostDelta(state: BattleState): number {
  return state.activeRuleChanges
    .filter((c) => c.expiresAt === null || c.expiresAt > state.time)
    .reduce((sum, c) => sum + c.apCostDelta, 0);
}
function currentDamageMultiplier(state: BattleState): number {
  return state.activeRuleChanges
    .filter((c) => c.expiresAt === null || c.expiresAt > state.time)
    .reduce((mul, c) => mul * c.damageMultiplier, 1);
}

export function resolveTargets(
  state: BattleState, selector: TargetSelector, event: CombatEvent,
): Unit[] {
  const actor = unitById(state, event.actorId);
  const target = unitById(state, event.targetId);
  const actorSide: Side = actor?.side ?? 'party';
  const foeSide: Side = actorSide === 'party' ? 'enemy' : 'party';
  const foes = aliveUnits(state, foeSide);
  const allies = aliveUnits(state, actorSide);
  const byHp = (units: Unit[], dir: 1 | -1) => [...units].sort(
    (a, b) => dir * (a.hp / a.maxHp - b.hp / b.maxHp) || a.id.localeCompare(b.id),
  );
  switch (selector) {
    case 'eventTarget': return target && target.alive ? [target] : [];
    case 'eventActor': return actor && actor.alive ? [actor] : [];
    case 'self': return actor && actor.alive ? [actor] : [];
    case 'lowestHpEnemy': return byHp(foes, 1).slice(0, 1);
    case 'highestHpEnemy': return byHp(foes, -1).slice(0, 1);
    case 'randomEnemy': {
      if (!foes.length) return [];
      return [foes[Math.floor(inner(state).combatRng.next() * foes.length)]];
    }
    case 'allEnemies': return foes;
    case 'allAllies': return allies;
    case 'lowestHpAlly': return byHp(allies, 1).slice(0, 1);
    case 'randomAlly': {
      if (!allies.length) return [];
      return [allies[Math.floor(inner(state).combatRng.next() * allies.length)]];
    }
    case 'enemiesNearEventTarget': {
      if (!target) return foes;
      return foes.filter((u) => Math.abs(u.row - target.row) <= 1);
    }
    case 'otherEnemies': return foes.filter((u) => u.id !== event.targetId);
  }
}

// 効果実行の共通入口。対象不在・AP不足では消費せず不発ログを残す（延期しない）。
export function executeEffect(state: BattleState, effect: EffectDef, ctx: EffectContext): EffectResult {
  const chain = state.activeChain;
  if (chain && chain.stoppedReason) return 'stopped';
  if (chain && eventDepthOf(ctx) > state.config.maxChainDepth) {
    stopChain(state, 'max_chain_depth', ctx.triggerEvent);
    return 'stopped';
  }
  if (!EFFECT_HANDLERS[effect.kind]) {
    fizzle(state, effect, ctx, 'unknown_effect');
    return 'stopped';
  }
  if (effect.kind === 'summon') {
    const maxAlive = typeof effect.params['maxAlive'] === 'number' ? effect.params['maxAlive'] : 3;
    const actor = unitById(state, ctx.triggerEvent.actorId);
    const aliveSummons = state.units.filter(
      (u) => u.isSummon && u.alive && u.side === (actor?.side ?? 'party'),
    ).length;
    if (aliveSummons >= maxAlive) {
      fizzle(state, effect, ctx, 'summon_limit');
      return 'no_valid_target';
    }
  }
  const needsTarget = !['gainAp', 'summon', 'copyEffect', 'branchEffect', 'replayEffect', 'modifyRule', 'reviveSummon'].includes(effect.kind);
  const resolveEvent = ctx.targetOverrideId !== undefined
    ? { ...ctx.triggerEvent, targetId: ctx.targetOverrideId }
    : ctx.triggerEvent;
  const targets = resolveTargets(state, effect.target, resolveEvent);
  if (needsTarget && targets.length === 0) {
    fizzle(state, effect, ctx, 'no_valid_target');
    return 'no_valid_target';
  }
  // 対象は居るが効果が空振りする場合はAPを消費しない
  if (!effectHasValidWork(state, effect, ctx, targets)) {
    fizzle(state, effect, ctx, 'no_valid_target');
    return 'no_valid_target';
  }
  const apCost = ctx.apAlreadyPaid
    ? 0
    : effect.apCost > 0
      ? Math.max(1, effect.apCost + currentApCostDelta(state))
      : 0;
  if (apCost > 0 && state.ap.current < apCost) {
    fizzle(state, effect, ctx, 'insufficient_ap');
    return 'insufficient_ap';
  }
  if (apCost > 0) spendAp(state, apCost, effect, ctx);
  if (chain) chain.effectCount += 1;
  state.analysis.effectExecutions[effect.id] = (state.analysis.effectExecutions[effect.id] ?? 0) + 1;
  const previousEffect = state.lastEffectByChain[ctx.triggerEvent.chainId] ?? null;
  if (!['copyEffect', 'branchEffect', 'replayEffect'].includes(effect.kind)) {
    state.lastEffectByChain[ctx.triggerEvent.chainId] = {
      effect, linkId: ctx.ruleId, actorId: ctx.triggerEvent.actorId,
      targetId: targets[0]?.id ?? ctx.triggerEvent.targetId,
    };
  }
  const it = inner(state);
  const prevDepth = it.depth;
  it.depth = ctx.depthOverride ?? ctx.triggerEvent.depth + 1;
  try {
    emit(state, {
      eventType: 'EffectExecuted', sourceId: ctx.ruleId, actorId: ctx.triggerEvent.actorId,
      targetId: targets[0]?.id ?? ctx.triggerEvent.targetId,
      sourceTags: ['effect', effect.kind, ...effect.tags],
      parentEventId: ctx.triggerEvent.eventId,
      payload: {
        effectId: effect.id, effectName: effect.name, ruleId: ctx.ruleId,
        apCost, targetIds: targets.map((t) => t.id),
        sourceItemId: ctx.sourceItemId,
      },
    });
    EFFECT_HANDLERS[effect.kind](state, effect, { ...ctx, previousEffect }, targets);
  } finally {
    it.depth = prevDepth;
  }
  checkBattleEnd(state);
  return 'executed';
}

// 効果が実際に仕事をするか（起爆対象の有無、エネルギー残量、満タン等）を事前判定する
function effectHasValidWork(
  state: BattleState, effect: EffectDef, ctx: EffectContext, targets: Unit[],
): boolean {
  const actor = unitById(state, ctx.triggerEvent.actorId);
  switch (effect.kind) {
    case 'detonateStatus': {
      const status = typeof effect.params['status'] === 'string' ? effect.params['status'] : 'burn';
      return targets.some((t) => t.statuses.some((st) => st.id === status));
    }
    case 'convertStatus': {
      const from = typeof effect.params['from'] === 'string' ? effect.params['from'] : 'poison';
      return targets.some((t) => t.statuses.some((st) => st.id === from));
    }
    case 'spreadStatus': {
      const status = typeof effect.params['status'] === 'string' ? effect.params['status'] : 'poison';
      return targets.some((t) => !t.statuses.some((st) => st.id === status));
    }
    case 'spendEnergyDamage': {
      const cost = typeof effect.params['energyCost'] === 'number' ? effect.params['energyCost'] : 50;
      return actor !== undefined && actor.alive && actor.energy >= cost;
    }
    case 'counter': {
      const counterActor = unitById(state, ctx.triggerEvent.targetId);
      const attacker = unitById(state, ctx.triggerEvent.actorId);
      return counterActor !== undefined && counterActor.alive
        && attacker !== undefined && attacker.alive;
    }
    case 'heal':
      return targets.some((t) => t.hp < t.maxHp);
    case 'shield':
      return targets.some((t) => t.shield < Math.round(t.maxHp * 0.4));
    case 'gainEnergy':
      return targets.some((t) => t.energy < state.config.energyMax);
    case 'cleanse': {
      const harmful = ['burn', 'poison', 'freeze', 'shock', 'stun', 'slow', 'weaken', 'vulnerable'];
      return targets.some((t) => t.statuses.some((st) => harmful.includes(st.id)));
    }
    case 'pull':
      return targets.some((t) => t.row > 0);
    case 'copyEffect':
    case 'branchEffect':
    case 'replayEffect': {
      const last = state.lastEffectByChain[ctx.triggerEvent.chainId];
      return last !== undefined && last !== null;
    }
    default:
      return true;
  }
}

function eventDepthOf(ctx: EffectContext): number {
  return ctx.depthOverride ?? ctx.triggerEvent.depth + 1;
}

function fizzle(state: BattleState, effect: EffectDef, ctx: EffectContext, reason: string): void {
  state.ap.fizzleCount += 1;
  state.analysis.apFizzles += 1;
  emit(state, {
    eventType: 'EffectFizzled', sourceId: ctx.ruleId, actorId: ctx.triggerEvent.actorId,
    targetId: ctx.triggerEvent.targetId, sourceTags: ['effect', 'fizzle', reason],
    parentEventId: ctx.triggerEvent.eventId, depth: ctx.triggerEvent.depth + 1,
    payload: {
      effectId: effect.id, effectName: effect.name, ruleId: ctx.ruleId,
      reason, apCost: effect.apCost, apCurrent: state.ap.current,
    },
    diagnostic: true,
  });
}

function spendAp(state: BattleState, amount: number, effect: EffectDef, ctx: EffectContext): void {
  const before = state.ap.current;
  state.ap.current -= amount;
  state.ap.totalSpent += amount;
  state.analysis.apSpent += amount;
  emit(state, {
    eventType: 'ApSpent', sourceId: ctx.ruleId, actorId: ctx.triggerEvent.actorId,
    targetId: ctx.triggerEvent.targetId, sourceTags: ['ap', 'spend'],
    parentEventId: ctx.triggerEvent.eventId, depth: ctx.triggerEvent.depth + 1,
    payload: {
      effectId: effect.id, apBefore: before, apCost: amount,
      apAfter: state.ap.current, apRound: state.ap.round,
    },
  });
}

// AP獲得。上限超過とラウンド獲得上限超過を区別して記録する。
export function gainAp(
  state: BattleState, requested: number, sourceId: string,
  parent: CombatEvent | null, actorId: string,
): { gained: number; overflow: number } {
  const roundRemaining = Math.max(0, state.ap.gainLimitPerRound - state.ap.gainedThisRound);
  const afterRoundLimit = Math.min(requested, roundRemaining);
  const room = Math.max(0, state.ap.max - state.ap.current);
  const gained = Math.min(afterRoundLimit, room);
  const overflow = requested - gained;
  const before = state.ap.current;
  state.ap.current += gained;
  state.ap.gainedThisRound += gained;
  state.ap.totalGained += gained;
  state.ap.totalOverflow += overflow;
  state.analysis.apGained += gained;
  state.analysis.apOverflow += overflow;
  emit(state, {
    eventType: 'ApGained', sourceId, actorId, targetId: null,
    sourceTags: ['ap', 'gain'],
    parentEventId: parent?.eventId ?? null,
    depth: parent ? parent.depth + 1 : inner(state).depth,
    payload: {
      requested, apGained: gained, apOverflow: overflow,
      overflowReason: overflow === 0 ? null : afterRoundLimit < requested ? 'round_gain_limit' : 'ap_max',
      apBefore: before, apAfter: state.ap.current, apRound: state.ap.round,
    },
  });
  return { gained, overflow };
}

// ---------------------------------------------------------------------------
// ダメージ・状態異常・リソース（一元化）
// ---------------------------------------------------------------------------

export interface DamageRequest {
  actor: Unit;
  target: Unit;
  baseDamage: number;
  element: Element;
  tags: string[];
  sourceId: string; // リンク/効果/ユニットID（寄与追跡）
  effectId: string;
  parent: CombatEvent | null;
  isAttack: boolean; // AttackHitを発行するか
  canCrit: boolean;
  fixed?: boolean; // 固定ダメージ（防御・耐性を無視、シールドは受ける）
  pierceRatio?: number; // 防御貫通 0..1
  additiveBonus?: number;
  multiplier?: number;
  singleTarget?: boolean; // 庇う対象になるか
  bypassShield?: boolean;
  forceCrit?: boolean;
  suppressNextMultiplier?: boolean;
  suppressEnergyGain?: boolean;
}

export interface DamageBreakdown {
  base: number; additive: number; multiplier: number; crit: boolean;
  defenseReduction: number; resistanceReduction: number;
  shieldAbsorbed: number; hpDamage: number; overkill: number;
}

export function dealDamage(state: BattleState, req: DamageRequest): DamageBreakdown | null {
  let target = req.target;
  if (!target.alive) return null;
  const it = inner(state);
  const depth = req.parent ? req.parent.depth + 1 : it.depth;
  state.attackCounter += req.isAttack ? 1 : 0;
  const attackId = `atk-${state.attackCounter}`;

  // 庇う: 後衛への単体ダメージの一部をガードが肩代わりする
  if (req.singleTarget && target.side === 'enemy' && target.row >= 2) {
    const guard = aliveUnits(state, 'enemy').find((u) => u.role === 'guard' && u.id !== target.id);
    if (guard) {
      const redirected = req.baseDamage * 0.5;
      emit(state, {
        eventType: 'GuardRedirected', sourceId: guard.id, actorId: req.actor.id,
        targetId: target.id, sourceTags: ['guard'],
        parentEventId: req.parent?.eventId ?? null, depth,
        payload: { guardId: guard.id, redirectedRatio: 0.5 },
        diagnostic: true,
      });
      const critRoll = req.canCrit && it.combatRng.next() < req.actor.critChance;
      dealDamage(state, {
        ...req, target: guard, baseDamage: redirected, singleTarget: false,
        isAttack: false, forceCrit: critRoll,
        suppressNextMultiplier: true, suppressEnergyGain: true,
      });
      req = { ...req, baseDamage: req.baseDamage - redirected, forceCrit: critRoll };
      if (!target.alive) return null;
    }
  }

  const crit = req.forceCrit ?? (req.canCrit && it.combatRng.next() < req.actor.critChance);
  const weaken = req.actor.statuses.find((s) => s.id === 'weaken');
  const vulnerable = target.statuses.find((s) => s.id === 'vulnerable');
  const shock = target.statuses.find((s) => s.id === 'shock');
  const additive = req.additiveBonus ?? 0;
  // 激昂: Wave開始150秒後から全ダメージが漸増し、膠着を解消する
  const enrage = 1 + Math.max(0, state.time - state.waveStartedAt - 150) / 100;
  let multiplier = (req.multiplier ?? 1) * currentDamageMultiplier(state) * enrage;
  if (req.actor.side === 'party' && !req.suppressNextMultiplier) multiplier *= req.actor.nextDamageMultiplier;
  if (weaken) multiplier *= Math.max(0.4, 1 - 0.12 * weaken.stacks);
  if (vulnerable) multiplier *= 1 + 0.1 * vulnerable.stacks;
  if (shock && req.element === 'lightning') multiplier *= 1 + 0.15 * shock.stacks;
  if (target.guarding) multiplier *= 0.5;

  let amount = (req.baseDamage + additive) * multiplier;
  if (crit) amount *= state.config.critMultiplier;

  let defenseReduction = 0;
  let resistanceReduction = 0;
  if (!req.fixed) {
    const effectiveDefense = target.defense * (1 - (req.pierceRatio ?? 0));
    const afterDefense = amount * (100 / (100 + effectiveDefense));
    defenseReduction = amount - afterDefense;
    amount = afterDefense;
    const resistance = target.resistances[req.element] ?? 0;
    resistanceReduction = amount * resistance;
    amount -= resistanceReduction;
    amount *= 1 - Math.min(0.8, target.damageReduction);
  }
  amount = Math.max(0, Math.round(amount));

  if (req.isAttack) {
    emit(state, {
      eventType: 'AttackHit', sourceId: req.sourceId, actorId: req.actor.id,
      targetId: target.id, sourceTags: ['attack', req.element, ...req.tags],
      parentEventId: req.parent?.eventId ?? null, depth,
      payload: {
        attackId, effectId: req.effectId, isCritical: crit,
        distance: Math.abs(req.actor.row - target.row),
        damageType: req.element, hitIndex: 1,
      },
    });
  }
  if (crit) {
    emit(state, {
      eventType: 'CriticalHit', sourceId: req.sourceId, actorId: req.actor.id,
      targetId: target.id, sourceTags: ['critical', req.element, ...req.tags],
      parentEventId: req.parent?.eventId ?? null, depth,
      payload: { attackId, effectId: req.effectId },
    });
  }
  if (req.actor.side === 'party' && !req.suppressNextMultiplier && req.actor.nextDamageMultiplier !== 1) {
    req.actor.nextDamageMultiplier = 1;
  }

  // シールド吸収
  let shieldAbsorbed = 0;
  if (!req.bypassShield && target.shield > 0 && amount > 0) {
    shieldAbsorbed = Math.min(target.shield, amount);
    target.shield -= shieldAbsorbed;
    amount -= shieldAbsorbed;
    if (target.shield <= 0) {
      target.shield = 0;
      emit(state, {
        eventType: 'ShieldBroken', sourceId: req.sourceId, actorId: req.actor.id,
        targetId: target.id, sourceTags: ['shield', 'broken'],
        parentEventId: req.parent?.eventId ?? null, depth,
        payload: { absorbed: shieldAbsorbed },
      });
    }
  }
  const hpBefore = target.hp;
  target.hp = Math.max(0, target.hp - amount);
  const overkill = Math.max(0, amount - hpBefore);

  const breakdown: DamageBreakdown = {
    base: Math.round(req.baseDamage), additive, multiplier: Math.round(multiplier * 100) / 100,
    crit, defenseReduction: Math.round(defenseReduction),
    resistanceReduction: Math.round(resistanceReduction),
    shieldAbsorbed, hpDamage: amount, overkill,
  };

  // 分析集計
  const total = amount + shieldAbsorbed;
  if (req.actor.side === 'party') state.analysis.totalDamageByParty += total;
  else state.analysis.totalDamageByEnemies += total;
  state.analysis.damageByUnit[req.actor.id] = (state.analysis.damageByUnit[req.actor.id] ?? 0) + total;
  state.analysis.damageByEffect[req.effectId] = (state.analysis.damageByEffect[req.effectId] ?? 0) + total;
  state.analysis.damageByLink[req.sourceId] = (state.analysis.damageByLink[req.sourceId] ?? 0) + total;
  if (req.actor.isSummon) state.analysis.summonDamage += total;
  if (req.tags.includes('status')) state.analysis.statusDamage += total;

  emit(state, {
    eventType: 'DamageDealt', sourceId: req.sourceId, actorId: req.actor.id,
    targetId: target.id, sourceTags: ['damage', req.element, ...req.tags],
    parentEventId: req.parent?.eventId ?? null, depth,
    payload: {
      attackId, effectId: req.effectId, damage: amount, shieldAbsorbed,
      damageType: req.element, isCritical: crit, overkill,
      breakdownBase: breakdown.base, breakdownMultiplier: breakdown.multiplier,
      breakdownDefenseReduction: breakdown.defenseReduction,
      breakdownResistanceReduction: breakdown.resistanceReduction,
      targetHpAfter: Math.round(target.hp),
    },
  });
  if (target.side === 'party' && amount > 0) {
    // 被弾もトリガー対象（PlayerDamaged相当はDamageDealt+targetSide条件で表現）
    gainEnergy(state, target, Math.min(12, amount * 0.15), 'damaged', req.parent);
  }
  if (req.actor.alive && amount > 0 && !req.suppressEnergyGain) {
    gainEnergy(state, req.actor, 4, 'dealt-damage', req.parent);
  }
  if (target.hp <= 0 && target.alive) {
    killUnit(state, target, req.actor, req.sourceId, req.parent, overkill);
  }
  if (state.activeChain && !it.draining) drainQueue(state);
  return breakdown;
}

function killUnit(
  state: BattleState, target: Unit, killer: Unit, sourceId: string,
  parent: CombatEvent | null, overkill: number,
): void {
  target.alive = false;
  target.hp = 0;
  target.atb = 0;
  target.statuses = [];
  const depth = parent ? parent.depth + 1 : inner(state).depth;
  if (target.side === 'enemy') state.analysis.kills += 1;
  emit(state, {
    eventType: target.side === 'enemy' ? 'EnemyKilled' : 'UnitDied',
    sourceId, actorId: killer.id, targetId: target.id,
    sourceTags: ['kill', target.role, ...(target.tags.includes('boss') ? ['boss'] : [])],
    parentEventId: parent?.eventId ?? null, depth,
    payload: { role: target.role, overkill, killerId: killer.id },
  });
  if (target.isSummon) {
    emit(state, {
      eventType: 'SummonDestroyed', sourceId: target.ownerId ?? sourceId,
      actorId: killer.id, targetId: target.id, sourceTags: ['summon', 'destroyed'],
      parentEventId: parent?.eventId ?? null, depth,
      payload: { reason: 'killed', ownerId: target.ownerId },
    });
  }
  if (killer.alive) gainEnergy(state, killer, 10, 'kill', parent);
}

export function gainEnergy(
  state: BattleState, unit: Unit, requested: number, reason: string,
  parent: CombatEvent | null,
): void {
  if (!unit.alive || requested <= 0) return;
  const before = unit.energy;
  const gained = Math.min(requested, state.config.energyMax - before);
  unit.energy += gained;
  if (gained < 2 && unit.energy < state.config.energyMax) return;
  emit(state, {
    eventType: 'EnergyGained', sourceId: reason, actorId: unit.id, targetId: unit.id,
    sourceTags: ['energy', 'gain', reason],
    parentEventId: parent?.eventId ?? null,
    depth: parent ? parent.depth + 1 : inner(state).depth,
    payload: {
      requested: Math.round(requested), gained: Math.round(gained),
      overflow: Math.round(requested - gained),
      before: Math.round(before), after: Math.round(unit.energy),
      atMax: unit.energy >= state.config.energyMax,
    },
  });
}

export function spendEnergy(
  state: BattleState, unit: Unit, amount: number, reason: string,
  parent: CombatEvent | null,
): boolean {
  if (unit.energy < amount) return false;
  const before = unit.energy;
  unit.energy -= amount;
  emit(state, {
    eventType: 'EnergySpent', sourceId: reason, actorId: unit.id, targetId: unit.id,
    sourceTags: ['energy', 'spend', reason],
    parentEventId: parent?.eventId ?? null,
    depth: parent ? parent.depth + 1 : inner(state).depth,
    payload: { spent: amount, before: Math.round(before), after: Math.round(unit.energy) },
  });
  return true;
}

export function healUnit(
  state: BattleState, actor: Unit, target: Unit, requested: number,
  sourceId: string, parent: CombatEvent | null,
): void {
  if (!target.alive) return;
  const actual = Math.min(requested, target.maxHp - target.hp);
  target.hp += actual;
  state.analysis.healingByUnit[actor.id] = (state.analysis.healingByUnit[actor.id] ?? 0) + actual;
  emit(state, {
    eventType: 'Healed', sourceId, actorId: actor.id, targetId: target.id,
    sourceTags: ['heal'],
    parentEventId: parent?.eventId ?? null,
    depth: parent ? parent.depth + 1 : inner(state).depth,
    payload: {
      requestedHealing: Math.round(requested), actualHealing: Math.round(actual),
      overheal: Math.round(requested - actual), targetHpAfter: Math.round(target.hp),
    },
  });
}

export function grantShield(
  state: BattleState, actor: Unit, target: Unit, amount: number,
  sourceId: string, parent: CombatEvent | null,
): void {
  if (!target.alive) return;
  const before = target.shield;
  // シールド上限は最大HPの40%。積み上げによる膠着を防ぐ
  const cap = Math.round(target.maxHp * 0.4);
  const actual = Math.max(0, Math.min(amount, cap - before));
  target.shield += actual;
  amount = actual;
  state.analysis.shieldByUnit[actor.id] = (state.analysis.shieldByUnit[actor.id] ?? 0) + amount;
  emit(state, {
    eventType: 'ShieldGained', sourceId, actorId: actor.id, targetId: target.id,
    sourceTags: ['shield', 'gain'],
    parentEventId: parent?.eventId ?? null,
    depth: parent ? parent.depth + 1 : inner(state).depth,
    payload: { amount: Math.round(amount), before: Math.round(before), after: Math.round(target.shield) },
  });
}

const STATUS_ELEMENT: Record<StatusId, Element> = {
  burn: 'fire', poison: 'poison', freeze: 'ice', shock: 'lightning',
  stun: 'arcane', haste: 'arcane', slow: 'ice', weaken: 'arcane', vulnerable: 'arcane',
};

export function applyStatus(
  state: BattleState, actor: Unit, target: Unit, status: StatusId,
  stacks: number, durationSeconds: number, potency: number,
  sourceId: string, parent: CombatEvent | null,
): boolean {
  if (!target.alive) return false;
  const depth = parent ? parent.depth + 1 : inner(state).depth;
  // 無効化: 免疫、またはボスのスタン耐性（スロウへ変換）
  if (target.statusImmunities.includes(status)) {
    emit(state, {
      eventType: 'StatusResisted', sourceId, actorId: actor.id, targetId: target.id,
      sourceTags: ['status', status, 'immune'],
      parentEventId: parent?.eventId ?? null, depth,
      payload: { statusId: status, reason: 'immune' },
    });
    return false;
  }
  if (status === 'stun' && target.tags.includes('boss')) {
    emit(state, {
      eventType: 'StatusResisted', sourceId, actorId: actor.id, targetId: target.id,
      sourceTags: ['status', status, 'boss-resist'],
      parentEventId: parent?.eventId ?? null, depth,
      payload: { statusId: status, reason: 'boss_resist_converted_to_slow' },
    });
    return applyStatus(state, actor, target, 'slow', 1, durationSeconds, 0, sourceId, parent);
  }
  const existing = target.statuses.find((s) => s.id === status);
  if (existing) {
    existing.stacks = Math.min(10, existing.stacks + stacks);
    existing.expiresAt = Math.max(existing.expiresAt, state.time + durationSeconds);
    existing.potency = Math.max(existing.potency, potency);
  } else {
    target.statuses.push({
      id: status, stacks, expiresAt: state.time + durationSeconds,
      nextTickAt: state.time + state.config.statusTickSeconds,
      potency, sourceId, sourceUnitId: actor.id,
    });
  }
  const current = target.statuses.find((s) => s.id === status)!;
  emit(state, {
    eventType: 'StatusApplied', sourceId, actorId: actor.id, targetId: target.id,
    sourceTags: ['status', status],
    parentEventId: parent?.eventId ?? null, depth,
    payload: {
      statusId: status, stacks: current.stacks,
      distinctStatuses: target.statuses.length,
      duration: durationSeconds,
    },
  });
  // 凍結3スタックでスタンへ変換（蓄積型の代表）
  if (status === 'freeze' && current.stacks >= 3) {
    removeStatus(state, target, 'freeze', 'converted_to_stun', parent);
    applyStatus(state, actor, target, 'stun', 1, 2.5, 0, sourceId, parent);
  }
  return true;
}

export function removeStatus(
  state: BattleState, target: Unit, status: StatusId, reason: string,
  parent: CombatEvent | null,
): void {
  const before = target.statuses.length;
  target.statuses = target.statuses.filter((s) => s.id !== status);
  if (target.statuses.length === before) return;
  emit(state, {
    eventType: 'StatusRemoved', sourceId: 'status', actorId: target.id, targetId: target.id,
    sourceTags: ['status', status, 'removed'],
    parentEventId: parent?.eventId ?? null,
    depth: parent ? parent.depth + 1 : inner(state).depth,
    payload: { statusId: status, reason },
  });
}

export function hasStatus(unit: Unit, status: StatusId): boolean {
  return unit.statuses.some((s) => s.id === status);
}

// ---------------------------------------------------------------------------
// 効果ハンドラ（レジストリ。新しい効果種別はここへ登録するだけで増やせる）
// ---------------------------------------------------------------------------

export type EffectHandler = (
  state: BattleState, effect: EffectDef, ctx: EffectContext, targets: Unit[],
) => void;

function numParam(effect: EffectDef, key: string, fallback: number): number {
  const value = effect.params[key];
  return typeof value === 'number' ? value : fallback;
}
function strParam(effect: EffectDef, key: string, fallback: string): string {
  const value = effect.params[key];
  return typeof value === 'string' ? value : fallback;
}

function effectActor(state: BattleState, ctx: EffectContext): Unit {
  const actor = unitById(state, ctx.triggerEvent.actorId);
  if (actor && actor.alive) return actor;
  // 実行主体が死亡している場合は同陣営の生存ユニットへ引き継ぐ
  const side = actor?.side ?? 'party';
  const fallback = aliveUnits(state, side)[0] ?? aliveUnits(state)[0] ?? actor;
  if (!fallback) throw new Error('効果の実行主体がいません');
  return fallback;
}

export const EFFECT_HANDLERS: Record<string, EffectHandler> = {
  damage(state, effect, ctx, targets) {
    const actor = effectActor(state, ctx);
    const ratio = numParam(effect, 'ratio', 0.6);
    const fixed = numParam(effect, 'fixed', 0);
    const maxTargets = Math.floor(numParam(effect, 'maxTargets', 99));
    for (const target of targets.slice(0, maxTargets)) {
      dealDamage(state, {
        actor, target,
        baseDamage: fixed > 0 ? fixed : actor.attack * ratio,
        element: strParam(effect, 'element', actor.element) as Element,
        tags: effect.tags, sourceId: ctx.ruleId, effectId: effect.id,
        parent: ctx.triggerEvent, isAttack: true,
        canCrit: numParam(effect, 'canCrit', 1) > 0,
        fixed: fixed > 0,
        pierceRatio: numParam(effect, 'pierceRatio', 0),
        singleTarget: targets.length === 1,
      });
    }
  },
  extraAttack(state, effect, ctx, targets) {
    const actor = effectActor(state, ctx);
    const ratio = numParam(effect, 'ratio', 0.7);
    for (const target of targets) {
      dealDamage(state, {
        actor, target, baseDamage: actor.attack * ratio, element: actor.element,
        tags: ['extra-attack', ...effect.tags], sourceId: ctx.ruleId, effectId: effect.id,
        parent: ctx.triggerEvent, isAttack: true, canCrit: true, singleTarget: true,
      });
    }
  },
  counter(state, effect, ctx) {
    const actor = unitById(state, ctx.triggerEvent.targetId) ?? effectActor(state, ctx);
    const attacker = unitById(state, ctx.triggerEvent.actorId);
    if (!attacker || !attacker.alive || !actor.alive) return;
    dealDamage(state, {
      actor, target: attacker, baseDamage: actor.attack * numParam(effect, 'ratio', 0.8),
      element: actor.element, tags: ['counter', ...effect.tags],
      sourceId: ctx.ruleId, effectId: effect.id, parent: ctx.triggerEvent,
      isAttack: true, canCrit: true, singleTarget: true,
    });
  },
  applyStatus(state, effect, ctx, targets) {
    const actor = effectActor(state, ctx);
    const status = strParam(effect, 'status', 'burn') as StatusId;
    for (const target of targets) {
      applyStatus(
        state, actor, target, status,
        Math.floor(numParam(effect, 'stacks', 1)),
        numParam(effect, 'duration', 6),
        numParam(effect, 'potency', actor.attack * 0.18),
        ctx.ruleId, ctx.triggerEvent,
      );
    }
  },
  gainAp(state, effect, ctx) {
    gainAp(state, Math.floor(numParam(effect, 'amount', 1)), ctx.ruleId, ctx.triggerEvent, ctx.triggerEvent.actorId);
  },
  gainEnergy(state, effect, ctx, targets) {
    for (const target of targets) {
      gainEnergy(state, target, numParam(effect, 'amount', 15), ctx.ruleId, ctx.triggerEvent);
    }
  },
  spendEnergyDamage(state, effect, ctx, targets) {
    const actor = effectActor(state, ctx);
    const cost = numParam(effect, 'energyCost', 50);
    if (!spendEnergy(state, actor, cost, ctx.ruleId, ctx.triggerEvent)) return;
    for (const target of targets) {
      dealDamage(state, {
        actor, target, baseDamage: actor.attack * numParam(effect, 'ratio', 1.8),
        element: strParam(effect, 'element', 'arcane') as Element,
        tags: ['energy-spend', ...effect.tags], sourceId: ctx.ruleId, effectId: effect.id,
        parent: ctx.triggerEvent, isAttack: true, canCrit: true,
      });
    }
  },
  heal(state, effect, ctx, targets) {
    const actor = effectActor(state, ctx);
    for (const target of targets) {
      healUnit(state, actor, target, numParam(effect, 'amount', actor.attack * 1.2), ctx.ruleId, ctx.triggerEvent);
    }
  },
  shield(state, effect, ctx, targets) {
    const actor = effectActor(state, ctx);
    for (const target of targets) {
      grantShield(state, actor, target, numParam(effect, 'amount', 40), ctx.ruleId, ctx.triggerEvent);
    }
  },
  summon(state, effect, ctx) {
    const actor = effectActor(state, ctx);
    spawnSummon(state, actor, effect, ctx);
  },
  reviveSummon(state, effect, ctx) {
    const actor = effectActor(state, ctx);
    const dead = state.units.find((u) => u.isSummon && !u.alive && u.ownerId === actor.id);
    if (dead) {
      dead.alive = true;
      dead.hp = Math.round(dead.maxHp * numParam(effect, 'hpRatio', 0.6));
      dead.atb = 400;
      emit(state, {
        eventType: 'SummonCreated', sourceId: ctx.ruleId, actorId: actor.id, targetId: dead.id,
        sourceTags: ['summon', 'revived'], parentEventId: ctx.triggerEvent.eventId,
        depth: ctx.triggerEvent.depth + 1, payload: { revived: true, ownerId: actor.id },
      });
    } else {
      spawnSummon(state, actor, effect, ctx);
    }
  },
  detonateStatus(state, effect, ctx, targets) {
    const actor = effectActor(state, ctx);
    const status = strParam(effect, 'status', 'burn') as StatusId;
    for (const target of targets) {
      const instance = target.statuses.find((s) => s.id === status);
      if (!instance) continue;
      const amount = instance.potency * instance.stacks * numParam(effect, 'multiplier', 2.5);
      removeStatus(state, target, status, 'detonated', ctx.triggerEvent);
      dealDamage(state, {
        actor, target, baseDamage: amount, element: STATUS_ELEMENT[status],
        tags: ['detonate', status, ...effect.tags], sourceId: ctx.ruleId, effectId: effect.id,
        parent: ctx.triggerEvent, isAttack: false, canCrit: false,
      });
    }
  },
  spreadStatus(state, effect, ctx, targets) {
    const actor = effectActor(state, ctx);
    const status = strParam(effect, 'status', 'poison') as StatusId;
    const origin = unitById(state, ctx.triggerEvent.targetId);
    const potency = origin?.statuses.find((s) => s.id === status)?.potency ?? actor.attack * 0.15;
    for (const target of targets) {
      applyStatus(state, actor, target, status, 1, numParam(effect, 'duration', 8), potency, ctx.ruleId, ctx.triggerEvent);
    }
  },
  convertStatus(state, effect, ctx, targets) {
    const actor = effectActor(state, ctx);
    const from = strParam(effect, 'from', 'poison') as StatusId;
    const to = strParam(effect, 'to', 'burn') as StatusId;
    for (const target of targets) {
      const instance = target.statuses.find((s) => s.id === from);
      if (!instance) continue;
      const stacks = instance.stacks;
      const potency = instance.potency;
      removeStatus(state, target, from, 'converted', ctx.triggerEvent);
      applyStatus(state, actor, target, to, stacks, numParam(effect, 'duration', 8), potency * 1.3, ctx.ruleId, ctx.triggerEvent);
    }
  },
  pull(state, effect, ctx, targets) {
    for (const target of targets) {
      const before = target.row;
      target.row = Math.max(0, target.row - Math.floor(numParam(effect, 'rows', 1)));
      emit(state, {
        eventType: 'StatusApplied', sourceId: ctx.ruleId, actorId: ctx.triggerEvent.actorId,
        targetId: target.id, sourceTags: ['pull'],
        parentEventId: ctx.triggerEvent.eventId, depth: ctx.triggerEvent.depth + 1,
        payload: { statusId: 'pull', rowBefore: before, rowAfter: target.row },
      });
    }
  },
  amplifyNext(_state, effect, _ctx, targets) {
    for (const target of targets) {
      target.nextDamageMultiplier *= numParam(effect, 'multiplier', 1.5);
    }
  },
  atbBoost(state, effect, _ctx, targets) {
    for (const target of targets) {
      target.atb = Math.min(state.config.atbMax, target.atb + numParam(effect, 'amount', 300));
    }
  },
  cleanse(state, _effect, ctx, targets) {
    const harmful: StatusId[] = ['burn', 'poison', 'freeze', 'shock', 'stun', 'slow', 'weaken', 'vulnerable'];
    for (const target of targets) {
      for (const status of harmful) removeStatus(state, target, status, 'cleansed', ctx.triggerEvent);
    }
  },
  copyEffect(state, effect, ctx) {
    replayLastEffect(state, effect, ctx, 1);
  },
  branchEffect(state, _effect, ctx) {
    // 直前効果を別対象へ分岐させる
    const last = ctx.previousEffect;
    if (!last) return;
    const branched: EffectDef = {
      ...last.effect, target: 'randomEnemy',
      tags: [...last.effect.tags, 'branch'],
    };
    executeEffect(state, branched, { ...ctx, apAlreadyPaid: true, targetOverrideId: undefined });
  },
  replayEffect(state, effect, ctx) {
    replayLastEffect(state, effect, ctx, numParam(effect, 'multiplier', 1));
  },
  modifyRule(state, effect, ctx) {
    state.activeRuleChanges.push({
      metaRuleId: ctx.ruleId,
      apCostDelta: Math.floor(numParam(effect, 'apCostDelta', 0)),
      damageMultiplier: numParam(effect, 'damageMultiplier', 1.2),
      expiresAt: numParam(effect, 'duration', 0) > 0 ? state.time + numParam(effect, 'duration', 0) : null,
    });
    emit(state, {
      eventType: 'RuleModified', sourceId: ctx.ruleId, actorId: ctx.triggerEvent.actorId,
      targetId: null, sourceTags: ['meta', 'modify-rule'],
      parentEventId: ctx.triggerEvent.eventId, depth: ctx.triggerEvent.depth + 1,
      payload: { ruleId: ctx.ruleId },
    });
  },
};

function replayLastEffect(state: BattleState, _effect: EffectDef, ctx: EffectContext, multiplier: number): void {
  const last = ctx.previousEffect;
  if (!last) return;
  // 再演自身が同じ再演を再発火させないよう、対象効果のタグにreplayを付ける
  const replayed: EffectDef = {
    ...last.effect,
    tags: [...last.effect.tags, 'replay'],
    params: {
      ...last.effect.params,
      ratio: typeof last.effect.params['ratio'] === 'number'
        ? (last.effect.params['ratio'] as number) * multiplier
        : last.effect.params['ratio'] ?? null,
    },
  };
  executeEffect(state, replayed, { ...ctx, apAlreadyPaid: true, targetOverrideId: last.targetId });
}

export function spawnSummon(
  state: BattleState, owner: Unit, effect: EffectDef, ctx: EffectContext,
): Unit {
  state.summonCounter += 1;
  const hp = Math.round(numParam(effect, 'hp', 140));
  const unit: Unit = {
    id: `summon-${state.summonCounter}`,
    name: strParam(effect, 'summonName', '羽根の眷属'),
    side: owner.side, role: 'summon', maxHp: hp, hp,
    attack: Math.round(owner.attack * numParam(effect, 'attackRatio', 0.55)),
    defense: 10, speed: Math.floor(numParam(effect, 'speed', 110)),
    critChance: 0.1, row: Math.floor(numParam(effect, 'row', 0)), tags: ['summon'], element: owner.element,
    atb: 400, shield: 0, energy: 0, alive: true, statuses: [],
    resistances: {}, statusImmunities: [], isSummon: true, ownerId: owner.id,
    summonExpiresAt: numParam(effect, 'duration', 0) > 0 ? state.time + numParam(effect, 'duration', 0) : null,
    actionCount: 0, nextDamageMultiplier: 1, damageReduction: 0, guarding: false,
  };
  state.units.push(unit);
  emit(state, {
    eventType: 'SummonCreated', sourceId: ctx.ruleId, actorId: owner.id, targetId: unit.id,
    sourceTags: ['summon', 'created'], parentEventId: ctx.triggerEvent.eventId,
    depth: ctx.triggerEvent.depth + 1,
    payload: { ownerId: owner.id, summonName: unit.name },
  });
  return unit;
}

export function registerEffectHandler(kind: string, handler: EffectHandler): void {
  EFFECT_HANDLERS[kind] = handler;
}

// ---------------------------------------------------------------------------
// 行動（味方AI・敵AI）と時間進行
// ---------------------------------------------------------------------------

function pickFoe(state: BattleState, actor: Unit): Unit | null {
  const foes = aliveUnits(state, actor.side === 'party' ? 'enemy' : 'party');
  if (!foes.length) return null;
  // 前列優先、同列ではHP割合が低い順、最後にID順（決定論）
  return [...foes].sort((a, b) =>
    a.row - b.row || a.hp / a.maxHp - b.hp / b.maxHp || a.id.localeCompare(b.id))[0];
}

function basicAttack(
  state: BattleState, actor: Unit, parent: CombatEvent,
  opts: { ratio?: number; tags?: string[]; maxTargets?: number; element?: Element; pierceRatio?: number; fixed?: number } = {},
): void {
  const maxTargets = opts.maxTargets ?? 1;
  const foes = aliveUnits(state, actor.side === 'party' ? 'enemy' : 'party');
  // 遠距離メインは後衛も狙える（庇うの肩代わりは受ける）。近接・敵は前列優先。
  const rangedParty = actor.side === 'party'
    && actor.tags.some((t) => t === 'shape:line' || t === 'shape:arc');
  foes.sort((a, b) => rangedParty
    ? a.hp / a.maxHp - b.hp / b.maxHp || a.id.localeCompare(b.id)
    : a.row - b.row || a.hp / a.maxHp - b.hp / b.maxHp || a.id.localeCompare(b.id));
  const targets = foes.slice(0, maxTargets);
  for (const target of targets) {
    dealDamage(state, {
      actor, target,
      baseDamage: opts.fixed ?? actor.attack * (opts.ratio ?? 1),
      element: opts.element ?? actor.element,
      tags: ['basic', ...(opts.tags ?? [])],
      sourceId: actor.id, effectId: 'basic-attack',
      parent, isAttack: true, canCrit: true,
      pierceRatio: opts.pierceRatio ?? 0,
      singleTarget: targets.length === 1,
    });
  }
}

function performAction(state: BattleState, unit: Unit): void {
  if (!unit.alive || state.phase === 'finished') return;
  if (hasStatus(unit, 'stun')) {
    emit(state, {
      eventType: 'ActionCancelled', sourceId: unit.id, actorId: unit.id, targetId: null,
      sourceTags: ['action', 'stun'], payload: { reason: 'stunned' }, diagnostic: true,
    });
    return;
  }
  unit.actionCount += 1;
  unit.guarding = false;
  withChain(state, unit.id, unit.id, () => {
    const started = emit(state, {
      eventType: 'ActionStarted', sourceId: unit.id, actorId: unit.id, targetId: null,
      sourceTags: ['action', unit.side, unit.role],
      payload: { actionCount: unit.actionCount, energy: Math.round(unit.energy) },
    });
    drainQueue(state);
    if (!unit.alive) {
      emit(state, {
        eventType: 'ActionCancelled', sourceId: unit.id, actorId: unit.id, targetId: null,
        sourceTags: ['action', 'died'], parentEventId: started.eventId,
        payload: { reason: 'died_during_action' }, diagnostic: true,
      });
      return;
    }
    if (unit.side === 'party') partyAction(state, unit, started);
    else enemyAction(state, unit, started);
    drainQueue(state);
    emit(state, {
      eventType: 'ActionEnded', sourceId: unit.id, actorId: unit.id, targetId: null,
      sourceTags: ['action', unit.side], parentEventId: started.eventId,
      payload: { actionCount: unit.actionCount },
    });
    drainQueue(state);
  });
  checkBattleEnd(state);
}

function partyAction(state: BattleState, unit: Unit, parent: CombatEvent): void {
  // エネルギー満タンなら特殊技（AP無料、エネルギー消費）
  if (unit.energy >= state.config.energyMax && !unit.isSummon) {
    spendEnergy(state, unit, state.config.energyMax, 'special', parent);
    const specialName = unit.tags.find((t) => t.startsWith('special:'))?.slice(8) ?? '特殊技';
    emit(state, {
      eventType: 'EffectExecuted', sourceId: unit.id, actorId: unit.id, targetId: null,
      sourceTags: ['effect', 'special'], parentEventId: parent.eventId,
      payload: { effectId: 'special', effectName: specialName, ruleId: unit.id, apCost: 0 },
    });
    basicAttack(state, unit, parent, { ratio: 2.1, tags: ['special', 'aoe'], maxTargets: 4 });
    return;
  }
  if (unit.role === 'support') {
    const allies = aliveUnits(state, 'party').filter((u) => !u.isSummon);
    const wounded = [...allies].sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
    if (wounded && wounded.hp / wounded.maxHp < 0.72) {
      healUnit(state, unit, wounded, unit.attack * 2.6, unit.id, parent);
      return;
    }
    if (unit.actionCount % 3 === 0) {
      const front = allies.sort((a, b) => a.row - b.row)[0];
      if (front) grantShield(state, unit, front, 45, unit.id, parent);
      return;
    }
    basicAttack(state, unit, parent, { ratio: 0.9, tags: ['support'] });
    return;
  }
  if (unit.isSummon) {
    basicAttack(state, unit, parent, { ratio: 1, tags: ['summon'] });
    return;
  }
  // ほよ: メインの攻撃形タグで対象数が変わる
  const shape = unit.tags.find((t) => t.startsWith('shape:'))?.slice(6) ?? 'line';
  const maxTargets = shape === 'fan' || shape === 'circle' ? 3 : shape === 'arc' ? 2 : 1;
  const tags = [shape];
  if (shape === 'line') tags.push('direct', 'pierce');
  if (shape === 'arc') tags.push('chain-arc');
  if (shape === 'fan' || shape === 'circle') tags.push('aoe');
  basicAttack(state, unit, parent, {
    ratio: 1, tags, maxTargets,
    pierceRatio: shape === 'line' ? 0.35 : 0,
  });
}

function enemyAction(state: BattleState, unit: Unit, parent: CombatEvent): void {
  const n = unit.actionCount;
  switch (unit.role) {
    case 'guard': {
      if (n % 3 === 2) {
        unit.guarding = true;
        grantShield(state, unit, unit, 32, unit.id, parent);
        const ally = aliveUnits(state, 'enemy').filter((u) => u.id !== unit.id)
          .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
        if (ally) grantShield(state, unit, ally, 18, unit.id, parent);
        return;
      }
      basicAttack(state, unit, parent, { ratio: 0.9 });
      return;
    }
    case 'healer': {
      const allies = aliveUnits(state, 'enemy').filter((u) => u.id !== unit.id);
      const wounded = [...allies].sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
      if (wounded && wounded.hp / wounded.maxHp < 0.65) {
        healUnit(state, unit, wounded, unit.attack * 1.5, unit.id, parent);
        return;
      }
      const target = pickFoe(state, unit);
      if (target) {
        applyStatus(state, unit, target, 'weaken', 1, 8, 0, unit.id, parent);
        basicAttack(state, unit, parent, { ratio: 0.6, tags: ['status'] });
      }
      return;
    }
    case 'sniper': {
      const heavy = n % 3 === 0;
      basicAttack(state, unit, parent, {
        ratio: heavy ? 1.9 : 1.05, tags: heavy ? ['heavy', 'pierce'] : ['pierce'],
        pierceRatio: 0.5,
      });
      return;
    }
    case 'boss': {
      const phase = n % 4;
      if (phase === 0) {
        basicAttack(state, unit, parent, { ratio: 0.85, tags: ['aoe', 'boss'], maxTargets: 3 });
      } else if (phase === 1) {
        const minions = aliveUnits(state, 'enemy').filter((u) => u.isSummon).length;
        if (minions < 2) {
          spawnSummon(state, unit, {
            id: 'boss-summon', name: 'ボスの眷属召喚', kind: 'summon', apCost: 0,
            tags: ['summon'], target: 'self',
            params: { hp: 65, attackRatio: 0.5, speed: 95, summonName: 'ボスの眷属', row: 1 },
          }, { ruleId: unit.id, ruleName: unit.name, triggerEvent: parent, sourceItemId: null });
        } else {
          basicAttack(state, unit, parent, { ratio: 1.5, tags: ['heavy', 'boss'] });
        }
      } else if (phase === 2) {
        grantShield(state, unit, unit, 60, unit.id, parent);
        const target = pickFoe(state, unit);
        if (target) applyStatus(state, unit, target, 'slow', 1, 8, 0, unit.id, parent);
      } else {
        basicAttack(state, unit, parent, { ratio: 1.7, tags: ['heavy', 'boss'] });
      }
      return;
    }
    default: { // front など
      const heavy = n % 3 === 0;
      basicAttack(state, unit, parent, { ratio: heavy ? 1.6 : 1, tags: heavy ? ['heavy'] : [] });
    }
  }
}

function atbRate(state: BattleState, unit: Unit): number {
  if (!unit.alive || hasStatus(unit, 'stun')) return 0;
  let speed = unit.speed;
  if (hasStatus(unit, 'haste')) speed *= 1.3;
  if (hasStatus(unit, 'slow')) speed *= 0.7;
  if (hasStatus(unit, 'freeze')) speed *= 0.6;
  return effectiveSpeed(speed, state.config) * state.config.atbRatePerSpeed;
}

function advanceGauges(state: BattleState, seconds: number): void {
  if (seconds <= 0) return;
  for (const unit of state.units) {
    if (!unit.alive) continue;
    unit.atb = Math.min(state.config.atbMax + 200, unit.atb + atbRate(state, unit) * seconds);
  }
  state.time += seconds;
}

function processApBoundary(state: BattleState): void {
  const before = state.ap.current;
  state.ap.round += 1;
  state.ap.current = state.ap.base; // 未使用分は持ち越さない
  state.ap.gainedThisRound = 0;
  state.ap.roundEndsAt += state.config.apRoundSeconds;
  withChain(state, 'ap', '', () => {
    emit(state, {
      eventType: 'ApRoundStarted', sourceId: 'ap', actorId: '', targetId: null,
      sourceTags: ['ap', 'round'],
      payload: {
        round: state.ap.round, apBefore: before, apAfter: state.ap.current,
        discarded: Math.max(0, before - state.ap.base),
      },
    });
    drainQueue(state);
  });
}

function processStatusTicks(state: BattleState): void {
  // tickや召喚消滅で決着した場合はこの関数の最後で終了判定する
  for (const unit of [...state.units]) {
    if (!unit.alive) continue;
    for (const status of [...unit.statuses]) {
      if (state.time >= status.expiresAt) {
        withChain(state, 'status', unit.id, () => {
          removeStatus(state, unit, status.id, 'expired', null);
          drainQueue(state);
        });
        continue;
      }
      if ((status.id === 'burn' || status.id === 'poison') && state.time >= status.nextTickAt) {
        status.nextTickAt += state.config.statusTickSeconds;
        const source = unitById(state, status.sourceUnitId) ?? unit;
        withChain(state, status.sourceId, source.id, () => {
          const tickEvent = emit(state, {
            eventType: 'StatusDamage', sourceId: status.sourceId, actorId: source.id,
            targetId: unit.id, sourceTags: ['status', status.id, 'dot'],
            payload: { statusId: status.id, stacks: status.stacks },
          });
          dealDamage(state, {
            actor: source, target: unit,
            baseDamage: status.potency * status.stacks,
            element: STATUS_ELEMENT[status.id],
            tags: ['status', status.id], sourceId: status.sourceId,
            effectId: `status-${status.id}`, parent: tickEvent,
            isAttack: false, canCrit: false,
            bypassShield: status.id === 'poison',
          });
          drainQueue(state);
        });
      }
    }
    if (unit.isSummon && unit.alive && unit.summonExpiresAt !== null && state.time >= unit.summonExpiresAt) {
      unit.alive = false;
      unit.hp = 0;
      withChain(state, 'summon', unit.id, () => {
        emit(state, {
          eventType: 'SummonDestroyed', sourceId: unit.ownerId ?? unit.id,
          actorId: unit.id, targetId: unit.id, sourceTags: ['summon', 'expired'],
          payload: { reason: 'duration_expired', ownerId: unit.ownerId },
        });
        drainQueue(state);
      });
    }
  }
  checkBattleEnd(state);
}

function isFinished(state: BattleState): boolean { return state.phase === 'finished'; }

function checkBattleEnd(state: BattleState): void {
  if (state.phase === 'finished') return;
  const partyAlive = aliveUnits(state, 'party').some((u) => !u.isSummon);
  const enemiesAlive = aliveUnits(state, 'enemy').length > 0;
  if (!partyAlive || !enemiesAlive) {
    state.phase = 'finished';
    state.outcome = partyAlive ? 'victory' : 'defeat';
    emit(state, {
      eventType: 'BattleEnded', sourceId: 'battle', actorId: '', targetId: null,
      sourceTags: ['battle', state.outcome],
      payload: { outcome: state.outcome, time: Math.round(state.time * 10) / 10, wave: state.wave },
      diagnostic: true,
    });
  }
}

// シミュレーション時間をdtだけ進める。演出速度・一時停止は呼び出し側の責務で、
// 結果には影響しない（内部は次の出来事時刻まで正確に進む）。
export function stepBattle(state: BattleState, dt: number): void {
  if (state.phase === 'finished' || dt <= 0) return;
  const waveDeadline = state.waveStartedAt + state.config.maxBattleSeconds;
  const targetTime = Math.min(state.time + dt, waveDeadline);
  let guard = 0;
  while (state.phase === 'fighting' && state.time < targetTime - 1e-9) {
    guard += 1;
    if (guard > 10000) break;
    // 次の出来事までの時間
    let nextDelta = targetTime - state.time;
    nextDelta = Math.min(nextDelta, Math.max(0, state.ap.roundEndsAt - state.time));
    for (const unit of state.units) {
      if (!unit.alive) continue;
      const rate = atbRate(state, unit);
      if (rate > 0 && unit.atb < state.config.atbMax) {
        nextDelta = Math.min(nextDelta, (state.config.atbMax - unit.atb) / rate);
      }
      for (const status of unit.statuses) {
        nextDelta = Math.min(nextDelta, Math.max(0, status.expiresAt - state.time));
        if (status.id === 'burn' || status.id === 'poison') {
          nextDelta = Math.min(nextDelta, Math.max(0, status.nextTickAt - state.time));
        }
      }
      if (unit.isSummon && unit.summonExpiresAt !== null) {
        nextDelta = Math.min(nextDelta, Math.max(0, unit.summonExpiresAt - state.time));
      }
    }
    const readyNow = aliveUnits(state).some(
      (u) => u.atb >= state.config.atbMax && !hasStatus(u, 'stun'),
    );
    if (!readyNow && nextDelta > 0) advanceGauges(state, nextDelta);
    if (state.time >= targetTime - 1e-9 && !readyNow
      && state.ap.roundEndsAt > state.time + 1e-9) break;

    // AP境界は行動可能判定より先（同時発生時の規則）
    if (state.ap.roundEndsAt <= state.time + 1e-9) {
      processApBoundary(state);
      if (isFinished(state)) break;
      continue;
    }
    processStatusTicks(state);
    if (isFinished(state)) break;

    const ready = aliveUnits(state)
      .filter((u) => u.atb >= state.config.atbMax && !hasStatus(u, 'stun'))
      .sort((a, b) =>
        b.atb - a.atb || b.speed - a.speed || a.id.localeCompare(b.id));
    if (ready.length === 0) {
      if (nextDelta <= 0) {
        // スタン等で全員止まっている場合は少しだけ進める
        advanceGauges(state, Math.min(0.05, targetTime - state.time));
      }
      continue;
    }
    const actor = ready[0];
    actor.atb = Math.max(0, Math.min(200, actor.atb - state.config.atbMax));
    performAction(state, actor);
  }
  if (state.time >= waveDeadline && state.phase === 'fighting') {
    // 長時間戦闘の安全弁: 陣営ごとの平均残HP割合で判定（頭数で有利不利を作らない）
    const average = (units: Unit[]) => units.length
      ? units.reduce((s, u) => s + u.hp / u.maxHp, 0) / units.length : 0;
    const partyRatio = average(aliveUnits(state, 'party').filter((u) => !u.isSummon));
    const enemyRatio = average(aliveUnits(state, 'enemy'));
    state.phase = 'finished';
    state.outcome = partyRatio >= enemyRatio ? 'victory' : 'defeat';
    emit(state, {
      eventType: 'BattleEnded', sourceId: 'battle', actorId: '', targetId: null,
      sourceTags: ['battle', 'timeout'], payload: { outcome: state.outcome, reason: 'timeout' },
      diagnostic: true,
    });
  }
}

export function runBattleToEnd(state: BattleState, maxSeconds = 900): BattleState {
  let elapsed = 0;
  while (state.phase === 'fighting' && elapsed < maxSeconds) {
    stepBattle(state, 1);
    elapsed += 1;
  }
  return state;
}

// 次Wave用に敵を差し替える（味方HP・ATB・APラウンドは継続、APは基本値へ）
export function startNextWave(state: BattleState, enemies: UnitSpec[]): void {
  state.wave += 1;
  state.waveStartedAt = state.time;
  state.phase = 'fighting';
  state.outcome = null;
  const spawnRng = inner(state).spawnRng;
  state.units = [
    ...state.units.filter((u) => u.side === 'party'),
    ...enemies.map((s) => makeUnit(s, spawnRng)),
  ];
  for (const unit of state.units) {
    if (unit.side === 'party' && unit.alive) {
      unit.statuses = unit.statuses.filter((s) => s.id === 'haste');
      unit.guarding = false;
    }
  }
  state.ap.current = state.ap.base;
  state.ap.gainedThisRound = 0;
  withChain(state, 'battle', '', () => {
    emit(state, {
      eventType: 'WaveStarted', sourceId: 'battle', actorId: '', targetId: null,
      sourceTags: ['battle', 'wave'], payload: { wave: state.wave, enemies: enemies.length },
    });
    for (const unit of state.units.filter((u) => u.side === 'enemy')) {
      emit(state, {
        eventType: 'EnemySpawned', sourceId: unit.id, actorId: unit.id, targetId: unit.id,
        sourceTags: ['spawn', unit.role], payload: { role: unit.role, row: unit.row },
      });
    }
    drainQueue(state);
  });
}

export function eventLogHash(state: BattleState): string {
  let hash = 0x811c9dc5;
  for (const event of state.events) {
    const text = `${event.sequence}:${event.eventType}:${event.actorId}:${event.targetId ?? ''}:${JSON.stringify(event.payload)}`;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
