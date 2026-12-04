import type { JSONSchema } from '@ai-arena/engine-core'
import {
  ARENA_BULLET_SPEED,
  ARENA_FIRE_COOLDOWN_MS,
  ARENA_FOREST_VISION_BLOCKS,
  ARENA_INITIAL_HP,
  ARENA_MATCH_DURATION_SECONDS,
  ARENA_TANK_SPEED,
  ARENA_VISION_BLOCKS,
  BLOCK_SIZE,
} from './constants'

export const TANK_ACTION_SCHEMA: JSONSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    moveTo: {
      type: 'array',
      items: { type: 'integer' },
      minItems: 2,
      maxItems: 2,
      description: '目标格点坐标 [col, row]，左上角为 [0, 0]',
    },
    face: {
      type: 'string',
      enum: ['up', 'down', 'left', 'right'],
      description: '到达目标或停止时面朝的方向（决定开火方向）',
    },
    fire: {
      type: 'boolean',
      description: '是否持续开火（冷却结束即自动沿当前朝向发射）',
    },
    thought: {
      type: 'string',
      maxLength: 500,
      description: '简短战术思考（仅展示给观众，对手不可见）',
    },
    memory: {
      type: 'string',
      maxLength: 300,
      description: '留给下一决策窗口的短期记忆摘要（如敌人最后出现方位或战术计划）',
    },
  },
  additionalProperties: false,
}

export function buildTankRulesPrompt(
  widthBlocks: number,
  heightBlocks: number,
  durationSeconds = ARENA_MATCH_DURATION_SECONDS,
  decisionIntervalMs = 2000,
): string {
  const tankBlocksPerSec = ((ARENA_TANK_SPEED * 1000) / BLOCK_SIZE).toFixed(1)
  const bulletBlocksPerSec = ((ARENA_BULLET_SPEED * 1000) / BLOCK_SIZE).toFixed(1)

  return `你正在参加「AI 坦克大战」多人实时混战。你的目标是在 ${durationSeconds} 秒内击杀尽可能多的敌方坦克并减少自身阵亡。

## 战场与物理规则
- 网格坐标系：宽 ${widthBlocks} × 高 ${heightBlocks} 格，左上角 [0, 0]，右下角 [${widthBlocks - 1}, ${heightBlocks - 1}]。
- 观察中的 localView.rows 是以你 (@) 为中心的局部字符图：'.'空地，'B'可毁砖墙，'T'不可毁钢墙，'R'河流（阻挡坦克但子弹可飞越），'F'森林（入林隐蔽，${ARENA_FOREST_VISION_BLOCKS}格内才暴露），'E'敌人，'*'子弹。
- 坦克一击必杀（HP=${ARENA_INITIAL_HP}），移速 ${tankBlocksPerSec} 格/秒，子弹速度 ${bulletBlocksPerSec} 格/秒（冷却 ${(ARENA_FIRE_COOLDOWN_MS / 1000).toFixed(2)}s，上限 2 发）。

## 动作输出要求（极速模式：切勿长篇推理，立即直接返回单行 JSON！）
{"moveTo":[col,row],"face":"up"|"down"|"left"|"right","fire":true,"thought":"25字内简述意图","memory":"简短备忘"}

## 实战技巧
1. 注意观察 bullets 数组中的敌方子弹飞行方向（dir）与像素/格点位置，若子弹正朝你所在行/列袭来，立即设置垂直方向的 moveTo 侧移躲避！
2. 坦克只能朝上/下/左/右直线射击，攻击敌人时请将自己移动到与敌人同一行（row 相同）或同一列（col 相同），并将 face 对准敌人同时设 fire: true。`
}
