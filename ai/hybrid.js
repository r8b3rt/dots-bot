// The adviser loader is retained for earlier training and offline experiments.
// Version 0.6.0 uses the autonomous search.
import { readFileSync } from 'node:fs';
import { chooseMove as search } from '../bot/index.js';
import { adviser } from './local-advisers.js';

export function loadAdvice(mode) {
  if (!['hybrid', 'strategist', 'critic'].includes(mode)) return undefined;
  try {
    return adviser(JSON.parse(readFileSync(new URL('./weights.json', import.meta.url))), mode);
  } catch {
    return undefined;
  }
}
export function chooseMove(request) {
  return search(request);
}
