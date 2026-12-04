// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import type { Spot, SpotGraph } from './SpotGraph'

/**
 * 在矩形 SpotGraph 上做 BFS 最短路。
 * 若指定的目标 Spot 本身被障碍物占据（例如模型填了砖墙坐标），
 * 支持 fallbackToNearest 自动寻路到离目标欧氏距离最近的可达 Spot。
 */
export function findPath(
  graph: SpotGraph,
  start: number,
  target: number | ((spot: Spot) => boolean),
  fallbackToNearest = true,
): number[] | null {
  const isTargetFn = typeof target === 'function'
  const stop: (spot: Spot) => boolean = isTargetFn ? target : (s) => s.t === target

  const total = graph.spots.length
  const pre = new Int32Array(total).fill(-1)
  const visited = new Uint8Array(total)

  const queue = new Int32Array(total)
  let head = 0
  let tail = 0

  visited[start] = 1
  queue[tail++] = start

  let exactEnd = -1
  let nearestEnd = -1
  let nearestDistSq = Infinity

  const targetCol = !isTargetFn ? graph.getCol(target) : 0
  const targetRow = !isTargetFn ? graph.getRow(target) : 0

  while (head < tail) {
    const u = queue[head++]
    const spot = graph.spots[u]
    if (u !== start && !spot.canPass) {
      continue
    }

    if (stop(spot)) {
      exactEnd = u
      break
    }

    if (!isTargetFn && fallbackToNearest && u !== start) {
      const dc = spot.col - targetCol
      const dr = spot.row - targetRow
      const d2 = dc * dc + dr * dr
      if (d2 < nearestDistSq) {
        nearestDistSq = d2
        nearestEnd = u
      }
    }

    for (const v of graph.neighbors(u)) {
      if (!visited[v] && graph.spots[v].canPass) {
        visited[v] = 1
        pre[v] = u
        queue[tail++] = v
      }
    }
  }

  const end = exactEnd !== -1 ? exactEnd : nearestEnd
  if (end === -1) {
    return null
  }

  const path: number[] = []
  let cur = end
  while (cur !== -1) {
    path.push(cur)
    if (cur === start) break
    cur = pre[cur]
  }
  path.reverse()
  return path
}
