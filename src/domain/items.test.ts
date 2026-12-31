import { describe, expect, it } from 'vitest';
import {
  compareEquip, createInitialProfile, deriveBuild, equipItem, makeItem, salvageItem,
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

  it('メイン比較で差分が0にならない', () => {
    const profile = createInitialProfile();
    const meleeId = profile.bag.find((id) => profile.items[id].defId === 'melee')!;
    const compared = compareEquip(profile, { kind: 'main' }, meleeId);
    expect(compared).not.toBeNull();
    expect(compared!.after.mainDef.movement).toBe('melee');
    expect(compared!.after.range).not.toBe(compared!.before.range);
  });
});
