import type { GameConfig, GameEvent, GameResult, JSONSchema, PlayerMeta } from './types'

/**
 * 与具体游戏解耦的核心竞技场接口。
 * 无论是坦克大战、格斗还是策略生存，对局循环与模型调度层只依赖此契约。
 */
export interface Game<
  TAction = Record<string, unknown>,
  TObservation = Record<string, unknown>,
  TSpectatorState = Record<string, unknown>,
  TWelcomeState = Record<string, unknown>,
> {
  readonly gameId: string
  readonly name: string
  readonly actionSchema: JSONSchema

  /** 生成当前房间配置对应的系统规则提示词 */
  getRulesPrompt(): string

  /** 初始化/重置一局对战 */
  reset(config: GameConfig, players: PlayerMeta[]): void

  /** 获取单个玩家的受限视野观察（服务端强制战争迷雾） */
  observe(playerId: string): TObservation

  /** 应用单个玩家的最新高层意图（可在窗口边界批量调用） */
  applyAction(playerId: string, action: TAction): void

  /** 清除离线或超时超限玩家的持续动作 */
  clearAction(playerId: string): void

  /** 推进一个定步物理帧（默认 dt = 1000/60 ms） */
  step(dt: number): GameEvent[]

  /** 观众首次连入时下发的完整静态/初始状态（如完整地图） */
  spectatorWelcome(): TWelcomeState

  /** 观战广播快照（含计分板、思考气泡、计划状态） */
  spectatorState(): TSpectatorState

  /** 可选高频极简物理帧（仅含实体坐标/朝向/爆炸，单包 <300B 防公网 TCP 分片卡顿） */
  spectatorFastFrame?(): unknown

  /** 当前物理帧号 */
  getTick(): number

  /** 对局是否已满足结束条件 */
  isOver(): boolean

  /** 计算最终排名结果 */
  results(): GameResult[]
}
