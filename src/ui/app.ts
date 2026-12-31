import { APPENDIX_DEFS, ENEMY_DEFS, defOf, type AttackShape } from '../data/definitions';
import {
  addConfirmedItems, compareEquip, deriveBuild, effectLines, equipItem, equippedIds,
  itemName, restoreSalvaged, salvageItem, slotItemId, slotLabel, toggleLock, unequipItem,
  type BuildStats, type ItemInstance, type ProfileState, type SlotRef,
} from '../domain/items';
import { ARENA_SIZE, createRun, retreatRun, stepRun, type BattleEvent, type RunState } from '../battle/engine';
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
  private confirmSalvageId: string | null = null;
  private undoSalvage: { item: ItemInstance; gained: number } | null = null;
  private toastText = '';
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private run: RunState | null = null;
  private runBuild: BuildStats | null = null;
  private speed = 1;
  private paused = false;
  private confirmRetreat = false;
  private raf = 0;
  private lastTs = 0;
  private accumulator = 0;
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
      <p class="muted">${esc(build.chainDescription.join(' → '))}</p>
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
      <p class="muted">出撃は3Wave。Waveを終えるとドロップが確定し、ボスを倒すと全て確定します。倒れると未確定ドロップを失います。</p>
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
      <p class="muted">${esc(build.chainDescription.join(' → '))}</p>
      ${shapeDiagram(build.mainDef.shape, build.mainDef.color)}
      ${this.axesHtml(build)}
      <p class="muted">威力 ${Math.round(build.damage)} / 射程 ${Math.round(build.range)} / 間隔 ${build.cooldown.toFixed(2)}秒 / 連鎖 ${build.chainCount}回 / 被ダメージ軽減 ${Math.round(build.shieldReduction * 100)}%</p>
    </section>
    <section class="stack">
      ${this.itemCard(mainItem, { label: 'メイン枠', action: 'slot-main', chevron: true, main: true })}
      <div class="grid2">${skillSlots}</div>
      <p class="muted">枠をタップすると候補が出ます。候補を選ぶと、現在との比較を見てから装備できます。</p>
    </section>`;
  }

  private candidateHtml(): string {
    const slot = this.selectedSlot;
    const currentId = slotItemId(this.profile, slot);
    const candidates = this.profile.bag
      .map((id) => this.profile.items[id])
      .filter((item) => item.kind === slot.kind)
      .sort((a, b) => Number(b.isNew) - Number(a.isNew));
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

  private bagHtml(): string {
    const equipped = new Set(equippedIds(this.profile));
    const items = Object.values(this.profile.items)
      .filter((item) => item.kind === this.bagKind)
      .sort((a, b) => Number(equipped.has(b.id)) - Number(equipped.has(a.id)) || Number(b.isNew) - Number(a.isNew));
    const selected = this.selectedBagId ? this.profile.items[this.selectedBagId] : null;
    return `
    <section class="panel stack">
      <h2>所持品</h2>
      <div class="filter-bar">
        <button data-action="bag-kind" data-kind="main" class="${this.bagKind === 'main' ? 'on' : ''}">メイン</button>
        <button data-action="bag-kind" data-kind="skill" class="${this.bagKind === 'skill' ? 'on' : ''}">スキル</button>
      </div>
      <p class="muted">素材 ${this.profile.materials} / ${this.bagKind === 'main' ? 'メイン' : 'スキル'} ${items.length}個</p>
    </section>
    <section class="stack">
      ${items.map((item) => this.itemCard(item, { action: 'bag-item', chevron: true })).join('') || '<section class="panel"><p>まだありません。</p></section>'}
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
      return `<section class="panel stack">
        <h2>出撃</h2>
        <p>${esc(p.ground)} ${p.layer}層。3Wave、最後はボスです。</p>
        <p class="muted">現在のビルド: ${esc(build.chainDescription.join(' → '))}</p>
        ${this.axesHtml(build)}
        <button class="primary" data-action="sortie">出撃する</button>
        <button data-action="tab" data-screen="build">ビルドを直す</button>
      </section>`;
    }
    return `
    <div class="battle-hud">
      <div class="stat"><b>Wave</b><span id="hud-wave">1</span></div>
      <div class="stat"><b>残り敵</b><span id="hud-enemies">0</span></div>
      <div class="stat"><b>撃破</b><span id="hud-kills">0</span></div>
      <div class="stat"><b>連鎖</b><span id="hud-chain">0</span></div>
    </div>
    <section class="panel stack" style="padding:12px">
      <div class="row" style="align-items:center"><b style="flex:0 0 auto">HP</b><div class="hp-bar" style="flex:1"><i id="hud-hp" style="width:100%"></i></div><span id="hud-hp-num"></span></div>
      <canvas id="arena" class="arena" width="${ARENA_SIZE}" height="${ARENA_SIZE}"></canvas>
      <div class="row" style="align-items:center"><b style="flex:0 0 auto">特殊</b><div class="gauge-bar" style="flex:1"><i id="hud-gauge" style="width:0%"></i></div><span id="hud-pending" class="muted"></span></div>
      <div class="battle-controls">
        <button data-action="pause">${this.paused ? '再開' : '一時停止'}</button>
        <button data-action="speed">速度 x${this.speed}</button>
        ${this.confirmRetreat
          ? '<button class="danger" data-action="retreat-confirm">本当に撤退する</button>'
          : '<button data-action="retreat">撤退</button>'}
      </div>
      ${this.confirmRetreat ? '<p class="muted">撤退すると未確定ドロップも確定して持ち帰れます。</p>' : ''}
    </section>`;
  }

  private resultHtml(): string {
    const result = this.run?.result;
    if (!result) return '<section class="panel"><p>結果がありません。</p></section>';
    const outcome = result.outcome === 'victory' ? 'ボス撃破' : result.outcome === 'defeat' ? '倒れた' : '撤退した';
    const verdict = (item: ItemInstance): string => {
      if (item.rarity === 'SR' || item.rarity === 'SSR' || item.rarity === 'L') return '更新候補';
      const sameCount = Object.values(this.profile.items).filter((i) => i.defId === item.defId).length;
      return sameCount <= 1 ? '次ビルド候補' : '素材候補';
    };
    const topTaken = Object.entries(result.damageTakenByRole).sort((a, b) => b[1] - a[1])[0];
    return `
    <section class="panel result-hero stack">
      <div class="outcome">${outcome}</div>
      <p>Wave ${result.wave} / 撃破 ${result.kills} / 最大連鎖 ${result.maxChain} / 素材 +${result.materials}</p>
      ${result.lostDrops ? `<p class="lost">未確定ドロップ ${result.lostDrops}個と素材 ${result.lostMaterials} を失いました。</p>` : ''}
      ${result.outcome === 'defeat' && topTaken ? `<p class="muted">事実: 最も受けた攻撃は${esc(ENEMY_DEFS[topTaken[0] as keyof typeof ENEMY_DEFS]?.name ?? topTaken[0])}からでした。対策は推定です。守りの羽根や範囲・連鎖で編成を崩す構成を試す価値があります。</p>` : ''}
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
    const { run } = createRun(this.runBuild, this.profile.progress.ground, this.profile.progress.layer, seed);
    this.run = run;
    this.speed = 1;
    this.paused = false;
    this.confirmRetreat = false;
    this.resultApplied = false;
    this.screen = 'battle';
    this.render();
    this.toast(`Wave 1開始。敵${run.enemies.length}体`);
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

  private handleEvents(events: BattleEvent[]): void {
    for (const event of events) {
      if (event.type === 'checkpoint') this.toast(`チェックポイント確定。ドロップ${event.drops}個、素材${event.materials}`);
      else if (event.type === 'drop' && ['SR', 'SSR', 'L'].includes(event.item.rarity)) this.toast(`${event.item.rarity} ${itemName(event.item)}を拾った（未確定）`);
      else if (event.type === 'special') this.toast(`特殊攻撃: ${event.name}`);
      else if (event.type === 'wave' && event.wave > 1) this.toast(`Wave ${event.wave}開始。敵${event.enemies}体`);
      else if (event.type === 'finished') {
        this.applyResult();
        this.screen = 'result';
        this.render();
      }
    }
  }

  private startBattleLoop(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>('#arena');
    if (!canvas || !this.run || !this.runBuild) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssSize = canvas.clientWidth || 360;
    canvas.width = ARENA_SIZE;
    canvas.height = ARENA_SIZE;
    void dpr; void cssSize;
    this.lastTs = performance.now();
    this.accumulator = 0;
    const frame = (ts: number) => {
      if (this.screen !== 'battle' || !this.run || !this.runBuild) return;
      const elapsed = Math.min(0.1, (ts - this.lastTs) / 1000);
      this.lastTs = ts;
      if (!this.paused && this.run.phase === 'fighting') {
        this.accumulator += elapsed * this.speed;
        const step = 1 / 30;
        while (this.accumulator >= step) {
          const events = stepRun(this.run, this.runBuild, step);
          this.accumulator -= step;
          this.handleEvents(events);
          if (this.screen !== 'battle') return;
        }
      }
      this.drawBattle(ctx);
      this.updateHud();
      this.raf = requestAnimationFrame(frame);
    };
    this.drawBattle(ctx);
    this.updateHud();
    this.raf = requestAnimationFrame(frame);
  }

  private updateHud(): void {
    if (!this.run) return;
    const set = (id: string, text: string) => { const el = this.root.querySelector(id); if (el) el.textContent = text; };
    set('#hud-wave', `${this.run.wave} / 3`);
    set('#hud-enemies', String(this.run.enemies.length));
    set('#hud-kills', String(this.run.kills));
    set('#hud-chain', String(this.run.maxChain));
    set('#hud-hp-num', `${Math.max(0, Math.ceil(this.run.hero.hp))} / ${this.run.hero.maxHp}`);
    set('#hud-pending', `未確定 ${this.run.pendingDrops.length}個`);
    const hp = this.root.querySelector<HTMLElement>('#hud-hp');
    if (hp) hp.style.width = `${Math.max(0, (this.run.hero.hp / this.run.hero.maxHp) * 100)}%`;
    const gauge = this.root.querySelector<HTMLElement>('#hud-gauge');
    if (gauge) gauge.style.width = `${this.run.hero.gauge}%`;
  }

  private drawBattle(ctx: CanvasRenderingContext2D): void {
    if (!this.run || !this.runBuild) return;
    const run = this.run;
    ctx.clearRect(0, 0, ARENA_SIZE, ARENA_SIZE);
    ctx.fillStyle = '#0e2a33';
    ctx.fillRect(0, 0, ARENA_SIZE, ARENA_SIZE);
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= ARENA_SIZE; x += 72) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ARENA_SIZE); ctx.stroke(); }
    for (let y = 0; y <= ARENA_SIZE; y += 72) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(ARENA_SIZE, y); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(255,217,59,0.25)';
    ctx.beginPath(); ctx.arc(360, 360, 300, 0, Math.PI * 2); ctx.stroke();

    for (const fx of run.fx) {
      ctx.globalAlpha = Math.max(0, Math.min(1, fx.t * 2.4));
      if (fx.x2 !== undefined && fx.y2 !== undefined) {
        ctx.strokeStyle = fx.color; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(fx.x, fx.y); ctx.lineTo(fx.x2, fx.y2); ctx.stroke();
      } else if (fx.r) {
        ctx.strokeStyle = fx.color; ctx.fillStyle = fx.color; ctx.lineWidth = 4;
        if (fx.shape === 'fan') {
          ctx.globalAlpha *= 0.35;
          ctx.beginPath(); ctx.moveTo(fx.x, fx.y);
          ctx.arc(fx.x, fx.y, fx.r, (fx.angle ?? 0) - 1.25, (fx.angle ?? 0) + 1.25);
          ctx.closePath(); ctx.fill();
        } else {
          ctx.beginPath(); ctx.arc(fx.x, fx.y, fx.r, 0, Math.PI * 2); ctx.stroke();
        }
      } else if (fx.text) {
        ctx.fillStyle = fx.color;
        ctx.font = 'bold 17px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(fx.text, fx.x, fx.y);
      }
      ctx.globalAlpha = 1;
    }

    for (const e of run.enemies) {
      const def = ENEMY_DEFS[e.role];
      ctx.fillStyle = def.color;
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (def.shape === 'shield') {
        ctx.moveTo(e.x, e.y - e.radius);
        ctx.lineTo(e.x + e.radius, e.y - e.radius * 0.4);
        ctx.lineTo(e.x + e.radius * 0.7, e.y + e.radius);
        ctx.lineTo(e.x - e.radius * 0.7, e.y + e.radius);
        ctx.lineTo(e.x - e.radius, e.y - e.radius * 0.4);
        ctx.closePath();
      } else if (def.shape === 'triangle') {
        ctx.moveTo(e.x, e.y - e.radius);
        ctx.lineTo(e.x + e.radius, e.y + e.radius);
        ctx.lineTo(e.x - e.radius, e.y + e.radius);
        ctx.closePath();
      } else if (def.shape === 'crown') {
        ctx.arc(e.x, e.y, e.radius, 0, Math.PI * 2);
      } else {
        ctx.arc(e.x, e.y, e.radius, 0, Math.PI * 2);
      }
      ctx.fill(); ctx.stroke();
      if (def.shape === 'cross') {
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(e.x - 7, e.y); ctx.lineTo(e.x + 7, e.y);
        ctx.moveTo(e.x, e.y - 7); ctx.lineTo(e.x, e.y + 7);
        ctx.stroke();
      }
      if (def.shape === 'crown') {
        ctx.fillStyle = '#ffd93b';
        ctx.beginPath();
        ctx.moveTo(e.x - 16, e.y - e.radius - 4);
        ctx.lineTo(e.x - 8, e.y - e.radius - 16);
        ctx.lineTo(e.x, e.y - e.radius - 5);
        ctx.lineTo(e.x + 8, e.y - e.radius - 16);
        ctx.lineTo(e.x + 16, e.y - e.radius - 4);
        ctx.closePath(); ctx.fill();
      }
      if (e.telegraphT > 0) {
        ctx.strokeStyle = 'rgba(239,68,68,0.8)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 5]);
        ctx.beginPath(); ctx.moveTo(e.x, e.y); ctx.lineTo(run.hero.x, run.hero.y); ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(e.x - 20, e.y - e.radius - 12, 40, 5);
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(e.x - 20, e.y - e.radius - 12, 40 * Math.max(0, e.hp / e.maxHp), 5);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(def.name, e.x, e.y + 4);
    }

    ctx.fillStyle = this.runBuild.mainDef.color;
    for (const shot of run.shots) { ctx.beginPath(); ctx.arc(shot.x, shot.y, 6, 0, Math.PI * 2); ctx.fill(); }
    ctx.fillStyle = '#ef4444';
    for (const shot of run.enemyShots) { ctx.beginPath(); ctx.arc(shot.x, shot.y, 7, 0, Math.PI * 2); ctx.fill(); }

    const hero = run.hero;
    ctx.fillStyle = '#ffd93b';
    ctx.strokeStyle = '#c9920e';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(hero.x, hero.y, 25, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff3b0';
    ctx.beginPath(); ctx.ellipse(hero.x, hero.y + 8, 14, 11, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath(); ctx.arc(hero.x - 8, hero.y - 5, 4, 0, Math.PI * 2); ctx.arc(hero.x + 8, hero.y - 5, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f97316';
    ctx.beginPath();
    ctx.moveTo(hero.x - 6, hero.y + 2); ctx.lineTo(hero.x + 6, hero.y + 2); ctx.lineTo(hero.x, hero.y + 12);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = this.runBuild.mainDef.color;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(hero.x, hero.y);
    ctx.lineTo(hero.x + Math.cos(hero.face) * 40, hero.y + Math.sin(hero.face) * 40);
    ctx.stroke();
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
        this.confirmSalvageId = null;
        this.render();
        break;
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
        if (this.run) this.handleEvents(retreatRun(this.run));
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
