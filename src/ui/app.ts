import { APPENDIX_DEFS, RARITIES, defOf, type AttackShape } from '../data/definitions';
import {
  addConfirmedItems, bundleItems, compareEquip, deriveBuild, effectLines, equipItem, equippedIds,
  itemName, restoreSalvaged, salvageItem, slotItemId, slotLabel, toggleLock, unequipItem,
  type BuildStats, type ItemBundle, type ItemInstance, type ProfileState, type SlotRef,
} from '../domain/items';
import { createRun, retreatRun, stepRun, MAX_WAVE, type RunState } from '../combat/run';
import { deriveBuildLinks, META_PRESETS } from '../combat/links';
import type { CombatEvent, Unit } from '../combat/types';
import { Autosaver, initializeAfterCorrupt, loadSave, type StorageLike } from '../persistence/save';

type Screen = 'base' | 'build' | 'candidate' | 'compare' | 'bag' | 'battle' | 'result' | 'corrupt';

const ICON_PATHS: Record<string, string> = {
  sword: 'M14 4 L26 16 L18 24 L6 12 Z M6 18 L12 24 M4 26 L8 22',
  bow: 'M10 4 Q26 16 10 28 M10 4 L10 28 M10 16 L24 16 M20 12 L24 16 L20 20',
  wing: 'M6 24 Q8 10 26 6 Q24 20 12 26 Q16 18 10 18 Q14 24 6 24',
  ring: 'M16 5 a11 11 0 1 0 0.01 0 M16 11 a5 5 0 1 0 0.01 0',
  split: 'M6 16 L18 16 M18 16 L26 8 M18 16 L27 16 M18 16 L26 24',
  bolt: 'M18 3 L8 18 L15 18 L12 29 L24 13 L17 13 Z',
  arrow: 'M5 16 L25 16 M19 9 L26 16 L19 23',
  target: 'M16 5 a11 11 0 1 0 0.01 0 M16 11 a5 5 0 1 0 0.01 0 M16 16 h0.01',
  burst: 'M16 4 L18 12 L26 8 L21 15 L28 18 L20 20 L24 27 L17 22 L14 29 L13 21 L5 25 L9 17 L3 13 L11 12 Z',
  expand: 'M10 10 L4 4 M4 10 L4 4 L10 4 M22 22 L28 28 M28 22 L28 28 L22 28 M22 10 L28 4 M28 10 L28 4 L22 4 M10 22 L4 28 M4 22 L4 28 L10 28',
  flame: 'M16 3 Q22 10 22 17 a6 6 0 1 1 -12 0 Q10 11 14 8 Q14 13 17 14 Q16 8 16 3',
  feather: 'M24 4 Q10 8 8 24 L6 28 M24 4 Q26 18 12 24 M12 20 L20 12',
};
function iconSvg(icon: string, color: string): string {
  const path = ICON_PATHS[icon] ?? ICON_PATHS.ring;
  return `<svg viewBox="0 0 32 32" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
}
function birdSvg(size = 104): string {
  return `<svg class="hero-bird" width="${size}" height="${size}" viewBox="0 0 120 120" aria-label="ほよ">
    <ellipse cx="60" cy="66" rx="42" ry="40" fill="#ffd93b"/>
    <ellipse cx="60" cy="78" rx="26" ry="24" fill="#fff3b0"/>
    <circle cx="44" cy="56" r="8" fill="#fff"/><circle cx="76" cy="56" r="8" fill="#fff"/>
    <circle cx="44" cy="57" r="4.5" fill="#1d4ed8"/><circle cx="76" cy="57" r="4.5" fill="#1d4ed8"/>
    <path d="M52 68 L68 68 L60 79 Z" fill="#f97316"/>
    <path d="M22 70 Q8 82 20 94 Q30 86 30 74" fill="#f5c518"/>
    <path d="M98 70 Q112 82 100 94 Q90 86 90 74" fill="#f5c518"/>
    <path d="M48 28 Q54 14 64 20 Q58 26 58 32" fill="#f5c518"/>
  </svg>`;
}
function shapeDiagram(shape: AttackShape, color: string): string {
  const c = color;
  const common = `class="shape-diagram" viewBox="0 0 120 80" role="img" aria-label="攻撃形状"`;
  const hero = `<circle cx="26" cy="40" r="9" fill="#ffd93b" stroke="#c9920e"/>`;
  const foe = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="6" fill="#94a3b8"/>`;
  switch (shape) {
    case 'fan': return `<svg ${common}>${hero}<path d="M26 40 L96 12 A74 74 0 0 1 96 68 Z" fill="${c}" opacity="0.35"/>${foe(78, 26)}${foe(88, 44)}${foe(74, 58)}</svg>`;
    case 'circle': case 'wide': case 'shield': return `<svg ${common}><circle cx="60" cy="40" r="32" fill="${c}" opacity="0.25"/><circle cx="60" cy="40" r="32" fill="none" stroke="${c}" stroke-width="2"/><circle cx="60" cy="40" r="9" fill="#ffd93b" stroke="#c9920e"/>${foe(88, 24)}${foe(92, 54)}${foe(34, 62)}</svg>`;
    case 'arc': return `<svg ${common}>${hero}<path d="M34 34 Q70 4 96 30" fill="none" stroke="${c}" stroke-width="3"/><path d="M34 48 Q72 76 98 52" fill="none" stroke="${c}" stroke-width="3" opacity="0.6"/>${foe(98, 32)}${foe(100, 54)}</svg>`;
    case 'split': return `<svg ${common}>${hero}<path d="M36 40 L98 14 M36 40 L102 40 M36 40 L98 66" stroke="${c}" stroke-width="3"/>${foe(100, 14)}${foe(104, 40)}${foe(100, 66)}</svg>`;
    case 'chain': return `<svg ${common}>${hero}<path d="M36 40 L64 24 L84 46 L104 28" fill="none" stroke="${c}" stroke-width="3"/>${foe(64, 24)}${foe(84, 46)}${foe(104, 28)}</svg>`;
    case 'blast': case 'burn': return `<svg ${common}>${hero}<circle cx="82" cy="40" r="24" fill="${c}" opacity="0.35"/><path d="M82 8 L86 30 L108 24 L90 38 L106 52 L86 48 L82 72 L76 50 L56 58 L70 42 L54 30 L74 32 Z" fill="${c}" opacity="0.7"/>${foe(82, 40)}</svg>`;
    case 'homing': return `<svg ${common}>${hero}<path d="M36 46 Q66 70 82 44 Q92 28 102 30" fill="none" stroke="${c}" stroke-width="3" stroke-dasharray="5 4"/>${foe(104, 30)}</svg>`;
    default: return `<svg ${common}>${hero}<path d="M36 40 L104 40" stroke="${c}" stroke-width="4"/>${foe(70, 40)}${foe(98, 40)}</svg>`;
  }
}
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

export class App {
  private root: HTMLElement;
  private storage: StorageLike;
  private autosaver: Autosaver;
  private profile: ProfileState;
  private screen: Screen = 'base';
  private corruptErrors: string[] = [];
  private selectedSlot: SlotRef = { kind: 'skill', index: 0 };
  private candidateId: string | null = null;
  private compareReturn: Screen = 'candidate';
  private bagKind: 'main' | 'skill' = 'skill';
  private selectedBagId: string | null = null;
  private selectedBundleKey: string | null = null;
  private confirmSalvageId: string | null = null;
  private undoSalvage: { item: ItemInstance; gained: number } | null = null;
  private toastText = '';
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private run: RunState | null = null;
  private runBuild: BuildStats | null = null;
  private speed = 2;
  private paused = false;
  private confirmRetreat = false;
  private raf = 0;
  private lastTs = 0;
  private logMode: 'important' | 'all' = 'important';
  private lastWave = 1;
  private lastDomUpdate = 0;
  private resultApplied = false;

  constructor(root: HTMLElement, storage: StorageLike = window.localStorage) {
    this.root = root;
    this.storage = storage;
    this.autosaver = new Autosaver(storage);
    const loaded = loadSave(storage);
    this.profile = loaded.profile;
    if (loaded.status === 'corrupt') {
      this.screen = 'corrupt';
      this.corruptErrors = loaded.errors;
    }
    this.root.addEventListener('click', (ev) => this.onClick(ev));
  }

  start(): void { this.render(); }

  private setProfile(profile: ProfileState): void {
    this.profile = profile;
    this.autosaver.schedule(profile);
  }
  private toast(text: string): void {
    this.toastText = text;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toastText = ''; this.undoSalvage = null; this.renderToast(); }, 4200);
    this.renderToast();
  }
  private renderToast(): void {
    const el = this.root.querySelector<HTMLElement>('#toast');
    if (!el) return;
    if (!this.toastText) { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = 'flex';
    el.innerHTML = `<span>${esc(this.toastText)}</span>${this.undoSalvage ? '<button data-action="undo-salvage">取り消す</button>' : ''}`;
  }

  private itemCard(item: ItemInstance, opts: { label?: string; action?: string; chevron?: boolean; main?: boolean } = {}): string {
    const def = defOf(item.kind, item.defId);
    const equipped = equippedIds(this.profile).includes(item.id);
    const badges = [
      item.isNew ? '<span class="badge badge-new">NEW</span>' : '',
      equipped ? '<span class="badge badge-equipped">装備中</span>' : '',
      item.locked ? '<span class="badge badge-lock">保護中</span>' : '',
    ].join('');
    const inner = `
      <span class="icon-box">${iconSvg(def?.icon ?? 'ring', def?.color ?? '#888')}</span>
      <span>
        ${opts.label ? `<span class="slot-label">${esc(opts.label)}</span><br>` : ''}
        <span class="rarity-tag rarity-tag-${item.rarity}">${item.rarity}</span>
        <span class="item-name">${esc(itemName(item))}</span>${badges}
        <small>${esc(effectLines(item)[0] ?? '')}</small>
        ${item.appendices.length ? `<small>${item.appendices.map((a) => esc(`${APPENDIX_DEFS[a.defId]?.name ?? a.defId} ${Math.round(a.value * 100)}%`)).join(' / ')}</small>` : ''}
      </span>
      ${opts.chevron ? '<span class="chev">›</span>' : ''}`;
    const cls = `${opts.main ? 'slot slot-main' : 'item-card'} rarity-${item.rarity}`;
    if (opts.action) return `<button class="${cls}" data-action="${opts.action}" data-id="${item.id}">${inner}</button>`;
    return `<div class="${cls}">${inner}</div>`;
  }

  private axesHtml(build: BuildStats, compare?: BuildStats): string {
    const rows: [string, number, number | undefined][] = [
      ['群れ', build.axes.swarm, compare?.axes.swarm],
      ['ボス', build.axes.boss, compare?.axes.boss],
      ['生存', build.axes.survival, compare?.axes.survival],
      ['周回', build.axes.farming, compare?.axes.farming],
    ];
    return `<div class="axes">${rows.map(([label, value, other]) => {
      const diff = other === undefined ? '' : value - other === 0 ? ' <span class="muted">±0</span>'
        : value - other > 0 ? ` <span class="diff-up">+${value - other}</span>` : ` <span class="diff-down">${value - other}</span>`;
      return `<div class="axis"><div class="axis-head"><span>${label}</span><b>${value}${diff}</b></div><div class="meter"><i style="width:${value}%"></i></div></div>`;
    }).join('')}</div>`;
  }

  private shell(content: string): string {
    const tabs: [Screen, string][] = [['base', '拠点'], ['build', 'ビルド'], ['bag', '所持品'], ['battle', '出撃']];
    const active = ['candidate', 'compare'].includes(this.screen) ? 'build' : this.screen;
    return `<main>
      <div class="app-header"><h1>主砲ハクスラ</h1><span class="material-chip">素材 ${this.profile.materials}</span></div>
      <nav class="tabs">${tabs.map(([screen, label]) => `<button data-action="tab" data-screen="${screen}" class="${active === screen ? 'on' : ''}">${label}</button>`).join('')}</nav>
      ${content}
      <div id="toast" class="toast" style="display:none"></div>
    </main>`;
  }

  private render(): void {
    cancelAnimationFrame(this.raf);
    let content = '';
    switch (this.screen) {
      case 'corrupt': content = this.corruptHtml(); break;
      case 'base': content = this.baseHtml(); break;
      case 'build': content = this.buildHtml(); break;
      case 'candidate': content = this.candidateHtml(); break;
      case 'compare': content = this.compareHtml(); break;
      case 'bag': content = this.bagHtml(); break;
      case 'battle': content = this.battleHtml(); break;
      case 'result': content = this.resultHtml(); break;
    }
    this.root.innerHTML = this.screen === 'corrupt' ? `<main>${content}<div id="toast" class="toast" style="display:none"></div></main>` : this.shell(content);
    this.renderToast();
    if (this.screen === 'battle' && this.run) this.startBattleLoop();
  }

  private corruptHtml(): string {
    return `<section class="panel stack">
      <h2>セーブデータが壊れています</h2>
      <p>壊れたデータは退避済みで、まだ消していません。理由: ${esc(this.corruptErrors.join(' / '))}</p>
      <p class="muted">初期化すると新しいデータで始まります。退避した原文は残ります。</p>
      <button class="primary" data-action="initialize-corrupt">初期化して始める</button>
    </section>`;
  }

  private baseHtml(): string {
    const build = deriveBuild(this.profile);
    const p = this.profile.progress;
    const newCount = Object.values(this.profile.items).filter((i) => i.isNew).length;
    const layers = Array.from({ length: p.bestLayer }, (_, i) => i + 1);
    return `
    <section class="panel hero-card">
      ${birdSvg()}
      <h2>${esc(build.mainDef.name)}</h2>
      <p class="muted">${esc(build.chainDescription.join(' / '))}</p>
      ${shapeDiagram(build.mainDef.shape, build.mainDef.color)}
      <p>${esc(p.ground)} ${p.layer}層 / 素材 ${this.profile.materials}${newCount ? ` / 未確認ドロップ ${newCount}個` : ''}</p>
      <div class="layer-picker" style="justify-content:center">${layers.map((layer) => `<button data-action="layer" data-layer="${layer}" class="${layer === p.layer ? 'on' : ''}">${layer}層</button>`).join('')}</div>
    </section>
    <section class="panel stack">
      ${this.axesHtml(build)}
      <button class="primary" data-action="sortie">${esc(p.ground)} ${p.layer}層へ出撃</button>
      <div class="row">
        <button data-action="tab" data-screen="build">ビルドを直す</button>
        <button data-action="tab" data-screen="bag">所持品を見る</button>
      </div>
      <p class="muted">出撃は3WaveのATB戦闘。味方2ユニットと敵が同じ時間軸で行動し、リンク効果は共有APを消費します。Waveを終えるとドロップが確定し、倒れると未確定ドロップを失います。</p>
    </section>`;
  }

  private buildHtml(): string {
    const build = deriveBuild(this.profile);
    const mainItem = this.profile.items[this.profile.slots.main!];
    const skillSlots = this.profile.slots.skills.map((id, index) => {
      if (!id) return `<button class="slot empty-slot" data-action="slot" data-slot="skill${index}"><span>スキル枠${index + 1}<br>空き。タップして候補から装備</span><span class="chev">›</span></button>`;
      return this.itemCard(this.profile.items[id], { label: `スキル枠${index + 1}`, action: 'slot-item', chevron: true })
        .replace('data-action="slot-item"', `data-action="slot" data-slot="skill${index}"`);
    }).join('');
    return `
    <section class="panel stack">
      <h2>ビルド</h2>
      <p class="muted">${esc(build.chainDescription.join(' / '))}</p>
      ${shapeDiagram(build.mainDef.shape, build.mainDef.color)}
      ${this.axesHtml(build)}
      <p class="muted">ほよ攻撃力 ${Math.round(build.damage)} / 攻撃形 ${esc(build.mainDef.shape)} / 連鎖伝播 ${build.chainCount}体 / 被ダメージ軽減 ${Math.round(build.shieldReduction * 100)}%</p>
    </section>
    <section class="stack">
      ${this.itemCard(mainItem, { label: 'メイン枠', action: 'slot-main', chevron: true, main: true })}
      <div class="grid2">${skillSlots}</div>
      <p class="muted">枠をタップすると候補が出ます。候補を選ぶと、現在との比較を見てから装備できます。</p>
    </section>
    ${this.linksHtml(build)}`;
  }

  private linksHtml(build: BuildStats): string {
    const derived = deriveBuildLinks(build, this.profile.metaPresetId ?? 'meta-chain');
    const tierLabel = { generic: 'Generic', special: 'Special', unique: 'Unique', meta: 'Meta' } as const;
    const linkCard = (name: string, tier: string, cost: number, desc: string, disabledReason?: string) => `
      <div class="link-card ${disabledReason ? 'link-disabled' : ''}">
        <div class="link-head"><span class="link-tier link-tier-${tier}">${tierLabel[tier as keyof typeof tierLabel] ?? tier}</span>
        <b>${esc(name)}</b><span class="link-cost">容量 ${cost}</span></div>
        <p>${esc(desc)}</p>
        ${disabledReason ? `<p class="link-reason">無効: ${esc(disabledReason)}</p>` : ''}
      </div>`;
    const equipped = derived.links.filter((l) => l.capacityCost > 0);
    const innate = derived.links.filter((l) => l.capacityCost === 0);
    return `<section class="panel stack">
      <h2>リンクとメタルール</h2>
      <p class="muted">容量 ${derived.capacityUsed} / ${derived.capacity.capacity}（${derived.capacity.name}）・Unique ${derived.uniqueUsed}/${derived.capacity.uniqueSlots}・Meta ${derived.metaUsed}/${derived.capacity.metaSlots}。装備スキルがリンクに、メインがUniqueリンクになります。</p>
      <div class="meter"><i style="width:${Math.min(100, derived.capacityUsed / derived.capacity.capacity * 100)}%"></i></div>
      ${equipped.map((l) => linkCard(l.name, l.tier, l.capacityCost, l.desc)).join('')}
      ${derived.disabledLinks.map((d) => linkCard(d.link.name, d.link.tier, d.link.capacityCost, d.link.desc, d.reason)).join('')}
      ${derived.metaRules.map((m) => linkCard(m.name, 'meta', m.capacityCost, m.desc)).join('')}
      ${derived.disabledMeta.map((d) => linkCard(d.meta.name, 'meta', d.meta.capacityCost, d.meta.desc, d.reason)).join('')}
      <h3>メタルール選択（1枠）</h3>
      <div class="stack">${META_PRESETS.map((m) => `
        <button class="meta-choice ${(this.profile.metaPresetId ?? 'meta-chain') === m.id ? 'on' : ''}" data-action="meta-preset" data-id="${m.id}">
          <b>${esc(m.name)}</b> 容量${m.capacityCost}<small>${esc(m.desc)}</small>
        </button>`).join('')}
      </div>
      <h3>味方固有リンク（容量外）</h3>
      ${innate.map((l) => linkCard(l.name, l.tier, 0, l.desc)).join('')}
      <p class="muted">編成はほよと羽根の相棒の2ユニット。APはパーティ共有で、通常攻撃は無料、リンク効果がAPを消費します。</p>
    </section>`;
  }

  private candidateHtml(): string {
    const slot = this.selectedSlot;
    const currentId = slotItemId(this.profile, slot);
    const candidates = this.profile.bag
      .map((id) => this.profile.items[id])
      .filter((item) => item.kind === slot.kind)
      .sort((a, b) => RARITIES.indexOf(b.rarity) - RARITIES.indexOf(a.rarity) || Number(b.isNew) - Number(a.isNew));
    return `
    <button class="back-button" data-action="back-build">← ビルドへ戻る</button>
    <section class="panel stack">
      <h2>${esc(slotLabel(slot))}の候補</h2>
      ${currentId ? `<p class="muted">現在: ${esc(this.profile.items[currentId].rarity)} ${esc(itemName(this.profile.items[currentId]))}</p>` : '<p class="muted">現在: 空き</p>'}
      ${slot.kind === 'skill' && currentId ? '<button data-action="unequip">この枠を空にする</button>' : ''}
    </section>
    <section class="stack">
      ${candidates.length ? candidates.map((item) => this.itemCard(item, { action: 'candidate', chevron: true })).join('') : '<section class="panel"><p>候補がありません。出撃してドロップを掘りましょう。</p></section>'}
    </section>`;
  }

  private compareHtml(): string {
    const slot = this.selectedSlot;
    const candidate = this.candidateId ? this.profile.items[this.candidateId] : null;
    if (!candidate) return '<section class="panel"><p>候補が選ばれていません。</p></section>';
    const compared = compareEquip(this.profile, slot, candidate.id);
    const currentId = slotItemId(this.profile, slot);
    const current = currentId ? this.profile.items[currentId] : null;
    const col = (title: string, item: ItemInstance | null, cls: string) => {
      if (!item) return `<div class="compare-col ${cls}"><h3>${title}</h3><p class="muted">空き枠</p></div>`;
      const def = defOf(item.kind, item.defId);
      const shape = (def && 'shape' in def ? def.shape : 'circle') as AttackShape;
      return `<div class="compare-col ${cls}"><h3>${title}</h3>${this.itemCard(item)}${shapeDiagram(shape, def?.color ?? '#888')}
        <ul class="effect-list">${effectLines(item).map((line) => `<li>${esc(line)}</li>`).join('')}</ul></div>`;
    };
    return `
    <button class="back-button" data-action="back-compare">← 候補へ戻る</button>
    <section class="stack">
      <h2>${esc(slotLabel(slot))}の比較</h2>
      <div class="compare-grid">${col('現在', current, '')}${col('候補', candidate, 'candidate')}</div>
      ${compared ? `<section class="panel stack"><h3>ビルドの変化</h3>${this.axesHtml(compared.after, compared.before)}
        <p class="muted">連鎖の流れ: ${esc(compared.before.chainDescription.join(' → '))}<br>→ ${esc(compared.after.chainDescription.join(' → '))}</p></section>` : ''}
      <button class="primary" data-action="equip">この枠に装備する</button>
      <button data-action="back-compare">やめる</button>
    </section>`;
  }

  private bundleCard(bundle: ItemBundle): string {
    const def = defOf(bundle.kind, bundle.defId);
    const representative = bundle.items[0];
    const badges = [
      bundle.newCount ? `<span class="badge badge-new">NEW ${bundle.newCount}</span>` : '',
      bundle.lockedCount ? `<span class="badge badge-lock">保護 ${bundle.lockedCount}</span>` : '',
    ].join('');
    const levelText = bundle.levelMin === bundle.levelMax ? `Lv${bundle.levelMax}` : `Lv${bundle.levelMin}〜${bundle.levelMax}`;
    const appendixText = bundle.appendixBest.length
      ? `最良: ${bundle.appendixBest.map((a) => `${APPENDIX_DEFS[a.defId]?.name ?? a.defId} ${Math.round(a.value * 100)}%`).join(' / ')}`
      : 'アペンディクスなし';
    const open = this.selectedBundleKey === bundle.key;
    return `<button class="item-card rarity-${bundle.rarity}" data-action="bag-bundle" data-key="${bundle.key}">
      <span class="icon-box">${iconSvg(def?.icon ?? 'ring', def?.color ?? '#888')}</span>
      <span>
        <span class="rarity-tag rarity-tag-${bundle.rarity}">${bundle.rarity}</span>
        <span class="item-name">${esc(itemName(representative))}</span>
        <span class="badge badge-count">×${bundle.count}</span>${badges}
        <small>${levelText} / ${esc(appendixText)}</small>
        <small>${esc(effectLines(representative)[0] ?? '')}</small>
      </span>
      <span class="chev">${open ? '⌄' : '›'}</span>
    </button>
    ${open ? `<div class="bundle-items stack">${bundle.items.map((item) => this.itemCard(item, { action: 'bag-item', chevron: true })).join('')}</div>` : ''}`;
  }

  private bagHtml(): string {
    const bagItems = this.profile.bag
      .map((id) => this.profile.items[id])
      .filter((item) => item && item.kind === this.bagKind);
    const bundles = bundleItems(bagItems);
    const equippedItems = equippedIds(this.profile)
      .map((id) => this.profile.items[id])
      .filter((item) => item && item.kind === this.bagKind);
    const selected = this.selectedBagId ? this.profile.items[this.selectedBagId] : null;
    return `
    <section class="panel stack">
      <h2>所持品</h2>
      <div class="filter-bar">
        <button data-action="bag-kind" data-kind="main" class="${this.bagKind === 'main' ? 'on' : ''}">メイン</button>
        <button data-action="bag-kind" data-kind="skill" class="${this.bagKind === 'skill' ? 'on' : ''}">スキル</button>
      </div>
      <p class="muted">素材 ${this.profile.materials} / ${this.bagKind === 'main' ? 'メイン' : 'スキル'} ${bagItems.length}個（${bundles.length}束）。同じ種類とレアリティは束ねて表示します。束をタップすると個体一覧が開きます。</p>
    </section>
    ${equippedItems.length ? `<section class="stack"><h3>装備中</h3>${equippedItems.map((item) => this.itemCard(item, { action: 'bag-item', chevron: true })).join('')}</section>` : ''}
    <section class="stack">
      ${bundles.map((bundle) => this.bundleCard(bundle)).join('') || '<section class="panel"><p>まだありません。</p></section>'}
    </section>
    ${selected ? this.bagDetailHtml(selected) : ''}`;
  }

  private bagDetailHtml(item: ItemInstance): string {
    const equipped = equippedIds(this.profile).includes(item.id);
    const slotButtons = item.kind === 'main'
      ? '<button data-action="bag-equip-slot" data-slot="main">メイン枠と比較して装着</button>'
      : [0, 1, 2, 3].map((i) => `<button data-action="bag-equip-slot" data-slot="skill${i}">スキル枠${i + 1}と比較</button>`).join('');
    return `<section class="panel detail-sheet stack">
      <h3>${esc(item.rarity)} ${esc(itemName(item))} 詳細</h3>
      <ul class="effect-list">${effectLines(item).map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
      ${equipped ? '<p class="muted">装備中です。付け替えはビルド画面の枠からできます。</p>' : `<div class="grid2">${slotButtons}</div>`}
      <div class="row">
        <button data-action="toggle-lock" data-id="${item.id}">${item.locked ? '保護を外す' : '保護する'}</button>
        ${equipped || item.locked
          ? `<button class="danger" disabled>${item.locked ? '保護中は素材化不可' : '装備中は素材化不可'}</button>`
          : this.confirmSalvageId === item.id
            ? `<button class="danger" data-action="salvage-confirm" data-id="${item.id}">本当に素材化する</button>`
            : `<button class="danger" data-action="salvage" data-id="${item.id}">素材化する</button>`}
      </div>
      ${this.confirmSalvageId === item.id ? '<p class="muted">この個体は消えて素材になります。実行後に取り消しもできます。</p>' : ''}
    </section>`;
  }

  private battleHtml(): string {
    if (!this.run) {
      const p = this.profile.progress;
      const build = deriveBuild(this.profile);
      const derived = deriveBuildLinks(build, this.profile.metaPresetId ?? 'meta-chain');
      return `<section class="panel stack">
        <h2>出撃</h2>
        <p>${esc(p.ground)} ${p.layer}層。${MAX_WAVE}Wave、最後はボスです。ATBで味方2ユニットと敵が同じ時間軸で行動し、リンク効果は共有APを消費します。</p>
        <p class="muted">現在のビルド: ${esc(derived.description.join(' / '))}</p>
        <p class="muted">容量 ${derived.capacityUsed}/${derived.capacity.capacity}${derived.disabledLinks.length || derived.disabledMeta.length ? '（容量超過で無効なリンクがあります。ビルド画面で確認）' : ''}</p>
        ${this.axesHtml(build)}
        <button class="primary" data-action="sortie">出撃する</button>
        <button data-action="tab" data-screen="build">ビルドを直す</button>
      </section>`;
    }
    return `
    <div id="battle-root"></div>
    <section class="panel stack battle-controls-panel">
      <div class="battle-controls">
        <button data-action="pause">${this.paused ? '再開' : '一時停止'}</button>
        <button data-action="speed">速度 x${this.speed}</button>
        <button data-action="log-mode">${this.logMode === 'important' ? 'ログ: 重要のみ' : 'ログ: 全部'}</button>
        ${this.confirmRetreat
          ? '<button class="danger" data-action="retreat-confirm">本当に撤退する</button>'
          : '<button data-action="retreat">撤退</button>'}
      </div>
      ${this.confirmRetreat ? '<p class="muted">撤退すると未確定ドロップも確定して持ち帰れます。</p>' : ''}
    </section>`;
  }

  private unitCard(unit: Unit, recentActorId: string | null): string {
    const hpRatio = Math.max(0, unit.hp / unit.maxHp);
    const atbRatio = Math.min(1, unit.atb / 1000);
    const statusLabel: Record<string, string> = {
      burn: '燃焼', poison: '毒', freeze: '凍結', shock: '感電', stun: 'スタン',
      haste: '加速', slow: '減速', weaken: '弱体', vulnerable: '脆弱',
    };
    const rowLabel = ['前列', '中列', '後列'][unit.row] ?? '';
    return `<div class="unit-card ${unit.side} ${unit.alive ? '' : 'dead'} ${recentActorId === unit.id ? 'acting' : ''}">
      <div class="unit-head"><b>${esc(unit.name)}</b><span>${rowLabel}${unit.isSummon ? '・召喚' : ''}</span>
      <span class="unit-hp-num">${Math.max(0, Math.ceil(unit.hp))}/${unit.maxHp}${unit.shield > 0 ? ` +盾${Math.round(unit.shield)}` : ''}</span></div>
      <div class="hp-bar"><i style="width:${hpRatio * 100}%"></i></div>
      <div class="atb-row"><span>ATB</span><div class="atb-bar"><i style="width:${atbRatio * 100}%"></i></div>
      ${unit.side === 'party' && !unit.isSummon ? `<span>EN ${Math.round(unit.energy)}</span>` : ''}</div>
      ${unit.statuses.length ? `<div class="status-chips">${unit.statuses.map((st) => `<span>${statusLabel[st.id] ?? st.id}${st.stacks > 1 ? ` x${st.stacks}` : ''}</span>`).join('')}</div>` : ''}
    </div>`;
  }

  private formatEvent(event: CombatEvent): string | null {
    const battle = this.run?.battle;
    const nameOf = (id: string | null) => battle?.units.find((u) => u.id === id)?.name ?? id ?? '';
    const statusName = (id: unknown) => ({
      burn: '燃焼', poison: '毒', freeze: '凍結', shock: '感電', stun: 'スタン',
      haste: '加速', slow: '減速', weaken: '弱体', vulnerable: '脆弱', pull: '引き寄せ',
    } as Record<string, string>)[String(id)] ?? String(id);
    const ruleName = (id: unknown) => {
      const derived = this.run?.derived;
      return derived?.links.find((l) => l.id === id)?.name
        ?? derived?.metaRules.find((m) => m.id === id)?.name
        ?? String(id);
    };
    const p = event.payload;
    const indent = '　'.repeat(Math.min(4, Math.max(0, event.depth - 1)));
    switch (event.eventType) {
      case 'ActionStarted': return `${nameOf(event.actorId)} の行動`;
      case 'AttackHit': return p['isCritical'] ? `${indent}${nameOf(event.actorId)} → ${nameOf(event.targetId)} クリティカル命中` : null;
      case 'DamageDealt': {
        const dmg = Number(p['damage'] ?? 0);
        const absorbed = Number(p['shieldAbsorbed'] ?? 0);
        if (dmg <= 0 && absorbed <= 0) return null;
        return `${indent}${nameOf(event.targetId)} に ${dmg} ダメージ${absorbed ? `（盾吸収 ${absorbed}）` : ''}`;
      }
      case 'EnemyKilled': return `${indent}${nameOf(event.targetId)} を撃破`;
      case 'UnitDied': return `${indent}${nameOf(event.targetId)} が倒れた`;
      case 'TriggerActivated': return `${indent}トリガー: ${String(p['ruleName'] ?? '')}`;
      case 'MetaRuleActivated': return `${indent}メタルール発動: ${String(p['ruleName'] ?? '')}`;
      case 'RuleModified': return `${indent}ルール変更: ${ruleName(p['ruleId'])}`;
      case 'EffectExecuted': return `${indent}効果: ${String(p['effectName'] ?? '')}${Number(p['apCost'] ?? 0) ? `（AP-${String(p['apCost'])}）` : ''}`;
      case 'EffectFizzled': return `${indent}不発: ${String(p['effectName'] ?? '')}（${p['reason'] === 'insufficient_ap' ? 'AP不足' : p['reason'] === 'summon_limit' ? '召喚上限' : '対象不在'}）`;
      case 'ApGained': return Number(p['apGained'] ?? 0) > 0 ? `${indent}AP +${String(p['apGained'])}（残り ${String(p['apAfter'])}）` : `${indent}AP獲得超過 ${String(p['apOverflow'])} 失効`;
      case 'ApRoundStarted': return `APラウンド ${String(p['round'])} 開始（AP ${String(p['apAfter'])}）`;
      case 'StatusApplied': return `${indent}${nameOf(event.targetId)} に ${statusName(p['statusId'])} 付与`;
      case 'ShieldBroken': return `${indent}${nameOf(event.targetId)} のシールド破壊`;
      case 'Healed': return Number(p['actualHealing'] ?? 0) > 0 ? `${indent}${nameOf(event.targetId)} を ${String(p['actualHealing'])} 回復` : null;
      case 'SummonCreated': return `${indent}${String(p['summonName'] ?? '召喚体')} を召喚`;
      case 'SummonDestroyed': return `${indent}${nameOf(event.targetId)} が消滅`;
      case 'ChainStopped': return `${indent}連鎖停止（${String(p['reason'] ?? '')}）`;
      case 'WaveStarted': return `Wave ${String(p['wave'])} 開始`;
      case 'BattleStarted': return '戦闘開始';
      case 'EnemySpawned': return `${nameOf(event.targetId)} が出現`;
      case 'ActionEnded': return `${nameOf(event.actorId)} の行動終了`;
      case 'ApSpent': return `${indent}AP -${String(p['apCost'] ?? '')}（残り ${String(p['apAfter'] ?? '')}）`;
      case 'EnergyGained': return `${indent}${nameOf(event.targetId)} エネルギー +${String(p['gained'] ?? '')}`;
      case 'EnergySpent': return `${indent}${nameOf(event.targetId)} エネルギー -${String(p['spent'] ?? '')}`;
      case 'StatusDamage': return `${indent}${nameOf(event.targetId)} が ${statusName(p['statusId'])} で継続ダメージ`;
      case 'StatusRemoved': return `${indent}${nameOf(event.targetId)} の ${statusName(p['statusId'])} が解除`;
      case 'StatusResisted': return `${indent}${nameOf(event.targetId)} は ${statusName(p['statusId'])} を無効化`;
      case 'ShieldGained': return `${indent}${nameOf(event.targetId)} にシールド +${String(p['amount'] ?? '')}`;
      case 'TriggerRejected': return `${indent}不成立: ${ruleName(p['ruleId'])}（${String(p['reason'] ?? '')}）`;
      case 'ChainStarted': return '連鎖開始';
      case 'ChainEnded': return `連鎖終了（イベント${String(p['eventCount'] ?? '')}件・最大深度${String(p['maxDepth'] ?? '')}）`;
      case 'CriticalHit': return `${indent}${nameOf(event.actorId)} のクリティカル`;
      case 'GuardRedirected': return `${indent}庇うが肩代わり`;
      case 'ActionCancelled': return `${nameOf(event.actorId)} の行動が中断`;
      case 'BattleEnded': return '戦闘終了';
      default: return null;
    }
  }

  private battleRootHtml(): string {
    if (!this.run) return '';
    const battle = this.run.battle;
    const party = battle.units.filter((u) => u.side === 'party');
    const enemies = battle.units.filter((u) => u.side === 'enemy');
    const recentAction = [...battle.events].reverse().find((e) => e.eventType === 'ActionStarted');
    const recentActorId = recentAction && battle.time - recentAction.simulationTime < 1.2 ? recentAction.actorId : null;
    const apPips = Array.from({ length: battle.ap.max }, (_, i) =>
      `<i class="${i < battle.ap.current ? 'on' : ''} ${i === battle.ap.base - 1 ? 'base-edge' : ''}"></i>`).join('');
    const secondsToRound = Math.max(0, battle.ap.roundEndsAt - battle.time);
    const important = new Set(['ActionStarted', 'DamageDealt', 'EnemyKilled', 'UnitDied', 'TriggerActivated', 'MetaRuleActivated', 'EffectExecuted', 'EffectFizzled', 'ApGained', 'ApRoundStarted', 'ShieldBroken', 'Healed', 'SummonCreated', 'ChainStopped', 'WaveStarted', 'RuleModified']);
    const logEvents = battle.events
      .filter((e) => this.logMode === 'all' || important.has(e.eventType))
      .slice(-160)
      .map((e) => this.formatEvent(e))
      .filter((line): line is string => line !== null)
      .slice(-40)
      .reverse();
    const analysis = battle.analysis;
    return `
    <div class="battle-hud">
      <div class="stat"><b>Wave</b><span>${battle.wave} / ${MAX_WAVE}</span></div>
      <div class="stat"><b>残り敵</b><span>${enemies.filter((u) => u.alive).length}</span></div>
      <div class="stat"><b>撃破</b><span>${analysis.kills}</span></div>
      <div class="stat"><b>最大連鎖深度</b><span>${analysis.maxChainDepth}</span></div>
    </div>
    <section class="panel stack battle-panel">
      <div class="ap-row">
        <b>共有AP ${battle.ap.current}/${battle.ap.max}</b>
        <div class="ap-pips">${apPips}</div>
        <span class="muted">R${battle.ap.round} 次まで ${secondsToRound.toFixed(1)}秒</span>
      </div>
      <h3>敵</h3>
      <div class="unit-grid">${enemies.filter((u) => u.alive).map((u) => this.unitCard(u, recentActorId)).join('') || '<p class="muted">敵は全滅しています</p>'}</div>
      ${enemies.some((u) => !u.alive) ? `<p class="muted">撃破済み: ${enemies.filter((u) => !u.alive).map((u) => esc(u.name)).join(' / ')}</p>` : ''}
      <h3>味方</h3>
      <div class="unit-grid party-grid">${party.map((u) => this.unitCard(u, recentActorId)).join('')}</div>
      <p class="muted">未確定ドロップ ${this.run.pendingDrops.length}個 / 確定 ${this.run.confirmedDrops.length}個・素材 ${this.run.confirmedMaterials + this.run.pendingMaterials}</p>
    </section>
    <section class="panel stack">
      <h3>戦闘ログ（新しい順）</h3>
      <div class="battle-log">${logEvents.map((line) => `<div>${esc(line)}</div>`).join('') || '<div class="muted">まだ何も起きていません</div>'}</div>
    </section>`;
  }

  private resultHtml(): string {
    const result = this.run?.result;
    if (!result || !this.run) return '<section class="panel"><p>結果がありません。</p></section>';
    const outcome = result.outcome === 'victory' ? 'ボス撃破' : result.outcome === 'defeat' ? '倒れた' : '撤退した';
    const verdict = (item: ItemInstance): string => {
      if (item.rarity === 'SR' || item.rarity === 'SSR' || item.rarity === 'L') return '更新候補';
      const sameCount = Object.values(this.profile.items).filter((i) => i.defId === item.defId).length;
      return sameCount <= 1 ? '次ビルド候補' : '素材候補';
    };
    const a = result.analysis;
    const nameOfUnit = (id: string) => this.run?.battle.units.find((u) => u.id === id)?.name ?? id;
    const linkNames = new Map<string, string>();
    for (const link of this.run.derived.links) linkNames.set(link.id, link.name);
    for (const meta of this.run.derived.metaRules) linkNames.set(meta.id, meta.name);
    const topEntries = (record: Record<string, number>, label: (id: string) => string, limit = 6) =>
      Object.entries(record).sort((x, y) => y[1] - x[1]).slice(0, limit)
        .map(([id, value]) => `<div class="analysis-row"><span>${esc(label(id))}</span><b>${Math.round(value)}</b></div>`).join('');
    return `
    <section class="panel result-hero stack">
      <div class="outcome">${outcome}</div>
      <p>Wave ${result.wave} / 撃破 ${result.kills} / 最大連鎖深度 ${result.maxChain} / 素材 +${result.materials}</p>
      <p class="muted">戦闘時間 ${result.time.toFixed(0)}秒 / イベント ${result.eventCount}件</p>
      ${result.lostDrops ? `<p class="lost">未確定ドロップ ${result.lostDrops}個と素材 ${result.lostMaterials} を失いました。</p>` : ''}
    </section>
    <section class="panel stack">
      <h2>戦闘分析</h2>
      <div class="analysis-grid">
        <div class="stat"><b>与ダメージ</b><span>${Math.round(a.totalDamageByParty)}</span></div>
        <div class="stat"><b>被ダメージ</b><span>${Math.round(a.totalDamageByEnemies)}</span></div>
        <div class="stat"><b>AP消費 / 獲得</b><span>${a.apSpent} / ${a.apGained}</span></div>
        <div class="stat"><b>AP不発</b><span>${a.apFizzles}回</span></div>
        <div class="stat"><b>連鎖回数</b><span>${a.chainCount}</span></div>
        <div class="stat"><b>最大連鎖イベント</b><span>${a.maxChainEvents}</span></div>
        <div class="stat"><b>召喚ダメージ</b><span>${Math.round(a.summonDamage)}</span></div>
        <div class="stat"><b>状態異常ダメージ</b><span>${Math.round(a.statusDamage)}</span></div>
      </div>
      <h3>ユニット別ダメージ</h3>
      ${topEntries(a.damageByUnit, nameOfUnit)}
      <h3>リンク別ダメージ（寄与）</h3>
      ${topEntries(a.damageByLink, (id) => linkNames.get(id) ?? nameOfUnit(id))}
      <h3>トリガー発動回数</h3>
      ${topEntries(a.triggerActivations, (id) => linkNames.get(id) ?? id)}
      <h3>効果実行回数</h3>
      ${topEntries(a.effectExecutions, (id) => id)}
      <h3>回復・シールド寄与</h3>
      ${topEntries(a.healingByUnit, (id) => `${nameOfUnit(id)} 回復`)}
      ${topEntries(a.shieldByUnit, (id) => `${nameOfUnit(id)} シールド`)}
      ${Object.keys(a.chainStopReasons).length ? `<p class="muted">連鎖停止理由: ${esc(Object.entries(a.chainStopReasons).map(([k, v]) => `${k} x${v}`).join(' / '))}</p>` : ''}
    </section>
    <section class="stack">
      <h2>確定したドロップ</h2>
      ${result.confirmedDrops.length
        ? result.confirmedDrops.map((item) => `<div>${this.itemCard(item)}<p class="muted">鑑定: ${verdict(item)}</p></div>`).join('')
        : '<section class="panel"><p>今回はドロップがありませんでした。</p></section>'}
      <button class="primary" data-action="tab" data-screen="build">ビルドを直す</button>
      <div class="row">
        <button data-action="tab" data-screen="bag">所持品を見る</button>
        <button data-action="sortie">もう一度出撃</button>
      </div>
      <button data-action="tab" data-screen="base">拠点へ戻る</button>
    </section>`;
  }

  private startRun(): void {
    this.runBuild = deriveBuild(this.profile);
    const seed = Math.floor(Math.random() * 2 ** 31);
    this.run = createRun(
      this.runBuild, this.profile.progress.ground, this.profile.progress.layer,
      seed, this.profile.metaPresetId ?? 'meta-chain',
    );
    this.speed = 2;
    this.paused = false;
    this.confirmRetreat = false;
    this.resultApplied = false;
    this.lastWave = 1;
    this.screen = 'battle';
    this.render();
    this.toast('Wave 1開始。ATBが満ちたユニットから行動します');
  }

  private applyResult(): void {
    if (!this.run?.result || this.resultApplied) return;
    this.resultApplied = true;
    const result = this.run.result;
    let profile = addConfirmedItems(this.profile, result.confirmedDrops, result.materials);
    if (result.outcome === 'victory') {
      const nextLayer = Math.min(5, profile.progress.layer + 1);
      profile = {
        ...profile,
        progress: {
          ...profile.progress,
          bestLayer: Math.max(profile.progress.bestLayer, nextLayer),
          layer: nextLayer,
        },
      };
    }
    this.setProfile(profile);
    this.autosaver.flush(profile);
  }

  private finishBattleUi(): void {
    this.applyResult();
    this.screen = 'result';
    this.render();
  }

  private startBattleLoop(): void {
    if (!this.run) return;
    const root = this.root.querySelector<HTMLElement>('#battle-root');
    if (!root) return;
    root.innerHTML = this.battleRootHtml();
    this.lastTs = performance.now();
    this.lastDomUpdate = 0;
    const frame = (ts: number) => {
      if (this.screen !== 'battle' || !this.run) return;
      const elapsed = Math.min(0.1, (ts - this.lastTs) / 1000);
      this.lastTs = ts;
      if (!this.paused && this.run.phase === 'fighting') {
        // 演出速度はシミュレーションの進み方だけを変え、結果は変えない
        let remaining = elapsed * this.speed;
        while (remaining > 0 && this.run.phase === 'fighting') {
          const chunk = Math.min(0.25, remaining);
          stepRun(this.run, chunk);
          remaining -= chunk;
        }
        if (this.run.battle.wave !== this.lastWave) {
          this.lastWave = this.run.battle.wave;
          this.toast(`Wave ${this.lastWave}開始。ドロップは確定済みです`);
        }
        if ((this.run.phase as string) === 'finished') {
          this.finishBattleUi();
          return;
        }
      }
      if (ts - this.lastDomUpdate > 90) {
        this.lastDomUpdate = ts;
        const el = this.root.querySelector<HTMLElement>('#battle-root');
        if (el) {
          const logEl = el.querySelector<HTMLElement>('.battle-log');
          const scrollTop = logEl?.scrollTop ?? 0;
          el.innerHTML = this.battleRootHtml();
          const nextLog = el.querySelector<HTMLElement>('.battle-log');
          if (nextLog) nextLog.scrollTop = scrollTop;
        }
      }
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  private parseSlot(value: string): SlotRef {
    if (value === 'main') return { kind: 'main' };
    return { kind: 'skill', index: Number(value.replace('skill', '')) };
  }

  private onClick(ev: Event): void {
    const target = (ev.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    switch (action) {
      case 'tab': {
        const screen = target.dataset.screen as Screen;
        if (screen === 'battle' && this.run?.phase === 'finished') this.run = null;
        this.screen = screen;
        this.confirmSalvageId = null;
        this.render();
        break;
      }
      case 'layer': {
        const layer = Number(target.dataset.layer);
        this.setProfile({ ...this.profile, progress: { ...this.profile.progress, layer } });
        this.render();
        break;
      }
      case 'sortie': this.startRun(); break;
      case 'slot-main':
        this.selectedSlot = { kind: 'main' };
        this.screen = 'candidate';
        this.render();
        break;
      case 'slot':
        this.selectedSlot = this.parseSlot(target.dataset.slot!);
        this.screen = 'candidate';
        this.render();
        break;
      case 'candidate':
        this.candidateId = target.dataset.id!;
        this.compareReturn = 'candidate';
        this.screen = 'compare';
        this.render();
        break;
      case 'back-build': this.screen = 'build'; this.render(); break;
      case 'back-compare': this.screen = this.compareReturn; this.render(); break;
      case 'equip': {
        if (!this.candidateId) break;
        const result = equipItem(this.profile, this.selectedSlot, this.candidateId);
        if (!result.ok) { this.toast(result.error); break; }
        this.setProfile(result.profile);
        this.screen = 'build';
        this.render();
        this.toast(`${slotLabel(this.selectedSlot)}に装備した。戦闘で変化を確認して`);
        break;
      }
      case 'unequip': {
        const result = unequipItem(this.profile, this.selectedSlot);
        if (!result.ok) { this.toast(result.error); break; }
        this.setProfile(result.profile);
        this.screen = 'build';
        this.render();
        this.toast(`${slotLabel(this.selectedSlot)}を空にした`);
        break;
      }
      case 'bag-kind':
        this.bagKind = target.dataset.kind as 'main' | 'skill';
        this.selectedBagId = null;
        this.selectedBundleKey = null;
        this.confirmSalvageId = null;
        this.render();
        break;
      case 'bag-bundle': {
        const key = target.dataset.key!;
        this.selectedBundleKey = this.selectedBundleKey === key ? null : key;
        this.confirmSalvageId = null;
        this.render();
        break;
      }
      case 'bag-item':
        this.selectedBagId = target.dataset.id!;
        this.confirmSalvageId = null;
        if (this.profile.items[this.selectedBagId]?.isNew) {
          const next = structuredClone(this.profile);
          next.items[this.selectedBagId].isNew = false;
          this.setProfile(next);
        }
        this.render();
        break;
      case 'bag-equip-slot':
        if (!this.selectedBagId) break;
        this.selectedSlot = this.parseSlot(target.dataset.slot!);
        this.candidateId = this.selectedBagId;
        this.compareReturn = 'bag';
        this.screen = 'compare';
        this.render();
        break;
      case 'toggle-lock': {
        const result = toggleLock(this.profile, target.dataset.id!);
        if (!result.ok) { this.toast(result.error); break; }
        this.setProfile(result.profile);
        this.render();
        this.toast(result.profile.items[target.dataset.id!].locked ? '保護した' : '保護を外した');
        break;
      }
      case 'salvage':
        this.confirmSalvageId = target.dataset.id!;
        this.render();
        break;
      case 'salvage-confirm': {
        const result = salvageItem(this.profile, target.dataset.id!);
        if (!result.ok) { this.toast(result.error); break; }
        this.setProfile(result.profile);
        this.undoSalvage = result.removed && result.gained ? { item: result.removed, gained: result.gained } : null;
        this.selectedBagId = null;
        this.confirmSalvageId = null;
        this.render();
        this.toast(`素材化した。素材 +${result.gained}`);
        break;
      }
      case 'undo-salvage': {
        if (!this.undoSalvage) break;
        const result = restoreSalvaged(this.profile, this.undoSalvage.item, this.undoSalvage.gained);
        if (!result.ok) { this.toast(result.error); break; }
        this.setProfile(result.profile);
        this.undoSalvage = null;
        this.render();
        this.toast('素材化を取り消した');
        break;
      }
      case 'pause':
        this.paused = !this.paused;
        this.render();
        break;
      case 'speed':
        this.speed = this.speed >= 4 ? 1 : this.speed * 2;
        this.render();
        break;
      case 'retreat':
        this.confirmRetreat = true;
        this.render();
        break;
      case 'retreat-confirm':
        if (this.run) {
          retreatRun(this.run);
          this.finishBattleUi();
        }
        break;
      case 'meta-preset': {
        const id = target.dataset.id!;
        this.setProfile({ ...this.profile, metaPresetId: id });
        this.render();
        this.toast('メタルールを変更した。容量を確認して');
        break;
      }
      case 'log-mode':
        this.logMode = this.logMode === 'important' ? 'all' : 'important';
        this.render();
        break;
      case 'initialize-corrupt':
        this.profile = initializeAfterCorrupt(this.storage);
        this.screen = 'base';
        this.render();
        this.toast('初期化して始めた。退避データは残っている');
        break;
    }
  }
}
