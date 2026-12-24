# 终端术语速学（Glossary）

盯实验日志、读论文或排障时，终端里动不动蹦出陌生缩写、CUDA 参数或领域黑话。**终端术语速学**让你不打断阅读节奏——顺手划一下收进待学篮，回头结合当前 Mission 背景一键批量解释，沉淀成 `shared/glossary.md` 给自己和 Agent 共用。

## 四步闭环

1. **带上下文划词**：在实时终端里按住修饰键划选陌生词，Muho 自动连同前后几行输出、来源节点和工作目录一起记下来。
2. **静默进待学篮**：词条安静排在待学篮里，不弹窗打断你继续看日志。
3. **结合项目背景批量解释**：点**解释待学篮**（或跑 `muho glossary explain`），单轮只读生成简明定义、在当前终端片段里的具体意思、典型用法和标签。
4. **润色并人机共享**：在面板里随时手工修改词条；已解释的项目级词条会自动同步到 `shared/glossary.md`，同 Mission 的 Agent 也能直接查。

## 配置触发键与解释模型

在 **设置 → 术语词库** 中调整（持久化在 `$MUHO_HOME/models.yaml` 的 `glossary_defaults`）：

| 配置项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| **`enabled`** | `false` | 开关终端修饰键划词 |
| **`trigger_modifier`** | `meta`（macOS 为 `Cmd`） | 可选 `meta`、`alt`、`shift`、`meta+alt` |
| **`context_lines`** | `8` | 顺带抓取的周边终端行数（`0–30`） |
| **`default_scope`** | `mission` | 默认存项目词库（`mission`）还是全局词库（`global`） |
| **`client` / `model` / `effort`** | `codex` | 批量解释用的独立模型（建议选快的，省得挤占主力节点） |
| **`custom_instructions`** | *（可选）* | 额外解释要求，比如指定语言或详略风格（限 1000 字符） |

项目私有黑话和论文指标放**项目词库**（同步到 `shared/glossary.md`），通用技术概念（如 CUDA 参数、分布式术语）放**全局词库**，跨所有 Mission 可查，互不污染。

## 命令行用法

Operator 收录、批量解释与查询：

```sh
# 加进待学篮（加 --global 进全局词库；带 --summary 则直接完成录入）
muho glossary add "FlashAttention-3" -m icse27 \
  --context "Enabled warp-specialized async GEMM with FP8 block scaling" \
  --note "核对 A100 与 H100 差异"

# 只读批量解释待学篮
muho glossary explain -m icse27 --client claude --effort low

# 列出与检索
muho glossary ls -m icse27 --scope all --status all
muho glossary search "attention" -m icse27
muho glossary get "FlashAttention-3" -m icse27
```

受管 Agent 节点除了读 `shared/glossary.md`，也能直接只读检索，保证文档、论文和代码评审里的口径一致：

```sh
muho glossary search "reconcile" --limit 10
muho glossary ls --mission-only
muho glossary get "Reconcile"
```
