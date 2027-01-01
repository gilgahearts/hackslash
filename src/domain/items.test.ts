import { describe, expect, it } from 'vitest';
import {
  bundleItems, compareEquip, createInitialProfile, deriveBuild, equipItem, makeItem, salvageItem,
  toggleLock, unequipItem, validateProfile,
} from './items';

describe('装備個体の不変条件', () => {
  it('初期状態が検証を通る', () => {
    expect(validateProfile(createInitialProfile())).toEqual([]);
  });

  it('装備と取り外しで個体総数とレアリティ・アペンディクスが保存される', () => {
    const profile = createInitialProfile();
    const sr = makeItem('skill', 'blast', 'SR', 'drop', [{ defId: 'blastPlus', value: 0.2, max: 0.25 }], 'test-sr');
    profile.items[sr.id] = sr;
    profile.bag.push(sr.id);
    const before = Object.keys(profile.items).length;
    const equipped = equipItem(profile, { kind: 'skill', index: 2 }, sr.id);
    expect(equipped.ok).toBe(true);
    if (!equipped.ok) return;
    expect(Object.keys(equipped.profile.items)).toHaveLength(before);
    const unequipped = unequipItem(equipped.profile, { kind: 'skill', index: 2 });
    expect(unequipped.ok).toBe(true);
    if (!unequipped.ok) return;
    const back = unequipped.profile.items[sr.id];
    expect(back.rarity).toBe('SR');
    expect(back.appendices).toEqual([{ defId: 'blastPlus', value: 0.2, max: 0.25 }]);
    expect(validateProfile(unequipped.profile)).toEqual([]);
  });

  it('同一IDの重複装着を禁止する', () => {
    const profile = createInitialProfile();
    const equippedId = profile.slots.skills[0]!;
    const result = equipItem(profile, { kind: 'skill', index: 2 }, equippedId);
    expect(result.ok).toBe(false);
  });

  it('枠種別が合わない装備を禁止する', () => {
    const profile = createInitialProfile();
    const mainId = profile.bag.find((id) => profile.items[id].kind === 'main')!;
    expect(equipItem(profile, { kind: 'skill', index: 2 }, mainId).ok).toBe(false);
  });

  it('ロック個体と装備中個体は素材化できない', () => {
    let profile = createInitialProfile();
    const bagId = profile.bag[0];
    const locked = toggleLock(profile, bagId);
    expect(locked.ok).toBe(true);
    if (locked.ok) profile = locked.profile;
    expect(salvageItem(profile, bagId).ok).toBe(false);
    expect(salvageItem(profile, profile.slots.main!).ok).toBe(false);
  });

  it('素材化でだけ個体が消え、素材が増える', () => {
    const profile = createInitialProfile();
    const target = profile.bag.find((id) => profile.items[id].rarity === 'C')!;
    const result = salvageItem(profile, target);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.profile.items[target]).toBeUndefined();
    expect(result.gained).toBe(4);
    expect(result.profile.materials).toBe(4);
  });

  it('レアリティとアペンディクスと守りが導出値に反映される', () => {
    const base = createInitialProfile();
    const baseBuild = deriveBuild(base);
    const strong = createInitialProfile();
    strong.items[strong.slots.main!] = {
      ...strong.items[strong.slots.main!], rarity: 'SSR',
      appendices: [{ defId: 'power', value: 0.2, max: 0.25 }],
    };
    expect(deriveBuild(strong).damage).toBeGreaterThan(baseBuild.damage);

    const shielded = createInitialProfile();
    const shieldId = shielded.bag.find((id) => shielded.items[id].defId === 'shield')!;
    const equipped = equipItem(shielded, { kind: 'skill', index: 2 }, shieldId);
    expect(equipped.ok).toBe(true);
    if (equipped.ok) expect(deriveBuild(equipped.profile).shieldReduction).toBeGreaterThan(0);
  });

  it('同種同レアリティは束ねられ、レアリティ違いは分かれ、個体総数が保存される', () => {
    const items = [
      makeItem('skill', 'chain', 'R', 'drop', [{ defId: 'chainPlus', value: 0.1, max: 0.2 }], 'b1'),
      makeItem('skill', 'chain', 'R', 'drop', [{ defId: 'chainPlus', value: 0.2, max: 0.25 }], 'b2'),
      makeItem('skill', 'chain', 'SR', 'drop', [], 'b3'),
      makeItem('skill', 'split', 'R', 'drop', [], 'b4'),
      makeItem('main', 'melee', 'R', 'drop', [], 'b5'),
    ];
    items[0].locked = true;
    items[1].level = 3;
    const bundles = bundleItems(items);
    expect(bundles.reduce((sum, b) => sum + b.count, 0)).toBe(items.length);
    expect(bundles.flatMap((b) => b.items.map((i) => i.id)).sort()).toEqual(['b1', 'b2', 'b3', 'b4', 'b5']);
    // レアリティ降順が先頭
    expect(bundles[0].rarity).toBe('SR');
    const chainR = bundles.find((b) => b.key === 'skill:chain:R')!;
    expect(chainR.count).toBe(2);
    expect(chainR.lockedCount).toBe(1);
    expect(chainR.levelMin).toBe(1);
    expect(chainR.levelMax).toBe(3);
    expect(chainR.appendixBest).toEqual([{ defId: 'chainPlus', value: 0.2 }]);
    // 束内の先頭はアペンディクス合計の良い個体
    expect(chainR.items[0].id).toBe('b2');
    // 同レア内はメインがスキルより先
    const rBundles = bundles.filter((b) => b.rarity === 'R');
    expect(rBundles[0].kind).toBe('main');
  });

  it('メイン比較で差分が0にならない', () => {
    const profile = createInitialProfile();
    const meleeId = profile.bag.find((id) => profile.items[id].defId === 'melee')!;
    const compared = compareEquip(profile, { kind: 'main' }, meleeId);
    expect(compared).not.toBeNull();
    expect(compared!.after.mainDef.movement).toBe('melee');
    expect(compared!.after.range).not.toBe(compared!.before.range);
  });
});
