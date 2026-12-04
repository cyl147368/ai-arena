// Adapted from feichao93/battle-city (MIT License), Copyright (c) 2026 feichao93

import { BLOCK_DISTANCE_THRESHOLD, BLOCK_TIMEOUT } from '../constants'
import type Tank from '../entities/Tank'
import { getDirectionInfo, primaryDirectionTo } from '../physics/geometry'
import type { Direction, Input } from '../types'
import type { SpotGraph } from './SpotGraph'

const REACH_EPS = 0.05

export type FollowStatus = 'moving' | 'arrived' | 'blocked'

/**
 * 沿 SpotGraph 路径连续行进：
 * 将同向节点合并为长直线段，拐弯帧在同一帧内完成转向对齐 + 前进，消除拐角停顿感。
 */
export default class PathFollower {
  private graph: SpotGraph | null = null
  private path: number[] = []
  private pathIndex = 0
  private segDir: Direction = 'down'
  private segAxis: 'x' | 'y' = 'y'
  private segSign: 1 | -1 = 1
  private segTarget = 0
  done = true

  private blockAcc = 0
  private lastX = 0
  private lastY = 0

  reset(): void {
    this.path = []
    this.pathIndex = 0
    this.done = true
    this.blockAcc = 0
  }

  begin(graph: SpotGraph, tank: Tank, path: number[] | null): boolean {
    this.graph = graph
    if (path == null || path.length < 2) {
      this.done = true
      return false
    }
    this.path = path
    const curSpot = graph.tankPosToSpot(tank)
    this.pathIndex = Math.max(0, path.indexOf(curSpot))
    this.blockAcc = 0
    this.lastX = tank.x
    this.lastY = tank.y
    this.nextSegment(tank)
    return !this.done
  }

  step(tank: Tank, delta: number): { move: Input | null; status: FollowStatus } {
    if (this.done || this.graph == null) {
      return { move: null, status: 'arrived' }
    }
    if (this.detectBlocked(tank, delta)) {
      return { move: null, status: 'blocked' }
    }

    // 若当前段已到终点，立即切换到下一段，不在拐点空耗物理帧
    let guard = 0
    while (!this.done && guard < 8) {
      const ahead = (this.segTarget - tank[this.segAxis]) * this.segSign
      if (ahead > REACH_EPS) {
        return {
          move: { type: 'move', direction: this.segDir, maxDistance: ahead },
          status: 'moving',
        }
      }
      this.nextSegment(tank)
      guard += 1
    }

    return { move: null, status: 'arrived' }
  }

  private nextSegment(tank: Tank): void {
    if (this.graph == null || this.pathIndex >= this.path.length - 1) {
      this.done = true
      return
    }
    const deltaStep = this.path[this.pathIndex + 1] - this.path[this.pathIndex]
    let count = 1
    while (
      this.pathIndex + count + 1 < this.path.length &&
      this.path[this.pathIndex + count + 1] - this.path[this.pathIndex + count] === deltaStep
    ) {
      count += 1
    }
    this.pathIndex += count
    const targetPos = this.graph.spotToTankPos(this.path[this.pathIndex])
    this.segDir = primaryDirectionTo(tank, targetPos)
    const { axis, delta } = getDirectionInfo(this.segDir)
    this.segAxis = axis
    this.segSign = delta
    this.segTarget = targetPos[axis]
    this.done = false
  }

  private detectBlocked(tank: Tank, delta: number): boolean {
    let blocked = false
    if (tank.frozenTimeout > 0) {
      this.blockAcc = 0
    } else {
      const moved = Math.abs(tank.x - this.lastX) + Math.abs(tank.y - this.lastY)
      this.blockAcc = moved <= BLOCK_DISTANCE_THRESHOLD ? this.blockAcc + delta : 0
      if (this.blockAcc >= BLOCK_TIMEOUT) {
        this.blockAcc = 0
        blocked = true
      }
    }
    this.lastX = tank.x
    this.lastY = tank.y
    return blocked
  }
}
