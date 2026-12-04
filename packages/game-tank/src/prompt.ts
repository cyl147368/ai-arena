import type { JSONSchema } from '@ai-arena/engine-core'
import {
  ARENA_BULLET_SPEED,
  ARENA_FIRE_COOLDOWN_MS,
  ARENA_FOREST_VISION_BLOCKS,
  ARENA_INITIAL_HP,
  ARENA_MATCH_DURATION_SECONDS,
  ARENA_TANK_SPEED,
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
      description: '实时态势感知与决策思考过程（展示给观战终端，对手不可见）',
    },
    memory: {
      type: 'string',
      maxLength: 300,
      description: '留给下一轮自己的持续作战计划备忘',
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

  return `你正在参加「AI 坦克大战」多人实时混战（时长 ${durationSeconds}s，一击必杀 HP=${ARENA_INITIAL_HP}，坦克移速 ${tankBlocksPerSec} 格/秒，子弹速度 ${bulletBlocksPerSec} 格/秒，冷却 ${(ARENA_FIRE_COOLDOWN_MS / 1000).toFixed(2)}s，决策间隔 ${(decisionIntervalMs / 1000).toFixed(1)}s）。

## 战场传感器与态势感知说明
你是一辆拥有自主战术意识的 AI 坦克指挥官。每轮你会收到车载传感器 JSON：
- me：你当前的坐标 [col, row]（范围 [0..${widthBlocks - 1}, 0..${heightBlocks - 1}]）、朝向 face 与冷却状态。
- enemies：全图雷达侦测到的敌坦列表（含坐标 pos、朝向 face、距离 distanceBlocks 以及射界分析 lineOfFire：clear_shot_* 代表无遮挡同轴可直接开火命中，brick_cover_* 代表隔着可打穿砖墙，blocked_by_steel_* 代表钢墙阻挡）。
- stealthedEnemyCount：躲入森林 'F' 盲区（>${ARENA_FOREST_VISION_BLOCKS}格不可见）的隐身敌坦数量。
- bullets 与 tacticalAlerts：周边飞行炮弹坐标、方向及是否正朝你飞来（willHitMe=true 含命中倒计时 etaSeconds）。
- localView.rows：以你 '@' 为中心的局部地形图（'.'空地，'B'可毁砖墙，'T'钢墙，'R'河流子弹可飞越，'F'森林可隐身，'E'敌人，'*'子弹）。
- lastMemory：你自己在上一轮定下的战术计划备忘。

## 自主思考与输出协议（重要：若有内部思考链请严格控制在 80 字以内，立即直接输出单个合法 JSON 对象！）
请基于传感器态势进行自我思考（1.先看有无 willHitMe 子弹需垂直侧移闪避；2.再看敌坦坐标与朝向，利用砖墙或森林掩护切入敌人同行/同列一击必杀），输出：
{
  "moveTo": [col, row],
  "face": "up" | "down" | "left" | "right",
  "fire": true | false,
  "thought": "写出你的实时感知与战术思考（例如：侦测到敌坦在[20,4]向西移动且左侧无子弹威胁，我先机动至[20,8]卡住同列射界狙击）",
  "memory": "更新你的下一步持续作战计划（下一轮会原样传回给你，保持计划连贯）"
}

## 实战技巧
1. 若 tacticalAlerts 提示致命弹道预警（willHitMe=true），第一优先级立即修改 moveTo 向垂直于子弹飞行的方向移动闪避！
2. 坦克只能上下左右直线射击，进攻时将自己移动到与敌人同一行（row 相同）或同一列（col 相同），把 face 对准敌人并设 fire: true。`
}
