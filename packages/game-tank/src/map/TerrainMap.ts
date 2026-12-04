// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import { ITEM_SIZE_MAP } from '../constants'
import { testCollide, type Rect } from '../physics/geometry'
import type { MapDimensions } from '../types'
import { parseTextMap, type ArenaMapDefinition, type ParsedArenaMap } from './parseTextMap'

/**
 * 矩形地图地形状态（支持任意 widthBlocks × heightBlocks，如 32×24）。
 * 砖块按 4×4px 子格存储，钢块按 8×8px 子格存储，河流和森林按 16×16px 格存储。
 */
export default class TerrainMap {
  readonly dims: MapDimensions
  readonly rawLines: string[]
  readonly bricks: boolean[]
  readonly steels: boolean[]
  readonly rivers: boolean[]
  readonly forests: boolean[]
  readonly spawnBlocks: Array<[number, number]>
  version = 0

  constructor(parsed: ParsedArenaMap) {
    this.dims = parsed.dims
    this.rawLines = parsed.rawLines
    this.bricks = parsed.bricks
    this.steels = parsed.steels
    this.rivers = parsed.rivers
    this.forests = parsed.forests
    this.spawnBlocks = parsed.spawnBlocks
  }

  static fromDefinition(def: ArenaMapDefinition): TerrainMap {
    return new TerrainMap(parseTextMap(def.lines, def.spawnBlocks))
  }

  static fromLines(lines: string[], spawnBlocks?: Array<[number, number]>): TerrainMap {
    return new TerrainMap(parseTextMap(lines, spawnBlocks))
  }

  private collideCells(
    cells: boolean[],
    cols: number,
    rows: number,
    size: number,
    rect: Rect,
    threshold: number,
  ): boolean {
    const col1 = Math.max(0, Math.floor(rect.x / size))
    const col2 = Math.min(cols - 1, Math.floor((rect.x + rect.width) / size))
    const row1 = Math.max(0, Math.floor(rect.y / size))
    const row2 = Math.min(rows - 1, Math.floor((rect.y + rect.height) / size))
    for (let row = row1; row <= row2; row += 1) {
      for (let col = col1; col <= col2; col += 1) {
        if (cells[row * cols + col]) {
          const cell: Rect = { x: col * size, y: row * size, width: size, height: size }
          if (testCollide(cell, rect, threshold)) {
            return true
          }
        }
      }
    }
    return false
  }

  collideBrick(rect: Rect, threshold: number): boolean {
    return this.collideCells(
      this.bricks,
      this.dims.brickCols,
      this.dims.brickRows,
      ITEM_SIZE_MAP.BRICK,
      rect,
      threshold,
    )
  }

  collideSteel(rect: Rect, threshold: number): boolean {
    return this.collideCells(
      this.steels,
      this.dims.steelCols,
      this.dims.steelRows,
      ITEM_SIZE_MAP.STEEL,
      rect,
      threshold,
    )
  }

  collideRiver(rect: Rect, threshold: number): boolean {
    return this.collideCells(
      this.rivers,
      this.dims.widthBlocks,
      this.dims.heightBlocks,
      ITEM_SIZE_MAP.RIVER,
      rect,
      threshold,
    )
  }

  /** 判断像素坐标所在的 16×16 格是否为森林（用于视野隐蔽判定） */
  isForestAtPixel(px: number, py: number): boolean {
    const col = Math.floor(px / ITEM_SIZE_MAP.FOREST)
    const row = Math.floor(py / ITEM_SIZE_MAP.FOREST)
    if (col < 0 || col >= this.dims.widthBlocks || row < 0 || row >= this.dims.heightBlocks) {
      return false
    }
    return this.forests[row * this.dims.widthBlocks + col]
  }

  /** 判断某个 16×16 格内是否仍存在任何砖块子格 */
  hasBrickInBlock(blockCol: number, blockRow: number): boolean {
    if (
      blockCol < 0 ||
      blockCol >= this.dims.widthBlocks ||
      blockRow < 0 ||
      blockRow >= this.dims.heightBlocks
    ) {
      return false
    }
    for (let dy = 0; dy < 4; dy += 1) {
      for (let dx = 0; dx < 4; dx += 1) {
        const idx = (blockRow * 4 + dy) * this.dims.brickCols + (blockCol * 4 + dx)
        if (this.bricks[idx]) return true
      }
    }
    return false
  }

  /** 判断某个 16×16 格内是否仍存在任何钢块子格 */
  hasSteelInBlock(blockCol: number, blockRow: number): boolean {
    if (
      blockCol < 0 ||
      blockCol >= this.dims.widthBlocks ||
      blockRow < 0 ||
      blockRow >= this.dims.heightBlocks
    ) {
      return false
    }
    for (let dy = 0; dy < 2; dy += 1) {
      for (let dx = 0; dx < 2; dx += 1) {
        const idx = (blockRow * 2 + dy) * this.dims.steelCols + (blockCol * 2 + dx)
        if (this.steels[idx]) return true
      }
    }
    return false
  }

  private collectIndices(
    cells: boolean[],
    cols: number,
    rows: number,
    size: number,
    rect: Rect,
  ): number[] {
    const result: number[] = []
    const col1 = Math.max(0, Math.floor(rect.x / size))
    const col2 = Math.min(cols - 1, Math.floor((rect.x + rect.width) / size))
    const row1 = Math.max(0, Math.floor(rect.y / size))
    const row2 = Math.min(rows - 1, Math.floor((rect.y + rect.height) / size))
    for (let row = row1; row <= row2; row += 1) {
      for (let col = col1; col <= col2; col += 1) {
        const idx = row * cols + col
        if (cells[idx]) {
          result.push(idx)
        }
      }
    }
    return result
  }

  brickIndicesIn(rect: Rect): number[] {
    return this.collectIndices(
      this.bricks,
      this.dims.brickCols,
      this.dims.brickRows,
      ITEM_SIZE_MAP.BRICK,
      rect,
    )
  }

  steelIndicesIn(rect: Rect): number[] {
    return this.collectIndices(
      this.steels,
      this.dims.steelCols,
      this.dims.steelRows,
      ITEM_SIZE_MAP.STEEL,
      rect,
    )
  }

  brickRectAt(index: number): Rect {
    const size = ITEM_SIZE_MAP.BRICK
    const cols = this.dims.brickCols
    return {
      x: (index % cols) * size,
      y: Math.floor(index / cols) * size,
      width: size,
      height: size,
    }
  }

  steelRectAt(index: number): Rect {
    const size = ITEM_SIZE_MAP.STEEL
    const cols = this.dims.steelCols
    return {
      x: (index % cols) * size,
      y: Math.floor(index / cols) * size,
      width: size,
      height: size,
    }
  }

  /** 移除砖块子格，返回本次实际被破坏的子格索引列表 */
  removeBricks(indices: Iterable<number>): number[] {
    const removed: number[] = []
    for (const idx of indices) {
      if (this.bricks[idx]) {
        this.bricks[idx] = false
        removed.push(idx)
      }
    }
    if (removed.length > 0) {
      this.version += 1
    }
    return removed
  }

  /** 移除钢块子格，返回本次实际被破坏的子格索引列表 */
  removeSteels(indices: Iterable<number>): number[] {
    const removed: number[] = []
    for (const idx of indices) {
      if (this.steels[idx]) {
        this.steels[idx] = false
        removed.push(idx)
      }
    }
    if (removed.length > 0) {
      this.version += 1
    }
    return removed
  }

  /** 导出所有点亮的子格索引（供观战 welcome 初始化使用） */
  activeIndices(cells: boolean[]): number[] {
    const out: number[] = []
    for (let i = 0; i < cells.length; i += 1) {
      if (cells[i]) out.push(i)
    }
    return out
  }
}
