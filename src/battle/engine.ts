import {
  APPENDIX_DEFS, ENEMY_DEFS, MAIN_DEFS, RARITY_APPENDIX_COUNT, SKILL_DEFS,
  type EnemyRole, type Rarity,
} from '../data/definitions';
import { makeItem, type BuildStats, type ItemInstance } from '../domain/items';
import { createRngStreams, type RngStreams } from '../domain/rng';

export const ARENA_SIZE = 720;
export const MAX_WAVE = 3;
const MAX_CHAIN_DEPTH = 3;
const MAX_BLAST_DEPTH = 3;

export interface Enemy {
  id: number; role: EnemyRole; x: number; y: number; hp: number; maxHp: number;
  speed: number; radius: number; burnT: number; burnDps: number;
  shotCd: number; telegraphT: number; healCd: number;
}
export interface Shot { x: number; y: number; vx: number; vy: number; targetId: number; pierce: number; homing: boolean; damage: number; hitIds: number[]; }
export interface EnemyShot { x: number; y: number; vx: number; vy: number; damage: number; }
export interface Fx { x: number; y: number; x2?: number; y2?: number; r?: number; t: number; color: string; text?: string; shape?: string; angle?: number; }
export type RunPhase = 'fighting' | 'finished';
export type RunOutcome = 'victory' | 'defeat' | 'retreat';
export interface RunResult {
  outcome: RunOutcome; wave: number; kills: number; time: number;
  confirmedDrops: ItemInstance[]; lostDrops: number; materials: number; lostMaterials: number;
  maxChain: number; damageBySource: Record<string, number>; damageTakenByRole: Record<string, number>;
}
export interface RunState {
  seed: number; ground: string; layer: number; wave: number; phase: RunPhase;
  time: number; kills: number; chainTotal: number; maxChain: number;
  hero: { x: number; y: number; hp: number; maxHp: number; face: number; atkCd: number; gauge: number };
  enemies: Enemy[]; shots: Shot[]; enemyShots: EnemyShot[]; fx: Fx[];
  pendingDrops: ItemInstance[]; confirmedDrops: ItemInstance[];
  pendingMaterials: number; confirmedMaterials: number;
  damageBySource: Record<string, number>; damageTakenByRole: Record<string, number>;
  rng: RngStreams; nextEnemyId: number; result: RunResult | null;
}
export type BattleEvent =
  | { type: 'wave'; wave: number; enemies: number }
  | { type: 'checkpoint'; drops: number; materials: number }
  | { type: 'drop'; item: ItemInstance }
  | { type: 'kill'; role: EnemyRole }
  | { type: 'special'; name: string }
  | { type: 'heroHit'; damage: number; role: EnemyRole }
  | { type: 'finished'; result: RunResult };

export function createRun(build: BuildStats, ground: string, layer: number, seed: number): { run: RunState; events: BattleEvent[] } {
  const run: RunState = {
    seed, ground, layer, wave: 1, phase: 'fighting', time: 0, kills: 0, chainTotal: 0, maxChain: 0,
    hero: { x: 360, y: 470, hp: 330, maxHp: 330, face: -Math.PI / 2, atkCd: 0.2, gauge: 0 },
    enemies: [], shots: [], enemyShots: [], fx: [],
    pendingDrops: [], confirmedDrops: [], pendingMaterials: 0, confirmedMaterials: 0,
    damageBySource: {}, damageTakenByRole: {},
    rng: createRngStreams(seed), nextEnemyId: 1, result: null,
  };
  void build;
  const events = spawnWave(run);
  return { run, events };
}

function composition(wave: number, layer: number): EnemyRole[] {
  const extra = Math.min(4, layer - 1);
  if (wave === 1) return ['front', 'front', 'front', 'front', 'guard', 'healer', ...Array(extra).fill('front')];
  if (wave === 2) return ['front', 'front', 'front', 'guard', 'healer', 'sniper', 'front', ...Array(extra).fill('front')];
  return ['boss', 'guard', 'healer', 'sniper', 'front', 'front', ...Array(extra).fill('front')];
}

export function spawnWave(run: RunState): BattleEvent[] {
  run.enemies = [];
  run.shots = [];
  run.enemyShots = [];
  const roles = composition(run.wave, run.layer);
  const hpScale = 1 + (run.layer - 1) * 0.45 + (run.wave - 1) * 0.22;
  roles.forEach((role, i) => {
    const def = ENEMY_DEFS[role];
    const angle = (i / roles.length) * Math.PI * 2 + run.rng.spawn.range(-0.15, 0.15);
    const radius = role === 'boss' ? 0 : run.rng.spawn.range(215, 300);
    const x = role === 'boss' ? 360 : clamp(360 + Math.cos(angle) * radius, 40, ARENA_SIZE - 40);
    const y = role === 'boss' ? 130 : clamp(300 + Math.sin(angle) * radius * 0.72, 40, ARENA_SIZE - 40);
    const hp = Math.round(def.hp * hpScale);
    run.enemies.push({
      id: run.nextEnemyId++, role, x, y, hp, maxHp: hp,
      speed: def.speed * (1 + (run.layer - 1) * 0.07) * run.rng.spawn.range(0.9, 1.1), radius: def.radius,
      burnT: 0, burnDps: 0, shotCd: run.rng.spawn.range(1.2, 2.4), telegraphT: 0, healCd: 1,
    });
  });
  return [{ type: 'wave', wave: run.wave, enemies: run.enemies.length }];
}

function clamp(v: number, min: number, max: number): number { return Math.max(min, Math.min(max, v)); }
function dist(ax: number, ay: number, bx: number, by: number): number { return Math.hypot(ax - bx, ay - by); }
function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

function rollRarity(run: RunState, boss: boolean): Rarity {
  const r = run.rng.loot.next();
  const layerBonus = (run.layer - 1) * 0.02 + (boss ? 0.18 : 0);
  if (r < 0.01 + layerBonus * 0.2) return 'SSR';
  if (r < 0.06 + layerBonus) return 'SR';
  if (r < 0.28 + layerBonus) return 'R';
  if (r < 0.62) return 'UC';
  return 'C';
}

export function rollDrop(run: RunState, boss: boolean): ItemInstance {
  const rarity = rollRarity(run, boss);
  const kind = run.rng.loot.chance(0.25) ? 'main' : 'skill';
  const defId = kind === 'main' ? run.rng.loot.pick(Object.keys(MAIN_DEFS)) : run.rng.loot.pick(Object.keys(SKILL_DEFS));
  const appendixIds = Object.keys(APPENDIX_DEFS);
  const appendices = Array.from({ length: RARITY_APPENDIX_COUNT[rarity] }, () => {
    const max = run.rng.loot.range(0.1, 0.25);
    return { defId: run.rng.loot.pick(appendixIds), value: Math.round(max * run.rng.loot.range(0.4, 1) * 100) / 100, max: Math.round(max * 100) / 100 };
  });
  return makeItem(kind, defId, rarity, boss ? 'boss' : 'drop', appendices, `drop-${run.seed}-${run.kills}-${run.pendingDrops.length + run.confirmedDrops.length}`);
}

interface DamageOpts { singleTarget?: boolean; depth?: number; }
function applyDamage(run: RunState, build: BuildStats, target: Enemy, amount: number, source: string, events: BattleEvent[], opts: DamageOpts = {}): void {
  if (target.hp <= 0 || amount <= 0) return;
  const depth = opts.depth ?? 0;
  // 庇う: 後衛への単体ダメージの75%を肩代わりする。範囲・連鎖・爆発・炎上は貫通する。
  if (opts.singleTarget && (target.role === 'healer' || target.role === 'sniper' || target.role === 'boss')) {
    const guard = run.enemies.find((e) => e.role === 'guard' && e.hp > 0);
    if (guard) {
      const pierceShare = Math.min(0.75, build.pierce * 0.25);
      const toTarget = amount * (0.25 + pierceShare);
      const toGuard = amount - toTarget;
      if (toGuard > 0) applyDamage(run, build, guard, toGuard, source, events, { depth });
      amount = toTarget;
    }
  }
  target.hp -= amount;
  run.damageBySource[source] = (run.damageBySource[source] ?? 0) + amount;
  run.hero.gauge = Math.min(100, run.hero.gauge + amount * 0.045);
  if (build.burnDps > 0 && source !== 'burn') { target.burnT = build.burnDuration; target.burnDps = build.burnDps; }
  run.fx.push({ x: target.x, y: target.y - 20, t: 0.55, color: source === 'blast' ? '#ff6b4a' : source === 'chain' ? '#c4b5fd' : '#ffffff', text: String(Math.max(1, Math.round(amount))) });
  if (target.hp > 0) return;
  run.kills += 1;
  run.hero.gauge = Math.min(100, run.hero.gauge + 4);
  events.push({ type: 'kill', role: target.role });
  const materialGain = Math.round((target.role === 'boss' ? 40 : 3) * build.materialMultiplier);
  run.pendingMaterials += materialGain;
  if (target.role === 'boss') {
    for (let i = 0; i < 2; i++) { const item = rollDrop(run, true); run.pendingDrops.push(item); events.push({ type: 'drop', item }); }
  } else if (run.rng.loot.chance(0.18)) {
    const item = rollDrop(run, false);
    run.pendingDrops.push(item);
    events.push({ type: 'drop', item });
  }
  if (build.blastRadius > 0 && depth < MAX_BLAST_DEPTH) {
    run.fx.push({ x: target.x, y: target.y, r: build.blastRadius, t: 0.35, color: '#ff6b4a', shape: 'circle' });
    for (const other of run.enemies.filter((e) => e !== target && e.hp > 0 && dist(e.x, e.y, target.x, target.y) < build.blastRadius)) {
      applyDamage(run, build, other, build.blastDamage, 'blast', events, { depth: depth + 1 });
    }
  }
}

function chainFrom(run: RunState, build: BuildStats, from: Enemy, events: BattleEvent[]): number {
  if (build.chainCount <= 0) return 0;
  let current = from;
  const seen = new Set<number>([from.id]);
  let actual = 0;
  for (let i = 0; i < Math.min(build.chainCount, MAX_CHAIN_DEPTH * 4); i++) {
    const candidates = run.enemies
      .filter((e) => e.hp > 0 && !seen.has(e.id))
      .sort((a, b) => dist(a.x, a.y, current.x, current.y) - dist(b.x, b.y, current.x, current.y));
    const next = candidates[0];
    if (!next || dist(next.x, next.y, current.x, current.y) > 210) break;
    run.fx.push({ x: current.x, y: current.y, x2: next.x, y2: next.y, t: 0.25, color: '#c4b5fd' });
    applyDamage(run, build, next, build.damage * build.chainRatio, 'chain', events, { depth: 1 });
    seen.add(next.id);
    current = next;
    actual += 1;
  }
  run.chainTotal += actual;
  run.maxChain = Math.max(run.maxChain, actual);
  return actual;
}

function nearestEnemy(run: RunState, build: BuildStats): Enemy | null {
  let best: Enemy | null = null;
  let bestScore = Infinity;
  for (const e of run.enemies) {
    if (e.hp <= 0) continue;
    let score = dist(e.x, e.y, run.hero.x, run.hero.y);
    if (build.homing && (e.role === 'healer' || e.role === 'sniper')) score -= 90;
    if (score < bestScore) { bestScore = score; best = e; }
  }
  return best;
}

function heroAttack(run: RunState, build: BuildStats, target: Enemy, events: BattleEvent[]): void {
  const movement = build.mainDef.movement;
  run.hero.face = Math.atan2(target.y - run.hero.y, target.x - run.hero.x);
  if (movement === 'melee' || movement === 'anchor') {
    const range = build.range * (1 + build.splitCount * 0.08);
    run.fx.push({ x: run.hero.x, y: run.hero.y, r: range, t: 0.22, color: build.mainDef.color, shape: movement === 'melee' ? 'fan' : 'circle', angle: run.hero.face });
    const hits = run.enemies.filter((e) => {
      if (e.hp <= 0 || dist(e.x, e.y, run.hero.x, run.hero.y) > range) return false;
      if (movement === 'anchor') return true;
      return angleDiff(Math.atan2(e.y - run.hero.y, e.x - run.hero.x), run.hero.face) < 1.25;
    });
    for (const e of hits) applyDamage(run, build, e, build.damage, 'main', events, { singleTarget: hits.length === 1 });
    if (hits.length) chainFrom(run, build, target.hp > 0 ? target : hits[0], events);
    return;
  }
  const count = 1 + build.splitCount;
  for (let i = 0; i < count; i++) {
    const angle = run.hero.face + (i - (count - 1) / 2) * 0.18;
    run.shots.push({
      x: run.hero.x, y: run.hero.y,
      vx: Math.cos(angle) * 560, vy: Math.sin(angle) * 560,
      targetId: target.id, pierce: build.pierce, homing: build.homing,
      damage: build.damage, hitIds: [],
    });
  }
}

function specialAttack(run: RunState, build: BuildStats, events: BattleEvent[]): void {
  run.hero.gauge = 0;
  events.push({ type: 'special', name: build.mainDef.specialName });
  const movement = build.mainDef.movement;
  if (movement === 'mobile') {
    const target = nearestEnemy(run, build);
    if (target) {
      applyDamage(run, build, target, build.damage * 2.2, 'special', events, { singleTarget: true });
      const saved = build.chainCount;
      chainFrom(run, { ...build, chainCount: Math.max(4, saved + 3) }, target, events);
    }
    return;
  }
  const range = movement === 'ranged' ? build.range * 1.2 : build.range * 1.7;
  run.fx.push({ x: run.hero.x, y: run.hero.y, r: range, t: 0.5, color: '#f2c94c', shape: build.mainDef.shape, angle: run.hero.face });
  for (const e of run.enemies.filter((e) => e.hp > 0)) {
    const d = dist(e.x, e.y, run.hero.x, run.hero.y);
    const inShape = movement === 'ranged'
      ? d < range && angleDiff(Math.atan2(e.y - run.hero.y, e.x - run.hero.x), run.hero.face) < 0.45
      : movement === 'melee'
        ? d < range && angleDiff(Math.atan2(e.y - run.hero.y, e.x - run.hero.x), run.hero.face) < 1.6
        : d < range;
    if (inShape) applyDamage(run, build, e, build.damage * 2.4, 'special', events);
  }
}

function heroTakeDamage(run: RunState, build: BuildStats, raw: number, role: EnemyRole, events: BattleEvent[]): void {
  const damage = raw * (1 - build.shieldReduction);
  run.hero.hp -= damage;
  run.damageTakenByRole[role] = (run.damageTakenByRole[role] ?? 0) + damage;
  if (damage >= 1) events.push({ type: 'heroHit', damage, role });
}

function confirmPending(run: RunState): { drops: number; materials: number } {
  const drops = run.pendingDrops.length;
  const materials = run.pendingMaterials;
  run.confirmedDrops.push(...run.pendingDrops);
  run.pendingDrops = [];
  run.confirmedMaterials += run.pendingMaterials;
  run.pendingMaterials = 0;
  return { drops, materials };
}

export function finishRun(run: RunState, outcome: RunOutcome): BattleEvent[] {
  if (run.phase === 'finished') return [];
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
    outcome, wave: run.wave, kills: run.kills, time: run.time,
    confirmedDrops: [...run.confirmedDrops], lostDrops,
    materials: run.confirmedMaterials, lostMaterials,
    maxChain: run.maxChain,
    damageBySource: { ...run.damageBySource },
    damageTakenByRole: { ...run.damageTakenByRole },
  };
  return [{ type: 'finished', result: run.result }];
}

export function retreatRun(run: RunState): BattleEvent[] {
  return finishRun(run, 'retreat');
}

// DOMに触らない決定的ステップ。呼び出し側が固定dtで回す。
export function stepRun(run: RunState, build: BuildStats, dt: number): BattleEvent[] {
  if (run.phase === 'finished') return [];
  const events: BattleEvent[] = [];
  run.time += dt;
  const target = nearestEnemy(run, build);
  if (target) {
    const dx = target.x - run.hero.x;
    const dy = target.y - run.hero.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len; const uy = dy / len;
    let mx = 0; let my = 0;
    const movement = build.mainDef.movement;
    if (movement === 'melee') { if (len > build.range * 0.62) { mx = ux; my = uy; } }
    else if (movement === 'ranged') {
      if (len < 215) { mx = -ux; my = -uy; }
      else if (len > build.range * 0.92) { mx = ux; my = uy; }
      else { mx = -uy; my = ux; }
    } else if (movement === 'mobile') {
      mx = -uy * 0.85 + ux * (len > 235 ? 0.6 : len < 135 ? -0.5 : 0);
      my = ux * 0.85 + uy * (len > 235 ? 0.6 : len < 135 ? -0.5 : 0);
    } else if (len > build.range * 0.9) { mx = ux; my = uy; }
    else {
      const ax = 360 - run.hero.x; const ay = 400 - run.hero.y;
      if (Math.hypot(ax, ay) > 45) { mx = ax / 220; my = ay / 220; }
    }
    run.hero.x = clamp(run.hero.x + mx * build.speed * dt, 35, ARENA_SIZE - 35);
    run.hero.y = clamp(run.hero.y + my * build.speed * dt, 35, ARENA_SIZE - 35);
    run.hero.face = Math.atan2(target.y - run.hero.y, target.x - run.hero.x);
    run.hero.atkCd -= dt;
    if (run.hero.atkCd <= 0 && len < build.range + 70) {
      heroAttack(run, build, target, events);
      run.hero.atkCd = build.cooldown;
    }
  }

  for (const e of run.enemies) {
    if (e.hp <= 0) continue;
    if (e.burnT > 0) {
      e.burnT -= dt;
      applyDamage(run, build, e, e.burnDps * dt, 'burn', events, { depth: 1 });
      if (e.hp <= 0) continue;
    }
    const def = ENEMY_DEFS[e.role];
    const dx = run.hero.x - e.x;
    const dy = run.hero.y - e.y;
    const len = Math.hypot(dx, dy) || 1;
    let tx = run.hero.x; let ty = run.hero.y;
    if (e.role === 'guard') {
      const backline = run.enemies.filter((o) => o.hp > 0 && (o.role === 'healer' || o.role === 'sniper'));
      if (backline.length) {
        const bx = backline.reduce((s, o) => s + o.x, 0) / backline.length;
        const by = backline.reduce((s, o) => s + o.y, 0) / backline.length;
        tx = (run.hero.x + bx) / 2; ty = (run.hero.y + by) / 2;
      }
    }
    const tdx = tx - e.x; const tdy = ty - e.y;
    const tlen = Math.hypot(tdx, tdy) || 1;
    if (e.role === 'healer' || e.role === 'sniper') {
      if (len < def.keepDistance - 30) { e.x -= (dx / len) * e.speed * dt; e.y -= (dy / len) * e.speed * dt; }
      else if (len > def.keepDistance + 50) { e.x += (dx / len) * e.speed * dt; e.y += (dy / len) * e.speed * dt; }
    } else if (tlen > 24) {
      e.x += (tdx / tlen) * e.speed * dt;
      e.y += (tdy / tlen) * e.speed * dt;
    }
    e.x = clamp(e.x, 30, ARENA_SIZE - 30);
    e.y = clamp(e.y, 30, ARENA_SIZE - 30);
    if (len < e.radius + 26) heroTakeDamage(run, build, def.contactDps * (1 + (run.layer - 1) * 0.22) * dt, e.role, events);
    if (e.role === 'healer') {
      e.healCd -= dt;
      if (e.healCd <= 0) {
        const ally = run.enemies.filter((o) => o.hp > 0 && o.hp < o.maxHp).sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
        if (ally) { ally.hp = Math.min(ally.maxHp, ally.hp + 22); run.fx.push({ x: ally.x, y: ally.y - 24, t: 0.5, color: '#22c55e', text: '+22' }); }
        e.healCd = 1.6;
      }
    }
    if (e.role === 'sniper') {
      if (e.telegraphT > 0) {
        e.telegraphT -= dt;
        if (e.telegraphT <= 0) {
          const angle = Math.atan2(run.hero.y - e.y, run.hero.x - e.x);
          run.enemyShots.push({ x: e.x, y: e.y, vx: Math.cos(angle) * 330, vy: Math.sin(angle) * 330, damage: 11 + run.layer * 2 });
          e.shotCd = 2.6;
        }
      } else {
        e.shotCd -= dt;
        if (e.shotCd <= 0 && len < 430) e.telegraphT = 0.65;
      }
    }
  }
  run.enemies = run.enemies.filter((e) => e.hp > 0);

  for (const shot of run.shots) {
    if (shot.homing) {
      const t = run.enemies.find((e) => e.id === shot.targetId && e.hp > 0);
      if (t) {
        const angle = Math.atan2(t.y - shot.y, t.x - shot.x);
        shot.vx += Math.cos(angle) * 950 * dt;
        shot.vy += Math.sin(angle) * 950 * dt;
        const sp = Math.hypot(shot.vx, shot.vy) || 1;
        shot.vx = (shot.vx / sp) * 560;
        shot.vy = (shot.vy / sp) * 560;
      }
    }
    shot.x += shot.vx * dt;
    shot.y += shot.vy * dt;
    const hit = run.enemies.find((e) => e.hp > 0 && !shot.hitIds.includes(e.id) && dist(e.x, e.y, shot.x, shot.y) < e.radius + 6);
    if (hit) {
      shot.hitIds.push(hit.id);
      applyDamage(run, build, hit, shot.damage, 'main', events, { singleTarget: true });
      chainFrom(run, build, hit, events);
      if (shot.pierce > 0) shot.pierce -= 1;
      else shot.x = -9999;
    }
  }
  run.shots = run.shots.filter((s) => s.x > -100 && s.x < ARENA_SIZE + 100 && s.y > -100 && s.y < ARENA_SIZE + 100);
  run.enemies = run.enemies.filter((e) => e.hp > 0);

  for (const shot of run.enemyShots) {
    shot.x += shot.vx * dt;
    shot.y += shot.vy * dt;
    if (dist(shot.x, shot.y, run.hero.x, run.hero.y) < 26) {
      heroTakeDamage(run, build, shot.damage, 'sniper', events);
      shot.x = -9999;
    }
  }
  run.enemyShots = run.enemyShots.filter((s) => s.x > -100 && s.x < ARENA_SIZE + 100 && s.y > -100 && s.y < ARENA_SIZE + 100);
  run.fx = run.fx.filter((f) => (f.t -= dt) > 0);

  if (run.hero.gauge >= 100 && run.enemies.length) specialAttack(run, build, events);
  run.enemies = run.enemies.filter((e) => e.hp > 0);

  if (run.hero.hp <= 0) {
    events.push(...finishRun(run, 'defeat'));
    return events;
  }
  if (run.enemies.length === 0) {
    if (run.wave >= MAX_WAVE) {
      events.push(...finishRun(run, 'victory'));
    } else {
      const confirmed = confirmPending(run);
      events.push({ type: 'checkpoint', drops: confirmed.drops, materials: confirmed.materials });
      run.wave += 1;
      events.push(...spawnWave(run));
    }
  }
  return events;
}
