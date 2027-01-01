import {
  APPENDIX_DEFS, ENEMY_DEFS, MAIN_DEFS, RARITY_APPENDIX_COUNT, SKILL_DEFS,
  type EnemyRole, type Rarity,
} from '../data/definitions';
import { makeItem, type BuildStats, type ItemInstance } from '../domain/items';
import { createRngStreams, type RngStreams } from '../domain/rng';
import { createBattle, startNextWave, stepBattle } from './engine';
import { deriveBuildLinks, type DerivedBuild } from './links';
import type { BattleAnalysis, BattleState, UnitSpec } from './types';

export const MAX_WAVE = 3;

export type RunOutcome = 'victory' | 'defeat' | 'retreat';

export interface RunResult {
  outcome: RunOutcome;
  wave: number;
  kills: number;
  time: number;
  confirmedDrops: ItemInstance[];
  lostDrops: number;
  materials: number;
  lostMaterials: number;
  maxChain: number;
  analysis: BattleAnalysis;
  eventCount: number;
  damageBySource: Record<string, number>;
}

export interface RunState {
  seed: number;
  ground: string;
  layer: number;
  battle: BattleState;
  derived: DerivedBuild;
  phase: 'fighting' | 'finished';
  pendingDrops: ItemInstance[];
  confirmedDrops: ItemInstance[];
  pendingMaterials: number;
  confirmedMaterials: number;
  result: RunResult | null;
  rng: RngStreams;
  processedKills: number; // ドロップ判定済み撃破イベント数
  materialMultiplier: number;
}

const ENEMY_COMBAT: Record<EnemyRole, {
  hp: number; attack: number; defense: number; speed: number; row: number;
  critChance: number; element: UnitSpec['element'];
  resistances?: UnitSpec['resistances'];
}> = {
  front: { hp: 36, attack: 24, defense: 8, speed: 96, row: 0, critChance: 0.05, element: 'physical' },
  guard: { hp: 82, attack: 20, defense: 26, speed: 78, row: 0, critChance: 0.03, element: 'physical', resistances: { physical: 0.15 } },
  healer: { hp: 36, attack: 16, defense: 6, speed: 88, row: 2, critChance: 0.03, element: 'arcane', resistances: { arcane: 0.2 } },
  sniper: { hp: 34, attack: 30, defense: 5, speed: 92, row: 2, critChance: 0.18, element: 'physical' },
  boss: {
    hp: 270, attack: 42, defense: 20, speed: 84, row: 1, critChance: 0.1, element: 'fire',
    resistances: { fire: 0.35, poison: 0.2 },
  },
};

function composition(wave: number, layer: number): EnemyRole[] {
  const extra = Math.min(3, layer - 1);
  if (wave === 1) return ['front', 'front', 'front', 'guard', 'healer', ...Array<EnemyRole>(extra).fill('front')];
  if (wave === 2) return ['front', 'front', 'guard', 'healer', 'sniper', 'front', ...Array<EnemyRole>(extra).fill('front')];
  return ['boss', 'guard', 'healer', 'sniper', 'front', ...Array<EnemyRole>(extra).fill('front')];
}

export function enemySpecs(wave: number, layer: number, rng: RngStreams): UnitSpec[] {
  const roles = composition(wave, layer);
  const hpScale = 1 + (layer - 1) * 0.42 + (wave - 1) * 0.18;
  const atkScale = 1 + (layer - 1) * 0.24 + (wave - 1) * 0.12;
  const counts = new Map<EnemyRole, number>();
  return roles.map((role) => {
    const n = (counts.get(role) ?? 0) + 1;
    counts.set(role, n);
    const base = ENEMY_COMBAT[role];
    const def = ENEMY_DEFS[role];
    return {
      id: `enemy-w${wave}-${role}-${n}`,
      name: roles.filter((r) => r === role).length > 1 ? `${def.name}${n}` : def.name,
      side: 'enemy', role,
      maxHp: Math.round(base.hp * hpScale * rng.spawn.range(0.94, 1.06)),
      attack: Math.round(base.attack * atkScale),
      defense: base.defense,
      speed: Math.round(base.speed * rng.spawn.range(0.93, 1.07)),
      critChance: base.critChance,
      row: base.row,
      tags: [role, ...(role === 'boss' ? ['boss'] : [])],
      element: base.element,
      resistances: base.resistances,
      initialShield: role === 'guard' ? 25 : role === 'boss' ? 60 : 0,
    };
  });
}

export function createRun(
  build: BuildStats, ground: string, layer: number, seed: number, metaPresetId: string,
): RunState {
  const rng = createRngStreams(seed);
  const derived = deriveBuildLinks(build, metaPresetId);
  const party = derived.party;
  const battle = createBattle({
    seed, party, enemies: enemySpecs(1, layer, rng),
    links: derived.links, metaRules: derived.metaRules, wave: 1,
  });
  // 守りの羽根の常時軽減はユニットへ反映する
  const hoyo = battle.units.find((u) => u.id === 'hoyo');
  if (hoyo) hoyo.damageReduction = build.shieldReduction;
  return {
    seed, ground, layer, battle, derived,
    phase: 'fighting',
    pendingDrops: [], confirmedDrops: [],
    pendingMaterials: 0, confirmedMaterials: 0,
    result: null, rng, processedKills: 0,
    materialMultiplier: build.materialMultiplier,
  };
}

function rollRarity(run: RunState, boss: boolean): Rarity {
  const r = run.rng.drop.next();
  const layerBonus = (run.layer - 1) * 0.02 + (boss ? 0.18 : 0);
  if (r < 0.01 + layerBonus * 0.2) return 'SSR';
  if (r < 0.06 + layerBonus) return 'SR';
  if (r < 0.28 + layerBonus) return 'R';
  if (r < 0.62) return 'UC';
  return 'C';
}

export function rollDrop(run: RunState, boss: boolean): ItemInstance {
  const rarity = rollRarity(run, boss);
  const kind = run.rng.drop.chance(0.25) ? 'main' : 'skill';
  const defId = kind === 'main'
    ? run.rng.drop.pick(Object.keys(MAIN_DEFS))
    : run.rng.drop.pick(Object.keys(SKILL_DEFS));
  const appendixIds = Object.keys(APPENDIX_DEFS);
  const appendices = Array.from({ length: RARITY_APPENDIX_COUNT[rarity] }, () => {
    const max = run.rng.drop.range(0.1, 0.25);
    return {
      defId: run.rng.drop.pick(appendixIds),
      value: Math.round(max * run.rng.drop.range(0.4, 1) * 100) / 100,
      max: Math.round(max * 100) / 100,
    };
  });
  return makeItem(
    kind, defId, rarity, boss ? 'boss' : 'drop', appendices,
    `drop-${run.seed}-${run.battle.analysis.kills}-${run.pendingDrops.length + run.confirmedDrops.length}`,
  );
}

// 撃破イベントを走査してドロップ判定する（dropストリームのみ使用）
function processKills(run: RunState): void {
  const killEvents = run.battle.events.filter((e) => e.eventType === 'EnemyKilled');
  while (run.processedKills < killEvents.length) {
    const event = killEvents[run.processedKills];
    run.processedKills += 1;
    const role = event.payload['role'];
    const boss = role === 'boss';
    run.pendingMaterials += Math.round((boss ? 40 : 3) * run.materialMultiplier);
    if (boss) {
      run.pendingDrops.push(rollDrop(run, true), rollDrop(run, true));
    } else if (run.rng.drop.chance(0.18)) {
      run.pendingDrops.push(rollDrop(run, false));
    }
  }
}

function confirmPending(run: RunState): void {
  run.confirmedDrops.push(...run.pendingDrops);
  run.pendingDrops = [];
  run.confirmedMaterials += run.pendingMaterials;
  run.pendingMaterials = 0;
}

export function finishRun(run: RunState, outcome: RunOutcome): void {
  if (run.phase === 'finished') return;
  processKills(run);
  let lostDrops = 0;
  let lostMaterials = 0;
  if (outcome === 'defeat') {
    lostDrops = run.pendingDrops.length;
    lostMaterials = run.pendingMaterials;
    run.pendingDrops = [];
    run.pendingMaterials = 0;
  } else {
    confirmPending(run);
  }
  run.phase = 'finished';
  run.result = {
    outcome,
    wave: run.battle.wave,
    kills: run.battle.analysis.kills,
    time: run.battle.time,
    confirmedDrops: [...run.confirmedDrops],
    lostDrops,
    materials: run.confirmedMaterials,
    lostMaterials,
    maxChain: run.battle.analysis.maxChainDepth,
    analysis: run.battle.analysis,
    eventCount: run.battle.events.length,
    damageBySource: { ...run.battle.analysis.damageByLink },
  };
}

export function retreatRun(run: RunState): void {
  finishRun(run, 'retreat');
}

// dt秒ぶんシミュレーションを進める。Wave遷移と終了判定を含む。
export function stepRun(run: RunState, dt: number): void {
  if (run.phase === 'finished') return;
  stepBattle(run.battle, dt);
  processKills(run);
  if (run.battle.phase !== 'finished') return;
  if (run.battle.outcome === 'defeat') {
    finishRun(run, 'defeat');
    return;
  }
  // Wave勝利
  confirmPending(run);
  if (run.battle.wave >= MAX_WAVE) {
    finishRun(run, 'victory');
    return;
  }
  startNextWave(run.battle, enemySpecs(run.battle.wave + 1, run.layer, run.rng));
}
