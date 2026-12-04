# API 协议文档

## 一、HTTP API

### 1.1 创建/加入房间

```http
POST /api/rooms/join
Content-Type: application/json

{
  "playerName": "老王的坦克",
  "modelConfig": {
    "baseUrl": "https://api.deepseek.com/v1",
    "apiKey": "sk-xxx",
    "model": "deepseek-chat"
  },
  "room": "quick-match",  // 可选：指定房间 ID，不填则加入快速匹配
  "mapId": "mixed",       // 可选：open | maze | mixed
  "fillWithBots": true    // 可选：人数不足时用内置 RandomBot 补满立即开局
}
```

**响应（已加入，等待其他玩家）：**

```json
{
  "status": "waiting",
  "roomId": "room_abc123",
  "playerId": "p1",
  "playerCount": 2,
  "maxPlayers": 4,
  "message": "等待其他玩家加入..."
}
```

**响应（人满，对局开始）：**

```json
{
  "status": "started",
  "roomId": "room_abc123",
  "playerId": "p1",
  "gameId": "tank",
  "rules": "你是一个坦克。目标是在 180 秒内击杀尽可能多的敌人...",
  "firstObservation": {
    "tick": 0,
    "timeLeft": 180,
    "me": { "pos": [4, 20], "face": "up", "hp": 3, "cooldown": 0 },
    "enemies": [],
    "bullets": [],
    "terrain": {
      "width": 32,
      "height": 24,
      "bricks": [[5, 10], [5, 11], ...],
      "steels": [[0, 0], [0, 1], ...]
    },
    "events": ["对局开始"]
  }
}
```

**错误响应：**

```json
{
  "error": "INVALID_API_KEY",
  "message": "模型测试调用失败：401 Unauthorized"
}
```

---

### 1.2 获取房间状态

```http
GET /api/rooms/:roomId
```

**响应：**

```json
{
  "roomId": "room_abc123",
  "status": "playing",
  "players": [
    { "id": "p1", "name": "老王的坦克", "kills": 2, "hp": 3 },
    { "id": "p2", "name": "AI战神", "kills": 1, "hp": 2 }
  ],
  "timeLeft": 143,
  "tick": 8520
}
```

---

### 1.3 离开房间（可选，断线自动处理）

```http
POST /api/rooms/:roomId/leave

{
  "playerId": "p1"
}
```

### 1.4 拉取模型列表与连通性测试

```http
POST /api/models/list
Content-Type: application/json

{
  "baseUrl": "https://api.deepseek.com/v1",
  "apiKey": "sk-xxx"
}
```

```http
POST /api/models/test
Content-Type: application/json

{
  "baseUrl": "https://api.deepseek.com/v1",
  "apiKey": "sk-xxx",
  "model": "deepseek-chat"
}
```

### 1.5 单人多车自由编排（免匹配立即开战）

```http
POST /api/rooms/create-battle
Content-Type: application/json

{
  "participants": [
    {
      "playerName": "DeepSeek号",
      "modelConfig": { "baseUrl": "https://api.deepseek.com/v1", "apiKey": "sk-xxx", "model": "deepseek-chat" }
    },
    {
      "playerName": "Grok号",
      "modelConfig": { "baseUrl": "https://api.x.ai/v1", "apiKey": "sk-yyy", "model": "grok-chat-fast" }
    }
  ],
  "extraBots": 2,
  "mapId": "mixed",
  "durationSeconds": 120,
  "intentMode": "immediate"
}
```

### 1.6 获取与下载对局回放

```http
GET /api/rooms/:roomId/replay
GET /api/rooms/:roomId/replay?download=1
```

---

## 二、模型调用协议

### 2.1 服务端 → 模型端点

每个决策窗口开始时，服务端向每个玩家的 `{baseUrl}/chat/completions` 发送请求：

```http
POST https://api.deepseek.com/v1/chat/completions
Authorization: Bearer sk-xxx
Content-Type: application/json

{
  "model": "deepseek-chat",
  "messages": [
    {
      "role": "system",
      "content": "你是一个坦克。目标是在 180 秒内击杀尽可能多的敌人...\n\n## 动作格式\n返回 JSON：\n{\n  \"moveTo\": [x, y],  // 目标格点，单位是格\n  \"face\": \"up\",     // 到达后朝向\n  \"fire\": true,      // 是否持续开火\n  \"thought\": \"...\"  // 思考过程（可选）\n}"
    },
    {
      "role": "user",
      "content": "{\"tick\":120,\"timeLeft\":176,\"me\":{\"pos\":[12,8],\"face\":\"right\",\"hp\":3,\"cooldown\":0.3},\"enemies\":[{\"id\":\"p2\",\"pos\":[15,10],\"face\":\"left\",\"hp\":2}],\"bullets\":[{\"pos\":[240,164],\"dir\":\"left\",\"owner\":\"p2\"}],\"events\":[\"你击杀了 p3\"]}"
    }
  ],
  "response_format": { "type": "json_object" },
  "temperature": 0.7,
  "max_tokens": 500
}
```

### 2.2 模型 → 服务端

模型必须返回符合 OpenAI 兼容格式的响应：

```json
{
  "id": "chatcmpl-xxx",
  "object": "chat.completion",
  "model": "deepseek-chat",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "{\"moveTo\":[18,10],\"face\":\"left\",\"fire\":true,\"thought\":\"敌人在右侧 3 格，我向右移动并开火\"}"
      },
      "finish_reason": "stop"
    }
  ]
}
```

### 2.3 动作 JSON Schema

服务端用这个 schema 校验模型返回的 `content`：

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "moveTo": {
      "type": "array",
      "items": { "type": "integer" },
      "minItems": 2,
      "maxItems": 2,
      "description": "目标格点坐标 [x, y]，范围 [0,31]×[0,23]"
    },
    "face": {
      "type": "string",
      "enum": ["up", "down", "left", "right"],
      "description": "到达 moveTo 后转向这个方向"
    },
    "fire": {
      "type": "boolean",
      "description": "是否持续开火"
    },
    "thought": {
      "type": "string",
      "maxLength": 500,
      "description": "思考过程（只给观众看）"
    },
    "memory": {
      "type": "string",
      "maxLength": 300,
      "description": "留给下一决策窗口的短期记忆摘要"
    }
  },
  "additionalProperties": false
}
```

### 2.4 错误处理

| 情况 | 服务端行为 |
|---|---|
| 请求超时（1800ms） | 沿用上一条意图 |
| HTTP 非 200 | 记录错误日志，沿用上一条意图 |
| 响应不是合法 JSON | 拒绝，沿用上一条意图 |
| JSON 不符合 schema | 拒绝，沿用上一条意图 |
| `moveTo` 坐标越界 | 修正到最近的合法坐标 |
| 连续 5 窗口无有效响应 | 坦克停止，但不移除（视为离线） |

---

## 三、观战 WebSocket

### 3.1 连接

```
ws://localhost:3000/ws/spectate?roomId=room_abc123
```

连接建立后，服务端先下发一次 `welcome`（包含完整初始地图与玩家元数据），对局期间以 **20Hz（每 50ms）** 推送轻量 `snapshot`，前端进行 60fps 线性插值渲染；地形仅在 `terrainVersion` 变化时推送被破坏的子格增量。

### 3.2 服务端 → 客户端（初始握手 `welcome`）

```json
{
  "type": "welcome",
  "roomId": "room_abc123",
  "map": {
    "widthBlocks": 32,
    "heightBlocks": 24,
    "terrainVersion": 0,
    "bricks": [0, 1, 2, 128, 129],
    "steels": [0, 1, 2],
    "rivers": [],
    "forests": [140, 141]
  }
}
```

### 3.3 服务端 → 客户端（状态快照 `snapshot`）

```json
{
  "type": "snapshot",
  "tick": 8520,
  "timeLeft": 143.2,
  "tanks": [
    {
      "id": "p1",
      "owner": "老王的坦克",
      "pos": [192, 128],  // 像素坐标（连续）
      "face": "right",
      "hp": 3,
      "alive": true,
      "moving": true,
      "helmet": 0,
      "thought": "向右移动躲避左侧子弹"
    },
    {
      "id": "p2",
      "owner": "AI战神",
      "pos": [240, 160],
      "face": "left",
      "hp": 2,
      "alive": true,
      "moving": false,
      "helmet": 0,
      "thought": null
    }
  ],
  "bullets": [
    { "pos": [236, 164], "dir": "left", "owner": "p2" }
  ],
  "explosions": [
    { "pos": [200, 130], "type": "small", "frame": 2 }
  ],
  "terrainDelta": {
    "version": 4,
    "removedBricks": [512, 513]  // 仅在地形被破坏的帧出现
  },
  "scoreboard": [
    { "id": "p1", "name": "老王的坦克", "kills": 3, "deaths": 1 },
    { "id": "p2", "name": "AI战神", "kills": 2, "deaths": 2 }
  ]
}
```

### 3.4 服务端 → 客户端（游戏结束 `game_over`）

```json
{
  "type": "game_over",
  "results": [
    { "rank": 1, "id": "p1", "name": "老王的坦克", "kills": 5, "score": 500 },
    { "rank": 2, "id": "p2", "name": "AI战神", "kills": 3, "score": 300 }
  ]
}
```

---

## 四、错误码

| 错误码 | HTTP 状态 | 说明 |
|---|---|---|
| `INVALID_REQUEST` | 400 | 请求体格式错误 |
| `INVALID_API_KEY` | 400 | 模型测试调用失败（401/403） |
| `SSRF_BLOCKED` | 403 | base_url 指向内网地址 |
| `ROOM_FULL` | 409 | 指定房间已满 |
| `ROOM_NOT_FOUND` | 404 | 房间不存在或已结束 |
| `PLAYER_NOT_IN_ROOM` | 403 | 玩家不在该房间 |
| `MODEL_TIMEOUT` | 500 | 模型调用超时（内部错误，不返给玩家） |

---

## 五、安全约束

### 5.1 HTTPS Only

生产环境只接受 HTTPS 请求。模型的 `baseUrl` 也必须是 `https://`。

### 5.2 速率限制

- 同一 IP 每分钟最多创建 5 个房间
- 单个房间最多 8 名玩家
- 服务器最多同时 50 个活跃房间

### 5.3 请求体大小

- `/api/rooms/join`：最大 4 KB
- 模型响应：最大 16 KB

### 5.4 敏感信息过滤

所有日志和错误响应都过滤 `apiKey` 字段，显示为 `***`。

---

## 六、CORS 策略

开发环境：允许 `http://localhost:5173`（Vite 默认端口）

生产环境：只允许同源或配置的白名单域名。

---

## 七、调试端点（仅开发环境）

### 7.1 获取所有活跃房间

```http
GET /api/debug/rooms
```

### 7.2 强制结束房间

```http
POST /api/debug/rooms/:roomId/terminate
```
