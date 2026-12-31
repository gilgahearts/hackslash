import { describe, expect, it } from 'vitest';
import { createInitialProfile } from '../domain/items';
import { CORRUPT_BACKUP_KEY, SAVE_KEY, initializeAfterCorrupt, loadSave, saveProfile, type StorageLike } from './save';

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe('セーブ', () => {
  it('保存して読み戻せる', () => {
    const storage = memoryStorage();
    const profile = createInitialProfile();
    profile.materials = 123;
    saveProfile(storage, profile);
    const loaded = loadSave(storage);
    expect(loaded.status).toBe('loaded');
    expect(loaded.profile.materials).toBe(123);
  });

  it('破損セーブは退避され、黙って消えない', () => {
    const storage = memoryStorage();
    storage.setItem(SAVE_KEY, '{broken json');
    const loaded = loadSave(storage);
    expect(loaded.status).toBe('corrupt');
    expect(storage.getItem(CORRUPT_BACKUP_KEY)).toBe('{broken json');
    expect(storage.getItem(SAVE_KEY)).toBe('{broken json');
    const fresh = initializeAfterCorrupt(storage);
    expect(fresh.materials).toBe(0);
    expect(storage.getItem(CORRUPT_BACKUP_KEY)).toBe('{broken json');
    expect(loadSave(storage).status).toBe('loaded');
  });

  it('不変条件を壊したセーブを拒否する', () => {
    const storage = memoryStorage();
    const profile = createInitialProfile();
    profile.bag.push(profile.slots.main!);
    storage.setItem(SAVE_KEY, JSON.stringify(profile));
    expect(loadSave(storage).status).toBe('corrupt');
  });

  it('旧 arena-demo セーブは引き継がない', () => {
    const storage = memoryStorage();
    storage.setItem('arena-demo', JSON.stringify({ main: 'ranged', owned: { chain: 2 } }));
    const loaded = loadSave(storage);
    expect(loaded.status).toBe('new');
    expect(loaded.profile.materials).toBe(0);
  });
});
