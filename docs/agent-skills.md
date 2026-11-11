# Agent Skills 策略

产品：象棋X / XiangqiX。

## 原则

- **Rules + docs** 管边界；**Skill** 只管可重复工作流
- **禁止**安装通用编码审美 / UI 美化 Skill（易与项目 token 与反模式冲突）
- 交互验收若需要 Skill，**最多 1 个**且必须项目专用

## 当前状态

暂不添加 `.cursor/skills/*`。流程尚未稳定到「第二次相同路径」门槛。

## 待流程稳定后可写（项目内）

| 候选 | 触发 | 内容 |
|------|------|------|
| `v253-feature-checklist` | 按 P0/P1 加桌面分析能力 | 对照 [v253-parity.md](./v253-parity.md) 验收 |
| `uci-host-change` | 改 `xq_uci_*` | 边界、测试、不 vendor 引擎树 |
| `xiangqix-ui-review`（可选，最多一个交互 Skill） | 新面板/模态 | 对照 [ui-principles.md](./ui-principles.md) 与 [interaction-patterns.md](./interaction-patterns.md) 自检 |

存放位置：`.cursor/skills/<name>/SKILL.md`（跟仓库），不要用个人泛用包替代。

## 明确不做

- 把 UI 原则复述成「美化 Skill」
- 引入与 Lichess 密度 / Linear 克制冲突的通用 UI Skill
- 同时堆多个 always-on 长 Skill
