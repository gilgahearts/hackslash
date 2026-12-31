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

export interface RngStreams { spawn: Rng; loot: Rng; combat: Rng; }

function hashSeed(seed: number, salt: string): number {
  let h = seed >>> 0;
  for (const ch of salt) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  return h >>> 0;
}

export function createRngStreams(seed: number): RngStreams {
  return {
    spawn: new Rng(hashSeed(seed, 'spawn')),
    loot: new Rng(hashSeed(seed, 'loot')),
    combat: new Rng(hashSeed(seed, 'combat')),
  };
}
