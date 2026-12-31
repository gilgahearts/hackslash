import { describe, expect, it } from 'vitest';
import { createInitialProfile, deriveBuild, equipItem } from '../domain/items';
import { createRun, finishRun, retreatRun, stepRun } from './engine';

function runSeconds(seed: number, seconds: number) {
  const profile = createInitialProfile();
  const build = deriveBuild(profile);
  const { run } = createRun(build, '羽根草原', 1, seed);
  const events = [];
  for (let t = 0; t < seconds && run.phase === 'fighting'; t += 1 / 30) {
    events.push(...stepRun(run, build, 1 / 30));
  }
  return { run, events, build };
}

describe('戦闘エンジン', () => {
  it('seed固定でWave編成と進行が再現する', () => {
    const a = runSeconds(12345, 20);
    const b = runSeconds(12345, 20);
    expect(a.run.kills).toBe(b.run.kills);
    expect(a.run.wave).toBe(b.run.wave);
    expect(a.run.pendingDrops.map((d) => d.defId)).toEqual(b.run.pendingDrops.map((d) => d.defId));
    expect(a.run.confirmedDrops.map((d) => d.defId)).toEqual(b.run.confirmedDrops.map((d) => d.defId));
  });

  it('庇うが後衛への単体ダメージを肩代わりする', () => {
    const profile = createInitialProfile();
    const build = deriveBuild(profile);
    const { run } = createRun(build, '羽根草原', 1, 777);
    const guard = run.enemies.find((e) => e.role === 'guard')!;
    const healer = run.enemies.find((e) => e.role === 'healer')!;
    // 射撃を回復役へ直撃させる配置にする
    run.hero.x = healer.x - 200; run.hero.y = healer.y;
    guard.x = healer.x - 60; guard.y = healer.y + 120;
    const guardHp = guard.hp;
    const healerHp = healer.hp;
    for (let t = 0; t < 3 && guard.hp === guardHp; t += 1 / 30) stepRun(run, build, 1 / 30);
    expect(guard.hp).toBeLessThan(guardHp);
    expect(healerHp - healer.hp).toBeLessThan(guardHp - guard.hp);
  });

  it('未確定ドロップは死亡で失われ、撤退で確定する', () => {
    const profile = createInitialProfile();
    const build = deriveBuild(profile);
    const a = createRun(build, '羽根草原', 1, 42).run;
    a.pendingDrops.push({ id: 'x', kind: 'skill', defId: 'chain', rarity: 'R', level: 1, appendices: [], locked: false, isNew: true, source: 'drop' });
    a.pendingMaterials = 10;
    finishRun(a, 'defeat');
    expect(a.result!.confirmedDrops).toHaveLength(0);
    expect(a.result!.lostDrops).toBe(1);
    expect(a.result!.lostMaterials).toBe(10);

    const b = createRun(build, '羽根草原', 1, 42).run;
    b.pendingDrops.push({ id: 'y', kind: 'skill', defId: 'chain', rarity: 'R', level: 1, appendices: [], locked: false, isNew: true, source: 'drop' });
    b.pendingMaterials = 10;
    retreatRun(b);
    expect(b.result!.confirmedDrops).toHaveLength(1);
    expect(b.result!.materials).toBe(10);
  });

  it('守りの羽根が被ダメージを実際に減らす', () => {
    const plain = createInitialProfile();
    const plainBuild = deriveBuild(plain);
    const shieldedProfile = createInitialProfile();
    const shieldId = shieldedProfile.bag.find((id) => shieldedProfile.items[id].defId === 'shield')!;
    const equipped = equipItem(shieldedProfile, { kind: 'skill', index: 2 }, shieldId);
    expect(equipped.ok).toBe(true);
    if (!equipped.ok) return;
    const shieldBuild = deriveBuild(equipped.profile);
    const taken = (build: typeof plainBuild) => {
      const { run } = createRun(build, '羽根草原', 3, 999);
      run.hero.x = 360; run.hero.y = 360;
      for (const e of run.enemies) { e.x = 360 + (e.id % 5) * 8; e.y = 360; }
      for (let t = 0; t < 2; t += 1 / 30) stepRun(run, build, 1 / 30);
      return run.hero.maxHp - run.hero.hp;
    };
    expect(taken(shieldBuild)).toBeLessThan(taken(plainBuild));
  });

  it('連鎖と爆発が上限内で終わり、連鎖数は実際の波及数を数える', () => {
    const { run } = runSeconds(2026, 60);
    expect(run.maxChain).toBeLessThanOrEqual(12);
    expect(run.chainTotal).toBeGreaterThanOrEqual(run.maxChain);
    expect(['fighting', 'finished']).toContain(run.phase);
  });
});
