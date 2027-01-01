export class Rng {
  state: number;
  constructor(seed: number) { this.state = seed >>> 0 || 1; }
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min: number, max: number): number { return min + this.next() * (max - min); }
  int(min: number, maxInclusive: number): number { return min + Math.floor(this.next() * (maxInclusive - min + 1)); }
  chance(p: number): boolean { return this.next() < p; }
  pick<T>(items: readonly T[]): T { return items[Math.floor(this.next() * items.length)]; }
}

// 用途別ストリーム。演出用(visual)が戦闘結果に影響しないよう分離する。
export interface RngStreams {
  run: Rng; spawn: Rng; combat: Rng; drop: Rng; workshop: Rng; visual: Rng;
  loot: Rng; // dropの別名（既存呼び出し互換ではなく同一実体を指す）
}

function hashSeed(seed: number, salt: string): number {
  let h = seed >>> 0;
  for (const ch of salt) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  return h >>> 0;
}

export function createRngStreams(seed: number): RngStreams {
  const drop = new Rng(hashSeed(seed, 'drop'));
  return {
    run: new Rng(hashSeed(seed, 'run')),
    spawn: new Rng(hashSeed(seed, 'spawn')),
    combat: new Rng(hashSeed(seed, 'combat')),
    drop,
    workshop: new Rng(hashSeed(seed, 'workshop')),
    visual: new Rng(hashSeed(seed, 'visual')),
    loot: drop,
  };
}

export function hashSeedFor(seed: number, salt: string): number {
  return hashSeed(seed, salt);
}
