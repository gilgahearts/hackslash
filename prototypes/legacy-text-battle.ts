import "./style.css";

type Rarity = "common" | "rare" | "rule";

type Mod =
  | { kind: "overkill_chain"; spread: number; falloff: number } // 余剰ダメージが連鎖
  | { kind: "crit_add_chain"; bonus: number } // クリ時に連鎖回数+X（気持ちよさ）
  | { kind: "heal_to_barrier"; ratio: number } // 回復がバリア化
  | { kind: "self_poison_on_hit"; dmg: number } // デメリット：攻撃のたび自傷
  | { kind: "execute"; threshold: number }; // 敵HPが一定以下なら即死

type Item = {
  name: string;
  rarity: Rarity;
  power: number; // 共通の“強さ”指標（雑でOK）
  mods: Mod[];
  note?: string;
};

type Player = {
  hp: number;
  maxHp: number;
  atk: number;
  crit: number; // 0..1
  barrier: number;
  regen: number; // tickごと回復
  items: Item[];
};

type Enemy = {
  name: string;
  hp: number;
  maxHp: number;
  atk: number;
  tags: ("swarm" | "armored" | "splitter")[];
};

type Scene = "explore" | "fight" | "loot" | "gameover";

const TICK = 0.5; // 自動進行の刻み（秒）
const LOG_LIMIT = 120;

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("#app not found");

app.innerHTML = `
  <div class="wrap">
    <div class="header">
      <div id="stats" class="panel"></div>
      <div id="actions" class="panel"></div>
    </div>
    <div id="log" class="log" aria-live="polite"></div>
  </div>
`;

const statsEl = document.querySelector<HTMLDivElement>("#stats")!;
const actionsEl = document.querySelector<HTMLDivElement>("#actions")!;
const logEl = document.querySelector<HTMLDivElement>("#log")!;

const state = {
  scene: "explore" as Scene,
  floor: 1,
  room: 1,
  wave: 1,
  // 戦闘
  enemy: null as Enemy | null,
  tickAcc: 0,
  auto: true, // fight中は自動進行がデフォ
  // 戦利品
  loot: [] as Item[],
  // 指標
  lastKPS: 0,
  lastChains: 0,
  chainsThisFight: 0,
  killsThisRoom: 0,
  // プレイヤー
  player: {
    hp: 80,
    maxHp: 80,
    atk: 10,
    crit: 0.12,
    barrier: 0,
    regen: 0,
    items: [] as Item[],
  } satisfies Player,
};

function pushLog(line: string) {
  const div = document.createElement("div");
  div.textContent = line;
  logEl.prepend(div);
  while (logEl.childElementCount > LOG_LIMIT) {
    logEl.removeChild(logEl.lastElementChild!);
  }
}

function clamp(n: number, a: number, b: number) {
  return Math.min(b, Math.max(a, n));
}

function rng(min: number, max: number) {
  return min + Math.random() * (max - min);
}

function sumMods<T extends Mod["kind"]>(
  kind: T,
  pick: (m: Extract<Mod, { kind: T }>) => number,
) {
  return state.player.items
    .flatMap((it) => it.mods)
    .filter((m): m is Extract<Mod, { kind: T }> => m.kind === kind)
    .reduce((a, m) => a + pick(m), 0);
}

function hasMod<K extends Mod["kind"]>(kind: K) {
  return state.player.items.some((it) => it.mods.some((m) => m.kind === kind));
}

let renderPending = false;

function scheduleRender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    renderPending = false;
    render();
  });
}

function render() {
  const p = state.player;
  const hpRatio = clamp(p.hp / p.maxHp, 0, 1);
  const bar = Math.floor(hpRatio * 18);
  const hpBar = "█".repeat(bar) + "░".repeat(18 - bar);

  statsEl.innerHTML = `
    <div class="h">F${state.floor} / ROOM ${state.room} / W${state.wave}</div>
    <div class="mono">HP ${hpBar} ${Math.ceil(p.hp)}/${p.maxHp}${p.barrier > 0 ? ` +B${Math.ceil(p.barrier)}` : ""}</div>
    <div>ATK ${p.atk} / CRIT ${(p.crit * 100).toFixed(0)}% / REGEN ${p.regen.toFixed(1)}/tick</div>
    <div>ITEMS ${p.items.length}（RULE ${p.items.filter(i=>i.rarity==="rule").length}）</div>
    <hr/>
    <div class="small">
      ${p.items.slice(0, 8).map(it => `<div class="item ${it.rarity}">• ${it.name}</div>`).join("")}
      ${p.items.length > 8 ? `<div>…</div>` : ``}
    </div>
  `;

  if (state.scene === "explore") {
    actionsEl.innerHTML = `
      <div class="h">次の部屋</div>
      <button data-act="fight">敵の群れ</button>
      <button data-act="chest">宝箱</button>
      <button data-act="rest">休息</button>
      <button data-act="shop">商人（簡易）</button>
      <div class="tip">戦闘は自動で進行。必要なら停止もできます。</div>
    `;
  }

  if (state.scene === "fight") {
    const e = state.enemy!;
    actionsEl.innerHTML = `
      <div class="h">戦闘</div>
      <div>${e.name} HP ${Math.ceil(e.hp)}/${e.maxHp} ${e.tags.length ? `(${e.tags.join(",")})` : ""}</div>
      <div class="small">Chains: ${state.chainsThisFight}</div>
      <div class="row">
        <button data-act="toggle-auto">${state.auto ? "自動：ON" : "自動：OFF"}</button>
        <button data-act="tick">+1 tick</button>
      </div>
      <button data-act="escape">撤退（HP半減）</button>
    `;
  }

  if (state.scene === "loot") {
    actionsEl.innerHTML = `
      <div class="h">戦利品（1つ選ぶ）</div>
      ${state.loot
        .map(
          (it, i) => `
          <button data-act="pick" data-i="${i}">
            <div class="row">
              <b>${it.name}</b>
              <span class="tag ${it.rarity}">${it.rarity}</span>
            </div>
            <div class="small">power ${it.power} / mods ${it.mods.length}${it.note ? ` / ${it.note}` : ""}</div>
          </button>
        `,
        )
        .join("")}
      <button data-act="skip">スキップ</button>
    `;
  }

  if (state.scene === "gameover") {
    actionsEl.innerHTML = `
      <div class="h">GAME OVER</div>
      <button data-act="restart">最初から</button>
    `;
  }
}

function enemyTemplate(): Enemy {
  // ルームが進むほど硬く・痛く
  const baseHp = 28 + state.floor * 10 + state.wave * 6;
  const baseAtk = 7 + state.floor * 2 + Math.floor(state.wave * 0.7);
  const roll = Math.random();

  if (roll < 0.25) {
    // swarm：柔いがKPS稼ぎ
    return {
      name: `群れ`,
      hp: Math.floor(baseHp * 0.75),
      maxHp: Math.floor(baseHp * 0.75),
      atk: Math.floor(baseAtk * 0.8),
      tags: ["swarm"],
    };
  }
  if (roll < 0.45) {
    // armored：硬い（ビルド要求）
    return {
      name: `装甲兵`,
      hp: Math.floor(baseHp * 1.25),
      maxHp: Math.floor(baseHp * 1.25),
      atk: Math.floor(baseAtk * 1.0),
      tags: ["armored"],
    };
  }
  if (roll < 0.55) {
    // splitter：倒すと追加戦闘（テキストでも分裂感）
    return {
      name: `分裂体`,
      hp: Math.floor(baseHp * 0.95),
      maxHp: Math.floor(baseHp * 0.95),
      atk: Math.floor(baseAtk * 0.9),
      tags: ["splitter"],
    };
  }
  return { name: `敵の一団`, hp: baseHp, maxHp: baseHp, atk: baseAtk, tags: [] };
}

function startFight() {
  state.scene = "fight";
  state.enemy = enemyTemplate();
  state.tickAcc = 0;
  state.auto = true;
  state.chainsThisFight = 0;
  pushLog(`敵が現れた：${state.enemy.name}`);
  scheduleRender();
}

function rollLoot(): Item[] {
  // 3択：たまにRULE確定枠
  const forceRule = Math.random() < 0.18;
  const choices: Item[] = [];

  const mk = (name: string, rarity: Rarity, power: number, mods: Mod[], note?: string): Item => ({
    name,
    rarity,
    power: Math.floor(power),
    mods,
    note,
  });

  const commonPool: (() => Item)[] = [
    () => mk("研ぎ澄まされた刃", "common", rng(6, 10), []),
    () => mk("軽量グリップ", "common", rng(5, 9), []),
    () => mk("小さな護符", "common", rng(4, 8), []),
  ];

  const rarePool: (() => Item)[] = [
    () => mk("狩人の指輪", "rare", rng(8, 12), [{ kind: "crit_add_chain", bonus: 1 }], "CRITで連鎖+1"),
    () => mk("生命触媒", "rare", rng(7, 11), [{ kind: "heal_to_barrier", ratio: 1.0 }], "休息がバリア化"),
    () => mk("処刑者の刻印", "rare", rng(9, 13), [{ kind: "execute", threshold: 0.18 }], "HP18%以下を即死"),
    () => mk("禁忌の契約", "rare", rng(12, 16), [{ kind: "self_poison_on_hit", dmg: 2 }], "攻撃のたび自傷"),
  ];

  const rulePool: (() => Item)[] = [
    () => mk("【ルール】余剰ダメージが伝播", "rule", rng(10, 14), [{ kind: "overkill_chain", spread: 2, falloff: 0.7 }], "オーバーキルが連鎖"),
    () => mk("【ルール】伝播が1回増える", "rule", rng(9, 13), [{ kind: "overkill_chain", spread: 3, falloff: 0.62 }], "連鎖深度+"),
  ];

  while (choices.length < 3) {
    const r = Math.random();
    if (r < 0.55) choices.push(commonPool[(Math.random() * commonPool.length) | 0]());
    else choices.push(rarePool[(Math.random() * rarePool.length) | 0]());
  }

  if (forceRule) choices[0] = rulePool[(Math.random() * rulePool.length) | 0]();
  return choices;
}

function applyItem(item: Item) {
  const p = state.player;

  // 数値は小さめに、modsが主役
  p.atk += Math.floor(item.power * 0.6);
  p.maxHp += item.rarity === "common" ? 0 : item.rarity === "rare" ? 4 : 2;
  p.hp = Math.min(p.maxHp, p.hp + (item.rarity === "rare" ? 6 : 0));
  p.crit = clamp(p.crit + (item.rarity === "common" ? 0.01 : 0.02), 0, 0.65);

  // regen：commonでちょい伸びる
  if (item.rarity === "common" && Math.random() < 0.33) p.regen += 0.3;

  p.items.push(item);
  pushLog(`装備：${item.name}`);
  scheduleRender();
}

function rest() {
  const p = state.player;
  const heal = Math.min(p.maxHp - p.hp, 16 + state.floor * 2);
  p.hp += heal;
  const ratio = sumMods("heal_to_barrier", (m) => m.ratio);
  if (ratio > 0) p.barrier += heal * ratio;
  pushLog(`休息：+${heal}${ratio > 0 ? "（バリア生成）" : ""}`);
  scheduleRender();
}

function shop() {
  // “商人”は簡易：HP回復か、レア抽選
  state.scene = "loot";
  const a: Item = { name: "商人の手当", rarity: "common", power: 0, mods: [], note: "HPを25回復" };
  const b: Item = { name: "商人のレア箱", rarity: "rare", power: 12, mods: [{ kind: "crit_add_chain", bonus: 1 }], note: "CRITで連鎖+1" };
  const c: Item = { name: "怪しい巻物", rarity: "rare", power: 14, mods: [{ kind: "self_poison_on_hit", dmg: 3 }], note: "強いが自傷" };
  state.loot = [a, b, c];
  pushLog("商人：取引だ。");
  scheduleRender();
}

function openChest() {
  state.scene = "loot";
  state.loot = rollLoot();
  pushLog("宝箱を開けた！");
  scheduleRender();
}

function escapeFight() {
  const p = state.player;
  p.hp = Math.max(1, Math.floor(p.hp * 0.5));
  state.scene = "explore";
  state.enemy = null;
  pushLog("撤退した（HP半減）");
  scheduleRender();
}

function playerAttack(): { dmg: number; overkill: number; crit: boolean; executed: boolean } {
  const p = state.player;
  const e = state.enemy!;
  const crit = Math.random() < p.crit;
  const chainBonus = sumMods("crit_add_chain", (m) => m.bonus);
  const base = p.atk + (crit ? 5 + chainBonus : 0);

  // execute
  const threshold = sumMods("execute", (m) => m.threshold);
  const executed = threshold > 0 && e.hp / e.maxHp <= threshold;
  const dmg = executed ? e.hp + 999 : base;

  e.hp -= dmg;
  const overkill = Math.max(0, -e.hp);
  return { dmg, overkill, crit, executed };
}

function enemyAttack(): number {
  const p = state.player;
  const e = state.enemy!;
  let incoming = e.atk;

  // armoredは少し貫通（テキストでも差を出す）
  if (e.tags.includes("armored")) incoming += 2;

  // barrierが先
  if (p.barrier > 0) {
    const used = Math.min(p.barrier, incoming);
    p.barrier -= used;
    incoming -= used;
  }
  if (incoming > 0) p.hp -= incoming;
  return e.atk;
}

function applySelfPoisonOnHit() {
  const dmg = sumMods("self_poison_on_hit", (m) => m.dmg);
  if (dmg <= 0) return;
  state.player.hp -= dmg;
  pushLog(`反動ダメージ -${dmg}`);
}

function resolveOverkillChain(overkill: number) {
  // 余剰ダメージ連鎖：テキストなので「追加ヒット回数」に変換する
  const spread = sumMods("overkill_chain", (m) => m.spread);
  const fall = sumMods("overkill_chain", (m) => 1 - m.falloff); // 表示用
  const falloff = state.player.items
    .flatMap((it) => it.mods)
    .find((m): m is Extract<Mod, { kind: "overkill_chain" }> => m.kind === "overkill_chain")?.falloff;

  if (spread <= 0 || overkill <= 0 || !falloff) return;

  let power = overkill;
  for (let i = 0; i < spread; i++) {
    state.chainsThisFight += 1;
    const extra = Math.max(1, Math.floor(power * rng(0.35, 0.6)));
    power = Math.floor(power * falloff);
    // “敵の群れ”なので追加ダメージは敵HPに入れる
    state.enemy!.hp -= extra;
    pushLog(`CHAIN! 追加ダメージ -${extra}`);
    if (state.enemy!.hp <= 0) break;
  }

  if (fall > 0) state.lastChains = state.chainsThisFight;
}

function fightTick() {
  const p = state.player;
  const e = state.enemy!;
  // regen
  if (p.regen > 0) {
    const heal = Math.min(p.maxHp - p.hp, p.regen);
    if (heal > 0) p.hp += heal;
  }

  // プレイヤー攻撃
  const { dmg, overkill, crit, executed } = playerAttack();
  pushLog(`攻撃 ${executed ? "EXECUTE!" : crit ? "CRIT!" : ""} -${Math.floor(dmg)}`);
  applySelfPoisonOnHit();

  if (overkill > 0) resolveOverkillChain(overkill);

  // 勝利
  if (e.hp <= 0) {
    state.killsThisRoom += 1;
    // splitterはもう1回戦闘が発生
    if (e.tags.includes("splitter") && Math.random() < 0.55) {
      state.enemy = { ...enemyTemplate(), name: "分裂片", tags: ["swarm"] };
      pushLog("分裂した！ 追加の戦闘。");
      return;
    }
    // 戦利品へ
    state.scene = "loot";
    state.loot = rollLoot();
    state.lastKPS = state.killsThisRoom / Math.max(1, state.room);
    state.wave += 1;
    if (state.wave % 5 === 0) state.floor += 1;
    pushLog("勝利！ 戦利品が落ちた。");
    return;
  }

  // 敵の反撃
  const raw = enemyAttack();
  pushLog(`被弾 -${raw}`);

  // 死亡
  if (p.hp <= 0) {
    state.scene = "gameover";
    pushLog("倒れた……");
  }

  scheduleRender();
}

function restart() {
  state.scene = "explore";
  state.floor = 1;
  state.room = 1;
  state.wave = 1;
  state.enemy = null;
  state.loot = [];
  state.tickAcc = 0;
  state.auto = true;
  state.chainsThisFight = 0;
  state.killsThisRoom = 0;
  state.player = { hp: 80, maxHp: 80, atk: 10, crit: 0.12, barrier: 0, regen: 0, items: [] };
  pushLog("再開！");
  scheduleRender();
}

let pointerHandled = false;

function handleActionEvent(ev: Event) {
  const t = ev.target as HTMLElement;
  const btn = t.closest<HTMLButtonElement>("button[data-act]");
  if (!btn) return;
  const act = btn.dataset.act!;

  if (state.scene === "explore") {
    if (act === "fight") startFight();
    if (act === "chest") openChest();
    if (act === "rest") rest();
    if (act === "shop") shop();
    state.room += 1;
    return;
  }

  if (state.scene === "fight") {
    if (act === "toggle-auto") state.auto = !state.auto;
    if (act === "tick") fightTick();
    if (act === "escape") escapeFight();
    scheduleRender();
    return;
  }

  if (state.scene === "loot") {
    if (act === "pick") {
      const i = Number((btn as HTMLButtonElement).dataset.i);
      const item = state.loot[i];
      if (item) {
        if (item.name === "商人の手当") {
          const heal = Math.min(state.player.maxHp - state.player.hp, 25);
          state.player.hp += heal;
          pushLog(`商人の手当：+${heal}`);
        } else {
          applyItem(item);
        }
      }
      state.scene = "explore";
    }
    if (act === "skip") state.scene = "explore";
    scheduleRender();
    return;
  }

  if (state.scene === "gameover") {
    if (act === "restart") restart();
    scheduleRender();
  }
}

actionsEl.addEventListener("pointerdown", (ev) => {
  const t = ev.target as HTMLElement;
  if (!t.closest("button[data-act]")) return;
  pointerHandled = true;
  handleActionEvent(ev);
});

actionsEl.addEventListener("click", (ev) => {
  if (pointerHandled) {
    pointerHandled = false;
    return;
  }
  handleActionEvent(ev);
});

pushLog("テキストハクスラ：自動ティック戦闘（0.5秒）");
scheduleRender();
setInterval(() => {
  if (state.scene !== "fight" || !state.auto) return;
  fightTick();
}, TICK * 1000);
