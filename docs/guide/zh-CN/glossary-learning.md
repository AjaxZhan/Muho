# 终端术语速学（Glossary）

盯着 Agent 跑实验、读论文或排障日志时，终端里经常冒出陌生缩写、CUDA 参数或领域专有名词。**终端术语速学**让你在不打断当前阅读节奏的前提下顺手收集这些术语，结合当前 Mission 上下文只读批量解释，并沉淀成你与 Agent 共同使用的术语词库。

## 端到端学习工作流

1. **带上下文划词收集**：在实时终端里按住设定好的修饰键直接划选陌生术语。Muho 会自动把术语连同周围多行终端上下文（`context_snippet`）、来源节点、CLI 客户端与工作目录一并收入囊中。
2. **静默进入术语待学篮**：收集到的词条先安静排队在**待学篮（Glossary Basket，`status: queued`）**里，不弹打断性窗口，让你安心把当前输出看完。
3. **结合 Mission 上下文只读批量解释**：随时点击**解释待学篮**（或运行 `muho glossary explain`），Muho 会用单轮只读模式结合当前 Mission 背景与终端片段批量生成结构化释义：
   - **`summary`**：简明定义
   - **`context_meaning`**：结合你所选终端片段与当前项目的具体含义
   - **`example`**：实用例子或典型用法
   - **`tags` 与 `aliases`**：便于检索的标签与别名
4. **修订并人机共享**：你可以在术语面板中手工润色任何词条（标记为 `user_edited`）。所有已解释的项目级词条会自动同步到 `shared/glossary.md`，同 Mission 的所有 Agent 也可直接只读检索。

## 配置触发键与独立解释模型

进入 **设置 → 术语词库**（配置持久化于 `$MUHO_HOME/models.yaml` 的 `glossary_defaults`）：

| 配置项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| **`enabled`** | `false` | 开启或关闭终端修饰键划词收集 |
| **`trigger_modifier`** | `meta`（macOS 为 `Cmd`） | 支持 `meta`、`alt`、`shift` 或 `meta+alt` |
| **`context_lines`** | `8` | 划词时自动抓取的周边终端上下文行数（`0–30`） |
| **`default_scope`** | `mission` | 默认收入当前项目词库（`mission`）或全局个人词库（`global`） |
| **`client` / `model` / `effort`** | `codex` | 独立配置批量解释所用的 Harness、模型与推理强度 |
| **`custom_instructions`** | *（可选）* | 补充解释要求（上限 1000 字符），如指定解释语言或详略风格 |

> [!TIP]
> 建议为 `glossary_defaults` 选择响应更快的模型，这样批量解释既省时又不会挤占主力编程节点的配置。

## 项目词库 vs. 全局个人词库

Muho 区分两种作用域，避免项目内部黑话污染个人长期词库：

- **项目词库（Mission Scope，`mission_id` 非空）**：适合论文专用指标、项目模块代号或仓库私有参数。会自动镜像写入 `.muho/missions/<id>/shared/glossary.md`，方便同 Mission 所有 Agent 和文件浏览器直接查阅。
- **全局词库（Global Scope，`mission_id: null`）**：适合通用技术术语（如 CUDA 参数、分布式系统概念、编译器选项），跨所有 Mission 均可检索。

## 使用 `muho glossary` 命令行

### Operator 命令（查询 + 收录 + 批量解释）

```sh
# 往当前 Mission 待学篮加词（传 --global 收入个人全局词库）
muho glossary add "FlashAttention-3" -m icse27 \
  --context "Enabled warp-specialized async GEMM with FP8 block scaling" \
  --note "核对 A100 与 H100 硬件支持差异"

# 直接手工录入已完成释义的词条
muho glossary add "Reconcile" -m icse27 \
  --summary "比对 mission.yaml 期望拓扑与 hc-core 实时终端并执行非破坏对齐" \
  --tag architecture

# 只读批量解释待学篮中的术语
muho glossary explain -m icse27
muho glossary explain -m icse27 --client claude --effort low

# 列出或检索词条
muho glossary ls -m icse27 --scope all --status all
muho glossary search "attention" -m icse27
muho glossary get "FlashAttention-3" -m icse27
```

### 受管节点命令（只读检索）

受管 Agent 节点除了可直接阅读 `shared/glossary.md`，也能通过 CLI 只读检索项目与全局词库，保证论文写作、文档与代码评审中的术语完全一致：

```sh
muho glossary search "reconcile" --limit 10
muho glossary ls --mission-only
muho glossary get "Reconcile"
```
