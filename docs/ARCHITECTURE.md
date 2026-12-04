# AI Arena - 技术架构设计

## 一、项目概述

AI Arena 是一个 LLM 多智能体对战平台。每个玩家填入自己的模型 API 配置（base_url、api_key、model），服务端临时托管这些配置（仅内存、不落盘），调用模型获取决策，驱动坦克在地图上战斗。第一版实现坦克大战，后续可扩展格斗等其他游戏。

### 核心设计原则

1. **服务端权威**：所有规则、碰撞、伤害计算在服务端完成，模型只能提交意图
2. **游戏引擎与模型解耦**：引擎只认"观察 → 动作"协议，不关心背后是什么模型
3. **决策与模拟分离**：引擎以 60Hz 连续模拟，模型每 2 秒给出一次高层意图
4. **确定性物理**：同样的输入序列必然产生相同结果，支持回放和测试
5. **可扩展性**：新增游戏只需要实现 Game 接口，不修改核心循环和 API 层

### 技术栈

- **语言**：全栈 TypeScript
- **服务端**：Node.js 20+ + Fastify + ws
- **前端**：React 19 + PixiJS v8
- **构建**：pnpm workspace + tsup
- **测试**：vitest

## 二、整体架构

```
┌─────────────────────────────────────────────────────────────┐
│                        玩家浏览器                              │
│  ┌──────────────────┐          ┌──────────────────────┐     │
│  │ 加入表单         │          │ 观战页面 (PixiJS)     │     │
│  │ - base_url       │          │ - 渲染快照            │     │
│  │ - api_key (*)    │          │ - 显示计分板          │     │
│  │ - model          │          │ - 播放回放            │     │
│  └──────────────────┘          └──────────────────────┘     │
└─────────────────────────────────────────────────────────────┘
              │ HTTPS POST                    │ WebSocket (只读)
              ↓                                ↓
┌─────────────────────────────────────────────────────────────┐
│                       服务端 (Node.js)                        │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ API 层                                                  │  │
│  │  ├─ /api/rooms/join  (创建/加入房间)                   │  │
│  │  ├─ /api/rooms/:id   (房间状态)                        │  │
│  │  └─ /ws/spectate     (观战推送)                        │  │
│  └────────────────────────────────────────────────────────┘  │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ 房间管理 (RoomManager)                                  │  │
│  │  ├─ 玩家队列、匹配                                      │  │
│  │  ├─ 配置存储 (内存 Map，对局结束清除)                   │  │
│  │  └─ 对局生命周期                                        │  │
│  └────────────────────────────────────────────────────────┘  │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ 对局循环 (MatchRunner)                                  │  │
│  │  ├─ 固定 2 秒决策窗口                                   │  │
│  │  ├─ 并发调用所有模型 (ModelCaller + SSRF 防护)          │  │
│  │  ├─ 超时沿用上条指令                                    │  │
│  │  └─ 世界以 60Hz 连续推进                                │  │
│  └────────────────────────────────────────────────────────┘  │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ 游戏引擎 (packages/game-tank)                           │  │
│  │  ├─ ArenaScene：混战规则、出生、计分                    │  │
│  │  ├─ Physics：碰撞、子弹对撞、地形破坏                   │  │
│  │  ├─ Movement：移动、转向对齐、寻路                      │  │
│  │  ├─ LlmController：执行模型给出的持续性意图             │  │
│  │  └─ RandomBot：测试用随机对手                          │  │
│  └────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
              │ HTTPS POST
              ↓
┌─────────────────────────────────────────────────────────────┐
│          玩家的模型端点 (OpenAI 兼容接口)                      │
│          base_url/chat/completions                           │
└─────────────────────────────────────────────────────────────┘
```

## 三、目录结构

```
ai-arena/
├── packages/
│   ├── engine-core/              # 游戏无关的核心抽象
│   │   ├── src/
│   │   │   ├── Game.ts           # Game 接口定义
│   │   │   ├── Loop.ts           # 固定步长循环（60Hz）
│   │   │   ├── Snapshot.ts       # 快照类型
│   │   │   └── types.ts          # 通用类型
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   └── game-tank/                # 坦克大战游戏实现
│       ├── src/
│       │   ├── physics/          # 从 battle-city 搬来
│       │   │   ├── geometry.ts
│       │   │   ├── collision.ts
│       │   │   └── bullet-collision.ts
│       │   ├── map/
│       │   │   ├── TerrainMap.ts
│       │   │   └── parseStage.ts
│       │   ├── systems/
│       │   │   ├── movement.ts
│       │   │   ├── fire.ts
│       │   │   └── bullet.ts
│       │   ├── ai/
│       │   │   ├── pathfinding.ts
│       │   │   ├── spots.ts
│       │   │   └── path-follower.ts
│       │   ├── entities/
│       │   │   ├── Tank.ts
│       │   │   ├── Bullet.ts
│       │   │   └── Explosion.ts
│       │   ├── controllers/
│       │   │   ├── Controller.ts    # TankController 接口
│       │   │   ├── LlmController.ts # 执行模型意图
│       │   │   └── RandomBot.ts     # 随机 bot
│       │   ├── ArenaScene.ts        # 混战规则（新写）
│       │   ├── constants.ts
│       │   ├── values.ts
│       │   ├── random.ts
│       │   └── types.ts
│       ├── test/
│       │   ├── physics.test.ts   # 从 battle-city 搬来的测试
│       │   ├── arena.test.ts     # 新写：4 人混战确定性
│       │   └── llm-controller.test.ts
│       ├── package.json
│       └── tsconfig.json
│
├── apps/
│   ├── server/
│   │   ├── src/
│   │   │   ├── api/
│   │   │   │   ├── rooms.ts        # 房间 API
│   │   │   │   └── spectate.ts     # 观战 WebSocket
│   │   │   ├── match/
│   │   │   │   ├── RoomManager.ts  # 房间、匹配
│   │   │   │   ├── MatchRunner.ts  # 对局循环
│   │   │   │   └── ModelCaller.ts  # 调用模型 + SSRF 防护
│   │   │   ├── config.ts
│   │   │   ├── logger.ts
│   │   │   └── main.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   └── web/
│       ├── src/
│       │   ├── components/
│       │   │   ├── JoinForm.tsx    # 加入表单
│       │   │   ├── BattleView.tsx  # PixiJS 渲染
│       │   │   └── Scoreboard.tsx
│       │   ├── App.tsx
│       │   └── main.tsx
│       ├── index.html
│       ├── package.json
│       ├── tsconfig.json
│       └── vite.config.ts
│
├── docs/
│   ├── ARCHITECTURE.md           # 本文件
│   ├── IMPLEMENTATION.md         # 分阶段实现步骤
│   ├── API.md                    # HTTP/WebSocket API 协议
│   └── GAME_RULES.md             # 坦克大战规则
│
├── NOTICE                        # battle-city MIT 许可声明
├── package.json                  # workspace root
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── README.md
```

## 四、核心接口设计

### 4.1 Game 接口（engine-core）

所有游戏必须实现这个接口，对局循环只认它：

```typescript
export interface Game<TAction = any, TObservation = any> {
  /** 游戏唯一标识 */
  readonly gameId: string
  
  /** 游戏名称 */
  readonly name: string
  
  /** 动作的 JSON Schema，用于校验和生成提示词 */
  readonly actionSchema: JSONSchema
  
  /** 初始化对局 */
  reset(config: GameConfig, playerIds: string[]): void
  
  /** 获取某个玩家的观察（视野过滤由引擎强制执行） */
  observe(playerId: string): TObservation
  
  /** 推进一个物理步（16.67ms），应用所有玩家的动作 */
  step(actions: Map<string, TAction>, dt: number): GameEvent[]
  
  /** 获取观战用的全量状态 */
  spectatorState(): any
  
  /** 是否结束 */
  isOver(): boolean
  
  /** 对局结果 */
  results(): Map<string, GameResult>
}

export interface GameEvent {
  type: string
  data: any
}

export interface GameResult {
  rank: number
  kills: number
  score: number
}
```

### 4.2 TankController 接口（game-tank）

驾驶坦克的接口，键盘、随机 bot、模型都实现它：

```typescript
export interface TankController {
  /** 本 tick 的移动意图；null 表示停止 */
  move(tank: Tank, ctx: AIContext, delta: number): Input | null
  
  /** 本 tick 是否按着开火键 */
  fire(tank: Tank, ctx: AIContext, delta: number): boolean
}

export type Input =
  | { type: 'turn'; direction: Direction }
  | { type: 'forward'; maxDistance?: number }

export interface AIContext {
  world: CollisionWorld
  map: TerrainMap
  tanks: Tank[]
  bullets: Bullet[]
  time: number
  random: () => number
}
```

### 4.3 LlmController 实现

```typescript
export class LlmController implements TankController {
  private currentIntent: TankIntent | null = null
  private path: number[] | null = null
  
  constructor(private readonly playerId: string) {}
  
  /** 由 MatchRunner 在后台异步更新 */
  updateIntent(intent: TankIntent): void {
    this.currentIntent = intent
    if (intent.moveTo) {
      // 重新规划路径
      this.path = findPath(spots, tankSpot, targetSpot)
    }
  }
  
  move(tank: Tank, ctx: AIContext, delta: number): Input | null {
    if (!this.currentIntent) return null
    
    // 执行 moveTo：沿路径行驶
    if (this.path && this.path.length > 0) {
      return followPath(tank, this.path, ctx)
    }
    
    return null
  }
  
  fire(tank: Tank, ctx: AIContext, delta: number): boolean {
    return this.currentIntent?.fire ?? false
  }
}
```

### 4.4 坦克动作格式（模型输出）

```typescript
interface TankIntent {
  /** 目标格点坐标 [x, y]，单位是 block（16px）；到达后原地停止 */
  moveTo?: [number, number]
  
  /** 朝向，到达 moveTo 后转向这个方向 */
  face?: 'up' | 'down' | 'left' | 'right'
  
  /** 是否持续开火（冷却好了就打） */
  fire?: boolean
  
  /** 思考过程（只给观众看，不发给对手） */
  thought?: string

  /** 模型的跨窗口短期记忆（服务端原样保存并在下一窗口带回，保持上下文定长） */
  memory?: string
}
```

提示词里会告诉模型：
- 坐标系：左上角 (0, 0)，右下角 (31, 23)，单位是格
- 子弹速度：约每秒 3 格（已调慢）
- 视野：半径 8 格，看不到的东西不会出现在观察里
- `moveTo` 会一直执行，直到到达或收到新指令
- `fire` 表示"冷却好了就打"，不是只打一发

### 4.5 观察格式（发给模型）

```typescript
interface TankObservation {
  tick: number
  timeLeft: number  // 秒
  
  me: {
    pos: [number, number]  // 格点坐标
    face: Direction
    hp: number
    cooldown: number  // 秒
  }
  
  enemies: Array<{
    id: string
    pos: [number, number]
    face: Direction
    hp: number
  }>
  
  bullets: Array<{
    pos: [number, number]  // 像素坐标（子弹是连续的）
    dir: Direction
    owner: string
  }>
  
  terrain: {
    bricks: Array<[number, number]>  // 砖墙格点
    steels: Array<[number, number]>
    // 完整地图只在第一次下发
  }
  
  events: string[]  // 本窗口发生的事件
  lastMemory?: string // 上一窗口模型自己留下的短期记忆
}
```

## 五、安全设计

### 5.1 API Key 保护

- **传输**：只接受 HTTPS，`api_key` 通过请求体 JSON 传递（不放 URL）
- **存储**：只在 `Map<string, PlayerConfig>` 里保存到对局结束，key 是房间 ID + 玩家 ID
- **清理**：对局结束后立刻 `delete`，定时器兜底清理超时房间
- **日志**：所有日志和异常堆栈都过滤 `api_key` 字段，替换为 `***`

### 5.2 SSRF 防护

```typescript
import dns from 'node:dns'
import { Agent, fetch as undiciFetch } from 'undici'

// 使用自定义 lookup 钩子在同一次连接中完成 DNS 校验与建连，防止 DNS Rebinding (TOCTOU)
const ssrfSafeDispatcher = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return callback(err, [], 4)
        for (const addr of addresses) {
          if (isBlockedIP(addr.address)) {
            return callback(new Error(`SSRF_BLOCKED: ${addr.address}`), [], addr.family)
          }
        }
        callback(null, addresses)
      })
    },
  },
})

async function safeModelRequest(url: string, config: PlayerConfig, payload: unknown) {
  const parsed = new URL(url)
  const allowPrivate = process.env.ALLOW_PRIVATE_MODEL_URL === 'true' // 仅本地开发调 Ollama/代理时可开
  if (!allowPrivate && parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS is allowed')
  }

  return undiciFetch(url, {
    method: 'POST',
    dispatcher: allowPrivate ? undefined : ssrfSafeDispatcher,
    headers: {
      'Authorization': `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(1800),
  })
}

// 同时拦截 IPv4 私有/回环/链路本地/CGNAT 网段，以及 IPv6 ::1 / fe80::/10 / fc00::/7 / ::ffff: 映射地址
function isBlockedIP(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^::ffff:/, '')
  if (normalized.includes(':')) {
    return (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb') ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd')
    )
  }
  const parts = normalized.split('.').map(Number)
  return (
    parts[0] === 0 ||
    parts[0] === 10 ||
    parts[0] === 127 ||
    (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 169 && parts[1] === 254)
  )
}
```

### 5.3 输入校验

- 动作 JSON 用 Ajv 按 `actionSchema` 校验，不合法直接拒绝
- `moveTo` 坐标必须在地图范围内
- 字符串字段限制长度（`thought` 最多 500 字符）

## 六、性能与规模

### 6.1 单服务器容量估算

- **一个对局**：4 人 × 2 秒一次请求 = 2 QPS，持续 180 秒
- **模型响应时间**：1-3 秒（非思考模型）
- **并发对局数**：Node.js 单进程约 20-30 个对局（每个对局一个 `MatchRunner` 实例）
- **内存**：每个对局约 10-20 MB（包括地图、坦克、子弹、历史）

### 6.2 扩展方案（后续）

- 对局之间完全独立，可以水平扩展多个服务器
- 用 Redis 做房间注册表，玩家加入时分配到负载最低的服务器
- 观战可以单独拆出来做只读副本

## 七、数值设计

### 7.1 调慢子弹方案（第一版采用）

| 参数 | 原版 | 调整后 | 说明 |
|---|---|---|---|
| 坦克移速 | 2.8 格/秒 | 2.8 格/秒 | 保持不变 |
| 子弹速度 | 7.5-11 格/秒 | **2.5-3.5 格/秒** | 2 秒能飞 5-7 格，模型来得及躲 |
| 射击冷却 | 0.2-0.3 秒 | 1.0 秒 | 避免子弹太密集 |
| 地图大小 | 13×13 格 | **32×24 格** | 多人混战需要更大空间 |
| 视野半径 | 全图 | **8 格** | 战争迷雾 |
| 决策窗口 | - | **2 秒** | 模型给出新指令的间隔 |
| 对局时长 | - | **180 秒** | 3 分钟 |

### 7.2 保留原版速度方案（备选）

如果选这个方案，需要：
- 保留 `self-defense.ts` 的躲子弹逻辑
- 模型可以下达 `dodge: true` 意图，由引擎接管躲避
- 提示词里说明"躲子弹由系统自动完成"

## 八、开发环境

### 8.1 依赖安装

```bash
cd E:\github\ai-arena
pnpm install
```

### 8.2 本地开发

```bash
# 终端 1：启动服务端（带热重载）
pnpm --filter @ai-arena/server dev

# 终端 2：启动前端（Vite）
pnpm --filter @ai-arena/web dev

# 终端 3：运行测试（watch 模式）
pnpm --filter @ai-arena/game-tank test --watch
```

### 8.3 测试策略

- **单元测试**：物理、碰撞、寻路，从 battle-city 搬来的测试全部保留
- **确定性测试**：同样的种子和输入序列，两次运行结果必须完全一致
- **集成测试**：无头跑完一局 4 人混战，检查最终排名和击杀数
- **手动测试**：用真实模型打 10 局，确认没有卡死和异常

## 九、部署

### 9.1 构建

```bash
pnpm build
# 输出：
#   packages/engine-core/dist/
#   packages/game-tank/dist/
#   apps/server/dist/
#   apps/web/dist/
```

### 9.2 生产运行

```bash
cd apps/server/dist
NODE_ENV=production node main.js

# 环境变量：
# - PORT：监听端口（默认 3000）
# - LOG_LEVEL：日志级别（默认 info）
# - MAX_ROOMS：最大房间数（默认 50）
```

### 9.3 Nginx 配置

```nginx
upstream arena_backend {
    server 127.0.0.1:3000;
}

server {
    listen 443 ssl http2;
    server_name arena.example.com;
    
    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;
    
    location /api {
        proxy_pass http://arena_backend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
    
    location /ws {
        proxy_pass http://arena_backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
    
    location / {
        root /path/to/apps/web/dist;
        try_files $uri /index.html;
    }
}
```

## 十、监控与日志

### 10.1 关键指标

- 活跃房间数
- 平均模型响应时间
- 超时率（模型未在 2 秒内响应）
- 对局完成率（正常结束 vs 异常退出）
- 观战连接数

### 10.2 日志分级

- **ERROR**：模型调用失败、SSRF 拦截、引擎崩溃
- **WARN**：模型超时、动作校验失败、玩家断线
- **INFO**：房间创建/销毁、对局开始/结束
- **DEBUG**：每个决策窗口的详细信息（开发时开启）

## 十一、后续扩展

### 11.1 新增游戏

实现 `Game` 接口，注册到 `GameRegistry`：

```typescript
class FightingGame implements Game<FightAction, FightObservation> {
  gameId = 'fighting'
  name = '格斗竞技'
  actionSchema = { ... }
  
  reset(config, playerIds) { ... }
  observe(playerId) { ... }
  step(actions, dt) { ... }
  spectatorState() { ... }
  isOver() { ... }
  results() { ... }
}

GameRegistry.register(FightingGame)
```

### 11.2 多种接入方式

- **MCP 接入**：写一个 MCP 服务器包装器，工具是 `join_game`、`tank_act`
- **自带 Agent**：玩家自己写客户端，通过 WebSocket 拉取观察和提交动作
- **托管代码**：玩家上传 JS 代码，在沙箱里执行

### 11.3 比赛模式

- ELO 排名
- 锦标赛（单淘汰、双淘汰）
- 训练模式（对战内置 bot）

---

**下一步**：阅读 [IMPLEMENTATION.md](./IMPLEMENTATION.md) 查看分阶段实现步骤。
