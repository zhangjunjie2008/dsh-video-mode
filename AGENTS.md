# dsh-video-mode 开发规范与日常 SOP（给所有接手的 Agent）

本文件面向在 Orca / DSH 中参与本仓库开发的 Agent。**每次接到开发任务先读本文件**；跨工具交接细节另见仓库外的 `E:\deepseek-workspace\video-mode-handoff.md`。

## 1. 项目一句话与当前基线

- 包名 `dsh-video-mode`：DSH 插件，提供「视频模式」preset（`cordis.patch.yml`）、`watch_video` / `video_notes` / `download_video` 三个核心工具，以及「设置 → 视频模式」界面。
- 运行时：Node ESM（`"type": "module"`）；测试命令 `npm test`（即 `node --test`）。1.22.1 基线为 84 个测试通过（新增功能须同步加测试）。
- 仓库：`E:\deepseek-workspace\video-mode`（独立 Git 仓库）。外层 `E:\deepseek-workspace` 是另一个仓库，不要把工作区或 git 操作放到外层。

## 2. 核心文件职责与强耦合红线

| 文件 | 作用 | 改动时必须同步检查 |
|---|---|---|
| `index.js` | Host 工具实现与注册（`ctx.tools.register`） | 工具参数/默认值/描述改动 → 同步 `cordis.patch.yml` persona 与 `test/tool-schema.test.js` 等测试 |
| `cordis.patch.yml` | 挂载顶层锚点与 preset `video`，内含 14 条 persona 规则 | 提示词写死了工具参数名、解析等级（标准/精细/高效）和参考价格文案；改工具不改提示词属于缺陷 |
| `client.js` | 手写设置页/前端 bundle（3100+ 行，`window.__ModuleLoader__.load`） | **禁止顶层 `import`**，依赖通过 `factory(require)` 的 `require('react')` 等获取；改 RPC 方法需同步顶部 `VIDEO_MODE_REMOTE_METHODS`；改价格/等级同步 `MODEL_PRICE_PRESETS`、`SPEECH_PRICE_PRESETS`、`PARSE_LEVEL_OPTIONS` |
| `anchor.js` + `typert.host.js` | Host 服务（`ctx.provide('videoMode', ...)` + `typertRemote`）与手写 Typert RPC 清单 | 新增/修改设置页 RPC 方法，三处（`anchor.js`、`typert.host.js`、`client.js` 方法表与描述符）一起改 |
| `settings-store.js` | 设置校验与目录安全规则 | 新设置项加默认值、校验与测试；目录禁止盘符根目录/家目录上级/系统目录 |
| `package.json` | `exports`、`files` 发布白名单、`dsh.bundle.patch`、`dsh.client` | **新建需要随包分发的源码文件必须加进 `files`**，否则打包会漏文件！（`AGENTS.md` 不在 `files` 里，不会发布给用户） |

## 3. 本机环境铁律（桌面 DSH 加载的是 tgz 快照，不是源码）

- 本机桌面 profile（`C:\Users\小杰\.dsh\profiles\desktop`）启用的 `dsh-video-mode` 指向 `file:E:/deepseek-workspace/_candidate-1.22.1/dsh-video-mode-1.22.1.tgz` 这份**打包快照**；`@local/dsh-video-mode`（`link:` 源码）不在 `dsh.profile.bundles` 启用列表里。
- 因此：**直接改仓库源码不会自动在桌面 DSH 生效**。要看真机效果必须 `npm pack` 出新包、更新 profile 引用并重启桌面 DSH。
- **重启桌面 DSH 会中断正在运行的对话进程**：任何重启桌面 DSH、修改 `profiles/desktop` 文件的动作，都必须先征得用户明确同意；重启前提醒用户保存手头进度。优先用单元测试与隔离测试 Host 实例验证。

## 4. 日常开发与并行纪律

- **小改动（修 bug、调文案、加小参数）**：单个会话串行做即可，不必硬拆多 Agent（省 Token、少冲突）。分支/主线由用户指定；若在 `main` 工作树直接改，保持改动集中、随时可 `git diff` 审查。
- **大改动 / 多 Agent 并行（必须用 Orca worktree 隔离）**：
  - 每个并行子任务基于默认分支 `main` 新建独立 Git worktree，并在任务书里写死**允许修改的文件白名单**与禁止修改项。
  - **`client.js` 同一时间只允许一个子任务修改**。
  - `index.js`、`anchor.js`、`typert.host.js`、`cordis.patch.yml` 属于公共耦合入口，若涉及多个需求，串行由主协调者合并或只交给一个子任务改。
  - 每个子任务完成标准：跑 `node --test` 全绿 + **把自己工作分支上的改动 `git commit` 好（严禁 push，严禁改 version）** + 汇报 commit hash 与改动文件清单（未 commit 的改动无法被分支合并，且容易在工位回收时遗漏）。
- **验收审查与合并收口**：代码写完后先看 `git diff`（或在聊天输入 `/review`）；多工位产出应先经一个**只读独立审查 Agent** 审完问题、修完再合并。未经用户明确批准绝不合并回 `main`。用户批准合并后，由主协调者统一按顺序 `git merge` 各工位分支、妥善解决冲突（拿不准的问用户）、在主工作区跑全量 `npm test`，确认无遗漏未提交文件后再向用户汇报结果。

## 5. 标准验证与本地真机测试流程

1. 跑测试：`npm test`（`node --test`），全绿才进入下一步。
2. 同步自检：对照第 2 节表格确认 persona 提示词、工具 schema、client 常量、RPC 描述、中英文 README 是否都已同步。
3. 打包：`npm pack`（已在仓库根目录实测：38 个文件、约 25.5 MB，含 `vendor/yt-dlp` 双平台二进制；`dsh-video-mode-*.tgz` 已被 `.gitignore` 忽略，不会弄脏 git）。或先跑 `npm pack --dry-run` 核对文件清单。
4. 本机安装验证（先向用户说明并确认）：可用 `dsh plugin --profile <测试profile> add <tgz绝对路径>` 装到独立测试 profile 验证；或经用户确认后更新桌面 profile 引用并重启桌面 DSH。绝不静默覆盖用户正在用的插件目录或重启进程。

## 6. 发版上线 SOP（关键人工确认点）

**执行任何 `git push`、tag、`gh release` 创建/修改、`npm publish`、向 `awesome-dsh-plugin` 提 PR 或改市场条目、重启桌面 DSH 之前，必须停下来向用户列出将执行的具体命令并征得明确同意。**

1. **前置检查**：
   - `git status` 干净、在目标分支、`npm test` 全绿；
   - 若走 GitHub 操作：先 `gh auth status`（已知曾报 401，若未登录请用户本人执行 `gh auth login`）；
   - 若走 npm 发布：先 `npm whoami`（未登录请用户本人 `npm login`，涉及 2FA）。
2. **版本与日志**：征得同意后 bump `package.json` 的 `version`；在 `CHANGELOG.md` 顶部按现有格式新增对应版本记录（列功能、修复与测试数量）；同步核对中英 README。
3. **打包**：`npm pack` 生成 `dsh-video-mode-<version>.tgz`，先更新本机桌面 profile 验证真机 OK。
4. **两条发布路径（由用户选定）**：
   - **GitHub Release 路线（当前市场使用方式）**：commit/push → 创建 GitHub Release `v<version>` 并上传 `dsh-video-mode-<version>.tgz` → **必须向 `awesome-dsh-plugin` 仓库提 PR 更新本插件目录条目里的版本号和 Release 下载 URL**（条目里 URL 硬编码了版本号，例如 `.../releases/download/v1.22.1/...`；只发新 Release 不改条目，别人从市场装到的仍是旧版！）。
   - **npm 路线（推荐补齐，解决国内直连 GitHub 下载大文件被重置）**：`package.json` 已配 `publishConfig.access = "public"`；`npm publish` 发布后，更新/核对市场目录条目使其优先使用 npm 包（插件市场 `dshmarket` 安装顺序为「npm 包 → GitHub Release tgz → GitHub 源码」）。走通后用户在市场安装/更新可少受 GitHub 直连影响，且后续仅升 npm 版本更省事。

## 7. 通用红线（包括子 Agent）

- 不绕过 DRM，不承诺 100% 原画质/无水印；纯下载规则（用户明确说下载时不解析、不抽帧、不写知识库）不可破坏。
- 子 Agent 派生任务时必须把本文件的红线与文件白名单原样写进任务说明。
- 长会话上下文臃肿时，把结论落盘到文件（`CHANGELOG.md` 或仓库外交接文件）后建议用户开新会话，而不是无限堆上下文。
