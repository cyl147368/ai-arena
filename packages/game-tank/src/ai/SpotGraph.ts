// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import type TerrainMap from '../map/TerrainMap'
import type { Point } from '../types'

export interface Spot {
  t: number
  col: number
  row: number
  canPass: boolean
}

const PASS_THRESHOLD = -0.01

/**
 * 矩形战场的 8px 步长寻路图（cols = widthBlocks * 2, rows = heightBlocks * 2）。
 * 16×16 的坦克左上角位于 (col * 8 - 8, row * 8 - 8)，合法列范围为 [1, cols - 1]，合法行范围为 [1, rows - 1]。
 */
export class SpotGraph {
  readonly cols: number
  readonly rows: number
  readonly spots: Spot[]

  constructor(map: TerrainMap) {
    this.cols = map.dims.spotCols
    this.rows = map.dims.spotRows
    this.spots = new Array<Spot>(this.cols * this.rows)

    for (let row = 0; row < this.rows; row += 1) {
      for (let col = 0; col < this.cols; col += 1) {
        const t = row * this.cols + col
        if (row === 0 || col === 0) {
          this.spots[t] = { t, col, row, canPass: false }
          continue
        }
        const rect = { x: col * 8 - 8, y: row * 8 - 8, width: 16, height: 16 }
        const blocked =
          map.collideBrick(rect, PASS_THRESHOLD) ||
          map.collideSteel(rect, PASS_THRESHOLD) ||
          map.collideRiver(rect, PASS_THRESHOLD)
        this.spots[t] = { t, col, row, canPass: !blocked }
      }
    }
  }

  getRow(t: number): number {
    return Math.floor(t / this.cols)
  }

  getCol(t: number): number {
    return t % this.cols
  }

  neighbors(t: number): number[] {
    const col = this.getCol(t)
    const row = this.getRow(t)
    const out: number[] = []
    if (col > 1) out.push(t - 1)
    if (col < this.cols - 1) out.push(t + 1)
    if (row > 1) out.push(t - this.cols)
    if (row < this.rows - 1) out.push(t + this.cols)
    return out
  }

  /** 坦克左上角像素坐标 → 最近合法 Spot 索引 */
  tankPosToSpot(point: Point): number {
    const col = Math.max(1, Math.min(this.cols - 1, Math.round((point.x + 8) / 8)))
    const row = Math.max(1, Math.min(this.rows - 1, Math.round((point.y + 8) / 8)))
    return row * this.cols + col
  }

  /** 16px 格点坐标 [blockCol, blockRow] → Spot 索引 */
  blockToSpot(blockCol: number, blockRow: number): number {
    const col = Math.max(1, Math.min(this.cols - 1, blockCol * 2 + 1))
    const row = Math.max(1, Math.min(this.rows - 1, blockRow * 2 + 1))
    return row * this.cols + col
  }

  /** Spot 索引 → 坦克应处的左上角像素坐标 */
  spotToTankPos(t: number): Point {
    return {
      x: this.getCol(t) * 8 - 8,
      y: this.getRow(t) * 8 - 8,
    }
  }
}
