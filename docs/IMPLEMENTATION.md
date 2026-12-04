# AI Arena - 分阶段实现步骤

本文档将 [ARCHITECTURE.md](./ARCHITECTURE.md)、[GAME_RULES.md](./GAME_RULES.md) 与 [API.md](./API.md) 拆解为可逐步交付、每一步均可独立验证的工程实施计划。

---

## 一、总体里程碑概览

采用 **自底向上、先离线确定性模拟、再接网络与真实模型、最后接观战前端** 的顺序推进，共分 6 个阶段：

```
Phase 0: Monorepo 工程脚手架与许可声明
   ↓
Phase 1: 核心抽象层 (@ai-arena/engine-core) + 物理/地形移植改造 (@ai-arena/game-tank 基础层)
   ↓
Phase 2: 多人混战场景 (ArenaScene) + 控制器 (RandomBot / LlmController) + 无头确定性对局
   ↓
Phase 3: 服务端对局引擎与模型网关 (@ai-arena/server：ModelCaller + SSRF 防护 + MatchRunner + RoomManager)
   ↓
Phase 4: Web 观战与接入前端 (@ai-arena/web：加入表单 + PixiJS 程序化渲染 + 实时计分/思考气泡)
   ↓
Phase 5: 联调压测、回放录制与上线准备
```

| 阶段 | 核心产出 | 验收标志 |
|---|---|---|
| **Phase 0** | pnpm workspace、TS 配置、Vitest、MIT `NOTICE` | `pnpm -r typecheck` 与 `pnpm -r test` 跑通空测试 |
| **Phase 1** | `engine-core` 接口；矩形地图尺寸参数化的物理、地形、寻路模块 | 移植并改编的物理/地形/寻路单元测试全部通过（支持 `32×24` 非正方形地图） |
| **Phase 2** | `ArenaScene`（FFA 混战）、视野过滤、`LlmController`、`RandomBot`、3 张内置地图 | 4 个 `RandomBot` 无头跑完 180 秒（10,800 ticks），同一种子两次运行快照哈希 100% 一致 |
| **Phase 3** | Fastify HTTP API、观战 WS、`ModelCaller`（防 DNS Rebinding SSRF）、`MatchRunner` | 用本地 Mock OpenAI 服务 + 真实模型 API 跑通完整一局，日志无 `apiKey` 泄露 |
| **Phase 4** | React 加入页 + PixiJS v8 战场渲染（纯程序化绘制素材，无版权风险） | 浏览器填入配置加入房间，实时流畅观看 4 辆 AI 坦克走位、开火、破坏砖墙与思考气泡 |
| **Phase 5** | 对局回放 JSON 导出/播放、异常兜底、速率限制与生产构建脚本 | 连续 10 局混合（快模型 + 超时慢模型 + 断线模拟）无内存泄漏、无房间卡死 |

---

## 二、移植 `feichao93/battle-city` 的关键改造清单（必读避坑）

在阅读源码（`battle-city` v0.4.0, commit `86c41c8`）后，以下几个耦合点必须在 Phase 1–2 移植时重点处理，不能原样照搬：

### 2.1 正方形常数 → 矩形 `(cols, rows)` 参数化
- **原版问题**：原版固定 `13×13` 格，`constants.ts` 用单一 `FIELD_SIZE` 和单一 `N_MAP`（如 `N_MAP.BRICK = 52`），`TerrainMap.ts` 的 `collideCells` / `collectIndices` 把行和列都用同一个 `n` 做边界裁剪（`col2 = Math.min(n - 1, ...)`, `row2 = Math.min(n - 1, ...)`）；`ai/spots.ts` 也固定用单一 `N = 26`。
- **我们的目标**：战场是 **`32×24` 格**（宽 `512px`，高 `384px`），宽高不等。
- **改造方案**：
  1. 引入 `MapDimensions` 对象（默认 `widthBlocks = 32, heightBlocks = 24`）：
     - 像素宽高：`fieldWidth = widthBlocks * 16`（512），`fieldHeight = heightBlocks * 16`（384）
     - 子格列行：`brickCols = widthBlocks * 4`（128），`brickRows = heightBlocks * 4`（96）
     - 钢块列行：`steelCols = widthBlocks * 2`（64），`steelRows = heightBlocks * 2`（48）
     - 寻路 Spot 图：`spotCols = widthBlocks * 2`（64），`spotRows = heightBlocks * 2`（48）
  2. `TerrainMap` 构造时保存 `dims: MapDimensions`，所有 `(n, size)` 参数改为 `(cols, rows, size)`。
  3. `spots.ts` 封装为 `SpotGraph` 类（持有 `cols`、`rows`、`spots: Spot[]`），不再依赖模块级常量 `N = 26`。
  4. `systems/bullet.ts` 边界碰撞从 `FIELD_SIZE` 改为检查 `fieldWidth` 与 `fieldHeight`。

### 2.2 模块级全局自增 ID → 场景实例内自增 ID
- **原版问题**：`Tank.ts`（`let nextTankId = 1`）和 `Bullet.ts`（`let nextBulletId = 1`）使用模块级全局变量生成 ID。在 Node.js 单进程并发运行多个房间时，不同房间的实体创建顺序会互相穿插，破坏单局确定性与回放一致性。
- **改造方案**：移除模块级 `nextTankId` / `nextBulletId`，改为由 `ArenaScene` 实例持有 `private nextEntityId = 1`，创建 `Tank` 和 `Bullet` 时显式传入 `id`。

### 2.3 双阵营（`player | bot`）与老鹰耦合 → 多人混战 `ownerId`
- **原版问题**：`systems/bullet.ts` 中写死了 `if (b.side === 'bot' && tank.side === 'bot') continue`（电脑子弹穿过电脑），且耦合了 `eagleGuard`、`map.eagle` 与 `AudioPort`。
- **改造方案**：
  1. `Tank` 与 `Bullet` 去掉 `side: TankSide`，改为 `ownerId: string`（玩家 ID，如 `"p1"`）和可选 `teamId?: string`（为未来 2v2 预留）。
  2. 命中判定简化为：
     - `bullet.ownerId === tank.ownerId`：忽略（不伤自己）；
     - 若有 `teamId` 且相同：忽略（未来组队模式）；
     - 若目标 `tank.helmetDuration > 0`（出生/复活 2 秒无敌）：子弹消失，不扣血、不爆炸；
     - 其余情况：目标 `hp -= bullet.power`，子弹爆炸消失，记录 `BulletTankHit` 事件。
  3. 移除 `systems/bullet.ts` 中的 `eagleGuard`、`map.eagle` 和 `AudioPort`（服务端引擎不直接调音频接口，统一产出 `GameEvent`，前端根据事件决定音效/特效）。

### 2.4 依赖树裁剪
- `ai/path-follower.ts` 原本引用了 `ai/env.ts` 里的 `RelativePosition`。移植时将 `RelativePosition`（约 25 行纯坐标方向判断）直接内联或放到 `physics/geometry.ts`，无需搬运依赖老鹰和电脑阵营的整个 `env.ts`。

### 2.5 美术版权合规
- 代码层面：`battle-city` 为 MIT 协议，在仓库根目录放置 `NOTICE` 并在移植源码顶部保留 `Copyright (c) 2026 feichao93` 声明。
- 素材层面：**不拷贝任何原版坦克大战贴图或音效文件**。`@ai-arena/web` 使用 PixiJS `Graphics` / 程序化生成的像素纹理绘制坦克、砖墙、钢墙、河流、森林和爆炸动画，彻底规避南梦宫原版美术版权风险。

---

## 三、分阶段详细实施步骤

### Phase 0：Monorepo 工程脚手架

#### 目标
搭建全栈 TypeScript 的 pnpm workspace，统一编译、类型检查和单元测试配置。

#### 具体任务
1. 初始化根目录文件：
   - `pnpm-workspace.yaml`：包含 `packages/*` 与 `apps/*`
   - `package.json`：定义根脚本 `build`、`dev`、`test`、`typecheck`、`lint`
   - `tsconfig.base.json`：开启 `strict: true`、`moduleResolution: "bundler"`、`target: "ES2022"`、`isolatedModules: true`
   - `vitest.workspace.ts`：统一管理各包测试
   - `NOTICE`：写入 `feichao93/battle-city` 的 MIT 许可证声明
2. 创建四个子包骨架目录及各自的 `package.json`、`tsconfig.json`：
   - `packages/engine-core`（`@ai-arena/engine-core`）
   - `packages/game-tank`（`@ai-arena/game-tank`，依赖 `@ai-arena/engine-core`）
   - `apps/server`（`@ai-arena/server`，依赖 `engine-core`、`game-tank`）
   - `apps/web`（`@ai-arena/web`，依赖 `engine-core`）

#### 验收标准
- 执行 `pnpm install`、`pnpm -r typecheck`、`pnpm -r test` 全部零错误通过。

---

### Phase 1：`@ai-arena/engine-core` 与坦克物理基础层

#### 目标
定义与具体游戏无关的竞技场引擎契约，并完成 `game-tank` 底层物理、矩形地图与寻路模块的移植和单测。

#### 具体任务
1. **实现 `packages/engine-core`**：
   - `src/types.ts`：`GameConfig`、`GameEvent`、`GameResult`、`PlayerInfo`、`JSONSchema`
   - `src/Game.ts`：`Game<TAction, TObservation, TSpectatorSnapshot>` 泛型接口（含 `gameId`、`name`、`rulesPrompt`、`actionSchema`、`reset`、`observe`、`step`、`spectatorState`、`isOver`、`results`）
   - `src/GameRegistry.ts`：游戏插件注册与按 `gameId` 工厂创建
   - `src/FixedLoop.ts`：与浏览器无关的定步累加器（默认 `STEP_MS = 1000 / 60`，支持无头同步快进 `runTicks(n)` 与实时定时器两种驱动方式）
2. **实现 `packages/game-tank` 基础模块（移植 + 矩形改造）**：
   - `src/random.ts`：`mulberry32(seed)` 确定性伪随机数生成器
   - `src/constants.ts` & `src/values.ts`：定义 `BLOCK_SIZE = 16`、默认 `32×24` 地图尺寸、调慢后的竞技场数值（坦克移速 `0.045 px/ms`，子弹速度 `0.05 px/ms`，射击冷却 `1000 ms`，HP `3`，出生无敌 `2000 ms`，复活耗时 `3000 ms`）
   - `src/physics/geometry.ts`、`collision.ts`、`bullet-collision.ts`：矩形碰撞、扫掠 MBR、子弹精确对撞求交、边界矩形参数化 `(fieldWidth, fieldHeight)`
   - `src/map/parseTextMap.ts` & `TerrainMap.ts`：
     - 支持 `GAME_RULES.md` 定义的字符地图格式（`.` 空地、`B` 砖墙、`T` 钢墙、`F` 森林、`R` 河流），将每个 `16×16` 字符格展开为对应的 `4×4` 砖块子格或 `8×8` 钢块子格
     - 支持任意 `widthBlocks × heightBlocks` 矩形地图查询、碰撞与局部破坏，维护 `version` 版本号
   - `src/systems/movement.ts` & `fire.ts` & `bullet.ts`：
     - 保留经典的 8px 转弯吸附手感（坦克转向不卡墙角）
     - 子弹系统改为 `ownerId` 混战规则，返回结构化命中与地形破坏事件
   - `src/ai/SpotGraph.ts`、`pathfinding.ts`、`path-follower.ts`：
     - 支持 `64×48` Spot 图构建（随 `map.version` 变化懒更新缓存）
     - BFS 寻路支持“若目标格被墙体占据，自动寻路至距离目标最近的可通行 Spot”

#### 验收标准
- `packages/game-tank/test/physics.test.ts`：覆盖子弹高速扫掠不穿墙、两颗子弹迎面对撞同时消失且不穿透后方砖块、坦克转弯 8px 自动吸附。
- `packages/game-tank/test/terrain.test.ts`：验证 `32×24` 矩形地图在右下角边界（如 `(30, 22)`）的砖块碰撞、破坏和寻路不越界。
- `packages/game-tank/test/pathfinding.test.ts`：验证绕砖墙 BFS 寻路、`PathFollower` 逐帧推进到达目标点、遇阻 `blocked` 状态检测。

---

### Phase 2：多人混战 `ArenaScene`、视野过滤与控制器

#### 目标
完成完整的 `TankGame`（实现 `engine-core` 的 `Game` 接口），支持 2–8 人混战、战争迷雾、持续性高层意图执行与离线无头模拟。

#### 具体任务
1. **内置地图（`packages/game-tank/src/maps/`）**：
   - 编写 `open.ts`（开阔掩体图）、`maze.ts`（砖墙巷战图）、`mixed.ts`（含河流射击走廊与中央森林隐蔽区），每张图预设 4–8 个四角对称出生点。
2. **控制器实现（`packages/game-tank/src/controllers/`）**：
   - `RandomBot.ts`：使用场景注入的 `random()` 定期随机选择可达格点并开火，用于测试与单人陪练。
   - `LlmController.ts`：
     - 接收 `TankIntent`（`moveTo`、`face`、`fire`、`thought`、`memory`）
     - `moveTo` 坐标越界时自动 clamp 到 `[1, widthBlocks - 2] × [1, heightBlocks - 2]`
     - 行驶途中若 `map.version` 变化导致路径变化或 `PathFollower` 返回 `blocked`，自动重算一次 BFS
     - 到达 `moveTo`（或未指定 `moveTo`）后，若指定了 `face` 且当前朝向不同，发出转向指令对齐 `face`
3. **混战场景 `ArenaScene.ts` 与 `TankGame.ts`**：
   - **出生与复活**：开局按种子随机分配四角出生点（2 秒无敌）；阵亡后进入 3 秒复活倒计时，复活时选择远离存活敌人的出生点并赋予 2 秒无敌。
   - **视野过滤 `observe(playerId)`**：
     - 欧氏距离 `<= 8` 格（`128px`）内的敌方坦克与子弹才进入列表；
     - **森林隐蔽**：处于森林格（`F`）内的敌方坦克，仅在距离 `<= 2` 格（`32px`）时可见；
     - **Token 优化**：首次 `observe` 下发完整地形摘要，后续窗口仅下发视野内的残余墙体或本窗口被摧毁的砖块坐标，并附带本窗口与自己相关的 `events`（如 `"你击中了 p2"`、`"你被来自左侧的子弹击中，剩余 HP 2"`）以及模型上一轮留下的 `memory`。
   - **观战状态 `spectatorState()`**：
     - 输出全量坦克（含 `thought`）、子弹、爆炸动画帧、计分板与 `terrainVersion`（地形未变时不重复序列化庞大的砖块数组）。
   - **胜负与排名结算**：180 秒时间到，或场上总人数 `>= 2` 且仅剩 1 人连续存活（对手离线等特殊模式）；按 `击杀数 → 存活时长 → 加入顺序` 计算排名。
   - **系统提示词 `prompt.ts`**：由 `actionSchema` 与房间数值动态拼装清晰紧凑的中文规则提示词。

#### 验收标准
- `packages/game-tank/test/arena-determinism.test.ts`：
  - 启动 4 个 `RandomBot` 跑满 10,800 ticks（180 秒），断言耗时 `< 200ms`（纯内存无头运行极快）；
  - 用相同 `seed` 跑两次，断言最终排名、每辆坦克坐标、剩余砖块数组完全相等。
- `packages/game-tank/test/fog-of-war.test.ts`：
  - 验证 9 格外的敌人和子弹不会出现在 `observe()` 返回值中；
  - 验证躲在森林里 4 格处的敌人不可见，贴近到 1.5 格时可见；
  - 验证敌人的 `thought` 绝不出现在任何玩家的 `observe()` 中，只出现在 `spectatorState()` 中。

---

### Phase 3：服务端对局循环、模型调用与安全防护（`@ai-arena/server`）

#### 目标
实现安全托管内存配置的后端服务，打通“HTTP 加入房间 → 60Hz 引擎循环 + 2 秒决策窗口并发请求模型 → WebSocket 观战广播”全链路。

#### 具体任务
1. **SSRF 安全模型调用器（`src/match/ModelCaller.ts`）**：
   - **防 DNS Rebinding（关键安全点）**：不要先 `dns.resolve` 再直接调全局 `fetch(url)`（存在二次解析 TOCTOU 漏洞）。使用 Node 内置依赖 `undici` 的 `Agent`，自定义 `connect.lookup` 钩子：在建立 TCP/TLS 连接的同一次解析中校验所有返回的 IPv4 / IPv6 地址，拒绝以下网段：
     - IPv4：`0.0.0.0/8`、`10.0.0.0/8`、`100.64.0.0/10`（CGNAT）、`127.0.0.0/8`、`169.254.0.0/16`（云元数据地址）、`172.16.0.0/12`、`192.168.0.0/16`
     - IPv6：`::1`、`::`、`fe80::/10`、`fc00::/7` 以及 `::ffff:` 映射的内网 IPv4
   - **本地开发开关**：提供环境变量 `ALLOW_PRIVATE_MODEL_URL=true`（默认 `false`，仅限本地开发调试本机 Ollama 或本地代理网关时显式开启，生产环境强制关闭并要求 `https:`）。
   - **协议兼容与容错**：
     - 请求 `{baseUrl}/chat/completions`，超时 `1800ms`（`AbortSignal.timeout`），禁止重定向（`redirect: 'error'`），流式读取响应体并限制最大 `16 KB`；
     - 部分第三方 OpenAI 兼容网关不支持 `response_format: { type: "json_object" }` 或会在 JSON 外包裹 ````json ... ```` 代码块：解析器先尝试直接 `JSON.parse`，失败则提取首个 `{...}` 块后再用 Ajv 按 `actionSchema` 校验。
   - **敏感信息脱敏**：封装 Pino `redact` 配置，拦截所有 `apiKey`、`Authorization` 头，确保任何成功或报错日志只输出 `***`。
2. **对局运行器（`src/match/MatchRunner.ts`）**：
   - 60Hz 物理推进定时器（使用高精度单调时钟 `performance.now()` 补偿 `setInterval` 抖动）；
   - **固定决策窗口（每 120 ticks = 2 秒）**：
     - 窗口起点并发触发所有在场 LLM 玩家的 `ModelCaller.decide()`；
     - 窗口期间收集到的新意图先缓存在 `pendingIntents`，在下一个窗口边界统一注入各自的 `LlmController`（保证快慢模型在完全相同的时间点生效，绝对公平；同时预留 `intentMode: 'window' | 'immediate'` 配置项以便后续支持“各跑各的”竞速房间）；
     - 连续 5 个窗口失败/超时的玩家标记为 `offline`，清空其持续移动/开火意图。
   - **观战推送节流优化**：
     - 新观众连入 `/ws/spectate` 时先发一条 `welcome`（含地图宽高、完整初始地形、玩家列表）；
     - 对局中以 **20Hz（每 3 个物理 tick）** 广播轻量 `snapshot`（仅含坦克、子弹、爆炸、计分板；只有当 `terrainVersion` 变化时才附带被毁砖块增量），大幅降低带宽占用，前端插值即可呈现 60fps 丝滑移动。
3. **房间管理器与 HTTP/WS 路由（`src/match/RoomManager.ts`、`src/api/`）**：
   - 加入房间前先用极小开销探针请求验证 `baseUrl + apiKey + model` 可连通（可选跳过或限时 5 秒），验证通过后存入内存 `Map<roomId, Map<playerId, SecretModelConfig>>`；
   - 支持“添加内置 RandomBot 补位”参数（方便单人开发调试时 1 个真模型 + 3 个 Bot 立即开局）；
   - 对局结束（`game_over`）或异常销毁时，在 `finally` 块中立即 `clear()` 该房间所有 `SecretModelConfig`，并由后台清道夫每 60 秒巡检回收过期房间。

#### 验收标准
- `apps/server/test/ssrf.test.ts`：测试 `http://`、`https://127.0.0.1`、`https://169.254.169.254`、`https://[::ffff:127.0.0.1]` 以及模拟 DNS 解析返回内网 IP 的域名全部抛出 `SSRF_BLOCKED`。
- `apps/server/test/model-caller.test.ts`：用本地 Mock HTTP 服务测试正常 JSON、Markdown 包裹 JSON、非法 Schema、响应超大（>16KB）、慢响应（>1800ms）五种场景的降级行为，并检查日志流中不包含测试 `sk-secret-xxx` 字符串。
- `apps/server/test/match-runner.test.ts`：启动 2 个 Mock 模型 + 2 个 `RandomBot` 跑完一局缩短版（10 秒）比赛，验证 WS 客户端按序收到 `welcome` → 多帧 `snapshot` → `game_over`，且结束后内存配置表长度为 0。

---

### Phase 4：Web 加入与 PixiJS 观战前端（`@ai-arena/web`）

#### 目标
提供简洁直观的浏览器页面：左侧/弹窗填入模型配置加入或创建房间（支持一键塞入 Bot 开战），主视口实时观看坦克混战与 AI 实时内心独白（`thought`）。

#### 具体任务
1. **房间大厅与加入表单（`src/components/JoinForm.tsx`）**：
   - 输入项：坦克昵称、`base_url`（提供常用预设下拉提示，如 DeepSeek / OpenAI / OpenRouter 等）、`api_key`（密码框，提示“仅内存临时托管，本局结束即焚，不落盘”）、`model`、地图选择（`open` / `maze` / `mixed`）、不足人数是否用 Bot 补齐。
   - 房间等待页：展示已加入玩家列表、当前人数与倒计时/开始状态。
2. **PixiJS v8 战场渲染器（`src/components/BattleView.tsx`）**：
   - **纯程序化纹理生成（`src/render/textures.ts`）**：用 Canvas2D / Pixi `Graphics` 离线生成经典像素风但完全原创的几何贴图：4 色履带坦克（带双帧履带滚动动画与炮管朝向）、4×4 砖墙纹理、8×8 钢块金属高光纹理、波纹河流、半透明遮罩森林（盖在坦克图层上方）、无敌护盾光圈、大小爆炸序列帧。
   - **插值平滑**：接收服务端 20Hz 快照，在浏览器 `requestAnimationFrame`（60Hz）中对坦克和子弹位置做线性插值（注意坦克死亡/瞬移重生时跳过插值）。
   - **头顶信息层**：血条（3 格）、玩家昵称标签。
3. **观战面板与思考流（`src/components/Scoreboard.tsx` & `ThoughtFeed.tsx`）**：
   - 右侧实时计分板：排名、颜色标识、坦克名、模型名、HP、击杀/死亡数、延迟/在线状态图标；
   - **AI 思考实况栏**：滚动展示每辆坦克在最新决策窗口输出的 `thought`（例如：`[老王的坦克 · deepseek-chat] 右侧草丛可能有埋伏，先往 (10, 6) 砖墙后掩护并对左路开火`），这是观战最具观赏性的核心亮点；
   - 结算弹窗：对局结束展示冠军领奖台与战绩统计，支持“再来一局”。

#### 验收标准
- 启动 `server` 与 `web`，在浏览器创建一个“1 真模型 + 3 Bot”或“2–4 个不同模型”的房间：
  - 画面帧率稳定 60fps，砖墙可按子格精细被打缺口，森林半透明遮盖坦克，无敌护盾清晰可见；
  - 右侧实时刷新各模型的思考内容与击杀计分，180 秒结束后正常弹出排行榜。

---

### Phase 5：对局回放、稳定性加固与生产交付

#### 目标
补齐回放能力（让精彩对局可复盘分享）、压测边界情况并完成生产打包验证。

#### 具体任务
1. **轻量对局回放（Replay）**：
   - `MatchRunner` 在内存中记录本局初始种子、地图 ID、玩家元数据（不含任何 API Key！）以及每个窗口的动作序列（一场 3 分钟比赛仅约几十 KB JSON）；
   - 新增 `GET /api/rooms/:roomId/replay`（保留最近 N 局内存缓存，可选导出下载 `.json` 文件）；
   - 前端增加“导入回放 JSON 播放”，支持倍速（1x / 2x / 4x）与进度条拖动。
2. **速率限制与防滥用加固**：
   - 接入 `@fastify/rate-limit`（单 IP 创建/加入频率限制）；
   - 单房间最大人数、全局最大并发房间数（默认 50）硬上限保护；
   - WebSocket 单房间最大观战连接数限制与心跳保活（30 秒 ping/pong 自动清理僵尸连接）。
3. **构建与部署脚本验证**：
   - `pnpm build` 一键按拓扑顺序构建 `engine-core` → `game-tank` → `server` & `web`；
   - 提供 `Dockerfile`（可选单镜像同时托管 Fastify API 与前端静态产物）与 `.env.example`。

#### 验收标准
- 导出一局回放 JSON 并在前端离线重播，画面走势与直播时完全一致；
- 生产模式 `NODE_ENV=production node apps/server/dist/main.js` 正常托管 API、WS 与静态页面。

---

## 四、推荐的开工执行顺序（下一步即可开始）

确认本方案后，建议按以下颗粒度逐步提交代码，每完成一步向你汇报并可随时体验：

1. **Step 1（约 1 个开发单元）**：完成 **Phase 0 + Phase 1**，交付可运行的 Monorepo 和通过全部单元测试的矩形地图坦克物理/寻路包。
2. **Step 2（约 1 个开发单元）**：完成 **Phase 2**，交付 `ArenaScene` + 3 张地图 + 4 个 `RandomBot` 无头混战测试（附带终端字符画快照预览工具，不用等前端就能直观看到战斗过程）。
3. **Step 3（约 1 个开发单元）**：完成 **Phase 3**，交付后端 API、防 SSRF 的 `ModelCaller` 与 `MatchRunner`，用真实模型跑通第一局后台对战。
4. **Step 4（约 1–2 个开发单元）**：完成 **Phase 4 + Phase 5 核心项**，交付 PixiJS 观战页面、AI 思考实况栏与回放功能。
