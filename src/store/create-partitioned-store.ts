import { useStore, type StoreApi, type StateCreator, type UseBoundStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { persist, type PersistOptions } from 'zustand/middleware';

type PartitionOptions<T> = {
  settings: readonly (keyof T)[];
  workspace: readonly (keyof T)[];
};

/** A compatibility view over independent owners; only settings has persistence middleware. */
export function createPartitionedStore<T extends object, P>(
  initialize: StateCreator<T, [], []>,
  options: PersistOptions<T, P>,
  keys: PartitionOptions<T>,
) {
  type Slice = Partial<T>;
  const listeners = new Set<(state: T, previous: T) => void>();
  let snapshot: T;
  let initial: T;
  let batch = 0;
  let changed = false;
  let stores: StoreApi<Slice>[] = [];
  let actions: Slice = {};
  const pick = (state: Slice, names: readonly (keyof T)[]) =>
    Object.fromEntries(names.filter((key) => key in state).map((key) => [key, state[key]])) as Slice;
  const publish = () => {
    changed = true;
    if (batch) return;
    const previous = snapshot;
    snapshot = Object.assign({}, ...stores.map((store) => store.getState()), actions);
    changed = false;
    for (const listener of listeners) listener(snapshot, previous);
  };
  const api: StoreApi<T> = {
    getState: () => snapshot,
    getInitialState: () => initial,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    setState: (partial, replace) => {
      const next = typeof partial === 'function' ? partial(snapshot) : partial;
      if (Object.is(next, snapshot)) return;
      batch++;
      try {
        for (const store of stores) {
          const owned = Object.keys(store.getState()) as (keyof T)[];
          const patch = pick(next, owned);
          if (owned.some((key) => key in patch && !Object.is(store.getState()[key], patch[key]))) {
            store.setState(replace ? { ...store.getInitialState(), ...patch } : patch);
          }
        }
        // Action replacement remains supported for tests and controlled integrations.
        for (const key of Object.keys(actions) as (keyof T)[]) {
          if (key in next && actions[key] !== next[key]) { actions = { ...actions, [key]: next[key] }; changed = true; }
        }
      } finally { batch--; }
      if (changed) publish();
    },
  };
  initial = initialize(api.setState, api.getState, api);
  snapshot = initial;
  const settingsKeys = keys.settings;
  const workspaceKeys = keys.workspace;
  const runtimeKeys = (Object.keys(initial) as (keyof T)[]).filter((key) =>
    typeof initial[key] !== 'function' && !settingsKeys.includes(key) && !workspaceKeys.includes(key));
  actions = Object.fromEntries(Object.entries(initial).filter(([, value]) => typeof value === 'function')) as Slice;
  const settingsStore = createStore<Slice>()(persist(() => pick(initial, settingsKeys), {
    name: 'tavern-settings-v1',
    version: options.version,
    storage: options.storage ? {
      getItem: async (name) => (await options.storage!.getItem(name) ?? await options.storage!.getItem(options.name)) as Awaited<ReturnType<NonNullable<PersistOptions<Slice, Slice>['storage']>['getItem']>>,
      setItem: (name, value) => options.storage!.setItem(name, value as never),
      removeItem: (name) => options.storage!.removeItem(name),
    } : undefined,
    skipHydration: true,
    partialize: (settings) => pick({ ...settings, ...(options.partialize?.({ ...initial, ...settings }) as Slice) }, settingsKeys),
    merge: (saved) => pick(options.merge?.(saved, snapshot) ?? { ...snapshot, ...(saved as Slice) }, settingsKeys),
    onRehydrateStorage: () => (_state, error) => options.onRehydrateStorage?.(snapshot)?.(error ? undefined : snapshot, error),
  }));
  const workspaceStore = createStore<Slice>(() => pick(initial, workspaceKeys));
  const runtimeStore = createStore<Slice>(() => pick(initial, runtimeKeys));
  stores = [settingsStore, workspaceStore, runtimeStore];
  stores.forEach((store) => store.subscribe(publish));
  const bound = ((selector?: (state: T) => unknown) => useStore(api, selector ?? ((state: T) => state))) as UseBoundStore<StoreApi<T>>;
  const result = Object.assign(bound, api, { persist: settingsStore.persist, settingsStore, workspaceStore, runtimeStore });
  // Defer until the facade binding exists; startup callbacks can safely call its actions.
  void Promise.resolve().then(() => settingsStore.persist.rehydrate());
  return result;
}
