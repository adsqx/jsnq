// Dev-only dependencies live in bench/package.json. Never imported by the library.
import '@angular/compiler';
import { computed } from '@angular/core';
import { signalStore, withState, patchState } from '@ngrx/signals';
import { observable, reaction, runInAction } from 'mobx';
import { createStore as createZustand } from 'zustand/vanilla';
import { createRoot, createMemo } from 'solid-js';
import { createStore as createSolid } from 'solid-js/store';
import { assign, select } from './stores.mjs';
import { readFileSync } from 'node:fs';

const versions = JSON.parse(readFileSync(new URL('./package-lock.json', import.meta.url))).packages;

// Only the spine of a changed branch is copied. Both immutable references use the same updater.
function change(root, keys, value, i = 0) {
  const key = keys[i];
  const next = i + 1 === keys.length ? value : change(root[key], keys, value, i + 1);
  if (!Array.isArray(root)) return { ...root, [key]: next };
  const out = root.slice();
  out[key] = next;
  return out;
}

function reference(label, pkg, create) {
  return {
    label,
    version: versions['node_modules/' + pkg].version,
    create(data) {
      const { read, write, observe } = create(data);
      return {
        read,
        writePath: write,
        cleanup() {},
        watch(path, runs) {
          const index = runs.push(0) - 1;
          return observe(() => {
            runs[index]++;
            return read(path);
          });
        },
      };
    },
  };
}

export const references = [
  reference('NgRx SignalStore', '@ngrx/signals', (data) => {
    const Store = signalStore({ protectedState: false }, withState(data));
    const store = new Store();
    return {
      read: ([key, ...tail]) => select(store[key](), tail),
      write: ([key, ...tail], n) => patchState(store, { [key]: change(store[key](), tail, n) }),
      observe: (project) => ({ read: computed(project), stop() {} }),
    };
  }),
  reference('MobX', 'mobx', (data) => {
    const state = observable(data);
    return {
      read: (path) => select(state, path),
      write: (path, n) => runInAction(() => assign(state, path, n)),
      observe(project) {
        let value;
        const stop = reaction(
          project,
          (next) => {
            value = next;
          },
          { fireImmediately: true },
        );
        return { read: () => value, stop };
      },
    };
  }),
  reference('Zustand vanilla', 'zustand', (data) => {
    const store = createZustand(() => data);
    return {
      read: (path) => select(store.getState(), path),
      write: (path, n) => store.setState(change(store.getState(), path, n), true),
      observe(project) {
        let value = project();
        const stop = store.subscribe(() => {
          value = project();
        });
        return { read: () => value, stop };
      },
    };
  }),
  reference('Solid createStore', 'solid-js', (data) => {
    const [state, set] = createSolid(data);
    return {
      read: (path) => select(state, path),
      write: (path, n) => set(...path, n),
      observe: (project) => createRoot((stop) => ({ read: createMemo(project), stop })),
    };
  }),
];
