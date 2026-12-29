import { browser } from '$app/env';
import { MediaQuery } from 'svelte/reactivity';
import { readStorage, writeStorage } from '../browser-storage';
import { UI_STORAGE_KEYS } from '../storageKeys';

let choice = $state<'app' | 'system'>();

export function phoneKeyboard() {
  const touch = new MediaQuery('(pointer: coarse) and (hover: none)', false);
  if (browser && choice === undefined) {
    choice = readStorage('local', UI_STORAGE_KEYS.trainingKeyboard) === 'system' ? 'system' : 'app';
  }
  return {
    get available() {
      return browser && touch.current && Math.min(screen.width, screen.height) < 640;
    },
    get active() {
      return this.available && choice === 'app';
    },
    switchMode() {
      choice = choice === 'system' ? 'app' : 'system';
      writeStorage('local', UI_STORAGE_KEYS.trainingKeyboard, choice);
    }
  };
}
