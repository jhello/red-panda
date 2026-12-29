# 小熊猫架构、性能与 Bug 优化完成报告

> **结论**：自基线 `994584a`（v88）起，A 至 F 六个批次及最终代码审核修复已全部完成。共享前端升级至 **v94**，完成 13 模块拆分、本地读写与远端请求边界隔离、回忆/备份/会话性能优化、跨账号与跨页一致性保护，以及最终全量审核缺陷收尾。当前 **233 / 233** 项自动化测试全部通过，**24** 个共享前端脚本语法检查全部通过，未引入任何第三方依赖、构建工具或数据库版本迁移。

| 项目 | 说明 |
| --- | --- |
| 完成时间 | 2026-12-30（上海时间） |
| 演进基线 | 起点 `994584a`（v88）→ `6ddc97e`（A 批 · v89）→ `37caeb2`（B 批 · v90）→ `4e343fe`（C 批 · v91）→ 当前工作区（D / E / F 批与最终审核修复 · v94） |
| 适用范围 | 共享前端（HTML5 `/app/`、Android WebView `file://`）、Node.js 服务端、Android 外壳 |
| 最终回归结果 | Node.js `v26.9.0` 全量 `cd server && node --test`：**233 / 233 通过**（0 失败、0 取消、0 跳过）；24 个前端脚本 `node --check` 全通过 |
| 核心约束遵守 | 零依赖、零构建；个人资料/行程/回忆/媒体仅存客户端 IndexedDB（按账号隔离）；`zh`/`en`/`de` 三语对齐；保留现有 UI 与备份格式 |

---

## 一、各阶段交付总览

| 阶段 | 对应版本 / 提交 | 核心交付 |
| --- | --- | --- |
| **A 批** | `6ddc97e`（v89） | 修复重复删除误清数据、跨账号回写与草稿隔离、时间选择报错与保存丢失、密码校验误退出、回收站确认缺失、纯媒体失败残留与详情竞态；落地本地请求保护 |
| **B 批** | `37caeb2`（v90） | 统一数字/字符串主键与冲突保护；回忆列表按需建图链接、单条按主键读写；流式分块导出与 Android 后台文件复制；消除 Google 选点重复上游请求并修正字段解析；合并重连同步；静态资源 `304` 与宽屏背景离线回退 |
| **C 批** | `4e343fe`（v91） | `web/app.js` 由 9,194 行缩减至 ~1,500 行，按职责拆分 13 个顺序加载模块；彻底分离 `localRepository` 与 `remoteApi`；补齐页面退出监听器/定时器/媒体链接清理；SQLite 同事务会话续期；旧 WebView 规划页高度回退 |
| **D 批** | 工作区（v92） | 暂停设备共用旧库自动认领并保留原件；同源多标签页换号/退出隔离；未定归期行程状态与相邻行程双向滑回；回收站与备份提交事务内原值复查；Android 根页面系统返回修正；三语深浅色 138 对画面对照 |
| **E 批** | 工作区（v93） | 回忆列表轻量摘要加速重开（离页仍释放链接）；导入预览按块流式解码附件与 2 MiB 分块比对，48 MiB 单附件内存峰值降约 52%；40 秒视频跨端往返；修复三语取消键/足迹重复/单复数及旧 WebView 顶栏与提示避让 |
| **F 批** | 工作区（v94） | 旧备份合并保留未携带的本机附件（同号文件更少时优先按内容匹配）；导入后同步昵称与常用地址并防止旧页覆盖；导入回忆核对非空行程关联并在确认事务内复查 |
| **最终审核修复** | 工作区（v94） | 清理离线升级硬编码 `v90`（兼容 `v88`/`v89`/`v90` 及无 SW 旧 HTML）；事务提交前复核会话回滚；后台重连保护编辑态表单；修复旅程菜单态隐藏底栏、规划选点状态泄漏、回忆错误重试串页、Google Maps `loading=async` 引导桩恢复、证件原子合并、备份提交锁与 `settings` 校验、路由/底栏状态修正及清除 ES2021 `||=` 语法 |

---

## 二、核心改造与修复明细

### 1. 架构与数据边界

- **共享前端模块化**：新增 13 个无打包普通脚本，统一经 `window.RedPanda` 命名空间由 [app.js](../../web/app.js) 装配，兼容 `/app/` 与 Android `file://`：
  - 路由与导航：[router.js](../../web/js/router.js)、[navigation.js](../../web/js/navigation.js)、[app.js](../../web/app.js)
  - 网络、会话与认证：[api.js](../../web/js/api.js)、[session.js](../../web/js/session.js)、[auth.js](../../web/js/auth.js)、[connection.js](../../web/connection.js)
  - 本地存储、行程与回忆：[storage.js](../../web/js/storage.js)、[journeys.js](../../web/js/journeys.js)、[memories.js](../../web/js/memories.js)
  - 草稿与 AI 规划：[drafts.js](../../web/js/drafts.js)、[planner.js](../../web/js/planner.js)
  - 设置、证件与地图：[settings.js](../../web/js/settings.js)、[documents.js](../../web/js/documents.js)、[maps.js](../../web/js/maps.js)
  - 数据备份：[database.js](../../web/js/database.js)、[backup.js](../../web/js/backup.js)
- **读写边界隔离**：业务模块统一调用 `localRepository` 具名接口；`remoteApi` 仅放行显式白名单远端路径，任何本地或未知路径在进入网络前即返回 `405`，断网与远端 `503` 不影响本地数据读写。
- **旧库处理策略**：旧版设备共用 IndexedDB（`red-panda-local-v1`）与共用键（`red-panda.drafts`、`trip-notes:*`）因缺乏可靠归属证明，已暂停自动认领并完整保留原件；人工恢复前置方案见[旧库人工恢复方案](../plans/2026-12-30-legacy-data-recovery.md)（待评审，未启用）。

### 2. 数据安全、事务与备份导入

- **删除与主键保护**：普通删除仅写一次 `deleted_at`，回收站记录不可在普通详情/编辑入口访问；永久删除在同一 IndexedDB 事务内复查主键类型与 `deleted_at`，级联删除失败整笔回滚，提交成功后才释放媒体链接。路径查询精确区分数字 `7`、字符串 `"7"`、`"007"` 与 `"trip_a"`，存在同文不同类型歧义时拒绝读写并阻止误覆盖。
- **切号与多标签页隔离**：登出、会话失效、换号及同源另一标签页切换账号时统一递增会话序号、清理私有视图与挂起任务；`storage.js` 在 `transaction()` 内于 `work(tx)` 结束后、提交前复查归属并在失配时 `tx.abort()` 回滚；`localStorage` 令牌与缓存资料严格绑定当前令牌。
- **备份导出与合并**：
  - 导出改为流式逐块编码与压缩，Android 通过 [BackupCopy.java](../../android/app/src/main/java/com/redpanda/app/BackupCopy.java) 与 [MainActivity.java](../../android/app/src/main/java/com/redpanda/app/MainActivity.java) 在后台线程复制至目标 URI，输出流正常关闭后才回调成功，页面销毁不提前删暂存文件。
  - 导入预览流式分块解码 `memories[].media[].data`、按 2 MiB 分块校验指纹，拒绝非法 `settings` 项及主键冲突，并在提交期间加 `importCommitting` 锁防止并发导出/选文件。
  - 合并时保留旧备份未携带的本机附件（同号文件更少时优先匹配字节相同项，三语预览与完成页单列保留数）；导入后同步昵称与常用地址并支持跨页冲突检测（缺失地址保留原列表，显式 `[]` 清空）；非空行程关联在预览及确认事务内双重校验，行程被删、进出回收站或换键类型时整笔中止。
  - 证件保存与删除通过 `localRepository.saveDocuments(transform)` 在单事务内原子合并，避免多标签页快照互相覆盖；读取失败禁止空列表覆盖。

### 3. 页面生命周期、交互与离线升级

- **资源清理与防回写**：退出页面统一清理地图事件/标记/拖动监听、账号页到期计时器、导航过渡监听、草稿浮层文档监听及媒体 Object URL；登录交错、规划 AI 回复、回忆列表/详情与行程列表/回收站均核对会话、页面版本及节点挂载状态（`.isConnected`）。
- **重连与编辑态保护**：合并前台恢复与后台重连探测，避免重复 `/api/me` 与整页重绘；后台同账号重连时若用户正在编辑行程、填写回忆/笔记/证件/新建规划、打开地图选点或输入账号表单，不再重建页面清空未保存内容；`ensureServer()` 恢复 `STALE_MS`（8s）过期探测语义。
- **交互与地图修正**：
  - 旅程页进入菜单态期间跳过后台重绘并在 `disposeTripStage()` 中移除 `trip-menu-open`；相邻行程支持双向滑回与底栏滚动重绑；归期未定行程出发后保持进行中。
  - 规划页完整保留四个时间区间及全天/未定标记，修复西半球 `YYYY-MM-DD` 本地日期解析、行程 Tab 删草稿回弹及离开选点页后的状态泄漏；用户地址/时间/标题改动不因保存被误删，迟到 AI 回复不阻断保存跳转。
  - 回忆列表重置 `state.memoryJourneyId`，错误重试不再跳回旧详情；地图选点支持 Google Maps `loading=async` 引导桩通过 `importLibrary('maps')` 恢复，定位失败回退拉取默认中心附近地点，`/reverse` 失败保留经纬度兜底，确认按钮增加在途锁。
  - 路由与导航修正 `#/reset-password` 隐藏底栏、`#/login?reset=1` 保留重置成功提示、已登录重定向 `#/login` 同步激活态、`#/settings/data` 使用 `replaceHash` 避免返回循环、账号页下拉刷新失败隐藏状态提示、登出重置 `navCompact`。
- **离线升级与旧 WebView 兼容**：
  - [sw.js](../../web/sw.js) 按同一安装版本（`red-panda-shell-v94`）提供 HTML 与脚本，外壳补充 4 秒超时与 `5xx` 回退，离线未缓存宽屏 PNG 时回退对应 JPG 且不污染缓存键。
  - [index.html](../../web/index.html) 与 [app.js](../../web/app.js) 按版本号倒序查找历史 `red-panda-shell-v*` 缓存，兼容从 `v88` / `v89` / `v90` 升级中断回退，同时支持无 Service Worker 环境下旧缓存 HTML 动态装载拆分模块。
  - 清除全部 `web/` 文件中的 ES2021 `||=` 语法；保留旧 Android WebView 的 `100dvh` 高度回退及顶栏/底栏避让。

### 4. 服务端优化

- **会话续期**（[db.js](../../server/src/db.js)、[app.js](../../server/src/app.js)）：将用户活跃时间与会话滑动续期放入同一 `BEGIN IMMEDIATE` 事务，仅在同毫秒且过期时间一致时跳过重复写入，保留毫秒精度与多设备隔离。
- **地图代理**（[maps.js](../../server/src/routes/maps.js)）：`/api/me/usual-origin/reverse` 新增可选 `includePois`（默认 `true`），选点页传 `false` 时跳过 Google 重复附近搜索；兼容 Places v1（`longText`/`shortText`）与 Geocoding v3（`long_name`/`short_name`）。
- **静态资源缓存**（[static.js](../../server/src/static.js)）：新增弱 `ETag` 与 RFC 合规 `If-Modified-Since` 条件请求支持，未变更返回 `304`；保留 `sw.js` 的 `no-store` 策略及旧入口 `Vary: *` 保护。

---

## 三、性能实测汇总

> 下列数据整理自同台 macOS arm64 设备（Chrome 159、真实 IndexedDB / SQLite）的各阶段对照基准，用于反映主要瓶颈的改善幅度；最终审核修复以逻辑与边界缺陷为主，未改动上述热路径数据结构。

### 1. 回忆列表（2 段行程、1,000 条回忆、3,000 张小图，5 轮中位数）

| 指标 | 基线 `994584a` | D 批（v92） | E 批（v93） | 变化说明 |
| --- | ---: | ---: | ---: | --- |
| 首次进入至 6 张图解码完成 | 249.6 ms | 109.3 ms | 112.4 ms | 较基线降低约 **55%** |
| 再次打开至 6 张图解码完成 | 34.4 ms | 57.1 ms | **10.4 ms** | 轻量摘要命中，较 D 批少 46.7 ms（离页仍释放链接） |
| 活跃媒体 Object URL 数 | 3,000 | 6 | 6 | 仅按可见缩略图创建（降幅 **99.8%**） |
| 回忆列表全表读行程次数 | 3 | 1 | 1 | 减少冗余扫描 |
| 单条回忆追加 10 个附件全表扫描 | 10 次（万级读取） | 0 次 | 0 次 | 改为按主键单条更新 |

### 2. 备份导出与导入（渲染进程 RSS 峰值与阶段耗时中位数）

| 样本与阶段 | A 批 `6ddc97e` | B 批 `37caeb2` | D 批（v92） | E 批（v93） |
| --- | ---: | ---: | ---: | ---: |
| 12 × 1 MiB 首块送达 | 324.2 ms | 17.1 ms | 16.5 ms | ~17 ms |
| 12 × 1 MiB 导出峰值 / 耗时 | 205.70 MiB / 345.6 ms | 161.03 MiB / 253.5 ms | 160.84 MiB / 263.3 ms | 167.64 MiB / 261.3 ms |
| 12 × 1 MiB 导入预览峰值 / 耗时 | 317.41 MiB / 120.9 ms | 199.80 MiB / 76.6 ms | 203.05 MiB / 76.0 ms | 207.22 MiB / 77.6 ms |
| 1 × 48 MiB 导入预览峰值 / 耗时 | — | — | 610.91 MiB / 286.1 ms | **295.53 MiB** / 292.3 ms（峰值降约 **52%**） |
| 43.8 MiB 真实 MP4（Android 模拟器预览峰值） | — | — | 392.53 MiB | **247.48 MiB**（单次附件缓冲 ≤ 2 MiB） |

### 3. 服务端与网络请求

| 场景 | 优化前 | 优化后 |
| --- | ---: | ---: |
| Google 地图单次选点上游请求 | 3 次（含重复附近搜索） | **2 次**（Geocoding + Nearby 各 1 次） |
| 离线回前台重连同步 | 2 次 `/api/me`、4 次 `render()` | **1 次** `/api/me`、**1 次**有效更新 |
| 22 个预缓存静态资源二次验证 | 0/22 命中 `304`（2.46 MiB） | **22/22 命中 `304`**（正文 0 字节） |
| 固定每毫秒 10 次会话认证（100 次合计） | 更新 200 行 / 8.268 ms / WAL 494 KiB | 更新 **20 行** / **1.097 ms** / WAL **124 KiB** |
| 连续重绘「关于」20 次新增地图监听 | 20 `click` + 20 `touchend` | **0 个泄漏** |

---

## 四、测试与跨端验证结果

### 1. 最终全量自动化回归（2026-12-30）

- **前端逐文件语法检查**：`web/*.js` 与 `web/js/*.js` 共 **24 / 24 通过**（且无 ES2021 `||=` 残留）。
- **全量测试套件**（`cd server && node --test`，Node.js `v26.9.0` + Chrome）：**233 / 233 通过**，0 失败、0 取消、0 跳过，覆盖全部 **23 个测试文件**：

| 领域 | 测试文件 |
| --- | --- |
| 服务端认证、邮件、安全、迁移、AI 与静态缓存 | [api.test.js](../../server/test/api.test.js)、[ai-no-plan.test.js](../../server/test/ai-no-plan.test.js)、[db-migration.test.js](../../server/test/db-migration.test.js)、[google-places.test.js](../../server/test/google-places.test.js)、[mailer.test.js](../../server/test/mailer.test.js)、[security-and-i18n.test.js](../../server/test/security-and-i18n.test.js)、[session-activity.test.js](../../server/test/session-activity.test.js)、[static-cache.test.js](../../server/test/static-cache.test.js) |
| 前端模块、连接、启动与离线升级 | [connection.test.js](../../server/test/connection.test.js)、[web-modules.test.js](../../server/test/web-modules.test.js)、[web-loading.test.js](../../server/test/web-loading.test.js)、[web-offline.test.js](../../server/test/web-offline.test.js) |
| 本地存储、业务主流程与页面生命周期 | [web-storage.test.js](../../server/test/web-storage.test.js)、[web-flows.test.js](../../server/test/web-flows.test.js)、[web-lifecycle.test.js](../../server/test/web-lifecycle.test.js)、[web-network.test.js](../../server/test/web-network.test.js)、[web-map-lifecycle.test.js](../../server/test/web-map-lifecycle.test.js) |
| 备份、附件合并、行程关联与资料同步 | [web-backup.test.js](../../server/test/web-backup.test.js)、[web-backup-links.test.js](../../server/test/web-backup-links.test.js)、[web-backup-profile.test.js](../../server/test/web-backup-profile.test.js) |
| 手势、布局与三语文案 | [web-gestures.test.js](../../server/test/web-gestures.test.js)、[web-layout.test.js](../../server/test/web-layout.test.js)、[web-locale.test.js](../../server/test/web-locale.test.js) |

### 2. 跨端与界面实测（各批次累计）

- **HTML5 离线与升级**：覆盖 `v88`/`v90`/`v91`/`v92`/`v93` 向 `v94` 升级时的缺件、断流、503、404 故障回退，以及无 Service Worker 旧 HTML 动态装载；实测离线记录、下载/导入 `.rpd`、同源多标签页切号隔离与联网恢复。
- **Android 模拟器（Android 12 · WebView 91 · SDK 36 调试包）**：验证 `file:///android_asset/www/index.html` 冷启动与全部脚本顺序加载、规划页高度回退、系统文件选择器导出/导入（含 226 KiB PNG、4.6 MiB 10 秒 MP4 与 43.8 MiB 40 秒 MP4，覆盖安装与整机重启后 SHA-256 逐字节一致且可正常播放跳转）、离线冷启动及根页面系统返回退出；[BackupCopyTest.java](../../android/app/src/test/java/com/redpanda/app/BackupCopyTest.java) 覆盖 6 条原生文件复制路径（含写入与关闭失败）。
- **三语与 UI 一致性**：D 批核对中、英、德三语浅色与深色共 138 对页面及手势帧与基线一致；E/F 批核对窄屏（320 × 720）三语保留附件提示、缺少行程提示、顶栏状态栏避让与底栏提示间距（604 帧最近间距 4.5 CSS 像素）。

---

## 五、已知限制与待跟进项

1. **未覆盖环境**：本轮未在 Android 真机、低内存老旧真机、正式签名构建（Release APK）、非 Chromium 浏览器内核或真实第三方 AI / 邮件 / 地图供应商环境上执行验收；最终审核修复后的改动尚未重新构建和安装调试 APK 验证。
2. **模拟器底层存储现象**：E 批首台隔离模拟器重启后曾出现一次 WebView LevelDB 损坏并重建测试库，第二台模拟器与 F 批均未复现，根因未明；应用侧已在导出/覆盖遇到不可读附件时中止操作，重要数据建议定期导出 `.rpd` 至设备外保存。
3. **旧版共用库**：继续暂停自动认领，保留原件及已归属账号数据；是否启用人工找回入口待评审[旧库人工恢复方案](../plans/2026-12-30-legacy-data-recovery.md)。
4. **CI 语法检查细节**：现有 `.github/workflows/test.yml` 单次 `node --check` 传入多个路径在 Node.js 26 下存在漏检风险，当前已改为本地逐文件校验，CI 配置变更待另行确认。

---

## 六、复核命令

```sh
# 1. 前端逐文件语法检查
for file in web/*.js web/js/*.js; do
  node --check "$file" || exit 1
done

# 2. 全量服务端与真实浏览器自动化回归（需 Chrome / Chromium，可用 CHROME_BIN 指定）
(cd server && node --test)

# 3. Android 原生文件复制测试（仅需 JDK 17+，无需设备）
mkdir -p .tmp
classes=$(mktemp -d .tmp/backup-java.XXXXXX)
javac --release 17 -d "$classes" \
  android/app/src/main/java/com/redpanda/app/BackupCopy.java \
  android/app/src/test/java/com/redpanda/app/BackupCopyTest.java
java -Djava.io.tmpdir="$classes" -cp "$classes" com.redpanda.app.BackupCopyTest

# 4. Android 调试包构建（需本地 Android SDK 与 JDK 17+）
./scripts/build-android.sh
```
