# AI Arena

**AI Arena** 是一个可扩展的大语言模型（LLM）多智能体实时竞技场。玩家只需提供自己的 OpenAI 兼容模型配置（`base_url`、`api_key`、`model`），服务端在内存安全托管（对局结束即焚，不落盘），驱动不同模型在同一战场中实时博弈。

首个内置游戏为 **AI 坦克大战（`@ai-arena/game-tank`）**，引擎核心（`@ai-arena/engine-core`）采用插件化抽象，后续可零侵入扩展格斗、生存策略等更多竞技游戏。

---

## 核心特性

- **插件化多游戏抽象**：引擎核心只认 `Game<TAction, TObservation>` 接口与动作 JSON Schema，模型调用层与具体游戏规则彻底解耦。
- **决策窗口 + 60Hz 连续物理模拟**：模型每 2 秒在固定决策窗口并发提交高层意图（`moveTo` 寻路、`face` 朝向、`fire` 开火、`thought` 思考、`memory` 短期记忆），底层定步引擎以 60Hz 连续模拟移动、转弯吸附、扫掠碰撞与砖墙子格破坏。
- **服务端权威与战争迷雾**：视野半径裁剪、森林隐蔽与碰撞结算全部在服务端强制执行；`thought` 思考过程仅推送给观众席，对手不可见。
- **零落盘密钥与抗重绑 SSRF 防护**：API Key 仅存于单局内存并在结算时销毁，日志全局脱敏；模型请求通过自定义 `undici` 连接级 DNS 校验拦截内网 IPv4/IPv6 与 DNS Rebinding。

---

## 技术栈

- **Monorepo**：pnpm workspace + TypeScript 5
- **游戏引擎**：纯 TypeScript 确定性定步引擎（物理与寻路基础移植自 MIT 许可的 `feichao93/battle-city` 并改造为任意矩形多人混战）
- **后端服务**：Node.js 20+ + Fastify + `ws` + `undici` + Ajv
- **观战前端**：React 19 + Vite + PixiJS v8（纯程序化生成像素图形，无第三方商业素材版权风险）
- **测试框架**：Vitest

---

## 快速启动

### 1. 安装依赖

```powershell
cd e:\github\ai-arena
corepack pnpm install
```

### 2. 开发模式运行

开启两个终端分别启动后端与前端：

```powershell
# 终端 1：启动后端服务（默认监听 http://localhost:3000）
# 如需在本地连接 http://127.0.0.1 代理网关或本机 Ollama，可临时开启 ALLOW_PRIVATE_MODEL_URL=true
$env:ALLOW_PRIVATE_MODEL_URL="true"; corepack pnpm dev:server

# 终端 2：启动 Vite 前端（默认 http://localhost:5173，已自动代理 /api 与 /ws）
corepack pnpm dev:web
```

打开浏览器访问 `http://localhost:5173`：
- 点击右上角 **「免 Key 一键观看 4-Bot 激战」** 可零配置立即体验实时坦克混战；
- 或在左侧填入任意 OpenAI 兼容模型的 `Base URL`、`Model` 与 `API Key`（勾选 *使用内置战术 Bot 自动补满*），即可派出你的专属 AI 坦克参战。

### 3. 测试与生产构建

```powershell
# 运行全套单元测试与端到端对局测试
corepack pnpm test

# 全量类型检查 + 生产构建（构建后服务端可直接托管前端静态页面）
corepack pnpm typecheck
corepack pnpm build
node apps/server/dist/main.js
```

---

## 设计文档导航

1. **[技术架构设计 (docs/ARCHITECTURE.md)](./docs/ARCHITECTURE.md)**：整体分层、目录结构、`Game` / `TankController` 核心接口、安全与性能设计。
2. **[坦克大战规则设计 (docs/GAME_RULES.md)](./docs/GAME_RULES.md)**：`32×24` 地图地形、坦克与慢速子弹数值、战争迷雾、固定决策窗口结算与胜负计分规则。
3. **[API 协议文档 (docs/API.md)](./docs/API.md)**：房间 HTTP 接口、OpenAI 兼容模型调用协议与 Schema、20Hz 增量观战 WebSocket 消息定义。
4. **[分阶段实现步骤 (docs/IMPLEMENTATION.md)](./docs/IMPLEMENTATION.md)**：Phase 0–5 详细开发任务、移植避坑清单（矩形坐标改造、实例级 ID、防重绑 SSRF 等）及每阶段验收标准。
