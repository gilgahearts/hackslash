// バランス検証: 複数ビルド・敵構成（層）・速度差・極端コンボ・処理負荷
// 実行: npx tsx scripts/simulate.ts
import { createInitialProfile, deriveBuild, equipItem, type ProfileState } from '../src/domain/items';
import { createRun, stepRun } from '../src/combat/run';
import { createBattle, runBattleToEnd } from '../src/combat/engine';
import { deriveBuildLinks } from '../src/combat/links';

interface Summary {
  label: string; runs: number; wins: number; avgTime: number;
  avgApSpent: number; avgFizzle: number; avgMaxDepth: number; avgEvents: number;
}

function simulate(label: string, profile: ProfileState, layer: number, meta: string, seeds = 12): Summary {
  const build = deriveBuild(profile);
  const derived = deriveBuildLinks(build, meta);
  if (derived.metaRules.length === 0) {
    throw new Error(`${label}: メタルールが容量不足で無効です（計測条件が誤っています）`);
  }
  let wins = 0, time = 0, ap = 0, fizzle = 0, depth = 0, events = 0;
  for (let i = 0; i < seeds; i++) {
    const run = createRun(build, '羽根草原', layer, 1000 + i * 37, meta);
    for (let t = 0; t < 500 && run.phase !== 'finished'; t += 0.5) stepRun(run, 0.5);
    if (run.result?.outcome === 'victory') wins += 1;
    time += run.battle.time;
    ap += run.battle.analysis.apSpent;
    fizzle += run.battle.analysis.apFizzles;
    depth += run.battle.analysis.maxChainDepth;
    events += run.battle.events.length;
  }
  return {
    label, runs: seeds, wins,
    avgTime: time / seeds, avgApSpent: ap / seeds,
    avgFizzle: fizzle / seeds, avgMaxDepth: depth / seeds, avgEvents: events / seeds,
  };
}

function withSkills(skillDefIds: string[]): ProfileState {
  // 所持品から指定スキルを探して装備する（なければ初期構成のまま）
  let profile = createInitialProfile();
  skillDefIds.forEach((defId, index) => {
    const candidate = profile.bag
      .map((id) => profile.items[id])
      .find((item) => item.kind === 'skill' && item.defId === defId);
    if (!candidate) throw new Error(`スキル ${defId} が所持品にありません`);
    if (candidate) {
      const result = equipItem(profile, { kind: 'skill', index }, candidate.id);
      if (result.ok) profile = result.profile;
    }
  });
  return profile;
}

const base = createInitialProfile();
const results: Summary[] = [
  simulate('初期ビルド(分裂+連鎖) meta-chain 1層', base, 1, 'meta-chain'),
  simulate('初期ビルド meta-accumulation 1層', base, 1, 'meta-accumulation'),
  simulate('初期ビルド meta-state 1層', base, 1, 'meta-state'),
  simulate('初期ビルド meta-chain 2層', base, 2, 'meta-chain'),
  simulate('初期ビルド meta-chain 3層', base, 3, 'meta-chain'),
  simulate('貫通+撃破爆発 meta-chain 1層', withSkills(['pierce', 'blast']), 1, 'meta-chain'),
  simulate('守り+撃破爆発 meta-state 1層', withSkills(['shield', 'blast']), 1, 'meta-state'),
];
for (const r of results) {
  console.log(
    `${r.label}: 勝率 ${r.wins}/${r.runs} 平均時間 ${r.avgTime.toFixed(1)}s ` +
    `AP消費 ${r.avgApSpent.toFixed(0)} 不発 ${r.avgFizzle.toFixed(1)} ` +
    `最大深度 ${r.avgMaxDepth.toFixed(1)} イベント ${r.avgEvents.toFixed(0)}`,
  );
}

// 速度差: 速度を上げた味方の行動回数
const derived = deriveBuildLinks(deriveBuild(base), 'meta-chain');
for (const speed of [70, 100, 140, 200]) {
  const state = createBattle({
    seed: 5,
    party: derived.party.map((u) => (u.id === 'hoyo' ? { ...u, speed } : u)),
    enemies: [{
      id: 'dummy', name: '案山子', side: 'enemy', role: 'front', maxHp: 100000,
      attack: 1, defense: 0, speed: 10, critChance: 0, row: 0, tags: [], element: 'physical',
    }],
    links: derived.links, metaRules: derived.metaRules,
  });
  runBattleToEnd(state, 60);
  const hoyo = state.units.find((u) => u.id === 'hoyo')!;
  console.log(`速度${speed}: 60秒で行動 ${hoyo.actionCount}回`);
}

// 極端コンボ・処理負荷: 高速・多敵・全リンク
const started = Date.now();
const stress = createBattle({
  seed: 9,
  party: derived.party.map((u) => ({ ...u, speed: 220, attack: 60 })),
  enemies: Array.from({ length: 10 }, (_, i) => ({
    id: `mob-${i}`, name: `敵${i}`, side: 'enemy' as const, role: 'front',
    maxHp: 2500, attack: 8, defense: 5, speed: 170, critChance: 0.1,
    row: i % 3, tags: [], element: 'physical' as const,
  })),
  links: derived.links, metaRules: derived.metaRules,
});
runBattleToEnd(stress, 600);
console.log(
  `極端コンボ: 結果 ${stress.outcome} 時間 ${stress.time.toFixed(1)}s ` +
  `イベント ${stress.events.length} 最大深度 ${stress.analysis.maxChainDepth} ` +
  `停止理由 ${JSON.stringify(stress.analysis.chainStopReasons)} 計算 ${Date.now() - started}ms`,
);
