import type {
  AggregationDef, BattleState, CombatEvent, Condition, JsonValue, TriggerRuntime,
} from './types';

function compare(actual: JsonValue | undefined, op: string, expected: JsonValue): boolean {
  if (actual === undefined) return false;
  switch (op) {
    case 'eq': return actual === expected;
    case 'neq': return actual !== expected;
    case 'gt': return typeof actual === 'number' && typeof expected === 'number' && actual > expected;
    case 'gte': return typeof actual === 'number' && typeof expected === 'number' && actual >= expected;
    case 'lt': return typeof actual === 'number' && typeof expected === 'number' && actual < expected;
    case 'lte': return typeof actual === 'number' && typeof expected === 'number' && actual <= expected;
    case 'contains':
      if (Array.isArray(actual)) return actual.includes(expected);
      if (typeof actual === 'string' && typeof expected === 'string') return actual.includes(expected);
      return false;
    case 'notContains': return !compare(actual, 'contains', expected);
    default: return false;
  }
}

function numCompare(actual: number, op: string, expected: number): boolean {
  switch (op) {
    case 'lt': return actual < expected;
    case 'lte': return actual <= expected;
    case 'gt': return actual > expected;
    case 'gte': return actual >= expected;
    case 'eq': return actual === expected;
    default: return false;
  }
}

// 条件はイベント発生時点のスナップショットを優先して評価する。
// 後から対象の状態が変わっても、過去の命中条件が変わらないため。
export function evaluateCondition(cond: Condition, event: CombatEvent, state: BattleState): boolean {
  switch (cond.kind) {
    case 'all': return cond.conditions.every((c) => evaluateCondition(c, event, state));
    case 'any': return cond.conditions.some((c) => evaluateCondition(c, event, state));
    case 'not': return !evaluateCondition(cond.condition, event, state);
    case 'field': {
      const fromPayload = event.payload[cond.field];
      const virtual: Record<string, JsonValue> = {
        depth: event.depth,
        simulationTime: event.simulationTime,
        wave: event.wave,
        ap: state.ap.current,
        targetHpRatio: event.targetSnapshot?.hpRatio ?? -1,
        actorHpRatio: event.actorSnapshot?.hpRatio ?? -1,
        targetRow: event.targetSnapshot?.row ?? -1,
        actorRow: event.actorSnapshot?.row ?? -1,
      };
      return compare(fromPayload !== undefined ? fromPayload : virtual[cond.field], cond.op, cond.value);
    }
    case 'tag': return event.sourceTags.includes(cond.tag) === cond.present;
    case 'targetStatus': return (event.targetSnapshot?.statuses.includes(cond.status) ?? false) === cond.present;
    case 'actorStatus': return (event.actorSnapshot?.statuses.includes(cond.status) ?? false) === cond.present;
    case 'targetHpRatio':
      return event.targetSnapshot !== null && numCompare(event.targetSnapshot.hpRatio, cond.op, cond.value);
    case 'actorHpRatio':
      return event.actorSnapshot !== null && numCompare(event.actorSnapshot.hpRatio, cond.op, cond.value);
    case 'enemyCount':
      return numCompare(state.units.filter((u) => u.alive && u.side === 'enemy').length, cond.op, cond.value);
    case 'allyCount':
      return numCompare(state.units.filter((u) => u.alive && u.side === 'party' && !u.isSummon).length, cond.op, cond.value);
    case 'distance': {
      if (!event.targetSnapshot || !event.actorSnapshot) return false;
      return numCompare(Math.abs(event.targetSnapshot.row - event.actorSnapshot.row), cond.op, cond.value);
    }
    case 'chainDepth': return numCompare(event.depth, cond.op, cond.value);
    case 'apAtLeast': return state.ap.current >= cond.value;
    case 'actorEnergyAtLeast': return (event.actorSnapshot?.energy ?? 0) >= cond.value;
    case 'actorSide': return event.actorSnapshot?.side === cond.side;
    case 'targetSide': return event.targetSnapshot?.side === cond.side;
    case 'targetIsSummon': {
      const unit = state.units.find((u) => u.id === event.targetId);
      return (unit?.isSummon ?? false) === cond.value;
    }
    case 'actorIsSummon': {
      const unit = state.units.find((u) => u.id === event.actorId);
      return (unit?.isSummon ?? false) === cond.value;
    }
  }
}

export function newTriggerRuntime(): TriggerRuntime {
  return {
    lastFiredAt: -Infinity,
    firedChains: new Set(),
    aggregationEvents: [],
    consecutive: 0,
    lastTargetId: null,
    totalActivations: 0,
  };
}

// 集計条件を更新し、閾値に達したらtrue。resetOnTriggerなら成立時に履歴を消す。
export function updateAggregation(
  def: AggregationDef,
  runtime: TriggerRuntime,
  event: CombatEvent,
): boolean {
  const value = def.field && typeof event.payload[def.field] === 'number'
    ? (event.payload[def.field] as number)
    : 1;
  runtime.aggregationEvents.push({
    time: event.simulationTime,
    targetId: event.targetId,
    tags: [...event.sourceTags],
    value,
    chainId: event.chainId,
  });
  // 時間窓の外と、same_chainスコープ外を落とす
  runtime.aggregationEvents = runtime.aggregationEvents.filter((e) => {
    if (def.chainScope === 'same_chain' && e.chainId !== event.chainId) return false;
    if (def.withinSeconds !== undefined && event.simulationTime - e.time > def.withinSeconds) return false;
    return true;
  });
  // 履歴が無制限に伸びないよう上限を設ける（判定には直近で十分）
  if (runtime.aggregationEvents.length > 512) {
    runtime.aggregationEvents = runtime.aggregationEvents.slice(-512);
  }

  let reached = false;
  switch (def.method) {
    case 'count':
    case 'withinTime':
      reached = runtime.aggregationEvents.length >= def.count;
      break;
    case 'uniqueTarget': {
      const targets = new Set(runtime.aggregationEvents.map((e) => e.targetId).filter((t) => t !== null));
      reached = targets.size >= def.count;
      break;
    }
    case 'sameTarget': {
      const counts = new Map<string, number>();
      for (const e of runtime.aggregationEvents) {
        if (e.targetId) counts.set(e.targetId, (counts.get(e.targetId) ?? 0) + 1);
      }
      reached = [...counts.values()].some((c) => c >= def.count);
      break;
    }
    case 'consecutive': {
      if (event.targetId !== null && event.targetId === runtime.lastTargetId) {
        runtime.consecutive += 1;
      } else {
        runtime.consecutive = 1;
        runtime.lastTargetId = event.targetId;
      }
      reached = runtime.consecutive >= def.count;
      break;
    }
    case 'differentTag': {
      // effect/ap/meta等の汎用タグは系統として数えない
      const generic = new Set([
        'effect', 'ap', 'meta', 'unique', 'trigger', 'chain', 'damage', 'attack',
        'basic', 'gain', 'spend', 'status', 'shield', 'heal', 'summon', 'energy',
      ]);
      const tags = new Set<string>();
      for (const e of runtime.aggregationEvents) {
        for (const t of e.tags) if (!generic.has(t)) tags.add(t);
      }
      reached = tags.size >= def.count;
      break;
    }
    case 'accumulate': {
      const sum = runtime.aggregationEvents.reduce((s, e) => s + e.value, 0);
      reached = sum >= def.count;
      break;
    }
    case 'threshold': {
      const after = event.payload['after'];
      reached = typeof after === 'number' && after >= def.count;
      break;
    }
  }
  if (reached && def.resetOnTrigger) {
    runtime.aggregationEvents = [];
    runtime.consecutive = 0;
    runtime.lastTargetId = null;
  }
  return reached;
}
