import {
  APPENDIX_DEFS, MAIN_DEFS, RARITIES, RARITY_MULTIPLIER, RARITY_SALVAGE, SKILL_DEFS, defOf,
  type ItemKind, type MainDef, type Rarity, type SkillDef,
} from '../data/definitions';

export interface AppendixInstance { defId: string; value: number; max: number; }
export interface ItemInstance {
  id: string; kind: ItemKind; defId: string; rarity: Rarity; level: number;
  appendices: AppendixInstance[]; locked: boolean; isNew: boolean; source: string;
}
export interface ProfileState {
  version: 1;
  items: Record<string, ItemInstance>;
  bag: string[];
  slots: { main: string | null; sub: string | null; skills: (string | null)[] };
  materials: number;
  discovered: string[];
  progress: { ground: string; layer: number; bestLayer: number };
  metaPresetId?: string;
}
export type SlotRef = { kind: 'main' } | { kind: 'sub' } | { kind: 'skill'; index: number };
export type TxResult<T = ProfileState> = { ok: true; profile: T; gained?: number; removed?: ItemInstance } | { ok: false; error: string };

let idCounter = 0;
export function newItemId(prefix = 'item'): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

export function makeItem(kind: ItemKind, defId: string, rarity: Rarity, source: string, appendices: AppendixInstance[] = [], id = newItemId(kind)): ItemInstance {
  return { id, kind, defId, rarity, level: 1, appendices, locked: false, isNew: source !== 'initial', source };
}

export function createInitialProfile(): ProfileState {
  const items: Record<string, ItemInstance> = {};
  const add = (item: ItemInstance) => { items[item.id] = item; return item.id; };
  const melee = add(makeItem('main', 'melee', 'C', 'initial', [], 'init-main-melee'));
  const ranged = add(makeItem('main', 'ranged', 'UC', 'initial', [{ defId: 'power', value: 0.08, max: 0.15 }], 'init-main-ranged'));
  const mobile = add(makeItem('main', 'mobile', 'C', 'initial', [], 'init-main-mobile'));
  const anchor = add(makeItem('main', 'anchor', 'C', 'initial', [], 'init-main-anchor'));
  const split = add(makeItem('skill', 'split', 'UC', 'initial', [{ defId: 'power', value: 0.06, max: 0.12 }], 'init-skill-split'));
  const chain = add(makeItem('skill', 'chain', 'UC', 'initial', [{ defId: 'chainPlus', value: 0.1, max: 0.2 }], 'init-skill-chain'));
  const pierce = add(makeItem('skill', 'pierce', 'C', 'initial', [], 'init-skill-pierce'));
  const blast = add(makeItem('skill', 'blast', 'C', 'initial', [], 'init-skill-blast'));
  const shield = add(makeItem('skill', 'shield', 'C', 'initial', [], 'init-skill-shield'));
  return {
    version: 1,
    items,
    bag: [melee, mobile, anchor, pierce, blast, shield],
    slots: { main: ranged, sub: null, skills: [split, chain, null, null] },
    materials: 0,
    discovered: ['melee', 'ranged', 'mobile', 'anchor', 'split', 'chain', 'pierce', 'blast', 'shield'],
    progress: { ground: '羽根草原', layer: 1, bestLayer: 1 },
    metaPresetId: 'meta-chain',
  };
}

export function equippedIds(profile: ProfileState): string[] {
  return [profile.slots.main, profile.slots.sub, ...profile.slots.skills].filter((id): id is string => id !== null);
}
export function slotItemId(profile: ProfileState, slot: SlotRef): string | null {
  if (slot.kind === 'main') return profile.slots.main;
  if (slot.kind === 'sub') return profile.slots.sub;
  return profile.slots.skills[slot.index] ?? null;
}
function setSlot(profile: ProfileState, slot: SlotRef, id: string | null): void {
  if (slot.kind === 'main') profile.slots.main = id;
  else if (slot.kind === 'sub') profile.slots.sub = id;
  else profile.slots.skills[slot.index] = id;
}
export function slotLabel(slot: SlotRef): string {
  if (slot.kind === 'main') return 'メイン枠';
  if (slot.kind === 'sub') return 'サブ枠';
  return `スキル枠${slot.index + 1}`;
}

export function validateProfile(profile: ProfileState): string[] {
  const errors: string[] = [];
  if (profile.version !== 1) errors.push('versionが不正です');
  if (!Array.isArray(profile.slots.skills) || profile.slots.skills.length !== 4) errors.push('スキル枠は4つ必要です');
  const seen = new Map<string, string>();
  const check = (id: string, where: string, kind?: ItemKind) => {
    const item = profile.items[id];
    if (!item) { errors.push(`${where}の個体が存在しません: ${id}`); return; }
    if (item.id !== id) errors.push(`個体IDが一致しません: ${id}`);
    if (kind && item.kind !== kind) errors.push(`${where}に種別の違う個体が入っています: ${id}`);
    if (!defOf(item.kind, item.defId)) errors.push(`未定義の個体です: ${item.defId}`);
    if (seen.has(id)) errors.push(`個体が重複しています: ${id} (${seen.get(id)} / ${where})`);
    seen.set(id, where);
  };
  profile.bag.forEach((id) => check(id, '所持品'));
  if (profile.slots.main) check(profile.slots.main, 'メイン枠', 'main');
  if (profile.slots.sub) check(profile.slots.sub, 'サブ枠', 'sub');
  profile.slots.skills.forEach((id, i) => { if (id) check(id, `スキル枠${i + 1}`, 'skill'); });
  for (const id of Object.keys(profile.items)) {
    if (!seen.has(id)) errors.push(`所在不明の個体があります: ${id}`);
  }
  if (!Number.isFinite(profile.materials) || profile.materials < 0) errors.push('素材数が不正です');
  return errors;
}

function clone(profile: ProfileState): ProfileState { return structuredClone(profile); }

export function equipItem(profile: ProfileState, slot: SlotRef, itemId: string): TxResult {
  const item = profile.items[itemId];
  if (!item) return { ok: false, error: '個体が見つかりません' };
  if (item.kind !== slot.kind) return { ok: false, error: '枠の種別と合いません' };
  if (slot.kind === 'skill' && (slot.index < 0 || slot.index > 3)) return { ok: false, error: 'スキル枠が不正です' };
  if (slotItemId(profile, slot) === itemId) return { ok: true, profile };
  if (equippedIds(profile).includes(itemId)) return { ok: false, error: '既に別の枠に装備中です' };
  if (!profile.bag.includes(itemId)) return { ok: false, error: '所持品にない個体は装備できません' };
  const next = clone(profile);
  const oldId = slotItemId(next, slot);
  next.bag = next.bag.filter((id) => id !== itemId);
  if (oldId) next.bag.push(oldId);
  setSlot(next, slot, itemId);
  next.items[itemId].isNew = false;
  const errors = validateProfile(next);
  return errors.length ? { ok: false, error: errors[0] } : { ok: true, profile: next };
}

export function unequipItem(profile: ProfileState, slot: SlotRef): TxResult {
  if (slot.kind === 'main') return { ok: false, error: 'メイン枠は空にできません' };
  const id = slotItemId(profile, slot);
  if (!id) return { ok: false, error: 'この枠は空です' };
  const next = clone(profile);
  setSlot(next, slot, null);
  next.bag.push(id);
  const errors = validateProfile(next);
  return errors.length ? { ok: false, error: errors[0] } : { ok: true, profile: next };
}

export function salvageItem(profile: ProfileState, itemId: string): TxResult {
  const item = profile.items[itemId];
  if (!item) return { ok: false, error: '個体が見つかりません' };
  if (item.locked) return { ok: false, error: '保護中の個体は素材化できません' };
  if (equippedIds(profile).includes(itemId)) return { ok: false, error: '装備中の個体は素材化できません' };
  if (!profile.bag.includes(itemId)) return { ok: false, error: '所持品にない個体は素材化できません' };
  const gained = RARITY_SALVAGE[item.rarity];
  const next = clone(profile);
  const removed = structuredClone(next.items[itemId]);
  delete next.items[itemId];
  next.bag = next.bag.filter((id) => id !== itemId);
  next.materials += gained;
  const errors = validateProfile(next);
  return errors.length ? { ok: false, error: errors[0] } : { ok: true, profile: next, gained, removed };
}

export function restoreSalvaged(profile: ProfileState, item: ItemInstance, gained: number): TxResult {
  if (profile.items[item.id]) return { ok: false, error: '同じ個体が既に存在します' };
  const next = clone(profile);
  next.items[item.id] = structuredClone(item);
  next.bag.push(item.id);
  next.materials = Math.max(0, next.materials - gained);
  const errors = validateProfile(next);
  return errors.length ? { ok: false, error: errors[0] } : { ok: true, profile: next };
}

export function toggleLock(profile: ProfileState, itemId: string): TxResult {
  if (!profile.items[itemId]) return { ok: false, error: '個体が見つかりません' };
  const next = clone(profile);
  next.items[itemId].locked = !next.items[itemId].locked;
  next.items[itemId].isNew = false;
  return { ok: true, profile: next };
}

export function addConfirmedItems(profile: ProfileState, drops: ItemInstance[], materials: number): ProfileState {
  const next = clone(profile);
  for (const drop of drops) {
    if (next.items[drop.id]) continue;
    next.items[drop.id] = structuredClone(drop);
    next.bag.push(drop.id);
    if (!next.discovered.includes(drop.defId)) next.discovered.push(drop.defId);
  }
  next.materials += Math.max(0, Math.floor(materials));
  return next;
}

export function appendixSum(item: ItemInstance, stat: string): number {
  return item.appendices
    .filter((a) => APPENDIX_DEFS[a.defId]?.stat === stat)
    .reduce((sum, a) => sum + a.value, 0);
}
export function itemPower(item: ItemInstance): number {
  return RARITY_MULTIPLIER[item.rarity] * (1 + (item.level - 1) * 0.05);
}

export interface BuildStats {
  mainItem: ItemInstance; mainDef: MainDef;
  skillItems: ItemInstance[];
  damage: number; range: number; cooldown: number; speed: number;
  splitCount: number; chainCount: number; chainRatio: number; pierce: number; homing: boolean;
  blastRadius: number; blastDamage: number; wideMultiplier: number;
  burnDps: number; burnDuration: number; shieldReduction: number; materialMultiplier: number;
  axes: { swarm: number; boss: number; survival: number; farming: number };
  chainDescription: string[];
}

// 効果の唯一の導出式。画面表示も戦闘もここだけを見る。
export function deriveBuild(profile: ProfileState): BuildStats {
  const mainItem = profile.slots.main ? profile.items[profile.slots.main] : undefined;
  if (!mainItem) throw new Error('メイン装備がありません');
  const mainDef = MAIN_DEFS[mainItem.defId];
  const skillItems = profile.slots.skills
    .filter((id): id is string => id !== null)
    .map((id) => profile.items[id])
    .filter(Boolean);
  const all = [mainItem, ...skillItems];
  const damageAppendix = all.reduce((s, i) => s + appendixSum(i, 'damage'), 0);
  const rangeAppendix = all.reduce((s, i) => s + appendixSum(i, 'range'), 0);
  const cooldownAppendix = Math.min(0.45, all.reduce((s, i) => s + appendixSum(i, 'cooldown'), 0));
  const chainAppendix = all.reduce((s, i) => s + appendixSum(i, 'chain'), 0);
  const blastAppendix = all.reduce((s, i) => s + appendixSum(i, 'blast'), 0);
  const shieldAppendix = all.reduce((s, i) => s + appendixSum(i, 'shield'), 0);
  const materialAppendix = all.reduce((s, i) => s + appendixSum(i, 'material'), 0);

  let splitCount = 0; let chainCount = 0; let pierce = 0; let homing = false;
  let blastRadius = 0; let blastRatio = 0; let wideMultiplier = 1;
  let burnDps = 0; let burnDuration = 0; let shieldReduction = shieldAppendix;
  const chainDescription: string[] = [`${mainDef.name}で攻撃`];
  for (const item of skillItems) {
    const def: SkillDef = SKILL_DEFS[item.defId];
    const power = itemPower(item);
    if (def.splitCount) splitCount += def.splitCount;
    if (def.chainCount) chainCount += Math.round(def.chainCount * power);
    if (def.pierce) pierce += def.pierce;
    if (def.homing) homing = true;
    if (def.blastRadius) { blastRadius = Math.max(blastRadius, def.blastRadius * (1 + (power - 1) * 0.3)); blastRatio += (def.blastRatio ?? 0) * power; }
    if (def.wideMultiplier) wideMultiplier *= 1 + (def.wideMultiplier - 1) * power;
    if (def.burnDps) { burnDps += def.burnDps * power; burnDuration = Math.max(burnDuration, def.burnDuration ?? 0); }
    if (def.shieldReduction) shieldReduction += def.shieldReduction * power;
    chainDescription.push(def.name);
  }
  shieldReduction = Math.min(0.6, shieldReduction);
  const damage = mainDef.damage * itemPower(mainItem) * (1 + damageAppendix);
  const range = mainDef.range * wideMultiplier * (1 + rangeAppendix);
  const cooldown = Math.max(0.18, mainDef.cooldown * (1 - cooldownAppendix));
  const dps = damage / cooldown;
  const axes = {
    swarm: clampAxis(28 + dps * 0.35 + splitCount * 9 + chainCount * 6 + (blastRadius ? 14 : 0) + (wideMultiplier - 1) * 45),
    boss: clampAxis(28 + dps * 0.55 + pierce * 7 + (homing ? 8 : 0) + burnDps * 0.7),
    survival: clampAxis(34 + shieldReduction * 95 + (mainDef.movement === 'ranged' ? 12 : mainDef.movement === 'mobile' ? 10 : mainDef.movement === 'anchor' ? 6 : 0)),
    farming: clampAxis(30 + dps * 0.25 + materialAppendix * 120 + (blastRadius ? 10 : 0) + splitCount * 5),
  };
  return {
    mainItem, mainDef, skillItems,
    damage, range, cooldown, speed: mainDef.speed,
    splitCount, chainCount, chainRatio: 0.55 * (1 + chainAppendix), pierce, homing,
    blastRadius: blastRadius * wideMultiplier, blastDamage: damage * blastRatio * (1 + blastAppendix),
    wideMultiplier, burnDps, burnDuration, shieldReduction,
    materialMultiplier: 1 + materialAppendix, axes, chainDescription,
  };
}
function clampAxis(v: number): number { return Math.max(0, Math.min(100, Math.round(v))); }

export interface ItemBundle {
  key: string;
  kind: ItemKind;
  defId: string;
  rarity: Rarity;
  items: ItemInstance[];
  count: number;
  levelMin: number;
  levelMax: number;
  lockedCount: number;
  newCount: number;
  // アペンディクス種別ごとの最良値。束の代表情報として出す。
  appendixBest: { defId: string; value: number }[];
}

const KIND_ORDER: Record<ItemKind, number> = { main: 0, sub: 1, skill: 2 };
function defOrder(kind: ItemKind, defId: string): number {
  const keys = kind === 'main' ? Object.keys(MAIN_DEFS) : kind === 'skill' ? Object.keys(SKILL_DEFS) : [];
  const index = keys.indexOf(defId);
  return index === -1 ? keys.length : index;
}
function appendixTotal(item: ItemInstance): number {
  return item.appendices.reduce((sum, a) => sum + a.value, 0);
}

// 所持品の束表示。kind + defId + rarity で束ねるが、個体は同一視しない。
// 装備・素材化は必ず個体単位のトランザクションを通すこと。
export function bundleItems(items: ItemInstance[]): ItemBundle[] {
  const groups = new Map<string, ItemInstance[]>();
  for (const item of items) {
    const key = `${item.kind}:${item.defId}:${item.rarity}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const bundles: ItemBundle[] = [];
  for (const [key, group] of groups) {
    const sorted = [...group].sort((a, b) =>
      appendixTotal(b) - appendixTotal(a)
      || b.level - a.level
      || Number(b.locked) - Number(a.locked)
      || a.id.localeCompare(b.id));
    const best = new Map<string, number>();
    for (const item of sorted) {
      for (const a of item.appendices) {
        if ((best.get(a.defId) ?? 0) < a.value) best.set(a.defId, a.value);
      }
    }
    bundles.push({
      key,
      kind: sorted[0].kind,
      defId: sorted[0].defId,
      rarity: sorted[0].rarity,
      items: sorted,
      count: sorted.length,
      levelMin: Math.min(...sorted.map((i) => i.level)),
      levelMax: Math.max(...sorted.map((i) => i.level)),
      lockedCount: sorted.filter((i) => i.locked).length,
      newCount: sorted.filter((i) => i.isNew).length,
      appendixBest: [...best.entries()]
        .map(([defId, value]) => ({ defId, value }))
        .sort((a, b) => b.value - a.value || a.defId.localeCompare(b.defId)),
    });
  }
  return bundles.sort((a, b) =>
    RARITIES.indexOf(b.rarity) - RARITIES.indexOf(a.rarity)
    || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || defOrder(a.kind, a.defId) - defOrder(b.kind, b.defId)
    || a.key.localeCompare(b.key));
}

export function itemName(item: ItemInstance): string {
  return defOf(item.kind, item.defId)?.name ?? item.defId;
}
export function effectLines(item: ItemInstance): string[] {
  const lines: string[] = [];
  const power = itemPower(item);
  if (item.kind === 'main') {
    const def = MAIN_DEFS[item.defId];
    lines.push(`型: ${movementLabel(def.movement)} / 攻撃形: ${shapeLabel(def.shape)}（Uniqueリンク付き）`);
    lines.push(`攻撃力 ${Math.round(def.damage * power)} / 特殊技: ${def.specialName}`);
    lines.push(`特殊: ${def.specialName}。${def.specialDesc}`);
  } else if (item.kind === 'skill') {
    const def = SKILL_DEFS[item.defId];
    lines.push(def.desc);
    if (def.chainCount) lines.push(`連鎖 ${Math.round(def.chainCount * power)}回`);
    if (def.blastRadius) lines.push(`爆発半径 ${Math.round(def.blastRadius * (1 + (power - 1) * 0.3))} / 威力比 ${Math.round((def.blastRatio ?? 0) * power * 100)}%`);
    if (def.wideMultiplier) lines.push(`範囲倍率 x${(1 + (def.wideMultiplier - 1) * power).toFixed(2)}`);
    if (def.burnDps) lines.push(`炎上 ${Math.round(def.burnDps * power)}ダメージ/秒`);
    if (def.shieldReduction) lines.push(`被ダメージ軽減 ${Math.round(def.shieldReduction * power * 100)}%`);
  }
  for (const a of item.appendices) {
    const def = APPENDIX_DEFS[a.defId];
    if (def) lines.push(`${def.name} ${Math.round(a.value * 100)}%（上限 ${Math.round(a.max * 100)}%）`);
  }
  return lines;
}
export function movementLabel(m: string): string {
  return { melee: '近接突撃', ranged: '遠距離維持', mobile: '機動戦闘', anchor: '定位置迎撃' }[m] ?? m;
}
export function shapeLabel(s: string): string {
  return { fan: '扇形', line: '直線', arc: '弧', circle: '円形', split: '分裂', chain: '連鎖', pierce: '貫通', homing: '追尾', blast: '爆発', wide: '範囲拡大', burn: '炎上', shield: '守り' }[s] ?? s;
}

export interface CompareResult {
  before: BuildStats; after: BuildStats;
  gained: string[]; lost: string[];
}
export function compareEquip(profile: ProfileState, slot: SlotRef, candidateId: string): CompareResult | null {
  const result = equipItem(profile, slot, candidateId);
  if (!result.ok) return null;
  const before = deriveBuild(profile);
  const after = deriveBuild(result.profile);
  const currentId = slotItemId(profile, slot);
  const gained = effectLines(profile.items[candidateId]);
  const lost = currentId ? effectLines(profile.items[currentId]) : ['空き枠'];
  return { before, after, gained, lost };
}
