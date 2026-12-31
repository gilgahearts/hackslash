import { createInitialProfile, validateProfile, type ProfileState } from '../domain/items';

export const SAVE_KEY = 'hackslash-save-v1';
export const CORRUPT_BACKUP_KEY = 'hackslash-save-corrupt-backup';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type LoadResult =
  | { status: 'new'; profile: ProfileState }
  | { status: 'loaded'; profile: ProfileState }
  | { status: 'corrupt'; profile: ProfileState; errors: string[] };

export function parseProfile(raw: string): { profile: ProfileState } | { errors: string[] } {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return { errors: ['JSONとして読めません'] }; }
  if (!data || typeof data !== 'object') return { errors: ['セーブ形式が不正です'] };
  const p = data as Partial<ProfileState>;
  const errors: string[] = [];
  if (p.version !== 1) errors.push('対応していないセーブバージョンです');
  if (!p.items || typeof p.items !== 'object') errors.push('itemsがありません');
  if (!Array.isArray(p.bag)) errors.push('bagがありません');
  if (!p.slots || !Array.isArray(p.slots.skills)) errors.push('slotsがありません');
  if (!p.progress || typeof p.progress.layer !== 'number') errors.push('progressがありません');
  if (errors.length) return { errors };
  const profile = data as ProfileState;
  const invariantErrors = validateProfile(profile);
  return invariantErrors.length ? { errors: invariantErrors } : { profile };
}

export function loadSave(storage: StorageLike): LoadResult {
  const raw = storage.getItem(SAVE_KEY);
  if (!raw) return { status: 'new', profile: createInitialProfile() };
  const parsed = parseProfile(raw);
  if ('profile' in parsed) return { status: 'loaded', profile: parsed.profile };
  // 黙って消さない。壊れた原文を退避し、初期化は呼び出し側の選択に委ねる。
  if (!storage.getItem(CORRUPT_BACKUP_KEY)) storage.setItem(CORRUPT_BACKUP_KEY, raw);
  return { status: 'corrupt', profile: createInitialProfile(), errors: parsed.errors };
}

export function saveProfile(storage: StorageLike, profile: ProfileState): void {
  const errors = validateProfile(profile);
  if (errors.length) throw new Error(`不正な状態は保存しません: ${errors[0]}`);
  storage.setItem(SAVE_KEY, JSON.stringify(profile));
}

export function initializeAfterCorrupt(storage: StorageLike): ProfileState {
  const profile = createInitialProfile();
  saveProfile(storage, profile);
  return profile;
}

export class Autosaver {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private storage: StorageLike;
  private delayMs: number;
  constructor(storage: StorageLike, delayMs = 600) {
    this.storage = storage;
    this.delayMs = delayMs;
  }
  schedule(profile: ProfileState): void {
    if (this.timer) clearTimeout(this.timer);
    const snapshot = structuredClone(profile);
    this.timer = setTimeout(() => { saveProfile(this.storage, snapshot); this.timer = null; }, this.delayMs);
  }
  flush(profile: ProfileState): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    saveProfile(this.storage, profile);
  }
}
