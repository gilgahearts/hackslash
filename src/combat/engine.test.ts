import { describe, expect, it } from 'vitest';
import {
  createBattle, dealDamage, eventLogHash, executeEffect, gainAp,
  runBattleToEnd, stepBattle, unitById,
} from './engine';
import { evaluateCondition, newTriggerRuntime, updateAggregation } from './conditions';
import { deriveBuildLinks, META_PRESETS } from './links';
import { createRun, stepRun } from './run';
import { createInitialProfile, deriveBuild } from '../domain/items';
import type { BattleState, CombatEvent, EffectDef, LinkDef, UnitSpec } from './types';

function spec(partial: Partial<UnitSpec> & Pick<UnitSpec, 'id' | 'side'>): UnitSpec {
  return {
    name: partial.id, role: partial.side === 'party' ? 'attacker' : 'front',
    maxHp: 500, attack: 40, defense: 0, speed: 100, critChance: 0,
    row: 0, tags: [], element: 'physical', initialAtb: 0,
    ...partial,
  };
}

function battle(opts: {
  party?: UnitSpec[]; enemies?: UnitSpec[]; links?: LinkDef[];
  meta?: typeof META_PRESETS; seed?: number;
  config?: Parameters<typeof createBattle>[0]['config'];
} = {}): BattleState {
  return createBattle({
    seed: opts.seed ?? 7,
    party: opts.party ?? [spec({ id: 'hoyo', side: 'party' })],
    enemies: opts.enemies ?? [spec({ id: 'enemy-1', side: 'enemy' })],
    links: opts.links ?? [],
    metaRules: opts.meta ?? [],
    config: opts.config,
  });
}

function fx(partial: Partial<EffectDef> & Pick<EffectDef, 'id' | 'kind' | 'apCost' | 'target'>): EffectDef {
  return { name: partial.id, tags: [], params: {}, ...partial };
}

describe('ATB', () => {
  it('時間経過でゲージが増加し、速度差が行動頻度に反映される', () => {
    const state = battle({
      party: [spec({ id: 'fast', side: 'party', speed: 160 }), spec({ id: 'slow', side: 'party', speed: 60, row: 1 })],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 10 })],
    });
    stepBattle(state, 20);
    const fast = unitById(state, 'fast')!;
    const slow = unitById(state, 'slow')!;
    expect(fast.actionCount).toBeGreaterThan(slow.actionCount * 1.8);
  });

  it('行動後はゲージが再設定される', () => {
    const state = battle({
      party: [spec({ id: 'hoyo', side: 'party', initialAtb: 1000 })],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 1 })],
    });
    stepBattle(state, 0.01);
    const hoyo = unitById(state, 'hoyo')!;
    expect(hoyo.actionCount).toBe(1);
    expect(hoyo.atb).toBeLessThan(300);
  });

  it('同時行動可能時の順序が決定論的である（速度降順）', () => {
    const make = () => battle({
      party: [
        spec({ id: 'aaa-slow', side: 'party', speed: 90, initialAtb: 1000 }),
        spec({ id: 'zzz-fast', side: 'party', speed: 130, initialAtb: 1000 }),
      ],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 1 })],
    });
    const first = make();
    stepBattle(first, 0.01);
    const actions = first.events.filter((e) => e.eventType === 'ActionStarted').map((e) => e.actorId);
    expect(actions[0]).toBe('zzz-fast');
    const second = make();
    stepBattle(second, 0.01);
    expect(second.events.filter((e) => e.eventType === 'ActionStarted').map((e) => e.actorId)).toEqual(actions);
  });

  it('APラウンド境界でATBがリセットされない', () => {
    const state = battle({
      party: [spec({ id: 'hoyo', side: 'party', speed: 50, initialAtb: 500 })],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 1, initialAtb: 0 })],
      config: { apRoundSeconds: 2 },
    });
    stepBattle(state, 2.01);
    const hoyo = unitById(state, 'hoyo')!;
    // 速度50 → 100/秒。2秒で500+200=700付近（リセットされれば200付近）
    expect(hoyo.atb).toBeGreaterThan(600);
    expect(state.ap.round).toBe(2);
  });

  it('スタン中はゲージが進まない', () => {
    const state = battle({
      party: [spec({ id: 'hoyo', side: 'party', initialAtb: 100 })],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 1 })],
    });
    const hoyo = unitById(state, 'hoyo')!;
    hoyo.statuses.push({
      id: 'stun', stacks: 1, expiresAt: 100, nextTickAt: 100, potency: 0,
      sourceId: 'test', sourceUnitId: 'dummy',
    });
    stepBattle(state, 3);
    expect(hoyo.atb).toBe(100);
    expect(hoyo.actionCount).toBe(0);
  });

  it('召喚ユニットもATBで行動する', () => {
    const state = battle({
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 1 })],
    });
    const hoyo = unitById(state, 'hoyo')!;
    const parent = state.events[0];
    executeEffect(state, fx({
      id: 'summon-test', kind: 'summon', apCost: 1, target: 'self',
      params: { hp: 100, attackRatio: 0.5, speed: 120 },
    }), { ruleId: 'test', ruleName: 'test', triggerEvent: { ...parent, actorId: hoyo.id }, sourceItemId: null });
    expect(state.events.some((e) => e.eventType === 'SummonCreated')).toBe(true);
    stepBattle(state, 12);
    const summon = state.units.find((u) => u.isSummon)!;
    expect(summon.actionCount).toBeGreaterThan(0);
  });
});

describe('共有AP', () => {
  it('APラウンド開始時に基本APまで回復し、未使用分を持ち越さない', () => {
    const state = battle({ config: { apRoundSeconds: 2 } });
    state.ap.current = 14;
    stepBattle(state, 2.01);
    expect(state.ap.current).toBe(10);
    const roundEvent = state.events.filter((e) => e.eventType === 'ApRoundStarted').at(-1)!;
    expect(roundEvent.payload['discarded']).toBe(4);
  });

  it('境界と行動可能が同時ならAP回復が先に処理される', () => {
    const state = battle({
      party: [spec({ id: 'hoyo', side: 'party', speed: 100, initialAtb: 600 })],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 1 })],
      config: { apRoundSeconds: 2 },
    });
    state.ap.current = 0;
    stepBattle(state, 2.01);
    const roundIdx = state.events.findIndex(
      (e) => e.eventType === 'ApRoundStarted' && e.payload['round'] === 2,
    );
    const actionIdx = state.events.findIndex((e) => e.eventType === 'ActionStarted');
    expect(roundIdx).toBeGreaterThan(-1);
    expect(actionIdx).toBeGreaterThan(roundIdx);
  });

  it('効果実行時にAPを消費し、条件判定だけでは消費しない', () => {
    const link: LinkDef = {
      id: 'never', name: '不成立リンク', desc: '', tier: 'generic', capacityCost: 1,
      trigger: {
        eventTypes: ['AttackHit'], priority: 10,
        condition: { kind: 'field', field: 'isCritical', op: 'eq', value: true },
      },
      effects: [fx({ id: 'never-fx', kind: 'damage', apCost: 3, target: 'eventTarget', params: { ratio: 1 } })],
    };
    const state = battle({ links: [link] });
    stepBattle(state, 6);
    expect(state.analysis.apSpent).toBe(0);
    expect(state.events.some((e) => e.eventType === 'TriggerRejected')).toBe(true);
  });

  it('AP不足時に効果が実行されず、延期もされない', () => {
    const link: LinkDef = {
      id: 'expensive', name: '高コスト', desc: '', tier: 'generic', capacityCost: 1,
      trigger: { eventTypes: ['AttackHit'], priority: 10, condition: { kind: 'actorSide', side: 'party' } },
      effects: [fx({ id: 'expensive-fx', kind: 'damage', apCost: 99, target: 'eventTarget', params: { ratio: 5 } })],
    };
    const state = battle({ links: [link] });
    stepBattle(state, 12);
    expect(state.analysis.effectExecutions['expensive-fx'] ?? 0).toBe(0);
    expect(state.analysis.apFizzles).toBeGreaterThan(0);
    const fizzle = state.events.find((e) => e.eventType === 'EffectFizzled')!;
    expect(fizzle.payload['reason']).toBe('insufficient_ap');
  });

  it('対象不在時にAPを消費しない', () => {
    const state = battle();
    const parent = { ...state.events[0], actorId: 'hoyo', targetId: 'ghost' };
    const before = state.ap.current;
    const ok = executeEffect(state, fx({
      id: 'no-target', kind: 'damage', apCost: 3, target: 'eventTarget', params: { ratio: 1 },
    }), { ruleId: 'test', ruleName: 'test', triggerEvent: parent, sourceItemId: null });
    expect(ok).toBe('no_valid_target');
    expect(state.ap.current).toBe(before);
  });

  it('AP獲得上限とラウンド獲得上限が機能し、超過が記録される', () => {
    const state = battle();
    state.ap.current = 14;
    const result = gainAp(state, 5, 'test', null, 'hoyo');
    expect(result.gained).toBe(1); // 上限15まで
    expect(result.overflow).toBe(4);
    state.ap.current = 0;
    state.ap.gainedThisRound = 5;
    const limited = gainAp(state, 3, 'test', null, 'hoyo');
    expect(limited.gained).toBe(0);
    const event = state.events.filter((e) => e.eventType === 'ApGained').at(-1)!;
    expect(event.payload['overflowReason']).toBe('round_gain_limit');
  });

  it('複数キャラクターが共有APを正しく利用する', () => {
    const build = deriveBuild(createInitialProfile());
    const run = createRun(build, '羽根草原', 1, 11, 'meta-chain');
    for (let t = 0; t < 120 && run.phase !== 'finished'; t += 0.5) stepRun(run, 0.5);
    expect(run.battle.ap.current).toBeGreaterThanOrEqual(0);
    expect(run.battle.ap.current).toBeLessThanOrEqual(15);
    expect(run.battle.analysis.apSpent).toBeGreaterThan(0);
  });
});

describe('イベント・トリガー・条件', () => {
  it('AttackHitとDamageDealtが区別され、親子関係が追跡できる', () => {
    const state = battle({
      party: [spec({ id: 'hoyo', side: 'party', initialAtb: 1000 })],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 1, initialShield: 10000 })],
    });
    stepBattle(state, 0.01);
    const hit = state.events.find((e) => e.eventType === 'AttackHit')!;
    const damage = state.events.find((e) => e.eventType === 'DamageDealt')!;
    expect(hit).toBeDefined();
    expect(damage.payload['damage']).toBe(0); // シールドで全吸収でも命中は成立
    expect(damage.payload['shieldAbsorbed']).toBeGreaterThan(0);
    expect(hit.chainId).toBe(damage.chainId);
    expect(hit.rootEventId).not.toBe('');
  });

  it('条件のAND/OR/NOTとスナップショット評価', () => {
    const state = battle();
    const event: CombatEvent = {
      ...state.events[0],
      eventType: 'AttackHit',
      sourceTags: ['attack', 'explosion'],
      payload: { isCritical: true, distance: 1 },
      targetSnapshot: {
        id: 'enemy-1', name: 'e', side: 'enemy', hp: 10, maxHp: 100,
        hpRatio: 0.1, statuses: ['burn'], shield: 0, energy: 0, row: 0,
      },
    };
    expect(evaluateCondition({
      kind: 'all',
      conditions: [
        { kind: 'tag', tag: 'explosion', present: true },
        { kind: 'targetStatus', status: 'burn', present: true },
        { kind: 'targetHpRatio', op: 'lt', value: 0.2 },
      ],
    }, event, state)).toBe(true);
    expect(evaluateCondition({
      kind: 'any',
      conditions: [
        { kind: 'tag', tag: 'pierce', present: true },
        { kind: 'field', field: 'distance', op: 'lte', value: 1 },
      ],
    }, event, state)).toBe(true);
    expect(evaluateCondition({
      kind: 'not', condition: { kind: 'tag', tag: 'explosion', present: true },
    }, event, state)).toBe(false);
  });

  it('集計条件: uniqueTarget / sameTarget / withinTime / accumulate', () => {
    const state = battle();
    const base = state.events[0];
    const mk = (targetId: string, time: number, damage = 10): CombatEvent => ({
      ...base, eventType: 'AttackHit', targetId, simulationTime: time,
      chainId: 'chain-x', payload: { damage },
    });
    const runtime = newTriggerRuntime();
    const unique = { method: 'uniqueTarget' as const, count: 3, chainScope: 'any_chain' as const, resetOnTrigger: true };
    expect(updateAggregation(unique, runtime, mk('a', 0))).toBe(false);
    expect(updateAggregation(unique, runtime, mk('a', 1))).toBe(false);
    expect(updateAggregation(unique, runtime, mk('b', 2))).toBe(false);
    expect(updateAggregation(unique, runtime, mk('c', 3))).toBe(true);

    const runtime2 = newTriggerRuntime();
    const within = { method: 'withinTime' as const, count: 3, withinSeconds: 3, chainScope: 'any_chain' as const, resetOnTrigger: true };
    expect(updateAggregation(within, runtime2, mk('a', 0))).toBe(false);
    expect(updateAggregation(within, runtime2, mk('a', 10))).toBe(false); // 窓外は落ちる
    expect(updateAggregation(within, runtime2, mk('a', 11))).toBe(false);
    expect(updateAggregation(within, runtime2, mk('a', 12))).toBe(true);

    const runtime3 = newTriggerRuntime();
    const accumulate = { method: 'accumulate' as const, count: 25, field: 'damage', chainScope: 'any_chain' as const, resetOnTrigger: true };
    expect(updateAggregation(accumulate, runtime3, mk('a', 0, 10))).toBe(false);
    expect(updateAggregation(accumulate, runtime3, mk('a', 1, 10))).toBe(false);
    expect(updateAggregation(accumulate, runtime3, mk('a', 2, 10))).toBe(true);
  });

  it('クールダウンとoncePerChainが機能する', () => {
    const link: LinkDef = {
      id: 'cd-link', name: 'CD', desc: '', tier: 'generic', capacityCost: 1,
      trigger: {
        eventTypes: ['AttackHit'], priority: 10, cooldownSeconds: 100,
        condition: { kind: 'actorSide', side: 'party' },
      },
      effects: [fx({ id: 'cd-fx', kind: 'gainEnergy', apCost: 0, target: 'eventActor', params: { amount: 1 } })],
    };
    const state = battle({
      links: [link],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 1 })],
    });
    stepBattle(state, 30);
    expect(state.analysis.triggerActivations['cd-link']).toBe(1);
  });

  it('同一イベントが重複処理されない', () => {
    const build = deriveBuild(createInitialProfile());
    const run = createRun(build, '羽根草原', 1, 3, 'meta-chain');
    for (let t = 0; t < 200 && run.phase !== 'finished'; t += 0.5) stepRun(run, 0.5);
    const ids = run.battle.events.map((e) => e.eventId);
    expect(new Set(ids).size).toBe(ids.length);
    const sequences = run.battle.events.map((e) => e.sequence);
    expect([...sequences].sort((a, b) => a - b)).toEqual(sequences);
  });
});

describe('効果・連鎖・循環対策', () => {
  it('命中→追加攻撃→撃破→AP→爆発→複数命中の連鎖が成立する', () => {
    const links: LinkDef[] = [
      {
        id: 'extra', name: '追加攻撃', desc: '', tier: 'generic', capacityCost: 1,
        trigger: {
          eventTypes: ['AttackHit'], priority: 10,
          condition: {
            kind: 'all',
            conditions: [
              { kind: 'actorSide', side: 'party' },
              { kind: 'tag', tag: 'extra-attack', present: false },
              { kind: 'tag', tag: 'explosion', present: false },
            ],
          },
        },
        effects: [fx({ id: 'extra-fx', kind: 'extraAttack', apCost: 1, target: 'eventTarget', params: { ratio: 2 } })],
      },
      {
        id: 'kill-ap', name: '撃破AP', desc: '', tier: 'generic', capacityCost: 1,
        trigger: { eventTypes: ['EnemyKilled'], priority: 20, condition: { kind: 'actorSide', side: 'party' } },
        effects: [fx({ id: 'kill-ap-fx', kind: 'gainAp', apCost: 0, target: 'self', params: { amount: 2 } })],
      },
      {
        id: 'kill-blast', name: '撃破爆発', desc: '', tier: 'special', capacityCost: 2,
        trigger: { eventTypes: ['EnemyKilled'], priority: 30, condition: { kind: 'actorSide', side: 'party' } },
        effects: [fx({
          id: 'blast-fx', kind: 'damage', apCost: 2, target: 'enemiesNearEventTarget',
          tags: ['explosion'], params: { ratio: 1, element: 'fire' },
        })],
      },
      {
        id: 'multi-hit', name: '複数命中', desc: '', tier: 'special', capacityCost: 2,
        trigger: {
          eventTypes: ['AttackHit'], priority: 40,
          condition: { kind: 'tag', tag: 'explosion', present: true },
          aggregation: { method: 'uniqueTarget', count: 2, chainScope: 'same_chain', resetOnTrigger: true },
        },
        effects: [fx({ id: 'multi-fx', kind: 'gainEnergy', apCost: 1, target: 'eventActor', params: { amount: 30 } })],
      },
    ];
    const state = battle({
      links,
      party: [spec({ id: 'hoyo', side: 'party', attack: 50, initialAtb: 1000 })],
      enemies: [
        spec({ id: 'a-weak', side: 'enemy', maxHp: 60, attack: 1, speed: 1 }),
        spec({ id: 'b-near', side: 'enemy', maxHp: 500, attack: 1, speed: 1 }),
        spec({ id: 'c-near', side: 'enemy', maxHp: 500, attack: 1, speed: 1 }),
      ],
    });
    stepBattle(state, 0.01);
    const types = state.events.map((e) => e.eventType);
    expect(types).toContain('EnemyKilled');
    expect(state.analysis.triggerActivations['extra']).toBeGreaterThan(0);
    expect(state.analysis.triggerActivations['kill-ap']).toBeGreaterThan(0);
    expect(state.analysis.triggerActivations['kill-blast']).toBeGreaterThan(0);
    expect(state.analysis.triggerActivations['multi-hit']).toBeGreaterThan(0);
    expect(state.analysis.maxChainDepth).toBeGreaterThanOrEqual(3);
    // 因果: 爆発のAttackHitは撃破イベントより後
    const killIdx = types.indexOf('EnemyKilled');
    const blastHitIdx = state.events.findIndex(
      (e) => e.eventType === 'AttackHit' && e.sourceTags.includes('explosion'),
    );
    expect(blastHitIdx).toBeGreaterThan(killIdx);
  });

  it('循環するリンク同士でも上限で停止し、理由が記録される', () => {
    const loop: LinkDef = {
      id: 'loop', name: '自己循環', desc: '', tier: 'generic', capacityCost: 1,
      trigger: { eventTypes: ['AttackHit'], priority: 10, condition: { kind: 'actorSide', side: 'party' } },
      effects: [fx({ id: 'loop-fx', kind: 'extraAttack', apCost: 0, target: 'eventTarget', params: { ratio: 0.01 } })],
    };
    const state = battle({
      links: [loop],
      party: [spec({ id: 'hoyo', side: 'party', attack: 10, initialAtb: 1000 })],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 1000000, attack: 1, speed: 1 })],
      config: { maxChainDepth: 6, maxEventsPerChain: 200, maxEffectExecutionsPerChain: 60 },
    });
    stepBattle(state, 0.01);
    const stopped = state.events.find((e) => e.eventType === 'ChainStopped');
    expect(stopped).toBeDefined();
    expect(typeof stopped!.payload['reason']).toBe('string');
    expect(state.events.length).toBeLessThan(500);
  });

  it('効果順序が決定論的である（優先度→ID）', () => {
    const mkLink = (id: string, priority: number): LinkDef => ({
      id, name: id, desc: '', tier: 'generic', capacityCost: 1,
      trigger: { eventTypes: ['AttackHit'], priority, condition: { kind: 'actorSide', side: 'party' } },
      effects: [fx({ id: `${id}-fx`, kind: 'gainEnergy', apCost: 0, target: 'eventActor', params: { amount: 1 } })],
    });
    const state = battle({
      links: [mkLink('zzz', 10), mkLink('aaa', 10), mkLink('mmm', 5)],
      party: [spec({ id: 'hoyo', side: 'party', initialAtb: 1000 })],
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 1 })],
    });
    stepBattle(state, 0.01);
    const order = state.events
      .filter((e) => e.eventType === 'TriggerActivated')
      .map((e) => e.payload['ruleId']);
    expect(order.slice(0, 3)).toEqual(['mmm', 'aaa', 'zzz']);
  });
});

describe('メタルール・容量', () => {
  it('初期ビルドは容量9に収まり、メタ1枠が有効', () => {
    const build = deriveBuild(createInitialProfile());
    const derived = deriveBuildLinks(build, 'meta-chain');
    expect(derived.capacityUsed).toBeLessThanOrEqual(9);
    expect(derived.metaRules).toHaveLength(1);
    expect(derived.uniqueUsed).toBe(1);
    expect(derived.party).toHaveLength(2);
  });

  it('容量超過リンクは理由付きで無効化される', () => {
    const build = deriveBuild(createInitialProfile());
    // スキル4枠分を容量の大きい構成にして超過させる
    const heavy = {
      ...build,
      skillItems: [
        ...build.skillItems,
        { ...build.skillItems[0], id: 'extra-blast', defId: 'blast' },
        { ...build.skillItems[0], id: 'extra-wide', defId: 'wide' },
      ],
    };
    const derived = deriveBuildLinks(heavy, 'meta-chain');
    expect(derived.disabledLinks.length + derived.disabledMeta.length).toBeGreaterThan(0);
    const reasons = [
      ...derived.disabledLinks.map((d) => d.reason),
      ...derived.disabledMeta.map((d) => d.reason),
    ];
    expect(reasons.some((r) => r.includes('容量不足'))).toBe(true);
    // 初期構成では全メタが有効化できる
    for (const meta of META_PRESETS) {
      expect(deriveBuildLinks(build, meta.id).metaRules).toHaveLength(1);
    }
  });

  it('持続メタルールは一度だけ適用される', () => {
    const build = deriveBuild(createInitialProfile());
    const run = createRun(build, '羽根草原', 1, 5, 'meta-accumulation');
    for (let t = 0; t < 300 && run.phase !== 'finished'; t += 0.5) stepRun(run, 0.5);
    const modifications = run.battle.events.filter((e) => e.eventType === 'RuleModified');
    expect(modifications.length).toBe(1);
  });

  it('メタルールは自身の発動イベントで再発動しない', () => {
    const state = battle({
      meta: META_PRESETS.filter((m) => m.id === 'meta-chain'),
      enemies: [spec({ id: 'dummy', side: 'enemy', maxHp: 100000, attack: 1, speed: 50 })],
    });
    stepBattle(state, 30);
    const activations = state.events.filter((e) => e.eventType === 'MetaRuleActivated');
    for (const event of activations) {
      const parent = state.events.find((e) => e.eventId === event.parentEventId);
      expect(parent?.eventType).not.toBe('MetaRuleActivated');
    }
  });
});

describe('ダメージ・状態異常・リソース', () => {
  it('防御・貫通・耐性・シールドの内訳が記録される', () => {
    const state = battle({
      enemies: [spec({
        id: 'tank', side: 'enemy', maxHp: 1000, defense: 100,
        resistances: { fire: 0.5 }, initialShield: 10,
      })],
    });
    const hoyo = unitById(state, 'hoyo')!;
    const tank = unitById(state, 'tank')!;
    const breakdown = dealDamage(state, {
      actor: hoyo, target: tank, baseDamage: 100, element: 'fire',
      tags: [], sourceId: 'test', effectId: 'test', parent: null,
      isAttack: true, canCrit: false,
    })!;
    expect(breakdown.defenseReduction).toBeGreaterThan(0);
    expect(breakdown.resistanceReduction).toBeGreaterThan(0);
    expect(breakdown.shieldAbsorbed).toBe(10);
    const event = state.events.find((e) => e.eventType === 'DamageDealt')!;
    expect(event.payload['breakdownDefenseReduction']).toBeGreaterThan(0);
  });

  it('回復超過とエネルギー超過が要求量と実量で区別される', () => {
    const build = deriveBuild(createInitialProfile());
    const run = createRun(build, '羽根草原', 1, 9, 'meta-state');
    for (let t = 0; t < 300 && run.phase !== 'finished'; t += 0.5) stepRun(run, 0.5);
    const heals = run.battle.events.filter((e) => e.eventType === 'Healed');
    for (const heal of heals) {
      expect(typeof heal.payload['requestedHealing']).toBe('number');
      expect(typeof heal.payload['overheal']).toBe('number');
    }
    const energies = run.battle.events.filter((e) => e.eventType === 'EnergyGained');
    expect(energies.length).toBeGreaterThan(0);
    for (const energy of energies) {
      expect(typeof energy.payload['overflow']).toBe('number');
    }
  });

  it('状態異常の重複・凍結蓄積・ボスのスタン耐性', () => {
    const state = battle({
      enemies: [
        spec({ id: 'boss', side: 'enemy', role: 'boss', tags: ['boss'], maxHp: 5000, attack: 1, speed: 1 }),
        spec({ id: 'mob', side: 'enemy', maxHp: 5000, attack: 1, speed: 1 }),
      ],
    });
    const hoyo = unitById(state, 'hoyo')!;
    const parent = { ...state.events[0], actorId: 'hoyo', targetId: 'mob' };
    for (let i = 0; i < 3; i++) {
      executeEffect(state, fx({
        id: 'freeze-fx', kind: 'applyStatus', apCost: 0, target: 'eventTarget',
        params: { status: 'freeze', stacks: 1, duration: 8, potency: 0 },
      }), { ruleId: 'test', ruleName: 'test', triggerEvent: parent, sourceItemId: null });
    }
    const mob = unitById(state, 'mob')!;
    expect(mob.statuses.some((s) => s.id === 'stun')).toBe(true);
    const bossParent = { ...state.events[0], actorId: 'hoyo', targetId: 'boss' };
    executeEffect(state, fx({
      id: 'stun-fx', kind: 'applyStatus', apCost: 0, target: 'eventTarget',
      params: { status: 'stun', stacks: 1, duration: 3, potency: 0 },
    }), { ruleId: 'test', ruleName: 'test', triggerEvent: bossParent, sourceItemId: null });
    const boss = unitById(state, 'boss')!;
    expect(boss.statuses.some((s) => s.id === 'stun')).toBe(false);
    expect(boss.statuses.some((s) => s.id === 'slow')).toBe(true);
    expect(hoyo.alive).toBe(true);
  });
});

describe('決定論・統合', () => {
  it('同じシードと条件で同じ結果になる', () => {
    const build = deriveBuild(createInitialProfile());
    const runOnce = (seed: number) => {
      const run = createRun(build, '羽根草原', 1, seed, 'meta-chain');
      for (let t = 0; t < 400 && run.phase !== 'finished'; t += 0.5) stepRun(run, 0.5);
      return run;
    };
    const a = runOnce(123);
    const b = runOnce(123);
    expect(eventLogHash(a.battle)).toBe(eventLogHash(b.battle));
    expect(a.result?.outcome).toBe(b.result?.outcome);
    const c = runOnce(124);
    expect(eventLogHash(c.battle)).not.toBe(eventLogHash(a.battle));
  });

  it('ステップ分割（表示速度）が結果を変えない', () => {
    const build = deriveBuild(createInitialProfile());
    const runWith = (dt: number) => {
      const run = createRun(build, '羽根草原', 1, 77, 'meta-chain');
      for (let t = 0; t < 400 && run.phase !== 'finished'; t += dt) stepRun(run, dt);
      return run;
    };
    const coarse = runWith(1);
    const fine = runWith(0.1);
    expect(coarse.result?.outcome).toBe(fine.result?.outcome);
    expect(coarse.battle.analysis.kills).toBe(fine.battle.analysis.kills);
    expect(eventLogHash(coarse.battle)).toBe(eventLogHash(fine.battle));
  });

  it('味方と敵が行動し、戦闘が終了する', () => {
    const build = deriveBuild(createInitialProfile());
    const run = createRun(build, '羽根草原', 1, 42, 'meta-chain');
    for (let t = 0; t < 400 && run.phase !== 'finished'; t += 0.5) stepRun(run, 0.5);
    expect(run.phase).toBe('finished');
    expect(run.result).not.toBeNull();
    const actorSides = new Set(
      run.battle.events.filter((e) => e.eventType === 'ActionStarted')
        .map((e) => e.actorSnapshot?.side),
    );
    expect(actorSides.has('party')).toBe(true);
    expect(actorSides.has('enemy')).toBe(true);
  });

  it('長時間・大量連鎖でも処理が停止しない', () => {
    const state = battle({
      party: [
        spec({ id: 'hoyo', side: 'party', speed: 200, attack: 30 }),
        spec({ id: 'support', side: 'party', role: 'support', speed: 180, attack: 15, row: 2 }),
      ],
      enemies: Array.from({ length: 8 }, (_, i) => spec({
        id: `mob-${i}`, side: 'enemy', maxHp: 1100, attack: 8, speed: 150,
      })),
      links: deriveBuildLinks(deriveBuild(createInitialProfile()), 'meta-chain').links,
      meta: META_PRESETS.filter((m) => m.id === 'meta-chain'),
    });
    const started = Date.now();
    runBattleToEnd(state, 300);
    expect(Date.now() - started).toBeLessThan(10000);
    expect(state.phase).toBe('finished');
  });
});

describe('レビュー回帰', () => {
  it('複製・分岐・再演が実際に直前効果を再実行する', () => {
    for (const kind of ['copyEffect', 'branchEffect', 'replayEffect'] as const) {
      const state = battle({
        party: [spec({ id: 'hoyo', side: 'party', attack: 50, initialAtb: 1000 })],
        enemies: [
          spec({ id: 'a-enemy', side: 'enemy', maxHp: 1000, attack: 1, speed: 1 }),
          spec({ id: 'b-enemy', side: 'enemy', maxHp: 1000, attack: 1, speed: 1 }),
        ],
        links: [{
          id: 'extra', name: '追加攻撃', desc: '', tier: 'generic', capacityCost: 1,
          trigger: {
            eventTypes: ['AttackHit'], priority: 10,
            condition: {
              kind: 'all',
              conditions: [
                { kind: 'actorSide', side: 'party' },
                { kind: 'tag', tag: 'extra-attack', present: false },
                { kind: 'tag', tag: 'replay', present: false },
                { kind: 'tag', tag: 'branch', present: false },
              ],
            },
          },
          effects: [fx({ id: 'extra-fx', kind: 'extraAttack', apCost: 1, target: 'eventTarget', params: { ratio: 1 } })],
        }],
      });
      stepBattle(state, 0.01);
      const hpBefore = state.units.filter((u) => u.side === 'enemy').reduce((sum, u) => sum + u.hp, 0);
      const parent = [...state.events].reverse().find((e) => e.eventType === 'EffectExecuted')!;
      const result = executeEffect(state, fx({
        id: `${kind}-fx`, kind, apCost: 3, target: 'eventTarget',
      }), { ruleId: 'test', ruleName: 'test', triggerEvent: parent, sourceItemId: null });
      expect(result).toBe('executed');
      const hpAfter = state.units.filter((u) => u.side === 'enemy').reduce((sum, u) => sum + u.hp, 0);
      expect(hpAfter).toBeLessThan(hpBefore);
    }
  });

  it('起爆対象が無い効果はAPを消費しない', () => {
    const state = battle();
    const parent = { ...state.events[0], actorId: 'hoyo', targetId: 'enemy-1' };
    const before = state.ap.current;
    const result = executeEffect(state, fx({
      id: 'detonate-fx', kind: 'detonateStatus', apCost: 2, target: 'eventTarget',
      params: { status: 'burn' },
    }), { ruleId: 'test', ruleName: 'test', triggerEvent: parent, sourceItemId: null });
    expect(result).toBe('no_valid_target');
    expect(state.ap.current).toBe(before);
  });

  it('状態異常tickで決着したら戦闘が終了する', () => {
    const state = battle({
      party: [spec({ id: 'hoyo', side: 'party', attack: 10 })],
      enemies: [spec({ id: 'weak', side: 'enemy', maxHp: 20, attack: 1, speed: 1 })],
    });
    const weak = unitById(state, 'weak')!;
    weak.statuses.push({
      id: 'burn', stacks: 3, expiresAt: 100, nextTickAt: 0.5, potency: 30,
      sourceId: 'test', sourceUnitId: 'hoyo',
    });
    stepBattle(state, 2);
    expect(weak.alive).toBe(false);
    expect(state.phase).toBe('finished');
    expect(state.outcome).toBe('victory');
  });

  it('庇うの肩代わりでAttackHitは1回だけ出る', () => {
    const state = battle({
      party: [spec({ id: 'hoyo', side: 'party', attack: 100, initialAtb: 1000, tags: ['shape:line'] })],
      enemies: [
        spec({ id: 'guard-1', side: 'enemy', role: 'guard', maxHp: 1000, attack: 1, speed: 1, row: 0 }),
        spec({ id: 'healer-1', side: 'enemy', role: 'healer', maxHp: 100, attack: 1, speed: 1, row: 2 }),
      ],
    });
    // 後衛を狙わせるため回復役のHP割合を下げる
    unitById(state, 'healer-1')!.hp = 50;
    stepBattle(state, 0.01);
    const hits = state.events.filter((e) => e.eventType === 'AttackHit');
    expect(hits).toHaveLength(1);
    expect(state.events.some((e) => e.eventType === 'GuardRedirected')).toBe(true);
    expect(unitById(state, 'guard-1')!.hp).toBeLessThan(1000);
  });

  it('範囲共鳴が自己再発動でAPを空にしない', () => {
    const build = deriveBuild(createInitialProfile());
    const derived = deriveBuildLinks(
      { ...build, skillItems: [{ ...build.skillItems[0], id: 'wide-1', defId: 'wide' }] },
      'meta-chain',
    );
    const state = battle({
      party: [spec({ id: 'hoyo', side: 'party', attack: 40, initialAtb: 1000, tags: ['shape:fan'] })],
      enemies: Array.from({ length: 6 }, (_, i) => spec({
        id: `mob-${i}`, side: 'enemy', maxHp: 2000, attack: 1, speed: 1,
      })),
      links: derived.links,
    });
    stepBattle(state, 0.01);
    expect(state.analysis.triggerActivations['link-wide-wide-1'] ?? 0).toBeLessThanOrEqual(1);
  });

  it('oncePerChainは同一チェーンで1回だけ発動する', () => {
    const link: LinkDef = {
      id: 'once-link', name: '一度だけ', desc: '', tier: 'generic', capacityCost: 1,
      trigger: {
        eventTypes: ['AttackHit'], priority: 10, oncePerChain: true,
        condition: { kind: 'actorSide', side: 'party' },
      },
      effects: [fx({ id: 'once-fx', kind: 'gainEnergy', apCost: 0, target: 'eventActor', params: { amount: 1 } })],
    };
    const state = battle({
      links: [link],
      party: [spec({ id: 'hoyo', side: 'party', initialAtb: 1000, tags: ['shape:fan'] })],
      enemies: Array.from({ length: 4 }, (_, i) => spec({
        id: `mob-${i}`, side: 'enemy', maxHp: 5000, attack: 1, speed: 1,
      })),
    });
    stepBattle(state, 0.01);
    expect(state.analysis.triggerActivations['once-link']).toBe(1);
  });

  it('集計 sameTarget / consecutive が機能する', () => {
    const state = battle();
    const base = state.events[0];
    const mk = (targetId: string): CombatEvent => ({
      ...base, eventType: 'AttackHit', targetId, chainId: 'chain-y', payload: {},
    });
    const runtime = newTriggerRuntime();
    const same = { method: 'sameTarget' as const, count: 3, chainScope: 'any_chain' as const, resetOnTrigger: true };
    expect(updateAggregation(same, runtime, mk('a'))).toBe(false);
    expect(updateAggregation(same, runtime, mk('b'))).toBe(false);
    expect(updateAggregation(same, runtime, mk('a'))).toBe(false);
    expect(updateAggregation(same, runtime, mk('a'))).toBe(true);
    const runtime2 = newTriggerRuntime();
    const consecutive = { method: 'consecutive' as const, count: 3, chainScope: 'any_chain' as const, resetOnTrigger: true };
    expect(updateAggregation(consecutive, runtime2, mk('a'))).toBe(false);
    expect(updateAggregation(consecutive, runtime2, mk('a'))).toBe(false);
    expect(updateAggregation(consecutive, runtime2, mk('b'))).toBe(false);
    expect(updateAggregation(consecutive, runtime2, mk('b'))).toBe(false);
    expect(updateAggregation(consecutive, runtime2, mk('b'))).toBe(true);
  });
});
