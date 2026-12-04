export const DEFAULT_STEP_MS = 1000 / 60

/**
 * 与运行环境无关的固定步长累加器。
 * 提供 getAlpha() 返回剩余未满一步的时间比例 [0, 1)，用于 60Hz/120Hz/144Hz 任意刷新率子帧平滑插值。
 */
export class FixedStepLoop {
  private accumulatedMs = 0
  readonly stepMs: number
  readonly maxCatchUpSteps: number

  constructor(stepMs = DEFAULT_STEP_MS, maxCatchUpSteps = 10) {
    this.stepMs = stepMs
    this.maxCatchUpSteps = maxCatchUpSteps
  }

  reset(): void {
    this.accumulatedMs = 0
  }

  /** 当前物理步之间的插值系数 [0, 1) */
  getAlpha(): number {
    return Math.max(0, Math.min(0.9999, this.accumulatedMs / this.stepMs))
  }

  /** 输入真实流逝毫秒数，按固定 stepMs 回调 onStep，返回本轮执行的步数 */
  advance(elapsedMs: number, onStep: (dt: number) => void): number {
    this.accumulatedMs += Math.max(0, elapsedMs)
    let steps = 0
    while (this.accumulatedMs >= this.stepMs && steps < this.maxCatchUpSteps) {
      this.accumulatedMs -= this.stepMs
      onStep(this.stepMs)
      steps += 1
    }
    if (this.accumulatedMs >= this.stepMs * this.maxCatchUpSteps) {
      this.accumulatedMs = 0
    }
    return steps
  }
}
