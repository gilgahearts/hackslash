export type Rarity = 'C' | 'UC' | 'R' | 'SR' | 'SSR' | 'L';
export type ItemKind = 'main' | 'sub' | 'skill';
export type MovementType = 'melee' | 'ranged' | 'mobile' | 'anchor';
export type AttackShape = 'fan' | 'line' | 'arc' | 'circle' | 'split' | 'chain' | 'pierce' | 'homing' | 'blast' | 'wide' | 'burn' | 'shield';
export type EnemyRole = 'front' | 'guard' | 'healer' | 'sniper' | 'boss';

export const RARITIES: Rarity[] = ['C', 'UC', 'R', 'SR', 'SSR', 'L'];
export const RARITY_MULTIPLIER: Record<Rarity, number> = { C: 1, UC: 1.15, R: 1.35, SR: 1.65, SSR: 2.05, L: 2.6 };
export const RARITY_APPENDIX_COUNT: Record<Rarity, number> = { C: 0, UC: 1, R: 1, SR: 2, SSR: 3, L: 4 };
export const RARITY_SALVAGE: Record<Rarity, number> = { C: 4, UC: 8, R: 16, SR: 32, SSR: 64, L: 128 };

export interface MainDef {
  id: string; name: string; desc: string; movement: MovementType; shape: AttackShape;
  range: number; cooldown: number; damage: number; speed: number; color: string; icon: string;
  specialName: string; specialDesc: string;
}
export const MAIN_DEFS: Record<string, MainDef> = {
  melee: { id: 'melee', name: '近接突撃メイン', desc: '前列で扇形に斬る。Uniqueは連鎖終了時の再演', movement: 'melee', shape: 'fan', range: 132, cooldown: 0.5, damage: 60, speed: 242, color: '#f59e0b', icon: 'sword', specialName: '旋風扇斬', specialDesc: '周囲の敵を大きな扇形でまとめて斬る' },
  ranged: { id: 'ranged', name: '遠距離維持メイン', desc: '中列から後衛も狙える。Uniqueは撃破召喚', movement: 'ranged', shape: 'line', range: 340, cooldown: 0.62, damage: 27, speed: 180, color: '#2e9cca', icon: 'bow', specialName: '貫通斉射', specialDesc: '敵の列を貫く弾を一斉に放つ' },
  mobile: { id: 'mobile', name: '機動戦闘メイン', desc: '高速で弧の攻撃。Uniqueは効果分岐', movement: 'mobile', shape: 'arc', range: 255, cooldown: 0.54, damage: 20, speed: 240, color: '#8b5cf6', icon: 'wing', specialName: '雷弧連撃', specialDesc: '最も近い敵から連鎖する雷撃を放つ' },
  anchor: { id: 'anchor', name: '定位置迎撃メイン', desc: '前列で円形迎撃。Uniqueはエネルギー変換', movement: 'anchor', shape: 'circle', range: 200, cooldown: 0.72, damage: 58, speed: 112, color: '#2fa36b', icon: 'ring', specialName: '迎撃円陣', specialDesc: '円形範囲の敵を強く吹き飛ばすように打つ' },
};

export interface SkillDef {
  id: string; name: string; desc: string; color: string; icon: string; shape: AttackShape;
  splitCount?: number; chainCount?: number; pierce?: number; homing?: boolean;
  blastRadius?: number; blastRatio?: number; wideMultiplier?: number;
  burnDps?: number; burnDuration?: number; shieldReduction?: number;
}
export const SKILL_DEFS: Record<string, SkillDef> = {
  split: { id: 'split', name: '分裂', desc: 'リンク: 命中時にAP2で追加攻撃する', color: '#f59e0b', icon: 'split', shape: 'split', splitCount: 1 },
  chain: { id: 'chain', name: '連鎖', desc: 'リンク: 命中時にAP2で他の敵へ雷撃が伝播し感電させる', color: '#8b5cf6', icon: 'bolt', shape: 'chain', chainCount: 2 },
  pierce: { id: 'pierce', name: '貫通', desc: 'リンク: 命中時にAP1で防御貫通ダメージ', color: '#2e9cca', icon: 'arrow', shape: 'pierce', pierce: 1 },
  homing: { id: 'homing', name: '追尾', desc: 'リンク: クリティカル時にAP1で追尾攻撃とATB加速', color: '#ec4899', icon: 'target', shape: 'homing', homing: true },
  blast: { id: 'blast', name: '撃破爆発', desc: 'リンク: 敵撃破時にAP3で周囲へ爆発。連鎖の起点になる', color: '#ff6b4a', icon: 'burst', shape: 'blast', blastRadius: 78, blastRatio: 0.65 },
  wide: { id: 'wide', name: '範囲拡大', desc: 'リンク: 同じ連鎖で3体に命中するとAP2で全体攻撃と引き寄せ', color: '#2fa36b', icon: 'expand', shape: 'wide', wideMultiplier: 1.28 },
  burn: { id: 'burn', name: '炎上', desc: 'リンク: 命中時にAP1で燃焼を付与する', color: '#ef4444', icon: 'flame', shape: 'burn', burnDps: 9, burnDuration: 3 },
  shield: { id: 'shield', name: '守りの羽根', desc: 'リンク: 被ダメージ時にシールドと反撃と浄化。常時軽減も付く', color: '#14b8a6', icon: 'feather', shape: 'shield', shieldReduction: 0.16 },
};

// サブは器だけ用意する。定義と画面は Phase C 後半で追加する。
export interface SubDef {
  id: string; name: string; desc: string; color: string; icon: string;
  role: 'front' | 'backline' | 'guard' | 'farming';
}
export const SUB_DEFS: Record<string, SubDef> = {};

export type AppendixStat = 'damage' | 'range' | 'cooldown' | 'chain' | 'blast' | 'shield' | 'material';
export interface AppendixDef { id: string; name: string; desc: string; stat: AppendixStat; }
export const APPENDIX_DEFS: Record<string, AppendixDef> = {
  power: { id: 'power', name: '威力+', desc: '攻撃ダメージが上がる', stat: 'damage' },
  reach: { id: 'reach', name: '射程+', desc: '攻撃の広がりが増す', stat: 'range' },
  swift: { id: 'swift', name: '間隔短縮', desc: '行動が速くなる', stat: 'cooldown' },
  chainPlus: { id: 'chainPlus', name: '連鎖+', desc: '連鎖の威力が上がる', stat: 'chain' },
  blastPlus: { id: 'blastPlus', name: '爆発+', desc: '撃破爆発の威力が上がる', stat: 'blast' },
  guardPlus: { id: 'guardPlus', name: '守り+', desc: '被ダメージ軽減が増える', stat: 'shield' },
  materialPlus: { id: 'materialPlus', name: '素材+', desc: '獲得素材が増える', stat: 'material' },
};

export interface EnemyDef {
  role: EnemyRole; name: string; desc: string; color: string; shape: 'circle' | 'shield' | 'cross' | 'triangle' | 'crown';
  hp: number; speed: number; radius: number; contactDps: number; keepDistance: number;
}
export const ENEMY_DEFS: Record<EnemyRole, EnemyDef> = {
  front: { role: 'front', name: '前衛', desc: '近づいて圧力をかける', color: '#94a3b8', shape: 'circle', hp: 55, speed: 98, radius: 17, contactDps: 5, keepDistance: 34 },
  guard: { role: 'guard', name: '庇う', desc: '後衛への単体ダメージを肩代わりする', color: '#f97316', shape: 'shield', hp: 132, speed: 76, radius: 21, contactDps: 6, keepDistance: 46 },
  healer: { role: 'healer', name: '回復', desc: '後衛から味方を回復する', color: '#22c55e', shape: 'cross', hp: 52, speed: 70, radius: 16, contactDps: 4, keepDistance: 240 },
  sniper: { role: 'sniper', name: '狙撃', desc: '距離を保ち、予兆の後に遠距離攻撃する', color: '#38bdf8', shape: 'triangle', hp: 50, speed: 68, radius: 16, contactDps: 4, keepDistance: 285 },
  boss: { role: 'boss', name: 'ボス', desc: '高い体力で山場を作る', color: '#ef4444', shape: 'crown', hp: 650, speed: 60, radius: 32, contactDps: 12, keepDistance: 52 },
};

export function defOf(kind: ItemKind, defId: string): MainDef | SkillDef | SubDef | undefined {
  if (kind === 'main') return MAIN_DEFS[defId];
  if (kind === 'skill') return SKILL_DEFS[defId];
  return SUB_DEFS[defId];
}
