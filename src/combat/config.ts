// バランス調整値はここに集約する。エンジン本体に数値を散らさない。
export interface CombatConfig {
  atbMax: number;
  atbRatePerSpeed: number; // gauge/sec = effectiveSpeed * this
  speedSoftCap: number; // これを超えた速度は逓減する
  speedHardCap: number;
  apBase: number;
  apMax: number;
  apRoundSeconds: number;
  apGainLimitPerRound: number;
  maxChainDepth: number;
  maxEventsPerChain: number;
  maxEffectExecutionsPerChain: number;
  maxQueueLength: number;
  energyMax: number;
  statusTickSeconds: number;
  maxBattleSeconds: number;
  critMultiplier: number;
}

export const DEFAULT_COMBAT_CONFIG: CombatConfig = {
  atbMax: 1000,
  atbRatePerSpeed: 2, // 速度100で5秒に1行動
  speedSoftCap: 160,
  speedHardCap: 240,
  apBase: 10,
  apMax: 15,
  apRoundSeconds: 8,
  apGainLimitPerRound: 5,
  maxChainDepth: 24,
  maxEventsPerChain: 600,
  maxEffectExecutionsPerChain: 220,
  maxQueueLength: 800,
  energyMax: 100,
  statusTickSeconds: 2,
  maxBattleSeconds: 900,
  critMultiplier: 1.6,
};

// 速度のソフトキャップ: softCap超過分は1/3だけ効き、hardCapで頭打ち。
export function effectiveSpeed(rawSpeed: number, cfg: CombatConfig): number {
  const speed = Math.max(1, rawSpeed);
  const softened = speed <= cfg.speedSoftCap
    ? speed
    : cfg.speedSoftCap + (speed - cfg.speedSoftCap) / 3;
  return Math.min(cfg.speedHardCap, softened);
}

export interface CapacityStage {
  name: string;
  capacity: number;
  uniqueSlots: number;
  metaSlots: number;
}

// 設計書 progression-and-capacity.md の仮値をそのまま初期値にする。
export const CAPACITY_STAGES: CapacityStage[] = [
  { name: '序盤', capacity: 5, uniqueSlots: 1, metaSlots: 0 },
  { name: '中盤', capacity: 8, uniqueSlots: 1, metaSlots: 1 },
  { name: '終盤', capacity: 12, uniqueSlots: 2, metaSlots: 2 },
  { name: 'エンドゲーム', capacity: 15, uniqueSlots: 2, metaSlots: 3 },
];

// 現在の縦切りでは中盤相当に容量+1（容量9 / Unique1 / Meta1）から始める。
// 容量8だと特殊スキル1枚でメタルールが落ちる構築の罠になるため、
// メタルールを最初から体験できるよう補完した（docs参照）。
export const CURRENT_CAPACITY_STAGE: CapacityStage = {
  name: '中盤', capacity: 9, uniqueSlots: 1, metaSlots: 1,
};
