# DSH Persona Companion (`dsh-persona-companion`)

为 **DeepSeek Harness (`>= 0.3.0-rc.3`)** 打造的拟人陪伴插件——零 C/N-API 原生依赖、纯 ESM + 官方 Cordis/Slot API 实现，深度适配 DSH 插件生态，随官方版本平滑升级。

## 核心特性

- **彻底隔离的「陪伴模式」预设（`companion`）**
  - 通过 `@deepseek-ai/dsh-agent-preset` 注册独立预设，使用 `complete: true` 独占系统提示词，与普通 `standard` / `ops-ptc` 编程会话完全隔离、互不污染。
  - **直接沿用 DSH 原生权限与沙盒机制**（无需重复造轮子）。
- **开箱即用首发人设卡：林汐（汐汐）**
  - 嘴硬心细的**小傲娇 + 微病娇**原创人设，纯 Markdown 存放于工作区 `.companion/personas/linxi/persona.md`，随时可在右侧面板热编辑。
- **三层拟人记忆架构（纯明文、全透明）**
  - **L1 核心记忆（`memory/core.md`）**：长期高权重事实，常驻系统提示词并自动限流。
  - **L2 情景日记（`memory/episodes.jsonl`）**：支持情绪权重（`salience 1–5`）、**回想强化**（`recallCount`）、**自然淡忘**（`刻骨铭心 → 鲜明 → 淡化 → 沉底`）与自动晋升。
  - **L3 原文归档（`archive/page-NNN_YYYY-MM-DD.md`）**：每次翻页压缩前全量备份对话原话，绝不丢字、拒绝胡编记忆。
  - **多角色严格隔离 + 可选公共档案（`shared/about_user.md`）**。
- **双轨情绪、昼夜生活周期与自动唤起**
  - **24 小时 7 时段生活周期（`routine.json`）**：随现实时间自动流转精力值、活动与语气基调，且角色可通过 `companion_update_routine` **自主改写自己的日常作息与活动**。
- **多角色悬浮桌宠挂件（直连真实人格会话）**
  - 通过官方 `shell.overlay` 槽位挂载可拖拽悬浮桌宠，支持每只角色自定义 PNG/GIF/WebP 立绘。
  - 每只桌宠直连一个真实 DSH 陪伴会话（通过 `sessionController.prompt` 投递），点开气泡即可直接往她的专属会话发消息、实时看到最新回复与心情，零人格分裂。
  - 慢变量（`relationship.md`）：记录关系阶段、亲近/信任感与里程碑短句。
  - **零耗检视 + 原生 `ctx.schedule` 自动唤起（`wakeup.json`）**：支持一键开关、免打扰时段、早安/傍晚/睡前作息问候、久未互动主动试探与连续未回防刷屏上限；支持 `/wakeup` 指令与右侧栏一键「立刻主动冒泡测试」。
- **官方右侧「会话面板」角色卡片**
  - 挂载于 `conversation.session.panel.section`：**普通会话自动隐藏零打扰**，陪伴会话自动展现人设卡、实时情绪、关系轨迹、透明记忆本（搜索/编辑/钉选/删除）与归档浏览器。
- **归档翻页压缩（`/page` 与右侧栏一键按钮）**
  - 先增量备份本页原话至 L3 `archive/` → 结算 L1/L2 记忆 → 委托 DSH 原生 `@deepseek-ai/dsh-compaction-basic` 压缩模型上下文并逐字保留近期对话。

## 安装方式

在 DeepSeek Harness 中打开左侧 **插件 → 添加插件（本地目录）**，选择本仓库目录即可安装并热生效。

## 日常使用

1. 点击 **新会话**，在模式下拉栏选择 **「陪伴模式」**，并选择一个工作区（作为她的小本本目录）。
2. 打开聊天界面右上角的 **会话面板** 图标，即可看到右侧 **「角色与记忆」** 面板。
3. 常用斜杠指令：
   - `/persona`：查看或切换当前工作区的角色卡（输入新 ID 自动创建新角色）
   - `/page`：执行「原文归档 + 记忆结算 + 上下文压缩」
   - `/wakeup`：开关或测试自动唤起（`/wakeup on | off | now | status`）

## 工作区目录结构

```text
<你的工作区>/.companion/
├── config.json
├── shared/
│   └── about_user.md
└── personas/
    └── linxi/
        ├── persona.md
        ├── state.json
        ├── relationship.md
        ├── memory/
        │   ├── core.md
        │   └── episodes.jsonl
        └── archive/
            └── page-001_2026-12-16.md
```

## 运行单元测试

```bash
npm test
```
