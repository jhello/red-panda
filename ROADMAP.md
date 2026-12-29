# ROADMAP.md — 小熊猫 · Red Panda

## 当前阶段

架构、性能与 Bug 优化（A 至 F 批及最终全量代码审核修复，共享前端 v94）已全部完成并通过 233/233 自动化回归。完整汇总见[完成报告](docs/reports/2026-12-30-architecture-performance-bugfix-completion-report.md)；真机与正式签名包验证不在本轮范围内。

已完成 **第 1、2、3 阶段（安全加固、模块化拆分、离线优先与媒体存储优化）** 的代码开发、自动化验证与 Android 真机回归；PR #2 复核中发现的问题已修复并提交，CI/CD 配置已补齐。下一步可确认是否开启第 4 阶段产品功能。

## 已完成

### 架构、性能与 Bug 优化 · 完成与最终审核修复（A–F 批 · v94）

- 2026-12-30 完成全部 A–F 批改造及最终代码审核高/中/低优先级修复，详见[综合完成报告](docs/reports/2026-12-30-architecture-performance-bugfix-completion-report.md)。
- **A–C 批（`6ddc97e` / `37caeb2` / `4e343fe`）**：修复重复删除、跨账号回写、时间选择丢失与回忆重试重复；统一主键与冲突保护，回忆列表媒体链接由 3,000 降至 6，流式导出并由 Android 后台复制，Google 选点上游请求由 3 次降至 2 次，静态资源支持 `304` 与宽屏离线回退；将 `web/app.js` 拆分为 13 个顺序加载模块并彻底隔离 `localRepository` / `remoteApi`，清理页面监听器与计时器，SQLite 会话续期合入单事务。
- **D–F 批（v92–v94）**：暂停旧版设备共用库自动认领并保留原件（[旧库人工恢复方案](docs/plans/2026-12-30-legacy-data-recovery.md)待评审）；补齐同源多标签页换号隔离、未定归期行程与手势双向滑回、Android 根页面返回退出；回忆重开由 57.1 ms 降至 10.4 ms，48 MiB 单附件预览内存峰值由 610.91 MiB 降至 295.53 MiB；旧备份合并保留未携带本机附件，导入后同步昵称/常用地址并防旧页覆盖，确认事务内复核行程关联；修复三语单复数与旧 WebView 顶栏/底栏避让。
- **最终代码审核修复**：旧版离线升级回退兼容 `v88`/`v89`/`v90` 及无 SW 旧 HTML 动态加载；IndexedDB 事务提交前复核会话并中止回滚；后台重连跳过编辑中页面避免清空表单；修复旅程菜单态隐藏底栏、规划选点状态泄漏、回忆重试跳错详情、Google Maps `loading=async` 引导桩恢复、证件原子合并、备份提交并发锁与 `settings` 校验、路由/底栏状态修正并清除全部 `||=` 语法。
- **验证**：24 个共享前端脚本逐文件 `node --check` 通过；`cd server && node --test` 共 **233 / 233** 全部通过（含新增 5 组回归用例）。

### 行程页顶端下拖卡片边缘（已验证）
- 行程页滚动到顶端后继续下拖时，卡片边缘从第一个像素起即可见：独立的卡片层绘制完整水平上边缘、上方两个圆角、描边与阴影；滚动容器不再承担边框/背景，避免 `mask` / `clip-path` 裁切导致圆角变形。下拖期间立即取消顶部渐隐遮罩，松手后恢复正常渐隐。
- 落到底部的行程卡片保持满屏高度并整体下移，下边缘在屏幕外，屏幕上只露出带圆角的上边缘；菜单模式下上拖超过 10% 屏幕高度即自动恢复原页面。保留原有滚动、缩放、菜单露出与横向切换行为。
- 修复从滚动切换到下拖时的手势衔接：以当前手指位置为基准继续下拖，第一次到顶后继续下拉即可立即显示卡片边缘；下拖未达 10% 屏幕高度前的横向滑移不再累积到卡片位置，达到 10% 后才从当前手指位置开始计算水平位移，避免卡片突然跳移。
- 「所有行程 / 回收站」按钮在卡片开始下移时就放到卡片下方待命，露出与遮住完全由卡片位置决定，移除透明度与位移动画，不再渐显渐隐。
- 下拖超过 20% 屏幕高度后继续保持水平跟随，不在进入菜单区时跳回屏幕正中；卡片落到底部时的摘要模式（仅标题与出发/返回日期）改为松手后才由原内容切换，拖动过程中保持原内容不变。
- 去除下拖越过 20% 屏幕高度时因 `data-pull-zone="menu"` 改变顶部内边距造成的按钮位置跳变；紧凑内边距只在松手落到底部后生效。
- 行程页卡片动画改为基于整个屏幕（含状态栏区域）：到顶继续下拖时从整个屏幕形成圆角矩形卡片，底部卡片上拖恢复时也恢复到整个屏幕；内容仍保留状态栏安全内边距。
- 下拖阈值调整为 `0–5% / 5–10% / >10%`：0–5% 缩小到最小且不跟随水平位移，5–10% 保持最小尺寸并允许水平跟随/切换，>10% 松手自动落入底部菜单模式且水平继续跟随；竖直方向全程跟手，并按按下点补偿缩放漂移（手指按住的内容点竖直坐标保持跟手）。
- 卡片边缘在下拖出现后保持可见，直到松手回弹/落位，不再在菜单区拖动过程中因透明度渐变而中途隐藏。
- 底部半卡片上拖恢复阈值改为 5%，上拖过程改为 1:1 跟随手指竖直位移。
- Service Worker 缓存版本升至 `red-panda-shell-v88`。
- `node --check web/*.js web/js/*.js`、`cd server && node --test`（76/76）、`./scripts/build-android.sh` 通过；已通过无线调试覆盖安装到真机（`ELI AN00`，`adb install -r`，2026-12-16 22:00:13）并启动，用户真机确认手势效果正常。

### 行程列表卡片交互修复（已验证）
- 行程页「+」按钮简化为直接新建行程。
- 本地无行程时补齐 5 条示例行程，便于空状态下预览与调试列表交互。
- 行程卡片缩小时保持页面背景色一致；卡片底边按展开导航高度留白，避免被导航遮挡或露出裁切边缘。
- 删除按钮揭示区域与行程内容保持卡片间距，揭示高度与间隙同步，避免截断/干涉内容；适配深色模式长按表现。
- 行程页改为行李入口并同步导航胶囊展开动画。
- `node --check web/*.js web/js/*.js`、`cd server && node --test`（76/76）通过。

### 地图选点图层切换（已验证）
- 常用地址地图选点页右下角定位按钮上方新增图层按钮，可在标准地图与卫星地图之间切换（高德/Google 均支持，偏好保存到本地）；切换时按钮状态与文案同步更新。
- 修复移动端触摸后 `touchend + click` 重复触发导致图层切换被抵消的问题（按钮动作增加短时去重），并再次真机验证卫星/标准切换生效。
- 图层切换按钮样式从圆角矩形改为圆形（与定位按钮一致），仅保留样式调整，不改交互逻辑。
- `node --check web/app.js web/js/i18n.js`、`cd server && node --test`（76/76）通过；`./scripts/build-android.sh` 通过；已通过无线调试覆盖安装到真机（`ELI AN00`，`adb install -r`）并启动验证无崩溃，APK 内样式已确认为 `border-radius: 50%`。

### 我页面快捷入口（已验证）
- 「我」页足迹卡片上方新增四个略小的圆形按钮：常用地址、证件与签证、语言与地区、设置；足迹卡片上方原位置与右上角设置入口整理为统一快捷区；设置按钮保留原小熊猫爪图标；四个按钮点按时整体放大并回弹缩小。
- 移除页面右上角设置按钮；设置首页移除常用地址、证件与签证、语言与地区入口，原 `#/settings/origin`、`#/settings/documents`、`#/settings/language` 路由仍可从快捷按钮进入。
- 常用地址、证件与签证、语言与地区页面的系统返回直接回到「我」页，而不是返回设置首页。
- `node --check web/app.js`、`cd server && node --test`（76/76）、`./scripts/build-android.sh`、`adb install -r build/android/red-panda.apk`、Android 启动均通过。

### 底部导航图标与滑动选中背景（已验证）
- 「行程 / 回忆 / 发现 / 我」导航按钮加入独立线框 / 填充 SVG 图标；四个图标整体放大，未选中项图标与文字略小、略淡；按钮内外留白收紧；三语文案不变。
- 选中项图标平滑轻放大，但「行程」保持静止；四组「行程 / 回忆 / 发现 / 我」选中 / 未选中 SVG 图标均替换为 `first_preview_icons_svg.zip` 用户提供版本；保留每张图原始 viewBox 与路径、`currentColor`、`fill-rule="evenodd"`、`clip-rule="evenodd"` 与真透明镂空；「行程」不叠加动画。
- 离线提示条文案前加断网图标，重试按钮加刷新图标；重试中保留离线图标。
- 选中背景从原 `.is-active` 单按钮底色改为共用长圆形 `.nav-indicator`：切换按钮时从上一个按钮位置平滑滑到下一个按钮；窗口尺寸、安全区、语言与字体加载后重新对齐；仅在安全区实际变化时因 insets 重新定位，避免 Android `onPageFinished` 重复回调打断滑动；`prefers-reduced-motion` 下禁用过渡。
- Service Worker 缓存版本升至 `red-panda-shell-v32`。
- `node --check web/*.js web/js/*.js`、`cd server && node --test`（76/76）、`./scripts/build-android.sh` 通过；`adb install -r build/android/red-panda.apk` 已安装到 `ELI AN00`，真机启动与四个主导航切换冒烟测试通过。

### 基线能力
- 零依赖 Node.js 22.5+ 服务端：邮箱注册/验证/登录/登出/改邮箱/改密码/重置密码、滑动会话、服务看板。
- 本地优先客户端（IndexedDB 按账号隔离）：行程管理、草稿箱、回忆图文视频记录、`.rpd` 压缩备份导入导出、中/英/德三语、浅色/深色主题。
- AI 代理（OpenAI 兼容 + mock）与高德 / Google 地图代理。

### 第 1 阶段：安全与稳定性加固（已验证）
- 拆分高德 / Google 地图的服务端 Key 与浏览器端 Key（`AMAP_BROWSER_KEY` / `GOOGLE_MAPS_BROWSER_KEY`，向下兼容回退）。
- 抽离统一限流器 `server/src/rate-limit.js`（支持 `RED_PANDA_TRUST_PROXY=1` 按可信代理跳数读取真实客户端 IP、小时级定时清理过期条目），新增 AI 与地图按用户限流。
- 密码哈希与校验升级为异步 `crypto.scrypt`（`hashPasswordAsync` / `verifyPasswordAsync`），兼容旧同步接口。

### 第 2 阶段：模块化拆分、AI 多语言与测试覆盖（已验证）
- 建立项目规范文档 `AGENTS.md` 与 `ROADMAP.md` 。
- 拆分 `server/src/app.js`（1482 → 366 行）为 `http-utils.js`、`rate-limit.js`、`static.js`、`routes/auth.js`、`routes/maps.js`、`routes/ai.js`。
- 拆分 `web/app.js`（6531 → 4925 行）与 `web/styles.css`（2872 → 1581 + 985 + 363 行），拆出 `web/js/i18n.js`、`storage.js`、`media.js`、`backup.js`、`sw-register.js` 与 `web/css/*`（保持零构建、兼容 `file://` WebView）。
- 让 AI 行程简介、行程计划、回忆生成提示词及 `mockRecap` 跟随 `zh / en / de` 三语设置，前端 AI 调用透传 `locale`。
- 新增 `server/test/security-and-i18n.test.js` 与 `server/test/web-modules.test.js`，自动化测试增至 65 个并全部通过。
- 新增 GitHub Actions 自动测试工作流 `.github/workflows/test.yml`（push / PR 自动执行前端语法检查与 `node --test`）。

### 第 3 阶段：离线优先与媒体存储优化（HTML5 / 模块层已验证）
- 新增 HTML5 Service Worker（`web/sw.js`）与注册脚本（`web/js/sw-register.js`），静态资源 Network-First 离线回退，`/api/*` 永不缓存，`file://` WebView 自动跳过。
- 回忆页新增默认开启的「压缩照片」选项与本地压缩模块（`web/js/media.js`），视频 / GIF / 小图原样保留。
- 数据与备份页接入 `navigator.storage.estimate()` 展示设备存储空间占用及 80%+ 警告提示。
- 前端与 Android 桥接层支持分块 Base64 流式备份写入，兼容旧 APK 单次 `saveBackup`。

### PR #2 复核修复（已验证）
- 反向代理下仅按 `RED_PANDA_TRUST_PROXY_HOPS` 从右向左采信 `X-Forwarded-For`，校验 IP 并忽略客户端可伪造的 `X-Real-IP`。
- 登录限流改为原子消费，避免并发请求绕过失败次数限制；新增并发登录测试。
- 地图浏览器 Key 不再在路由层回退到服务端 Key；未单独配置时启动告警，可用 `RED_PANDA_MAP_BROWSER_KEY_FALLBACK=0` 禁止回退。
- 修复导入备份 ID 注入、行程卡片属性未转义、导出按钮重入与 Android 备份桥并发竞态；导入选择器兼容 `.rpd` 的 `application/octet-stream` MIME。
- PNG / WebP 压缩保留透明通道；GitHub Actions 固定到具体 commit；`android:allowBackup` 设为 `false`。
- 修复 CSS 拆分后创建旅程背景图被解析到 `css/paintings/` 的回归：背景路径改为按 `document.baseURI` 解析，HTTP 与 `file://` WebView 均正常。
- 地图 Key 提示更明确：启动日志说明「未配置独立浏览器 Key」时已回退到服务端 Key；前端地图配置请求失败时透传真实错误，不再误报「未配置 Key」。
- 扩充文档（`.env.example`、`docs/API.md`）与测试，测试总数 65/65 通过。

### 备份导入导出体验修复（已验证）
- 导入 / 导出文件选择器限定 `.rpd`、`.json` 后缀与对应 MIME；Bridge 错误改为稳定错误码，前端统一通过 `t()` 本地化，消除 `导出失败：Save cancelled` 一类中英混杂文案。
- 曾尝试「先选文件夹、再用原生列表只显示备份后缀文件」的方案（`55228cc`），但观感更差，已整体 revert（`dbc93f0`），恢复系统文件选择器。部分厂商文件管理器仍会列出无关文件并置灰，这是当前接受的折中。
- 移除导入前的系统确认弹窗：选择文件后仅读取并比对，在按钮下方展示圆角确认卡片（文件、导入详情、取消 / 确认按钮），确认后才写入 IndexedDB；卡片文案与待导入统计随语言切换实时更新。
- 状态栏改为保存文案生成函数而非已渲染字符串，避免切换语言后残留 `Import cancelled` 等旧语言状态；导出取消、导入取消、导入完成状态均验证可随 zh/en/de 切换更新。
- 全项目不再出现阻断用户操作的对话框 / 弹窗：删除回忆与删除行程也改为页面内确认卡片；WebView 的 alert / confirm / prompt / beforeunload 立即自动处理，不再显示原生 `AlertDialog`。系统权限例外：定位未授权时恢复标准 `requestPermissions` 系统授权页，交互与系统设置里的权限开关保持一致；`INTERNET` / `ACCESS_NETWORK_STATE` 等普通权限仍由系统自动授予。
- `node --check`、67/67 自动化测试、`./scripts/build-android.sh` 与 `ELI AN00`（`192.168.10.51`）真机回归全部通过。

### 昵称回归修复（已验证）
- 旧版设备级 IndexedDB 中的昵称没有「用户显式保存」标记：切换账号或重新水合资料时会把上个账号的 `phone-test` 当成当前账号昵称，定位权限开关只是触发了这次重新水合。
- `hydrateClientProfile()` 现在只在 `displayNameCustom === true` 时信任已保存昵称，否则稳定回退到当前账号邮箱前缀（无邮箱时用本地化兜底）；备份导入也会清掉无标记的旧昵称，避免跨账号复活。
- 用户通过「我的 → 昵称」保存的昵称会写入标记，后续增加常用地址、关闭定位权限并返回 App 均保持该昵称。
- `node --check`、68/68 自动化测试、`./scripts/build-android.sh` 与 `ELI AN00` 真机回归通过：原问题数据回到 `jhello`，自定义昵称 `小熊猫` 在完整定位流程后未丢失。

### 语言与地区设置（已验证）
- 「设置 → 语言」更名为「语言与地区」，保留语言切换并新增日期格式（跟随语言 / 年-月-日 / 日-月-年 / 月-日-年）、时间格式（24 / 12 小时制）、货币符号（人民币 / 欧元 / 美元）与数字格式（千位分隔符、小数点：逗号 / 点）选项及实时预览。
- 新增共享模块 `web/js/region.js` 并接入 `index.html` 与 Service Worker 预缓存（缓存版本升至 v3）；三语文案保持键对齐，`fmtDate` / `fmtDay` 现在跟随日期与时间格式偏好。
- 偏好按当前界面语言取默认值，显式选择后写入 `localStorage` 与按账号隔离的 IndexedDB `settings/profile`，随 `.rpd` 备份一并迁移；分隔符冲突时自动把另一边切到另一种符号，避免数字含义歧义。
- `node --check`、`cd server && node --test`、`./scripts/build-android.sh` 与 `ELI AN00` 真机回归通过。

### 长页面边缘渐隐（已验证）
- 普通页面改为独立滚动容器，内容超出屏幕时上下边缘渐隐；只给真正被截断的一侧显示渐变，短页面保持原样。
- 页面铺到系统通知栏下面；顶部从屏幕最上沿淡入到通知栏下沿，不在通知栏下方硬切断，内容滚到通知栏处渐隐；有吸顶标题栏的页面标题栏本身保持清晰。
- 底部渐变避开悬浮导航栏，地图选点等全屏浮层打开时暂停渐隐。
- 切换主题、语言或地区偏好后保留当前页面的滚动位置；登录、加载与创建旅程页保持原有布局。
- `node --check`、`cd server && node --test`、`./scripts/build-android.sh` 与 `ELI AN00` 真机滚动验证通过。

## 进行中 / 待验证

- **已知限制**　E 批首台临时模拟器曾出现 LevelDB 损坏和测试库重建，v92 与 v93 均受影响。第二台及 F 批模拟器未复现，根因未明。该记录不阻塞本轮验收。
- [x] Android 端改动编译与真机验证：`./scripts/build-android.sh` 构建通过；手机完成登录、建行程、存回忆、AI 回忆、三语切换、数据页、导出 / 导入与备份桥并发测试，无崩溃或控制台错误。

## 待办（后续排期）

- [ ] 本地文件链接与可选传输打包：所有本地文件（例如回忆中的照片 / 视频）**文件内容不写入数据库**，仅保存指向本地文件的链接及必要元数据（路径 / URI、文件名、类型、大小、修改时间、可选内容哈希）。（用户提出，待排期，后续再补充）
  - 本地文件被移动、改名、删除或访问权限失效时，标记链接失效并提示用户**重新链接**；移动文件本身不能保证自动跟踪。
  - 更换设备或分享给别人时可选择**不带文件**或**带文件**：不带文件仅迁移数据与链接，目标设备需自行提供文件并重新链接；带文件时在本地打包，上传服务器临时中转，再由目标设备 / 接收方下载。
  - 临时传输数据不作长期备份；下载后提示用户**手动删除服务器临时数据 / 用户数据**，或在 **48 小时超时**后由服务器自动删除；清理时同时移除临时文件、下载链接、访问令牌与孤儿文件，过期后不可恢复。
  - 实施前需明确该模式与当前 IndexedDB 媒体存储的关系（替代或新增可选模式）、跨 HTTP / `file://` Android WebView 的路径与权限、失效链接重连与文件变更检测、临时上传加密 / 访问控制 / 过期清理 / 失败重试，并修订 `AGENTS.md`、隐私说明与服务器数据边界（包括 48 小时临时传输例外）。
- [ ] 第 4 阶段：行程页「文件」收纳（门票 / 车票本地归档）。
- [ ] 第 4 阶段：回忆页生成社交分享卡片。
- [ ] 第 4 阶段：行程页「行程信息（天气 / 交通）」与「发现」页。
- [ ] 行程创建一步一步引导：新建行程改为分步向导，逐步确认整个行程的**时间**（开始 / 结束、天数、每日时段）、**地点**（出发地、目的地、各站点 / 停留点）、**做什么**（每天 / 每个地点的安排与备注），最后汇总确认再保存。（用户提出，待排期，后续再补充）
- [ ] 目的地前置信息查询：用户想去的地方，先查目的地附近几天的天气，判断是否有特别适合或不适合前往的天气。（用户提出，待排期，后续再补充）
  - **先查官网 / 官方来源**（抓取官方信息）：
    - 营业时间；
    - 最近是否有特殊的开关 / 开闭预告（开业、闭馆、临时关闭等公告）；
    - 最近的免费或优惠时段；
    - 用户最感兴趣的部分（展品 / 看点）在什么位置；
    - 抵达目的地的小交通（接驳 / 短途交通）是什么；
    - 时刻表以交通公司官网为准，并核对：周末是否和工作日不同、是否有罢工、是否有区间车等。
  - **再查互联网攻略**（如小红书等）：
    - 最佳前往 / 观赏时间（如雪景最好的前往时间）；
    - 季节性景色时间（如枫林红没红、什么时候红）；
    - 热门打卡机位 / 拍照点在哪里。

## 阻塞

- 无。CLA 检查由仓库所有者豁免，不作为阻塞项。

## 最近验证

- 2026-12-30 02:08 F 批在 Node.js 22.24.0 和 26.9.0 各 127/127 通过，无跳过。Chrome 离线合并后重新导出，照片与视频逐字节一致。真实 v93 升级中断可回退，恢复后可离线启动 v94。Android 12 模拟器覆盖安装并重启后，图文、视频、地址和行程关联仍在。未测真机、正式包和真实外部服务。
- 2026-12-30 01:48 E 批在 Node.js 22.24.0 和 26.9.0 各 104/104 通过，无跳过。Chrome 通过三语布局、备份失败与离线升级测试。Android 12 模拟器 WebView 91 通过 40 秒视频导入、播放和重启，与断网网页往返后附件逐字节一致。未测真机、正式签名包或真实外部服务。
- 2026-12-30 00:56 D 批在 Node.js 22.24.0 和 26.9.0 各 184/184 通过，均无跳过。24 个共享脚本逐文件检查通过。三语双主题 138 对 PNG 与基线一致。Chrome 验证 v90、v91 升级中断与恢复，Android 12 模拟器 WebView 91 验证离线冷启动、重连、换号、系统返回及与 HTML5 双向备份。未测真机、正式构建和真实外部服务。
- 2026-12-03：已回答过的问题再次提问时，控件预置之前的回答并提供「与之前相同，不修改」。地址：`addrOptSame`（与之前相同，不修改 / Same as before, no change / Wie bisher, nicht ändern）对 `kind==='return'`/`kind==='depart'` 都提供；`same` 时保留该题之前回答（`return`→`returnAddress`、`depart`→`departAddress`）不改动；再次进入 `kind==='return'`/`kind==='depart'` 时把控件预置为 `returnAddress`/`departAddress`（`return` `type='same'`、`depart` `type='frequent'`）。时间：`askTime` 不再强制 `mode='range'`；`timeChoiceMarkup`/`readTimeChoice` 用 `stored`(`departDateRange`/`departTimeRange`/`returnDateRange`/`returnTimeRange`) 推导 `storedMode`（`uncertain`→暂不确定、`allDay`→全天），未显式切换则用之前回答；日期/时间字段已用 `stored` 预置，`timeOptUncertain`/`timeOptAllDay` 据 `stored` 激活。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：行程表格分隔线重新设计，不再全部一样长。`.plan-vertical-table` 默认无边框；顶层行（目的地 / 小节标题）整行通长 `1px var(--line)`；从属行 `th.plan-subordinate`（最早/最晚/时间/地址）分隔线 `dashed` + `var(--line-soft,var(--line))`、`+td` 左缩进短线 `border-bottom-left-radius`；`th.plan-section-header` 仍无线。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：修改地址的「先问是否要改」控件 + 返回地址选择可提交/可改选。① 修改出发地址(`kind==='depart'`)后不再直接 `await-return`→`[[ASK_RETURN]]`→`addressPrompt='return'`；改为 `addressPrompt='return-confirm'` 控件 `plan-addr-option` `modify-yes`/`modify-no`（`plan.modifyYes`/`modifyNo` 三语）+ 提示 `plan.askReturnModify`，`submitPlanAddressChoice` `kind==='return-confirm'`：`modify-yes`→`addressPrompt='return'` 展开地址选择，`modify-no`→保留原返回地址进 `startTimeFlow`。② `addrOptSkip` 等返回地址选项在 `kind==='return'` 下可提交、可重选（`submitPlanAddressChoice` `kind==='return'`→`startTimeFlow`）。三语词典对齐。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：两处修复。① 德语界面「修改返回时间」(`返回时间…`/`Rückkehrzeit ändern`…)原 `detectAddressChangeIntent` `hasReturn→'return'` 只开返回**地址**面板、无日期/时间控件；现区分 `hasReturnTime`→`return-time`、`hasReturnAddress`→`return`，`return-time`/`depart-time` 直接 `askTime(...)` 调起对应日期+时间专用控件（`timePrompt`），不再弹地址。② 横屏/splitView 点击聊天控件 `renderNewJourney` 重建滚动容器导致表格回顶：渲染前记 `prevTripScroll`/`prevPagesLeft`，渲染后 `requestAnimationFrame` 恢复 `.plan-trip-scroll`.scrollTop 与 `plan-pages`.scrollLeft；聊天滚动(`scrollChatToBottom`)与表格滚动互不影响。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：修复德语界面下出发日期双语混合（`Abreisedatum: 2026年12月3日 bis 2026年12月4日`）。`region.formatDate`/`formatDateTime` 原 `dateFormat==='locale'||system` 一律 `systemLocaleTag(locale)`，而 `systemLocaleTag` 把 `navigator.languages`/`navigator.language`/`Intl.resolvedOptions` 排在传入 `locale` 前面；手机系统 `zh-Hans-DE` 下德语界面 `fmtDay`/`fmtDateTimeSetting` 仍输出 `2026年12月3日`。现 `dateFormat==='locale'` 用应用所选 `locale`（`de-DE`→`3. Dezember 2026`），仅 `system`(FOLLOW_SYSTEM) 用 `systemLocaleTag`。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：把硬编码中文里「能用 AI 分析/解析的」交给 AI、其余走代码/i18n。① `sanitizePlanItems` 去掉硬编码 `PLAN_TIME_CUE` 中英文关键词表，时间线索改由 `/api/ai/journey-plan` 三语提取 `departTime`/`returnTime`（指示只在确实提到日期/星期/相对时间/时刻时填、不编造）+ `normalizePlanTime`。② `autoPlanTitle` 去掉硬编码中文 `PLAN_TITLE_THEMES` 主题词匹配与 `suffix`，标题=`base`(AI 提取 `destination`，无时用首条消息兜底)+`titleSuffix`；中文口语剥离仅作用于兜底分支。③ `empty-mark` 装饰字 `远`/`山`/`忆` 不走 `t()`→改 `nav.discoverMark`/`journeys.emptyMark`/`memories.emptyMark` 三语 key（原字符作 zh、en/de 翻译），词典对齐。④ server `mockPlan` 硬编码 `未定之地`→三语 `unknownPlace` 且 `mockPlan(prompt, locale)`。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：修复用德语输入时表格标题德中混合（如 `Louvre·Orangemuseum之旅`）。`autoPlanTitle` 原硬编码中文后缀 `之旅` 与 `等`；改为三语 `plan.titleSuffix`（zh `之旅`/en ` Trip`/de ` Reise`）与 `plan.listMore`（`等`/` etc.`/` u.a.`），随 `getLocale()`；目的地本身保留 `plan.items` 原文，仅去掉写死的中文。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：修正 `timeStartDate`/`timeEndDate` 标签误写「最早出发 / 最晚出发」：`最早出发`→`最早`、`最晚出发`→`最晚`（en `Earliest`/`Latest`、de `Frühester`/`Spätester`）；返回时间控件同用 `timeStartTime`/`timeEndTime`「最早/最晚」。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：时间区间控件（出发时间 / 返回时间）精简提示。① 去掉啰嗦的 `plan.timeRangeHint`（「时间区间：开始时间对应X…结束时间对应Y…」；移除三语 key）。② `timeStartTime`→`最早 {firstDay} 的时间`、`timeEndTime`→`最晚 {lastDay} 的时间`，`firstDay/lastDay`=`fmtDay` 后的最早 / 最晚日期，放在选时间前面。③ 「最早/最晚」时间输入移入「指定时间」(`timeOptRangeTime`) `chat-addr-option` 大框（`chat-time-range-option` + `grid-column`），不再独立于选项框；`plan-time-mode` 输入框保护沿用。④ `all-day` 全天选项在框里提示 `timeAllDayHint`（`整天都可以` / `Any time of day` / `Ganztägig, jede Uhrzeit`，`chat-time-sub-hint`）。三语词典键对齐。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：行程摘要表格字体层级与分隔线调整。① 去掉「出发」/「返回」(`plan-section-header`) 与下边时间 / 地址之间的横线（`border-bottom:0`）。② 重新设计 `.plan-vertical-table` 字体：基础 14px；字段名 `th` `muted`+12px+600+letter-spacing；值 `td` `ink`+14px+600；并列小节标题 `th.plan-section-header`（出发 / 返回，占整行、`ink`+15px+800）；从属字段 `th.plan-subordinate`（最早 / 最晚 / 时间 / 地址，`ink-soft`+12px+600+左缩进 14px），体现并列与从属。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：日期区间控件「最早出发 / 最晚出发」日期输入移到「指定日期」(`timeOptRangeDate`) 大框里边。`timeChoiceMarkup` 对 `depart-date`/`return-date` 的 `range` 行 `chat-addr-option` 内嵌 `.chat-time-fields`，去掉独立的 `${fields}`；新增 `.chat-time-range-option .chat-time-fields`（`grid-column:1/-1`）；`plan-time-mode` 点击来自 `.chat-time-fields`/输入框时不再 `syncTimeChoiceFromDom`+重渲染，避免打断输入。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：日期区间控件字段标签改名。`timeStartDate`「开始日期」→「最早出发」/ en `Earliest departure` / de `Frühester Abreisetag`，`timeEndDate`「结束日期」→「最晚出发」/ en `Latest departure` / de `Spätester Abreisetag`，三语词典键对齐；`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：行程摘要表格「时间区间」结构精简。① 去掉无意义的 `<th>时间区间</th><td>时间区间</td>` 单元格（`timeRange` 文案移除）。② `出发` / `返回` 不再与 `从``到` 并列在一行；改为 `<th colspan="2" class="plan-section-header">出发/返回</th>` 占整行，`从``到` 放在下边，去掉 `plan-nested-table` 嵌套表，节约宽度。③ `从`→`最早`、`到`→`最晚`（`plan.from`/`plan.to` 三语；时间问答的 `timeJoin` 不变）。④ `summaryTimeInfo` 增加 `kind`：出发日期区间只有一天且是全天（`departDateRange` 单日 + `departTimeRange.allDay`）时不显示「最早」「最晚」，退化为 `时间` 单值。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：日期区间选择控件提示消除歧义。`timeChoiceMarkup` 对 `depart-date` / `return-date` 分别提示，原 `timeDateHint`（「可选择日期区间，第一天和最后一天可以是同一天。」）拆为 `plan.timeDateHintDepart`（中文「可以最早/晚哪天出发」/英「Pick the earliest / latest day you can depart.」/德「Frühester / spätester Tag für die Abreise.」）与 `plan.timeDateHintReturn`（中文「可以最早/晚哪天返回」/英「Pick the earliest / latest day you can return.」/德「Frühester / spätester Tag für die Rückkehr.」），三语词典键对齐。`node --check` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：行程「表格」页调整。① 未规划前表格页原有两个圆角矩形框（`.plan-item plan-summary` + 每目的地 `.plan-item`），现只保留「摘要」这一个圆角矩形框，移除每个目的地各自成表的第二张 `.plan-item`（`itemCards`）。② 「摘要」标题写在框外边：`<h3 class=plan-summary-title>` 移出 `.plan-item`，外层包 `.plan-summary-group`。③ `出发` / `返回`（`fieldDeparture` / `fieldReturnTrip`）在用户回答之前没有时间/地址信息时不再输出空 `<th>…</th><td></td></tr>` 表头，`summarySection` 返回空串。`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-03：修复创建行程时「用户明确说不需要帮忙规划旅程（如不需要帮我规划旅程）」仍被询问出发地的问题。根因：前端仅在点击「暂时不用」按钮时进入 `plan-declined`，手打说法不被识别；`wantsPlan` 判断 `规划|…|plan` 会把「不需要帮我规划旅程」里的「规划/帮我规划」子串误判为要规划；离线 mock AI 的 `askedPlan` 同样按子串把「不需要帮我规划旅程」误判为 `帮我规划旅程` 并追加 `[[ASK_DEPART]]`。修复：前端新增否定优先的 `declinesPlanning` / `wantsPlanning`（zh/en/de），手打明确拒绝时置 `plan-declined`、不进入地址流程、过滤 `[[ASK_PLAN]]/[[ASK_DEPART]]/[[ASK_RETURN]]`，用户之后明确要求规划仍放行；`plan-declined` 下过滤重新询问地址的 `wantsPlan` 判断改为 `wantsPlanning`；三语 `plan.chatSystem` 增加「用户说不需要规划则不问出发/返回地址、不附加规划标记，仅做目的地介绍」；离线 mock 三语对称处理，仍保留目的地简介。新增 `server/test/ai-no-plan.test.js`（5 例）。`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 真机安装成功并启动无崩溃。
- 2026-12-01：设置页、子页与行程 / 旅程 / 回忆等普通长页面在内容超出屏幕时，上下边缘按实际滚动位置渐隐，短页面不淡化；顶部从屏幕最上沿淡入到系统通知栏下沿，吸顶标题栏保持清晰，底部导航栏上方渐隐，地图选点全屏浮层打开时暂停；主题 / 语言 / 地区偏好切换后保留滚动位置。`node --check web/*.js web/js/*.js` 与 `cd server && node --test` 通过（69/69），`./scripts/build-android.sh` 构建通过；`ELI AN00` 真机（无线调试）确认设置页滚动、标题栏页面与底部导航页面的边缘渐变及滚动位置保持正常，测试后已恢复正式构建与默认地区偏好。

## 早期验证记录

- 2026-12-01：「设置 → 语言与地区」新增日期格式、时间格式、货币符号、千位分隔符与小数点选项及实时预览；三语标题 / 选项文案齐全，切换后 `localStorage` 与 IndexedDB 资料同步更新，刷新后保持，行程日期与时间分别按日期格式及 12/24 小时制显示。`node --check web/*.js web/js/*.js` 与 `cd server && node --test` 通过（69/69），`./scripts/build-android.sh` 构建通过；`ELI AN00` 真机（无线调试）确认设置入口更名、日期 / 时间 / 货币 / 数字选项切换与预览正确，测试后已恢复正式构建与默认地区偏好。
- 2026-11-30：用户首次说出目的地后，小熊猫先做 2-4 句图文简介，再通过 `[[ASK_PLAN]]` 选项询问是否需要规划旅程；选择“帮我规划旅程”后进入出发/返回地址流程，选择“暂时不用”后恢复聊天输入框且不再重复弹出规划/地址选项。真机 `ELI AN00`（`192.168.10.51`）确认；`node --check` 与 `cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。
- 2026-11-30：聊天界面改为从上向下堆起，第一条消息显示在屏幕上方，不再贴底显示；真机 `ELI AN00`（`192.168.10.51`）确认消息顺序正确；`node --check` 与 `cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。
- 2026-11-30：用户在聊天中明确表示“修改/更换出发地址/返回地址”时，前端直接切回对应地址的选项面板（保留当前已选项）；三语提示词也要求模型在这类请求下输出 [[ASK_DEPART]] / [[ASK_RETURN]]。`node --check` 与 `cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。
- 2026-11-30：行程提取改为仅使用用户原始消息（不含地址备注/坐标），并在判断时间线索时忽略经纬度小数，避免“只说目的地、未说时间”时被模型或前端误写出发/返回时间；`node --check` 与 `cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。
- 2026-11-30：三语系统提示词明确要求先问出发 / 返回地址，之后只在目的地尚不明确时才追问，已说过的目的地不要重复问，直接继续问时间和想做的事；真机验证在该前提下不再重复问目的地。
- 2026-11-30：草稿标题列表上下被滚动截断的边缘改为渐隐；只在实际滚动到对应边缘时渐隐，短列表不淡化，滚动时同步更新；真机 `ELI AN00`（`192.168.10.51`）确认草稿浮层正常展开、列表可滚动；`node --check` 与 `cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。
- 2026-11-30：选择出发 / 返回地址后，用户气泡保留名称作为正常文字，完整地址与坐标以较小较淡的备注展示；发给小熊猫的聊天消息和行程提取文本同时带上完整地址与坐标，避免全国同名地点歧义；草稿保存也保留该备注。真机 `ELI AN00`（`192.168.10.51`）确认名称与备注分层显示正常；`node --check` 与 `cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。
- 2026-11-30：修复新建旅程点击聊天输入框时软键盘瞬间消失：软键盘引起的 `resize` 只在宽屏 / 窄屏分屏状态真正变化时重渲染，不再因高度变化重建页面导致输入框失焦；真机 `ELI AN00`（`192.168.10.51`）确认点击输入框后输入法持续显示、输入框保持聚焦；`node --check` 与 `cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。
- 2026-11-30：「其他常用地址」选择页不再把「取消」放在顶部，改为放在「＋ 新增地点」按钮下方；真机 `ELI AN00`（`192.168.10.51`）确认按钮顺序与取消返回聊天均正常；`node --check` 与 `cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。
- 2026-11-30：创建旅程的行程单与保存后的旅程详情均把「目的地」排在出发 / 返回地址之前；真机 `ELI AN00`（`192.168.10.51`）确认行程单先显示目的地再显示地址、旅程详情表格的目的地行也在地址行之前；`node --check` 与 `cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。
- 2026-11-30：创建旅程的 AI 提示词三语均改为先问出发地址、确认后再问返回地址，询问期间在底部输入区展示选项面板替代聊天输入框，提交答案后再恢复输入框（最近常用地址 / 其他常用地址 / 地图新选点 / 暂时不选，返回地址另有「与出发地址相同」）；新选点可勾选「添加至常用地址」，选中的地址写入本地行程单并在旅程详情展示；`node --check` 通过，`cd server && node --test` 通过（68/68），`./scripts/build-android.sh` 构建通过。真机 `ELI AN00`（`192.168.10.51`）完整验证：首次询问展示选项、其他常用地址选择后回填名称、提交后追问返回地址、同址选项、地图选点回填与勾选加入常用地址、保存旅程后地址仍在详情中；再次确认询问期间仅显示底部选项面板、没有聊天输入框，提交出发和返回答案后输入框均恢复；测试期间临时授予的定位权限已恢复关闭。
- 2026-11-30：修正「常用地址」英 / 德译文，把误译的 departure place / Abfahrtsort 改为 addresses / Adressen（含标题、保存按钮、保存提示与空态文案）；`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（68/68）；`./scripts/build-android.sh` 构建通过。真机 `ELI AN00`（`192.168.10.51`）验证：设置页在 zh / en / de 下分别显示「常用地址 / Frequent addresses / Häufige Adressen」，测试后语言已恢复中文。
- 2026-11-26：`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（68/68）；`./scripts/build-android.sh` 构建通过。真机 `ELI AN00`（`192.168.10.51`）验证：旧昵称 `phone-test` 已回退为当前账号邮箱前缀 `jhello`；显式保存的 `小熊猫` 在增加常用地址、关闭定位权限并返回后保持不变；定位权限恢复系统标准授权页后仍可正常授权 / 拒绝；apk 已恢复为正式构建且定位权限保持关闭。
- 2026-11-26：`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（67/67）；`./scripts/build-android.sh` 构建通过。真机 `ELI AN00`（`192.168.10.51`）验证：恢复系统文件选择器；导入确认卡片展示详情，取消不写库、确认后计数更新；删除行程 / 删除回忆的页面内确认卡片在 zh/en/de 均可取消或确认，切换语言后卡片文案同步更新；`window.alert` / `confirm` / `prompt` 不再弹出原生界面，定位权限改由标准系统授权页处理。
- 2026-11-26：`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（65/65）；`./scripts/build-android.sh` 构建通过并在 `ELI AN00`（`192.168.10.51`）完成真机回归：登录、行程、回忆、AI mock、zh/en/de 切换、数据页、分块导出、文件导入、备份桥并发均正常，导出 `.rpd` 通过 `gzip -t`，创建旅程背景图在 `file://` WebView 中解析到 `file:///android_asset/www/paintings/athens.jpg` 且图片加载成功。
- 2026-11-26：用 `./scripts/start-server.sh` 恢复真实服务后 `/api/health` 返回 200；确认 `.env` 与 Key 文件仍可加载高德 / Google 服务端 Key，`/api/map/config` 在已登录用户下返回两把浏览器可用 Key。真机验证地图选择器：服务在线时高德地图加载成功且无「未配置 Key」提示；服务离线时显示「当前连不上服务器，请检查网络后重试」，恢复服务后再次加载正常。
- 2026-12-02：创建行程页仿照出发地 / 返回地，用专用控件替代聊天框，地址确认后分开四次询问出发日期、出发时间、返回日期、返回时间。日期区间允许第一天与最后一天同一天，日期控件提供「暂不确定」；日期暂不确定时跳过对应的时间区间。时间必须为区间（开始时间=日期区间第一天、结束时间=日期区间最后一天），时间控件提供「全天」与「暂不确定」。新增 zh/en/de 文案（词典键保持对齐）、校验、草稿持久化与 `.chat-time-*` 样式；AI 行程提取收到合成的自然语言日期时间，更新三语 `plan.chatSystem`。`node --check` 通过；`cd server && node --test` 通过（69/69）；`./scripts/build-android.sh` 构建通过；本地 Chromium + Mock AI 完整验证四次询问、暂不确定跳过、单日区间、时间区间构造；真机 `adb` 无线调试连接 `ELI AN00`（`192.168.10.80`）构建并安装 APK、启动无崩溃、经 `adb reverse` 访问本地服务 `GET /api/me → 200`。
- 2026-12-02：创建行程语言与地区格式。聊天始终用用户设置语言、不混用，除非用户明确指定（`plan.chatLangInstruction`、`/api/ai/chat` `locale`、mock 三语）；`getLocale`+`getRegionPrefs` 全量默认，`fmtDay` 修 `YYYY-MM-DD` 本地解析避免差一天，`fmtDate/fmtDay/fmtDateTimeSetting`、`fmtNumber`、`fmtCurrency` 遵循 `dateFormat/timeFormat/decimalSeparator/groupSeparator/currency`；时间气泡 `displayContent` 遵循设置、`content` 保留 ISO 供行程提取。提取行程表格拆分多表：第一表 `摘要`，`目的地`（全部）、`出发`/`返回`（`时间`=单个日期 或 `时间区间`+`从`/`到`、`地址`）。`node --check` 69 + `node --test` 全过；`build-android.sh` 构建、adb 真机安装 `ELI AN00` 成功。
- 2026-12-02：设置新增「证件与签证」子项 `#/settings/documents`。证件支持护照 / 港澳通行证 / 台湾通行证；签证支持申根签证；仅手动输入，后续支持拍照/图片扫描。纯客户端：IndexedDB `settings/documents`（`localDataApi` `/api/me/documents` GET/PUT），不发送服务端。zh/en/de 对齐 + `.doc-*`。`node --check`+`node --test` 全过；`build-android.sh` + adb 真机安装无错误；本地 Chromium 保存并重载回填验证。
- 2026-12-02：证件与签证改为「列表 + 类型选择 + 详情」流程。去掉页头「证件与签证」，`证件`/`签证`标题提级；`添加证件`选择护照/港澳/台湾，`添加签证`选择申根；保存后在首页列表展示，详情可编辑/删除；过期项显示小字 `已过期（日期）`。数据升级为 `{version:2,items:[{id,category,type,fields}]}`，兼容旧版按类型单条结构；仍为纯客户端 IndexedDB。日期输入/展示统一遵循「语言与地区」`dateFormat`，支持 locale/ymd/dmy/mdy 解析。`node --check` + `node --test` 全过；`build-android.sh` + adb 真机安装验证列表、保存、过期提示、编辑、删除及日期格式切换。
- 2026-12-02：证件与签证「国籍」「签发国家」改为可搜索国家/地区选择器。新增 `web/js/countries.js`（ISO 3166-1 alpha-2 249 项，经 `Intl.DisplayNames`/`Intl.Collator` 本地化并排序；保存 ISO code，兼容旧自由文本）；中文界面置顶中国/新加坡/中国香港/中国澳门/中国台湾，其余按拼音；德文界面置顶德国/奥地利/瑞士及其他德语国家，其余按字母表；英文界面置顶美国、56 个英联邦成员及其他英语国家，其余按字母表。添加/选择/详情页移除应用内“返回”按钮，交由系统返回（Android `onBackPressed`→`window.__redPandaSystemBack`→`history.back`；iOS 左缘滑动/历史返回），`history` 保留子页历史并增加直接链接 fallback。Service Worker 预缓存 `countries.js`，缓存 `red-panda-shell-v5`。`node --check`+`node --test` 全过（71/71）；Chromium 验证搜索、三语优先级、保存回填、系统返回；`build-android.sh` + adb 真机安装验证无顶部返回按钮、系统返回链路、无崩溃。
- 2026-12-02：删除证件与签证页底部“暂时仅支持手动输入…/Only manual entry…/Aktuell nur manuelle Eingabe…”提示；移除 `docs.manualOnly` 三语 key 与 `.panel-sub.doc-note` 输出。Service Worker 缓存 `red-panda-shell-v6`。`node --check` + `node --test` 通过。
- 2026-12-03：语言与地区每个设置项增加“跟随系统”。语言 `system`、日期格式 `system`、时间格式 `system`、货币 `system`、数字分隔符 `system`、小数点 `system`；跟随系统时隐藏原有自定义选项，不跟随时恢复原选项。语言跟随系统按 `navigator.languages/Intl` 解析，系统语言非中文/德文一律英文；日期/时间/货币/分隔符按系统区域尽力使用 `Intl`。Service Worker 缓存 `red-panda-shell-v7`。`node --check`+`node --test` 全过（71/71）。
- 2026-12-03：护照表单删除“性别”“出生地”两栏（并移除 `sex` / `placeOfBirth` 数据与三语文案）；所有证件/签证日期改用系统日期控件设置，不再手输。日期仍存 ISO `YYYY-MM-DD`，可见显示遵循“语言与地区”`dateFormat`；Service Worker 缓存 `red-panda-shell-v8`。`node --check`+`node --test` 全过（71/71）；Chromium 验证 `dmy` 显示、控件保存与列表回填。
- 2026-12-03：中文界面将香港、澳门、台湾地区名分别改称“中国香港”“中国澳门”“中国台湾”；Service Worker 缓存 `red-panda-shell-v9`。
- 2026-12-03：数字格式合并为单一设置项，与其他项统一“跟随系统/自定义”；自定义时显示分隔符与小数点原选项，跟随系统时隐藏。Service Worker 缓存 `red-panda-shell-v11`。`node --check`+`node --test` 全过（71/71）。
- 2026-12-03：“跟随系统”改为原生 checkbox + role=switch 开关；移除“自定义”按钮，关闭开关仅显示原有自定义选项；语言、日期、时间、货币、数字格式统一。Service Worker 缓存 `red-panda-shell-v12`。`node --check`+`node --test` 全过（71/71）。
- 2026-12-03：修复 Android「我」页修改昵称时输入法弹出导致底部导航栏（行程/回忆等）升起到过高位置（约输入法二倍高度）、离线提示条随之升高的问题。根因是输入法高度被重复计入两次：原生 `MainActivity` 已用 `root.setPadding(0,0,0,imeBottom)` 把 WebView 在输入法上方收缩，`publishInsets` 又把 `max(barsBottom, imeBottom)` 当 `bottom` 发给页面设置 `--safe-bottom-native`，`.nav-bar` 用它做底部内边距，`updateNavHeight()` 测得的 `--nav-h` 随之膨胀、离线提示条（`bottom: var(--nav-h)`）一并上浮。改为 `publishInsets` 的 `bottom` 只报告系统导航栏/刘海 `barsBottom`，输入法高度仅由原生 root padding 应用一次；并在 `window.__redPandaInsets` 变化后重新实测导航高度并重新贴位离线提示条/草稿浮层。`node --check` + `node --test`（71/71）通过；`build-android.sh` + adb 无线调试 `ELI AN00` 真机验证：昵称输入聚焦、输入法弹出时 `innerHeight` 819.7→564.6、`--safe-bottom-native=0`、`--nav-h=73px`（不再膨胀为 320px）、导航栏仅升至输入法上方一倍键盘高且高度正常；离线模式下离线提示条贴在导航栏上边、不随输入法升高；无崩溃。
- 2026-12-03：修复德语界面下旅程草稿标题列表左划到极限位置仍遮挡删除按键。原 `.draft-swipe` 左划固定露出 64px（极限 -72px），而 `.draft-swipe-delete` 宽度随文案自适应——德语 `Löschen` 按键实测 84px + 右边距 5px > 64px，行缘盖住按键左侧；中文「删除」/英文 `Delete` 较窄故不明显。改为自适应露出宽度：新增 `draftSwipeReveal()` 在划动开始/展开时测量 `.draft-swipe-delete.offsetWidth`，`--swipe-reveal = max(64px, 按键宽 + 5 + 6)` 写入 `.draft-swipe` CSS 变量，`.draft-swipe.is-open .draft-row` 用 `translateX(calc(-1 * var(--swipe-reveal, 64px)))`，JS 滑动 clamp/`startedOpen` 基准与淡入比例同步用该宽度（原 `-64`/`-72` 不一致一并统一）。`node --check` 通过；`cd server && node --test` 通过（76/76）；Chromium 实测德语 `Löschen` 按键 84px → `--swipe-reveal=95px` 完整露出；`./scripts/build-android.sh` 构建；`adb install -r` 安装到已连接 `ELI_AN00` 真机并启动无崩溃。
- 2026-12-04：页面背景改为纯色。移除全局“纸纹/木纹”质感背景（`body` 的渐变叠加与 `body::before` 斜纹纹理层），改为与主题一致的纯色底（浅色 `--paper`/`#f6f6f4`，深色 `#121212`）；同步清理不再使用的纹理相关变量与注释。Service Worker 缓存版本升至 `red-panda-shell-v19`。`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 安装到已连接真机（ELI_AN00，192.168.10.80:42941）并启动无崩溃。
- 2026-12-04：修正遗漏的暖色残留。Toast/离线提示条/错误态等仍带暗红或暖米色的问题已清理：toast 与 error toast、离线状态条、聊天气泡/按钮残留暖色、地图定位点、足迹六边形点亮色的暖色混色均改为灰阶；同步更新 Android 原生壳 `MainActivity` 状态栏底色与 `values/colors.xml`（含 night/launcher 背景）为灰阶。Service Worker 缓存版本升至 `red-panda-shell-v18`。`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 安装到已连接真机（ELI_AN00，192.168.10.80:42941）并启动无崩溃。
- 2026-12-04：界面进一步简约化。去掉主要界面中的多余框线/分隔线（卡片、列表、设置分组、导航/顶栏、输入框、草稿/回忆/计划块等），改为用背景色块与明暗层级表达按钮和区域（如页面底色、`paper-deep` 分组块、卡片/列表项底色与 hover 变化）；同时弱化阴影与边框强调。Service Worker 缓存版本升至 `red-panda-shell-v17`。`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 安装到已连接真机（ELI_AN00，192.168.10.80:42941）并启动无崩溃。
- 2026-12-04：整体视觉改为简约黑白灰色调。将浅/深色主题的核心色板（纸面、卡片、文字、线条、强调色、地图/玻璃层/阴影）从暖米色+暗红色（seal/jade）统一替换为黑白灰中性色（`--seal`/`--jade`/`--accent` 等改为灰阶），同步更新 `web/index.html` 首屏背景与主题色 meta、`web/app.js` 主题色常量、`manifest.webmanifest` 背景/主题色，以及 `web/css/*` 中残留的红色/暖色阴影与强调色；Service Worker 缓存版本升至 `red-panda-shell-v16`。`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 安装到已连接真机（ELI_AN00，192.168.10.80:42941）并启动无崩溃。
- 2026-12-04：「我」页足迹卡片改为正六边形马赛克世界地图。使用 Natural Earth 陆地数据，经 Equal Earth 等面积投影（Šavrič/Patterson/Jenny，现代世界地图推荐等面积投影）重绘世界轮廓，再采样为 89×44 正六边形点阵马赛克（奇偶行偏移镶嵌），替代原手绘简化轮廓。按行程目的地/名称哈希稳定点亮对应陆地六边形（同名同格，冲突顺延，少量相邻扩展增强点亮感），悬停/长按可见地点名称（`<title>`）。样式适配暖色主题变量（海洋底色 + 陆地六边形 + `--seal` 点亮），Service Worker 缓存版本升至 `red-panda-shell-v15`。`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 安装到已连接真机（ELI_AN00，192.168.10.80:42941）并启动无崩溃。
- 2026-12-03：草稿标题列表点「删除键」(左划 `.draft-swipe-delete`)/草稿标题展开预览（以及收起、展开另一条、删除后补位）时会闪一下或跳一下。根因是 `refreshDraftList` 用 `list.innerHTML` 整列重渲染，`.draft-swipe` 瞬间换成 `.draft-expanded`（或反向）布局先跳变，`.draft-expanded` 的 `draft-expand` 只在新布局上轻微 scale+opacity、不从旧位置/尺寸过渡；`scrollIntoView` 还会瞬跳滚动。改为 **FLIP**：重渲染前 `snapshotDraftRects` 记录每条草稿顶层元素（`.draft-swipe`/`.draft-expanded`）位置/尺寸，重渲染后 `playDraftFlip` 测「末位」、用 `translate+scale` 反向偏移再 `transition transform 240ms cubic-bezier(0.22,0.61,0.36,1)` 回位，新增项淡入，尊重 `prefers-reduced-motion`；移除 `.draft-expanded` 的 `draft-expand` 与 `@keyframes draft-expand`（避免与 FLIP transform 冲突）；`scrollIntoView` 加 `behavior:'smooth'`。`node --check` 通过；`cd server && node --test` 通过（76/76）；Chromium/CDP 实测 `.draft-swipe`→`.draft-expanded` 首帧无跳变、逐帧平滑、多条互换平滑；`./scripts/build-android.sh` 构建；`adb install -r` 安装到 `ELI_AN00` 真机并启动无崩溃。
- 2026-12-07：给纯灰界面补回少量品牌色。① 新增 `--brand`/`--brand-deep`/`--brand-shadow` 变量，浅色主题取自小熊猫图标橙 `#fb5f01`，新建旅行的底部「＋」浮标改为同色系渐变并恢复暖色投影，深色主题单独使用稍暗的橙色，避免夜间过亮。② 离线提示条采用橙色系：浅色主题为浅橘底 `#fbdcc4` + 深橘棕文字 `#7c2d12`，深色主题为暖棕底 `#43281a` + 浅橘文字 `#f6d3b8`；「重试」按钮改为实心橙色胶囊（浅色 `#c2410c`、深色 `#f97316`），去掉提示条顶部的分隔线，只保留柔和投影。③ `web/sw.js` 缓存版本升至 `red-panda-shell-v21`。`node --check web/app.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 安装到无线调试真机 `ELI_AN00`（192.168.10.51:42513）并启动，截图取色确认「＋」为橙色、离线条为橙色系且无顶边线、重试按钮为实心橙色。
- 2026-12-08：设置中「货币符号」更名为「货币」，选项统一显示为三位国际货币代码（CNY / EUR / USD），中/英/德三语同步。`node --check web/app.js web/js/i18n.js web/js/region.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 安装到已连接无线调试真机 `ELI_AN00` 成功。
- 2026-12-08：常用地址列表左划删除按钮改为无圆角矩形边框的全高橙红色操作区（`#e35a2b`），并新增垃圾桶图标（保留 `aria-label`）；随后按反馈恢复删除文字并将图标放大到 22px。`node --check web/app.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 安装到已连接无线调试真机 `ELI_AN00` 成功。
- 2026-12-08：货币新增瑞士法郎选项（`CHF`），设置页中/英/德三语同步显示三位代码；货币格式化支持多字母代码前缀（`CHF 1,234.50`），系统区域为瑞士/列支敦士登时“跟随系统”默认 CHF。`node --check web/app.js web/js/i18n.js web/js/region.js` 通过；`cd server && node --test` 通过（76/76）；`./scripts/build-android.sh` 构建通过；`adb install -r` 安装到已连接无线调试真机 `ELI_AN00` 成功。
- 2026-12-09：修复普通带导航长页面（含行程页）滚到底部时轻微回弹。根因是滚动到底触发底部导航收缩，`.page.has-nav` 的 `padding-bottom` 绑定实时 `--nav-h`；导航高度从展开 66px 收缩为 58px 时，页面 `padding-bottom` 从 90px 缩为 82px、`scrollHeight` 减少 8px，浏览器在底部把 `scrollTop` 向上夹回。现 `.page.has-nav` 改用独立 `--nav-h-expanded` 预留展开高度，`updateNavHeight()` 仅在 `!navCompact && height > 0` 时记录展开高度；导航实际 `--nav-h` 仍随 compact 变化，悬浮导航动画不变。Service Worker 缓存升至 `red-panda-shell-v33`。`node --check web/*.js web/js/*.js` 通过；`cd server && node --test` 通过（76/76）；`ELI_AN00` 无线调试真机对照：修复前 `scrollHeight 1032→1024`、`scrollTop 212→204.3`、`padding-bottom 90→82px`；修复后 `scrollHeight` 保持 1032、`scrollTop` 保持 212、`padding-bottom` 保持 90px，仅 `--nav-h` / 导航实际高度 66→58px；CDP 合成触摸滚动到底部未向上回弹。`./scripts/build-android.sh` + `adb install -r` 安装正常构建产物；临时真机测试所需 `android:debuggable` 已还原，正式清单未改。
- 2026-12-09：优化底部导航栏缩放过渡。真机分离测试确认纯 `.nav-bar.is-pressing` `scale(1→1.03→1)` 本身 `LayoutCount=0`、帧间隔稳定；完整点击时 `render()` → `renderNavBar()` 原先用 `innerHTML=navBar()` 重建整栏（含 SVG），在缩放尚未结束时取消 transform 并 reset，`DOM sameAtEnd=false`，缩放只到约 `1.027`。现 `renderNavBar()` 复用已有 `.nav-bar`，只同步 `is-active`、三语 label、「草稿 / ＋」状态和 indicator，保留节点、icon、`is-pressing` 与 `_compactToken`；仅空栏 / hidden / 特殊页面时创建或清空；实测完整点击缩放走满 `1→1.03→1`、`sameAtEnd=true`，pointer-only 无掉帧；compact / expand 帧测试与 rendering 终态无回归。Service Worker 缓存升至 `red-panda-shell-v34`。`node --check web/*.js web/js/*.js`、`cd server && node --test`（76/76）通过；`ELI_AN00` 真机 CDP 测试；`./scripts/build-android.sh` + `adb install -r`；AndroidManifest 未改。
- 2026-12-09：`ELI_AN00` 当前账号本地 IndexedDB（`red-panda-local-v1-u5`）仅向 `journeys` **追加 5 条**：1 条过去、1 条当前、3 条将来；当前行程总时长约半个月。添加前 2 条，添加后 7 条；全部行程页渲染 7 条；原 2 条行程逐项不变，原 `memories` / `settings` 逐项不变；无清空、无覆盖、无其他 database 写入。新增 ID 经碰撞检查；临时 debuggable 已还原，正常构建已 `adb install -r` 安装并启动；个人行程数据不写入 Git。
- 2026-12-09：修复行程页划动时导航 icons 缩放不连续。根因之一是行程 `.nav-btn.nav-journeys .nav-icon` 在普通 / expanded 状态 `transition:none`，只有 compact 临时开启 `transform`，导致 **收缩可过渡、恢复时直接跳回**；其余 icons 进 / 出 compact 虽有 `.24s transform`，但与 bar/button/label per-frame reflow 叠加。现行程 icon 使用与其他按钮相同 `transform .24s cubic-bezier(.22,.61,.36,1)`，不改变 scale 终态 / bar / label / indicator，不引入 FLIP / View Transitions。Service Worker 缓存升至 `red-panda-shell-v35`。`ELI_AN00` 真机 CDP：`home` scale `1↔.88` 双向 `.24s`，单次 + 16 次交替 `transitioncancel=0`；四个 icons `runs=ends`、`cancels=0`；仍有偶发单帧 33ms，未宣称解决原 layout per-frame reflow。`node --check`、`cd server && node --test`、`./scripts/build-android.sh` + `adb install -r`；AndroidManifest / 数据库其他数据未改。
- 2026-12-09：修复横竖屏转换时 `.nav-indicator` 偏移 / 上下留白不等 / 与 button + icon-label 未对齐。真机对照原横屏 `indicator.left/top/width/height` 与 active button 分别 `-2 / .2px` 等偏差、bar 上下 `4.92→.72`、integer `offset*` 误差；原 `resize` 在 `.32s` bar/button CSS layout transitions 开始时立即测量，不会在结束后重校。现 `scheduleNavIndicatorReposition()` 在 `resize` 后 **rAF + 340ms** 二次 `updateNavHeight / repositionNavIndicator / positionDraftLayer`，合并连续事件；`measureNavButtonRect()` 改用 **subpixel `getBoundingClientRect`**，换算 `.nav-bar` 内坐标并扣 border，bar / button rendered transform 非 identity 时保留 `offset*` fallback。Service Worker 缓存升至 `red-panda-shell-v36`。`ELI_AN00` 真机 CDP：**竖→横→竖** + **横→竖→横**（含从横屏启动）；`indicatorVsActive` `left/top/width/height/centerX/centerY=0`、`indicatorVsContent`≈0、bar top/bottom `4.9231↔4.9231` landscape / `5.024↔5.024` portrait、`verticalDifference=0`；真实点击 `indicatorVsActive=0`；press `1→1.03→1` `sameAtEnd=true`；scroll compact/expand no frame drop；整栏 press scaling 未回归。`node --check`、76/76 `node --test`、build + install；AndroidManifest / DB 未改。
- 2026-12-10：行程页改为“当前行程”视图。行程页只展示当前时间正在进行的行程（无进行中行程时显示空态），摘要卡片上方新增四个圆形按钮“修改/边检/分享/笔记”，分别进入编辑、边检模式、分享、笔记页面（后两者先做占位页）；底部不再显示其他行程/全部行程入口，改为按住删除圆形按钮触发倒计时环，倒计时结束后将当前行程移入回收站。行程页在顶部下拉时露出“行程菜单”（全部行程/回收站），左右拖动可在过去/当前/将来相邻行程间切换并有边界提示；下拉超过四分之一屏进入菜单模式，底部导航随之隐藏并露出当前行程标题卡片，可上拖恢复。数据层支持行程软删除（deleted_at）与回收站恢复/彻底删除，已删除行程不出现在行程列表与回忆计数中。`node --check web/app.js web/js/storage.js web/js/i18n.js`、`cd server && node --test`（76/76）通过；`./scripts/build-android.sh` 构建通过并已 `adb install -r` 安装到已连接真机 `ELI_AN00`。
- 2026-12-10：修复行程页手势冲突。移除先前会拦截原生滚动的指针处理，改为统一触摸状态机：普通上下滑动正常滚动；左右横划只在顶部下拖时切换相邻过去/将来；顶部下拖菜单露出过程中随横向拖动淡出菜单；菜单模式底部标题卡支持上划恢复并满足下拖阈值；底部卡沿与屏幕左右下边缘无留白；菜单打开时隐藏导航栏。根 `node --check web/*.js web/js/*.js`、`cd server && node --test`（76/76）通过；已构建安装真机 `ELI_AN00` 并通过触摸注入验证普通滚动、仅下拖后横划、菜单下拖、底部卡上划恢复、无底部留白。
- 2026-12-10：恢复行程页滚动时的底部导航缩小/恢复动效。行程页实际滚动的是 `.trip-side-current`，不再只监听外层 `.screen`；监听目标优先绑定当前行程内部滚动容器，并在异步行程刷新重建后重新绑定；异步重渲染不打断 `--nav-h-expanded` 预留。当前行程底部留白改用 `--nav-h-expanded`，并保留安全区 + 间距；真机 `ELI_AN00` CDP 验证上划后 `.app-nav.is-compact`、`--nav-h` 66→58、`barH` 收缩、下划到顶恢复；滚到底部（含删除按钮按压放大）删除按钮 + 标签完整位于导航栏上方。`node --check`、76/76 `node --test`、build + install；调试开关已还原。
- 2026-12-10：恢复行程页当前行程上下超出屏幕部分的边缘渐隐。原 `syncScreenFade` 只检查外层 `.screen`，行程页实际滚动在 `.trip-side-current`；现行程页把 `screen-edge-fade` / `--screen-fade-bottom` 应用到当前行程内部滚动容器，短内容不淡化，顶部/底部按真实 `scrollTop` 与可滚长度更新，并在异步重渲染后重新绑定。真机 `ELI_AN00` CDP 验证 `.trip-side-current.screen-edge-fade`、mask、`--screen-fade-bottom` 随滚动变化；滚到底部按压删除时按钮与标签仍完整可见。`node --check`、76/76 `node --test`；调试开关已还原。
- 2026-12-10：行程菜单移除“Reisemenü / Trip menu / 行程菜单”标题；保留「全部行程」「回收站」等菜单入口。Service Worker 缓存升至 `red-panda-shell-v53`。
- 2026-12-10：行程页下拖“当前行程”时同步缩小水平与垂直尺寸。`.trip-stage-track` 整体 `scaleX` + `translateX` 居中，当前行程 `scaleY` 与下移联动；保持 `transform-origin`，让左右已渲染相邻行程从屏幕两侧露出，横向拖动时仍让菜单淡出；无相邻行程时仍只显示边界提示。真机 `ELI_AN00` CDP 验证 past/current/future 左右 `rect` 边缘在下拖过程中左右各露出一部分、当前 `width/height` 缩小、横向切换条件未改变。`node --check`、76/76 `node --test`；SW `red-panda-shell-v54`。
- 2026-12-10：行程删除按钮外圈倒计时环默认隐藏；只有 `.trip-delete-btn.is-holding`（按住开始）后显示，松手取消/恢复后隐藏；倒计时进度仍从空到满，按压放大保留。Service Worker 缓存升至 `red-panda-shell-v55`。
- 2026-12-10：平滑当前行程 → 底部卡片 / 底部卡片 → 当前行程过渡。`openMenuMode` 不再瞬间切换 `transition=none`；当前行程、缩放 / 下移、圆角、阴影、透明度、菜单与底部卡片使用约 `.32s` 同步过渡；菜单模式下隐藏左右相邻而保留当前行程参与过渡；底部卡 `display` 改为始终参与、用 `opacity + translateY + pointer-events` 平滑进出；底部卡上划过程已有连续 `p` 驱动，松手恢复 / 取消分别平滑完成 / 回弹。Service Worker `red-panda-shell-v56`。
- 2026-12-10：行程页当前 / 相邻行程内部上下滚动加入惯性。因 `touch-action:none` + 自定义手势，`scroll` 手势记录 `lastY` / `lastT` / `scrollVelocity`，松手时若最近 `100ms` 仍有运动，用 `requestAnimationFrame` 按速度衰减继续滚动；限速 `3px/ms`；到顶 / 到底、内容不可滚动、重新按下、取消、进入菜单 / 离开菜单或页面重建时停止；最近已停住的 `touchend` 不触发惯性；滚动事件继续驱动边缘渐隐与导航缩放。Service Worker `red-panda-shell-v57`。
- 2026-12-10：菜单模式底部卡片除行程标题外新增出发 / 返回日期。使用 `fmtDay()` 只显示日期、不显示时间；无日期显示 `—`；卡片略增高并增加底部内边距（`min-height` + `padding-bottom` + `var(--safe-bottom)`），仍保持卡片底部贴住屏幕下边缘、无外边距；避免与系统退出 app 手势区域干扰。Service Worker `red-panda-shell-v58`。
- 2026-12-10：加强行程页下拖时当前行程缩小幅度。`scale` 系数从 `.12` 提升为 `.36`，水平 `scaleX` 与垂直 `scaleY` 同步更明显；保持 `baseTx` 重新计算、左右相邻行程露出、横向拖动、菜单淡出、下拖 / 横拖 / 菜单阈值不变。Service Worker `red-panda-shell-v59`。
- 2026-12-10：移除行程内容底部始终显示的删除行程按钮。删除按钮改为 `.trip-delete-reveal` 隐藏区；当前行程滚动到底后继续上划，按“已滚动距离 + 超出底部距离”计算，按约 `max(96px, 18vh)` 渐进显示 / 放大 / 复位；指针与 `aria-hidden` 同步；松手保留当前 reveal 状态，重新滚动 / 取消 / 重渲染重置；已 reveal 时仍可按住删除倒计时。仅 `isCurrent` 触发。Service Worker `red-panda-shell-v60`。
- 2026-12-10：合并当前页面 / 底部卡片视觉层。底部卡片取消独立玻璃底、外阴影、全边框与 blur，改用当前行程 `var(--paper)` 背景；只保留圆角 + 上边缘线；与当前页面 `24px` 圆角、阴影过渡、缩放 / 下移、`transform-origin` 对齐；底部卡仍以 `opacity + translateY` 从页面底部衔接，已有 `.32s` 同步过渡。Service Worker `red-panda-shell-v61`。
- 2026-12-10：行程页滑动惯性与回忆页滚动手感对齐 / 加强。惯性上限 `3→4px/ms`，衰减 `.92→.96 per frame`，停止阈值 `.025→.01`，释放速度增加最近样本 `55/45` 平滑；保留 `100ms` 停住释放、边界、重按取消、`scrollTop` 原生回忆页对比；Service Worker `red-panda-shell-v62`。
- 2026-12-10：精简行程底部留白并改为“底部继续上拖，在行程下边缘与导航条之间开缝显示删除键”。`.trip-side` 底部从 `nav-expanded + safe + 24` 收紧为 `nav-h + safe + 12`，移除删除区在静止时的 scroll-flow 预留；`.trip-delete-reveal` 改为 `.trip-stage` 内底部 absolute 区（`bottom=nav-h + safe + 12`，在 nav 上边缘上方）；`p` 同步让 `.trip-stack` `translateY(-p*104px)` 增大下边缘与导航条间隙，并让删除键 `opacity + scale(.55→1)` 从小到大；原 `extraBottomScroll` reveal 阈值、按住删除、取消 / reset 不变。Service Worker `red-panda-shell-v63`。
- 2026-12-10：再次加强行程页下拖时当前行程缩小的可感知度。`scale` 系数 `.36→.55`，水平 `scaleX` / 垂直 `scaleY` 同步；`baseTx` 重排与左右相邻行程边缘露出保留；目标让很小幅度下拖也能提示可左右横划进入相邻行程；阈值不变。Service Worker `red-panda-shell-v64`。
- 2026-12-10：取消独立 `.trip-peek` 卡片，当前行程本身成为菜单模式底部卡片。`.trip-side-current` 不再 `translateY(100%)`，改为 `translateY(viewportHeight - peekHeight) scale(.92)`，只把**当前行程自己的顶部**留在屏幕底部；`peekHeight=clamp(viewportHeight*.14,76px,120px)`；左右 / 其他行程隐藏；当前行程 `pointer-events` 保持。菜单模式下对 `.trip-side-current` 本身绑定上划恢复 / 取消 / 下划小阻尼；恢复 / 取消目标从 `translateY(viewportHeight)` 改为 `translateY(viewportHeight - peekHeight)`；指针 fallback 对齐；仍保留圆角、`.32s`、已显示标题 / 出发返回日期来自当前行程。Service Worker `red-panda-shell-v65`。
- 2026-12-10：修正底部删除键 reveal 不遮挡与未完整释放回弹。`.trip-delete-reveal` 位于行程下边缘 / nav 上边缘间隙；`p` 将 `.trip-stack` 上移 `p*revealSpace(104px)`，并与删除键 `opacity + scale` 同步；`.trip-stack` `.32s` transition；release `0<p<1` 取消惯性、`.trip-stack` 恢复原位、`setDeleteReveal(0)`；只有 `p>=1` 保持删除键完整显示；其他普通 scroll 释放不受影响。Service Worker `red-panda-shell-v66`。
- 2026-12-10：修正下拖时相邻行程畸形。不再只对 `.trip-stage-track` `scaleX`；`.trip-side-past` / `.trip-side-future` / `.trip-side-current` 均 `scaleY(S)`，track `scaleX(S)`，所有行程水平 + 垂直同 `S` 缩放、比例不变；当前行程仅额外 `translateY`；reset 同步清理左右 `transform` / `transform-origin`；条件 `baseTx` / 左右露出 / 阈值不变。Service Worker `red-panda-shell-v67`。
- 2026-12-10：相邻行程与当前行程同高度、同步下降。`verticalTransform = translateY(progressY) scaleY(S)` 同时应用到 `.trip-side-past` / `.trip-side-current` / `.trip-side-future`；所有面板 `scaleX(S)` / `scaleY(S)` 同 `S`；`translateY` 相同；rendered height `S*h` 一致；reset 清理；长宽比 / 条件不变。Service Worker `red-panda-shell-v68`。
- 2026-12-10：加倍下拖缩小量。`scale` 系数 `.55→1.10`，`S=max(.1,1 - shrink*1.1)`；水平 + 垂直 `S` 一致、长宽比 / 同高 / 同步 / 阈值不变；`S` 下限 `.1` 避免翻转；Service Worker `red-panda-shell-v69`。
- 2026-12-15：修复行程页靠惯性滚到底端后的回弹。根因是 `.trip-side` 底部留白用实时 `--nav-h`：滚到底部时导航收缩（66→58px），padding-bottom 由 78→70px、`scrollHeight` 由 899→891px，浏览器把 `scrollTop` 夹回约 8px；回忆页 `.page.has-nav` 使用稳定的 `--nav-h-expanded` 故无回弹。现 `.trip-side` 改用 `var(--nav-h-expanded, var(--nav-h, 96px))` 预留展开高度，导航收缩不再改变可滚动长度。Service Worker `red-panda-shell-v71`。`node --check web/app.js web/sw.js` 通过；`cd server && node --test` 通过（76/76）；`ELI_AN00` 无线调试真机 CDP 对照：修复前滚到底部 `scrollHeight 899→891`、`scrollTop 117.85→109.85`、`padding-bottom 78→70px`；修复后 `scrollHeight 899` 保持不变、`padding-bottom 78px` 不变、`scrollTop 117.85` 停住不回弹，合成触摸惯性上划复测同样停在底部；`./scripts/build-android.sh` 构建并 `adb install -r` 安装正常，临时 `android:debuggable` 已还原。
- 2026-12-28：行程列表卡片交互修复收尾（`+` 直接新建行程、本地空行程补 5 条示例、卡片缩小背景/留白一致、删除揭示高度与间距同步、行李入口与导航胶囊展开动画）。`node --check web/*.js web/js/*.js web/sw.js web/config.js web/connection.js` 通过；`cd server && node --test` 通过（76/76）。`scripts/build-android.sh` 调试构建脚本补充 manifest `android:debuggable="true"`（与 debug 签名产物一致）。
