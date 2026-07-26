# 剧本Agent — 对话式多 Agent 制作系统

基于 **LangGraph** 构建的桌面端多Agent协作系统。总控Agent调度角色、场景、道具三个专职Agent并行工作，全链路 Zod Schema 校验保证输出质量。

当前开源版本：`0.4.0`。本版本暂未进行 Windows 商业代码签名，定位为公开测试版本。

## 使用文档

- [安装与使用说明](docs/安装与使用说明.md)
- [数据目录与隐私说明](docs/数据目录与隐私说明.md)
- [远程 GPU 工作节点说明](docs/远程GPU工作节点说明.md)
- [开源构建与发布说明](docs/开源构建与发布说明.md)
- [更新日志](CHANGELOG.md)
- [安全策略](SECURITY.md)

## 技术栈

Electron · FastAPI · LangChain v1 · LangGraph · Zod · SQLite · ComfyUI

## 架构

```
用户输入（剧本）
      ↓
  总控 Agent（切片提取 + 风格圣经 + 分类派发）
      ↓
  ┌───────┬───────┬───────┐
  角色Agent  场景Agent  道具Agent
  （数据隔离、并行生成、Zod 校验）
      ↓
  分类 ComfyUI 工作流
  角色：专属独立 DAG（当前生产契约为正面＋侧面，背面暂停）
  场景：单个独立 DAG → 环境优先全景
  道具：专属独立 DAG（仍处于仿真人工作流校准阶段）
      ↓
  分通道批判 Agent（每次只读一个类别 → 总控汇总结构化分数 → 最多三轮返工）
```

## 当前功能

- [x] Electron 桌面界面，独立窗口运行
- [x] LangGraph 多Agent协作：总控调度 → 三个专职Agent并行 → Zod Schema 校验
- [x] 对话式正式制作：发送剧本附件 → 总控澄清细节 → 角色/场景/道具结构化分派
- [x] 统一智能体对话：不上传附件也能正常聊天；附件是消息级可选上下文，只有明确确认制作才启动生产流程
- [x] 独立测试实验室：与正式记忆、资产、日志和上下文隔离，72 小时清理
- [x] FastAPI 本地内存上下文服务：分层上下文、决策账本、风格哈希与专业 Agent 隔离数据包，不在磁盘保存剧本明文副本
- [x] 每个专业 Agent 可在设置中导入独立 ComfyUI API 工作流；按本机同哈希、托管副本、内置默认回退
- [x] 支持 TXT / Markdown / Fountain / FDX / DOCX 多格式剧本导入
- [x] 流式输出、取消运行、加密会话历史、草稿、附件状态和制作结果恢复
- [x] 正式对话长期保留；测试对话和测试资产统一保留 72 小时
- [x] 统一 conversationId / screenplayRootId / revisionId / runId / assetId 上下文标识
- [x] 长对话滚动结构化摘要、早期决定继承、事实去重、上下文字符预算和最近消息窗口
- [x] 系统级 API Key 加密存储（Electron safeStorage）
- [x] tool calling 自动降级 JSON 模式
- [x] OpenAI 兼容 API，内置 DeepSeek 预设
- [x] ComfyUI 分类工作流、模型/节点自动识别与跨剧本并发
- [x] 本机、局域网和 HTTPS 云端 GPU 节点；人物、场景、道具可人工绑定不同节点，本机生成始终保留
- [x] 云端资产传输逐节点授权，未授权时阻止执行，不做静默故障转移
- [x] 三个专业 Agent 工作流与数据包相互隔离，禁止跨 Agent 调用
- [x] 场景环境优先全景工作流与分类 checkpoint 路由
- [x] 独立批判 Agent 多图审查、根因分类、三轮返工与人工接管
- [x] 人物、场景、道具的批判通过分数可在前端分别设置为 1–100
- [x] 统一软件工作目录：正式项目、测试、记忆、日志、缓存和临时文件分类保存
- [x] 正式 ComfyUI 图片收取到项目目录，哈希验证后清理本次运行临时源文件
- [x] 独立测试剧本、IPC、运行目录和 72 小时自动清理，不写入正式长期记忆
- [x] `workspace/logs/desktop-agent-YYYY-MM-DD.jsonl` 脱敏结构化日志（沿用稳定内部文件名，避免破坏历史工具）
- [x] 设置内运行与诊断中心：FastAPI、ComfyUI、存储、记忆、任务检查点和脱敏诊断导出
- [x] 关键数据维护备份：SQLite 一致性快照、最多保留 5 份，不复制图片、附件、日志或缓存
- [x] 中断剧本分析可由人工从安全阶段续跑；进入 ComfyUI、批判或资产收取阶段后禁止自动续跑，防止静默重复提交
- [x] 流式回复按运行状态增量落盘，窗口关闭前强制刷新正式与测试对话
- [x] 旧 FastAPI 明文上下文在启动时加密归档到 `workspace/context/legacy-encrypted`

## 当前冻结项

- 人物、场景、道具三个子 Agent 的生成质量校准暂时冻结，不在本轮系统能力改造范围内。
- 当前只发布本地 Windows 文件夹安装包，不接入 Microsoft Store 或其他应用商城。
- 代码已按 MIT License 公开；当前公开测试包暂未配置代码签名证书。

## 运行

```powershell
npm install
npm start
```

软件启动后直接进入对话界面；未配置接口时会在消息中给出设置入口，不会强制弹出设置。填入 API 地址和 Key 后即可使用。国内网络如遇到 Electron 下载失败：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
node node_modules/electron/install.js
```

## 本地安装包

```powershell
npm run package:local
```

输出文件位于 `dist-local/剧本Agent-0.4.0-win-x64-local.zip`。解压整个目录后双击
`剧本Agent.exe` 即可使用。该包不创建开机启动项、不安装系统服务、不写注册表，
也不包含商城更新器。为降低安全软件误报风险，当前不生成未签名的 NSIS/Inno Setup
安装器 EXE。打包后的项目、记忆、日志和对话数据统一保存在可执行文件旁的
`workspace` 目录中，发布ZIP不会包含开发者本机的用户数据。

本地包已内置 Electron 和 Node.js 运行依赖，但不会静默安装或下载 Python。
FastAPI 上下文服务需要系统已有 Python 3.10+，并安装
`resources/app/backend/requirements.txt` 中的依赖；如果后端不可用，桌面程序仍会
打开，并在“设置 → 运行与诊断”显示原因。正式公开下载前建议再配置代码签名证书。

构建脚本会在归档前检查发布边界和常见密钥格式。ZIP 明确排除开发目录中的
`workspace`、`logs`、`tests`、`workflows`、`assets`、`backups` 和 `.git`，
并生成 `dist-local/SHA256SUMS.txt` 供完整性核验。

## 目录

```
src/
  agent/        Agent运行时、模型配置、流式适配、质量闭环
  backend/      FastAPI 本地服务生命周期
  conversations/ 加密会话快照、摘要与上下文预算
  comfy/        ComfyUI 客户端与分类工作流
  diagnostics/  运行健康和脱敏诊断导出
  maintenance/  关键数据快照与维护恢复点
  projects/     正式项目文件、结果和资产归档服务
  testing/      独立测试运行、错误统计和资产收取
  script/       剧本切片、Schema校验、文件读取
  renderer/     桌面UI
  main.js       Electron主进程
  preload.js    安全IPC桥接
tests/          冒烟测试
workflows/      手工验证与诊断用 ComfyUI 工作流样本
workspace/      软件生成数据根目录（不提交版本库）
  projects/     正式剧本分支、版本、运行结果和图片资产
  tests/
    screenplays/ 独立测试剧本入口
    runs/        每次测试的完整数据，默认保留 72 小时
    conversations/ 测试对话快照，默认保留 72 小时
  context/
    conversations/ 正式加密对话快照
    legacy-encrypted/ 旧 FastAPI 明文上下文的一次性加密归档
  memory/       加密长期记忆数据库和密钥
  logs/         脱敏 JSONL 系统日志
    diagnostics/ 用户主动导出的脱敏诊断文件
  cache/        软件缓存
  temp/         软件临时文件
  maintenance/
    backups/    人工创建的关键数据维护备份，最多保留 5 份
```

正式项目按“剧本根 → 剧本版本 → 制作运行”归档。测试运行只允许从
`workspace/tests/screenplays` 选择剧本，并保存到 `workspace/tests/runs/<testRunId>`。
正式与测试使用不同 IPC、不同 ComfyUI 临时前缀、不同资产读取接口；任何 ComfyUI
源图只有在收取后的 SHA-256 与磁盘文件一致时才会删除。

核心隔离回归：

```powershell
npm run test:projects
npm run test:testing
npm run test:testing-ui
```

## 本地记忆机制

- 使用本机 SQLite 保存项目、剧本根、剧本版本、制作运行、实体和摘要索引。
- 剧本正文、结构化结果、摘要和短期记忆使用 AES-256-GCM 加密；数据库密钥由 Electron `safeStorage` 保护。
- 同一正文哈希直接复用原剧本版本；同一路径的修改稿进入同一剧本根的新版本。
- 同名但来源和正文不同的剧本必须人工选择归入已有分支或创建独立剧本。
- 每条摘要拥有完整 SHA-256；旧摘要保留并标记为 `superseded`，不直接覆盖。
- 总控可读取项目和当前剧本的分类摘要；人物、场景、道具 Agent 的记忆命名空间继续隔离。
- 对话只保存重要修改为 7 天短期记忆；普通询问、一般建议和未知剧本不会写入数据库。
- 记忆写入或摘要整理失败不会阻塞现有生成与批判流程。

记忆管理页面可查看剧本根、版本、运行状态、短期改动和摘要哈希，并支持按自然语言或哈希前缀检索。

## License

MIT
