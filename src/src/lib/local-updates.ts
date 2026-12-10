import { createContext } from 'react';

// Advances after an activation check; consumers keep their current content while reading.
export const LocalUpdateContext = createContext(0);

export function retainEqual<T>(previous: T, next: T): T {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

export function equalBytes(previous: ArrayBuffer | null, next: ArrayBuffer) {
  if (!previous || previous.byteLength !== next.byteLength) return false;
  const left = new Uint8Array(previous); const right = new Uint8Array(next);
  return left.every((byte, index) => byte === right[index]);
}
