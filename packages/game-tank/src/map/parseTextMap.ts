import { createMapDimensions, type MapDimensions } from '../types'

export interface ParsedArenaMap {
  dims: MapDimensions
  rawLines: string[]
  bricks: boolean[]
  steels: boolean[]
  rivers: boolean[]
  forests: boolean[]
  spawnBlocks: Array<[number, number]>
}

export interface ArenaMapDefinition {
  id: string
  name: string
  description: string
  lines: string[]
  spawnBlocks: Array<[number, number]>
}

/**
 * 解析字符网格地图（每格 16×16 px）：
 * '.' = 空地
 * 'B' = 砖墙（展开为 4×4 个 4px 子格）
 * 'T' = 钢墙（展开为 2×2 个 8px 子格）
 * 'R' = 河流（1 个 16px 格）
 * 'F' = 森林（1 个 16px 格）
 */
export function parseTextMap(
  lines: string[],
  spawnBlocks: Array<[number, number]> = [],
): ParsedArenaMap {
  if (lines.length === 0) {
    throw new Error('Map lines cannot be empty')
  }
  const heightBlocks = lines.length
  const widthBlocks = lines[0].length
  for (let r = 0; r < heightBlocks; r += 1) {
    if (lines[r].length !== widthBlocks) {
      throw new Error(
        `Map row ${r} has length ${lines[r].length}, expected ${widthBlocks}`,
      )
    }
  }

  const dims = createMapDimensions(widthBlocks, heightBlocks)
  const bricks = new Array<boolean>(dims.brickCols * dims.brickRows).fill(false)
  const steels = new Array<boolean>(dims.steelCols * dims.steelRows).fill(false)
  const rivers = new Array<boolean>(widthBlocks * heightBlocks).fill(false)
  const forests = new Array<boolean>(widthBlocks * heightBlocks).fill(false)

  for (let blockRow = 0; blockRow < heightBlocks; blockRow += 1) {
    const line = lines[blockRow]
    for (let blockCol = 0; blockCol < widthBlocks; blockCol += 1) {
      const ch = line[blockCol]
      if (ch === 'B') {
        for (let dy = 0; dy < 4; dy += 1) {
          for (let dx = 0; dx < 4; dx += 1) {
            const r = blockRow * 4 + dy
            const c = blockCol * 4 + dx
            bricks[r * dims.brickCols + c] = true
          }
        }
      } else if (ch === 'T') {
        for (let dy = 0; dy < 2; dy += 1) {
          for (let dx = 0; dx < 2; dx += 1) {
            const r = blockRow * 2 + dy
            const c = blockCol * 2 + dx
            steels[r * dims.steelCols + c] = true
          }
        }
      } else if (ch === 'R') {
        rivers[blockRow * widthBlocks + blockCol] = true
      } else if (ch === 'F') {
        forests[blockRow * widthBlocks + blockCol] = true
      }
    }
  }

  const defaultSpawns: Array<[number, number]> =
    spawnBlocks.length > 0
      ? spawnBlocks
      : [
          [2, 2],
          [widthBlocks - 3, 2],
          [2, heightBlocks - 3],
          [widthBlocks - 3, heightBlocks - 3],
        ]

  return {
    dims,
    rawLines: [...lines],
    bricks,
    steels,
    rivers,
    forests,
    spawnBlocks: defaultSpawns,
  }
}
