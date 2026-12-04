// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

/** 可复现的伪随机源（mulberry32），保证对局确定性与回放一致性 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
