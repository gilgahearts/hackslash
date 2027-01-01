import { CURRENT_CAPACITY_STAGE, type CapacityStage } from './config';
import { itemPower, type BuildStats, type ItemInstance } from '../domain/items';
import type { EffectDef, LinkDef, MetaRuleDef, UnitSpec } from './types';

// ---------------------------------------------------------------------------
// 装備個体 → リンク/メタルール導出
// 装備個体が正本である既存方針を維持し、スキル個体がリンクを、メイン個体が
// ユニークリンクを、選択中のプリセットがメタルールを与える。
// 味方の固有リンク（撃破AP等）はキャラクター特性として容量を消費しない。
// ---------------------------------------------------------------------------

export interface DerivedBuild {
  links: LinkDef[];
  disabledLinks: { link: LinkDef; reason: string }[];
  metaRules: MetaRuleDef[];
  disabledMeta: { meta: MetaRuleDef; reason: string }[];
  capacityUsed: number;
  capacity: CapacityStage;
  uniqueUsed: number;
  metaUsed: number;
  party: UnitSpec[];
  description: string[];
}

function effect(partial: Partial<EffectDef> & Pick<EffectDef, 'id' | 'name' | 'kind' | 'apCost' | 'target'>): EffectDef {
  return { tags: [], params: {}, ...partial };
}

const partySide = { kind: 'actorSide', side: 'party' } as const;
const notTag = (tag: string) => ({ kind: 'tag', tag, present: false } as const);

function skillLink(item: ItemInstance, build: BuildStats): LinkDef | null {
  const power = itemPower(item);
  const base = {
    sourceItemId: item.id,
    sourceLabel: `${item.rarity} ${item.defId}`,
  };
  switch (item.defId) {
    case 'split':
      return {
        ...base, id: `link-split-${item.id}`, name: '分裂追撃', tier: 'generic', capacityCost: 1,
        desc: '命中時、AP2で追加攻撃する（再帰防止のため追加攻撃自体では発動しない）',
        trigger: {
          eventTypes: ['AttackHit'], priority: 20, cooldownSeconds: 3.5,
          condition: { kind: 'all', conditions: [partySide, notTag('extra-attack')] },
        },
        effects: [effect({
          id: 'split-extra', name: '分裂追加攻撃', kind: 'extraAttack', apCost: 2,
          target: 'eventTarget', tags: ['split'], params: { ratio: 0.65 * power },
        })],
      };
    case 'chain':
      return {
        ...base, id: `link-chain-${item.id}`, name: '雷弧連鎖', tier: 'generic', capacityCost: 1,
        desc: '命中時、AP2で他の敵へ雷撃が伝播する。感電中の敵には威力が上がる',
        trigger: {
          eventTypes: ['AttackHit'], priority: 30, cooldownSeconds: 4,
          condition: { kind: 'all', conditions: [partySide, notTag('chain-lightning')] },
        },
        effects: [
          effect({
            id: 'chain-lightning', name: '連鎖雷撃', kind: 'damage', apCost: 2,
            target: 'otherEnemies', tags: ['chain-lightning', 'lightning'],
            params: { ratio: build.chainRatio * power, element: 'lightning', maxTargets: Math.max(1, build.chainCount) },
          }),
          effect({
            id: 'chain-shock', name: '感電付与', kind: 'applyStatus', apCost: 0,
            target: 'eventTarget', tags: ['shock'],
            params: { status: 'shock', stacks: 1, duration: 8, potency: 0 },
          }),
        ],
      };
    case 'pierce':
      return {
        ...base, id: `link-pierce-${item.id}`, name: '貫通射撃', tier: 'generic', capacityCost: 1,
        desc: '命中時、AP1で後方の敵へ防御貫通ダメージ',
        trigger: {
          eventTypes: ['AttackHit'], priority: 25, cooldownSeconds: 3,
          condition: { kind: 'all', conditions: [partySide, notTag('pierce-shot')] },
        },
        effects: [effect({
          id: 'pierce-shot', name: '貫通弾', kind: 'damage', apCost: 1,
          target: 'highestHpEnemy', tags: ['pierce-shot', 'pierce'],
          params: { ratio: 0.5 * power, pierceRatio: 0.8, maxTargets: 1 },
        })],
      };
    case 'homing':
      return {
        ...base, id: `link-homing-${item.id}`, name: '追尾の好機', tier: 'generic', capacityCost: 1,
        desc: 'クリティカル時、AP1で最も弱った敵を追尾攻撃',
        trigger: {
          eventTypes: ['CriticalHit'], priority: 15, cooldownSeconds: 5,
          condition: partySide,
        },
        effects: [
          effect({
            id: 'homing-shot', name: '追尾弾', kind: 'damage', apCost: 1,
            target: 'lowestHpEnemy', tags: ['homing'],
            params: { ratio: 0.85 * power, maxTargets: 1 },
          }),
          effect({
            id: 'homing-atb', name: '好機の加速', kind: 'atbBoost', apCost: 0,
            target: 'eventActor', tags: ['atb'],
            params: { amount: 150 },
          }),
        ],
      };
    case 'blast':
      return {
        ...base, id: `link-blast-${item.id}`, name: '撃破爆発', tier: 'special', capacityCost: 2,
        desc: '敵撃破時、AP3で周囲へ爆発。爆発で倒せばさらに連鎖する',
        trigger: {
          eventTypes: ['EnemyKilled'], priority: 10,
          condition: partySide,
        },
        effects: [effect({
          id: 'kill-explosion', name: '撃破爆発', kind: 'damage', apCost: 3,
          target: 'enemiesNearEventTarget', tags: ['explosion', 'fire'],
          params: { ratio: 1.15 * power, element: 'fire' },
        })],
      };
    case 'wide':
      return {
        ...base, id: `link-wide-${item.id}`, name: '範囲共鳴', tier: 'special', capacityCost: 2,
        desc: '同じ連鎖で異なる敵3体に命中すると、AP2で全体攻撃',
        trigger: {
          eventTypes: ['AttackHit'], priority: 35, cooldownSeconds: 6,
          excludeOwnEffectEvents: true,
          condition: {
            kind: 'all',
            conditions: [partySide, notTag('resonance')],
          },
          aggregation: {
            method: 'uniqueTarget', count: 3, chainScope: 'same_chain', resetOnTrigger: true,
          },
        },
        effects: [
          effect({
            id: 'wide-resonance', name: '範囲共鳴波', kind: 'damage', apCost: 2,
            target: 'allEnemies', tags: ['aoe', 'resonance'],
            params: { ratio: 0.45 * power },
          }),
          effect({
            id: 'wide-pull', name: '共鳴の引き寄せ', kind: 'pull', apCost: 1,
            target: 'allEnemies', tags: ['pull', 'resonance'],
            params: { rows: 1 },
          }),
        ],
      };
    case 'burn':
      return {
        ...base, id: `link-burn-${item.id}`, name: '炎上付与', tier: 'generic', capacityCost: 1,
        desc: '命中時、AP1で燃焼を付与。燃焼中の敵を倒すと爆発系と接続する',
        trigger: {
          eventTypes: ['AttackHit'], priority: 40, cooldownSeconds: 3,
          condition: { kind: 'all', conditions: [partySide, notTag('status')] },
        },
        effects: [effect({
          id: 'apply-burn', name: '炎上', kind: 'applyStatus', apCost: 1,
          target: 'eventTarget', tags: ['burn', 'fire'],
          params: { status: 'burn', stacks: 1, duration: 8, potency: Math.max(4, build.burnDps * power) },
        })],
      };
    case 'shield':
      return {
        ...base, id: `link-shield-${item.id}`, name: '守りの羽根', tier: 'generic', capacityCost: 1,
        desc: '味方がダメージを受けた時、AP2でシールドしAP1で反撃する',
        trigger: {
          eventTypes: ['DamageDealt'], priority: 12, cooldownSeconds: 6,
          condition: {
            kind: 'all',
            conditions: [
              { kind: 'targetSide', side: 'party' },
              { kind: 'field', field: 'damage', op: 'gt', value: 0 },
            ],
          },
        },
        effects: [
          effect({
            id: 'feather-shield', name: '羽根シールド', kind: 'shield', apCost: 2,
            target: 'lowestHpAlly', tags: ['shield', 'defense'],
            params: { amount: 70 * power },
          }),
          effect({
            id: 'feather-counter', name: '羽根の反撃', kind: 'counter', apCost: 1,
            target: 'eventActor', tags: ['counter', 'defense'],
            params: { ratio: 0.85 * power },
          }),
          effect({
            id: 'feather-cleanse', name: '羽根の浄化', kind: 'cleanse', apCost: 0,
            target: 'lowestHpAlly', tags: ['cleanse', 'defense'],
          }),
        ],
      };
    default:
      return null;
  }
}

function uniqueLink(build: BuildStats): LinkDef {
  const item = build.mainItem;
  const base = { sourceItemId: item.id, sourceLabel: `${item.rarity} ${build.mainDef.name}` };
  switch (build.mainDef.movement) {
    case 'melee':
      return {
        ...base, id: `unique-causality-${item.id}`, name: '逆行する因果律', tier: 'unique', capacityCost: 3,
        desc: '連鎖終了時、AP4で直前の効果を再演する（再演自身は再演を呼ばない）',
        trigger: { eventTypes: ['ChainEnded'], priority: 5, cooldownSeconds: 14 },
        effects: [effect({
          id: 'causality-replay', name: '因果再演', kind: 'replayEffect', apCost: 4,
          target: 'eventTarget', tags: ['unique', 'replay'], params: { multiplier: 1 },
        })],
      };
    case 'mobile':
      return {
        ...base, id: `unique-gear-${item.id}`, name: '無限分岐の歯車', tier: 'unique', capacityCost: 3,
        desc: 'クリティカル時、AP3で直前の効果を別対象へ分岐させる',
        trigger: { eventTypes: ['CriticalHit'], priority: 8, cooldownSeconds: 8, condition: partySide },
        effects: [effect({
          id: 'gear-branch', name: '効果分岐', kind: 'branchEffect', apCost: 3,
          target: 'eventTarget', tags: ['unique', 'branch'],
        })],
      };
    case 'anchor':
      return {
        ...base, id: `unique-heart-${item.id}`, name: '永久機関の心臓', tier: 'unique', capacityCost: 3,
        desc: 'エネルギーが上限に達した時、APを1獲得し味方全体にシールド',
        trigger: {
          eventTypes: ['EnergyGained'], priority: 8, cooldownSeconds: 10,
          condition: {
            kind: 'all',
            conditions: [partySide, { kind: 'field', field: 'atMax', op: 'eq', value: true }],
          },
        },
        effects: [
          effect({ id: 'heart-ap', name: '心臓の鼓動', kind: 'gainAp', apCost: 0, target: 'self', tags: ['unique', 'ap'], params: { amount: 1 } }),
          effect({ id: 'heart-shield', name: '心臓シールド', kind: 'shield', apCost: 1, target: 'allAllies', tags: ['unique', 'shield'], params: { amount: 30 } }),
        ],
      };
    default: // ranged
      return {
        ...base, id: `unique-crown-${item.id}`, name: '魂喰らいの王冠', tier: 'unique', capacityCost: 3,
        desc: '敵撃破時、AP3で羽根の眷属を召喚する（同時2体まで）',
        trigger: { eventTypes: ['EnemyKilled'], priority: 9, cooldownSeconds: 9, condition: partySide },
        effects: [effect({
          id: 'crown-summon', name: '魂の召喚', kind: 'summon', apCost: 3,
          target: 'self', tags: ['unique', 'summon'],
          params: { hp: 150, attackRatio: 0.6, speed: 112, summonName: '羽根の眷属', maxAlive: 2 },
        })],
      };
  }
}

// 味方固有リンク（容量外）。共有APの供給と防御反応を担う。
function innateLinks(): LinkDef[] {
  return [
    {
      id: 'innate-kill-ap', name: '撃破の余韻', tier: 'generic', capacityCost: 0,
      desc: '敵撃破でAP+1（ラウンド獲得上限の対象）',
      trigger: { eventTypes: ['EnemyKilled'], priority: 50, condition: partySide },
      effects: [effect({ id: 'kill-ap', name: 'AP獲得', kind: 'gainAp', apCost: 0, target: 'self', tags: ['ap'], params: { amount: 1 } })],
    },
    {
      id: 'innate-crit-energy', name: '会心の熱', tier: 'generic', capacityCost: 0,
      desc: 'クリティカルでAP1をエネルギー20へ変換',
      trigger: { eventTypes: ['CriticalHit'], priority: 45, condition: partySide },
      effects: [effect({ id: 'crit-energy', name: 'エネルギー変換', kind: 'gainEnergy', apCost: 1, target: 'eventActor', tags: ['energy'], params: { amount: 20 } })],
    },
    {
      id: 'innate-heal-ap', name: '回復の循環', tier: 'generic', capacityCost: 0,
      desc: '回復成功でAP+1（1連鎖に1回）',
      trigger: {
        eventTypes: ['Healed'], priority: 50, oncePerChain: true,
        condition: {
          kind: 'all',
          conditions: [partySide, { kind: 'field', field: 'actualHealing', op: 'gt', value: 0 }],
        },
      },
      effects: [effect({ id: 'heal-ap', name: 'AP獲得', kind: 'gainAp', apCost: 0, target: 'self', tags: ['ap'], params: { amount: 1 } })],
    },
    {
      id: 'innate-shield-counter', name: '砕けた羽根の反撃', tier: 'generic', capacityCost: 0,
      desc: '味方のシールドが破壊された時、AP2で反撃',
      trigger: {
        eventTypes: ['ShieldBroken'], priority: 18, cooldownSeconds: 7,
        condition: { kind: 'targetSide', side: 'party' },
      },
      effects: [effect({ id: 'shield-counter', name: '反撃', kind: 'counter', apCost: 2, target: 'eventActor', tags: ['counter'], params: { ratio: 0.9 } })],
    },
  ];
}

export const META_PRESETS: MetaRuleDef[] = [
  {
    id: 'meta-accumulation', name: '蓄積：戦意の高揚', metaKind: 'accumulation', mode: 'persistent',
    capacityCost: 3,
    desc: '累積ダメージ700で発動。以後、効果ダメージ+20%・APコスト-1（持続）',
    trigger: {
      eventTypes: ['DamageDealt'], priority: 60,
      condition: partySide,
      aggregation: {
        method: 'accumulate', count: 700, field: 'damage',
        chainScope: 'any_chain', resetOnTrigger: false,
      },
    },
    effects: [effect({ id: 'meta-acc-shield', name: '高揚シールド', kind: 'shield', apCost: 0, target: 'allAllies', tags: ['meta'], params: { amount: 35 } })],
    ruleChange: { apCostDelta: -1, damageMultiplier: 1.2, durationSeconds: null },
  },
  {
    id: 'meta-chain', name: '連鎖：過剰連鎖の報酬', metaKind: 'chain', mode: 'instant',
    capacityCost: 3,
    desc: '同じ連鎖で効果が5回実行されるとAP+2と次回攻撃強化',
    trigger: {
      eventTypes: ['EffectExecuted'], priority: 60, oncePerChain: true,
      condition: partySide,
      aggregation: { method: 'count', count: 5, chainScope: 'same_chain', resetOnTrigger: true },
    },
    effects: [
      effect({ id: 'meta-chain-ap', name: '連鎖AP', kind: 'gainAp', apCost: 0, target: 'self', tags: ['meta', 'ap'], params: { amount: 2 } }),
      effect({ id: 'meta-chain-amplify', name: '連鎖増幅', kind: 'amplifyNext', apCost: 1, target: 'eventActor', tags: ['meta'], params: { multiplier: 1.6 } }),
    ],
  },
  {
    id: 'meta-state', name: '状態：窮地の羽根', metaKind: 'state', mode: 'instant',
    capacityCost: 3,
    desc: 'HP30%未満の味方がダメージを受けた時、全体回復とシールド（クールダウン24秒）',
    trigger: {
      eventTypes: ['DamageDealt'], priority: 6, cooldownSeconds: 24,
      condition: {
        kind: 'all',
        conditions: [
          { kind: 'targetSide', side: 'party' },
          { kind: 'targetHpRatio', op: 'lt', value: 0.3 },
        ],
      },
    },
    effects: [
      effect({ id: 'meta-state-heal', name: '窮地回復', kind: 'heal', apCost: 1, target: 'allAllies', tags: ['meta', 'heal'], params: { amount: 95 } }),
      effect({ id: 'meta-state-shield', name: '窮地シールド', kind: 'shield', apCost: 1, target: 'allAllies', tags: ['meta', 'shield'], params: { amount: 55 } }),
      effect({ id: 'meta-state-atb', name: '窮地の加速', kind: 'atbBoost', apCost: 0, target: 'allAllies', tags: ['meta', 'atb'], params: { amount: 250 } }),
    ],
  },
  {
    id: 'meta-interaction', name: '相互作用：異種接続', metaKind: 'interaction', mode: 'instant',
    capacityCost: 3,
    desc: '同じ連鎖で異なる系統の効果が接続すると、AP3で直前効果を複製',
    trigger: {
      eventTypes: ['EffectExecuted'], priority: 58, oncePerChain: true, cooldownSeconds: 12,
      condition: partySide,
      aggregation: { method: 'differentTag', count: 5, chainScope: 'same_chain', resetOnTrigger: true },
    },
    effects: [effect({ id: 'meta-interaction-copy', name: '効果複製', kind: 'copyEffect', apCost: 3, target: 'eventTarget', tags: ['meta', 'copy'] })],
  },
];

export function partySpecs(build: BuildStats): UnitSpec[] {
  const movement = build.mainDef.movement;
  const hoyoHp = movement === 'melee' ? 520 : movement === 'anchor' ? 580 : 380;
  const hoyoSpeed = movement === 'mobile' ? 126 : movement === 'melee' ? 114 : movement === 'anchor' ? 92 : 102;
  const element = movement === 'mobile' ? 'lightning' : movement === 'anchor' ? 'arcane' : 'physical';
  return [
    {
      id: 'hoyo', name: 'ほよ', side: 'party', role: 'attacker',
      maxHp: hoyoHp, attack: Math.round(build.damage), defense: 18,
      speed: hoyoSpeed, critChance: 0.16, row: movement === 'melee' || movement === 'anchor' ? 0 : 1,
      tags: ['hoyo', `shape:${build.mainDef.shape}`, `special:${build.mainDef.specialName}`],
      element,
    },
    {
      id: 'support', name: '羽根の相棒', side: 'party', role: 'support',
      maxHp: 300, attack: Math.max(10, Math.round(build.damage * 0.52)), defense: 12,
      speed: 106, critChance: 0.08, row: 2,
      tags: ['support'], element: 'arcane',
    },
  ];
}

export function deriveBuildLinks(build: BuildStats, metaPresetId: string): DerivedBuild {
  const capacity = CURRENT_CAPACITY_STAGE;
  const skillLinks = build.skillItems
    .map((item) => skillLink(item, build))
    .filter((link): link is LinkDef => link !== null);
  const unique = uniqueLink(build);
  const meta = META_PRESETS.find((m) => m.id === metaPresetId) ?? META_PRESETS[1];

  // 容量配分: スキル → ユニーク → メタ の順に採用し、超過分は理由付きで無効化する。
  // 黙って消さず、ビルド画面で無効理由を表示する。
  const links: LinkDef[] = [...innateLinks()];
  const disabledLinks: DerivedBuild['disabledLinks'] = [];
  const disabledMeta: DerivedBuild['disabledMeta'] = [];
  let used = 0;
  let uniqueUsed = 0;
  let metaUsed = 0;
  for (const link of skillLinks) {
    if (used + link.capacityCost <= capacity.capacity) {
      links.push(link);
      used += link.capacityCost;
    } else {
      disabledLinks.push({ link, reason: `容量不足（${used}+${link.capacityCost} > ${capacity.capacity}）` });
    }
  }
  if (uniqueUsed < capacity.uniqueSlots && used + unique.capacityCost <= capacity.capacity) {
    links.push(unique);
    used += unique.capacityCost;
    uniqueUsed += 1;
  } else {
    disabledLinks.push({
      link: unique,
      reason: uniqueUsed >= capacity.uniqueSlots ? 'Unique枠不足' : `容量不足（${used}+${unique.capacityCost} > ${capacity.capacity}）`,
    });
  }
  const metaRules: MetaRuleDef[] = [];
  if (metaUsed < capacity.metaSlots && used + meta.capacityCost <= capacity.capacity) {
    metaRules.push(meta);
    used += meta.capacityCost;
    metaUsed += 1;
  } else {
    disabledMeta.push({
      meta,
      reason: metaUsed >= capacity.metaSlots ? 'Meta枠不足' : `容量不足（${used}+${meta.capacityCost} > ${capacity.capacity}）`,
    });
  }

  return {
    links, disabledLinks, metaRules, disabledMeta,
    capacityUsed: used, capacity, uniqueUsed, metaUsed,
    party: partySpecs(build),
    description: [
      `${build.mainDef.name}${links.some((l) => l.id === unique.id) ? `（${unique.name}）` : '（Unique無効）'}`,
      ...links.filter((l) => l.capacityCost > 0 && l.tier !== 'unique').map((l) => l.name),
      metaRules.length ? meta.name : `${meta.name}（無効）`,
    ],
  };
}
