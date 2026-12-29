# 小熊猫架构、性能与 Bug 优化计划

> **状态**　A、B、C 批已完成并通过本地回归，D 批待实施
>
> **审查基线**　2026-12-29 · `main` · `994584a`
>
> **适用范围**　HTML5、Android WebView、Node.js 服务端

先处理三项 P0。普通删除不能升级为永久删除，旧会话不能把数据带到新账号，用户从确认地址到保存、重开行程都应能保留时间选择。随后优化媒体读写、备份和地图请求，再按业务职责拆分前端。

本版已纳入 `agy2 CLI` 的 6 组评审意见及复核结果。01--12 的问题复现、初始调用量和源码行号对应审查基线 `994584a`。拆分后的文件入口和复测数据见 [A 批验收记录](#a-批验收记录)、[B 批验收记录](#b-批验收记录)和 [C 批验收记录](#c-批验收记录)。

## 实施边界

- 保持现有 UI。保留页面布局、样式、图标、动效、手势和交互设计。涉及确认、报错和加载状态的修复沿用现有组件。需要新增或调整界面的部分另行评审。
- 保持零依赖、零构建。共享前端继续通过普通脚本顺序加载，兼容浏览器 `/app/` 和 Android `file:///android_asset/www/index.html`。服务端继续使用 Node.js 内置模块与 SQLite。
- 个人资料、行程、回忆和媒体由客户端按账号保存。保留现有 AI、地图代理的调用范围，不向服务端新增旅行数据存储或媒体上传能力。
- 保持 `zh`、`en`、`de` 三语一致，兼容既有数据和备份。涉及数据库结构、数据迁移、CI 配置的变更，在实施前单独确认影响与恢复方案。

## 排期建议

以下 A 至 D 为本计划的实施批次，与 [项目路线图](../../ROADMAP.md) 中的产品阶段分别编号。建议每批独立分支、独立 PR，定向测试随修复一起提交。

| 批次 | 核心交付 | 预估人日 |
| --- | --- | ---: |
| A | 修复 01--04，先落实 11 的本地请求保护 | 2--3 |
| B | 确定本地读写接口和主键规则，再做 05--08 | 3--4 |
| C | 完成 09--12 的模块拆分、生命周期管理和会话写入优化 | 3--5 |
| D | 跨端回归、性能复测与测试补齐 | 2--3 |
| **合计** | **完成下列 12 项并复核验收结果** | **10--15** |

P0 优先处理数据丢失、跨账号读写与主流程阻断。P1 处理其他主要流程错误和可复现的性能问题。P2 完善边界场景和回归保障。表中沿用初估，旧数据归属和大备份实测结果明确后再评估工期。

## A · 先修复数据与业务缺陷

### 01 · P0 · 防止重复删除清空行程和回忆

**复现**　在含回忆的行程详情页确认删除，应用[跳转到行程列表](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L8026-L8041)。模拟系统返回旧详情页时，[单条查询](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L332-L340) 仍返回带 `deleted_at` 的行程。再次确认普通删除，即使没有 `force=1`，[删除分支](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L356-L370) 也会移除行程和回忆。逐条独立提交还可能留下部分删除的记录。

**方案**　普通删除只写一次 `deleted_at`。已移入回收站的行程在普通详情、编辑和关联回忆入口不可访问，旧链接沿用已有的未找到处理。保留回收站查询和恢复能力。仅当用户在[回收站确认永久删除](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L8258-L8271)后才发出 `force=1`。在同一个 IndexedDB 读写事务中复查回收站状态并删除行程与关联回忆，提交成功后再释放媒体链接。

**验收**　分别测试详情删除后系统返回、直接打开旧链接、连续两次普通删除。旧页面不能再次操作，回收站仍可完整恢复文字和媒体。永久删除中途失败时整笔回滚，恢复后到达的旧永久删除请求也不能删掉行程。

### 02 · P0 · 隔离账号数据，阻止旧会话回写

**复现**　账号 A 预览备份后退出，账号 B 登录并确认旧预览，模拟库中 B 的同 ID 记录被覆盖。另一次模拟中，A 的 AI 回复在切换到 B 后返回，[回复处理](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L4926-L4957) 只校验 `planState.turn`，仍将回复写进设备共用的草稿列表。两条路径分别涉及 [IndexedDB 导入](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L1298-L1319) 和 [localStorage 草稿](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L4345-L4361)。

**会话切换**　在[主动登出](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L822-L829)、[会话确实失效](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L922-L931)和[登录成功替换账号](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L1870-L1884)时统一重置。切换前递增会话序号，调用[规划重置逻辑](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L3651-L3701)使旧轮次失效。清理待确认导入、数据库状态和快照、回收站列表、待打开草稿、规划快照、地址请求及待确认操作，释放[旧媒体链接](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L237-L249)。

**异步结果**　在读取备份或发出 AI 请求时记录账号和会话序号。展示预览、启动写事务、保存草稿和更新页面前重新核对。写事务绑定原账号的数据库，旧任务即使无法取消也不能操作新会话。退出后重登同一账号也要丢弃上次会话的结果。

**旧数据兼容**　新草稿和笔记按账号存入本地库。[旧笔记](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L5538-L5566)优先沿用当前账号行程中已保存的 `description`。对旧键 `red-panda.drafts` 和 `trip-notes:*`，仅在归属有可靠依据时读取对应记录。仅有一个登录账号或行程 ID 相同都不足以认定归属。归属不明的原件保留、隔离，不自动展示或覆盖。单账号用户也可能暂时看不到这部分旧内容，实施迁移前需确认找回与回退方案。

**验收**　在 A、B 两个账号中分别准备行程 ID 和媒体 ID 相同、内容不同的记录。在读取备份、展示预览、确认写入前及等待 AI 时切换账号，覆盖主动退出、会话失效、直接换号和同账号重登。B 的原记录不变，看不到 A 的草稿、笔记、回收站、预览或图片，旧回复写入次数为 0。重新登录 A 仍能读取已归属的数据。另用单账号和共用设备的历史样本检查升级前后可见性及原件完整性。

### 03 · P0 · 恢复时间选择流程，保存并读回出发与返回时间

**选择时中断**　[确认沿用返回地址](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L3997-L4004)后进入时间选择。[时间控件](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L4112-L4124)在声明 `stored` 前就读取它，首次渲染出发日期即抛出 `ReferenceError`。单独调用出发日期、出发时段、返回日期、返回时段四种分支均可复现。先取出对应区间，再计算预选模式，保留用户主动切换的选项。

**保存时丢失**　直接给规划状态预置四个区间可单独复现第二个问题。[草稿](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L4405-L4418)保留了四个区间，[正式保存](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L4971-L4996)只提交条目和地址。AI 仅返回目的地时，正式行程的两个时间字段均为空，草稿仍被移除。

**写入与读取规则**

1. 正式行程完整保留四个原始区间及 `allDay`、`uncertain` 标记。调整[归一化](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L31-L57)和[行程写入](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L77-L90)，允许只含时间选择的计划。保存成功且会话仍有效后才移除对应草稿。
2. 明确区间取最早出发和最晚返回，分别写入 `depart_time` 和 `return_time`。全天按当地日期的起止边界参与计算，展示保留「全天」。明确选择「暂不确定」的部分保留未知，AI 只补充未作选择的字段。旧行程无区间时沿用原有读取规则。
3. [排序与状态判断](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L2154-L2197)和[详情读取](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L6033-L6071)共用上述规则。AI 超时或 `items` 为空时，仍能从原始区间推导已知时间。复用现有日期与时间展示位置，不新增控件或虚构目的地。

**验收**　从确认地址开始，实际经过四步选择、保存、重开，检查详情、排序及行程状态。覆盖同日、跨日、全天、日期不确定时跳过对应时段、AI 超时、空条目与冲突结果。编辑、重启、导出再导入后原始选择一致。写入失败时草稿可恢复。

### 04 · P1 / P2 · 修复其他业务异常

| 优先级 | 触发场景与依据 | 修复后的验收结果 |
| --- | --- | --- |
| P1 | 修改密码时，[旧密码错误](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/src/routes/auth.js#L384-L397) 和 [登录失效](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L922-L931) 均触发退出 | `invalid_password` 保留会话，真正失效才退出 |
| P1 | [回收站](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L5569-L5610)缺少 `#delete-confirm`，[确认逻辑](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L990-L1017)直接返回，无法显示永久删除确认 | 复用现有行内确认组件。取消或离开页面不写库，确认只执行一次，与 01 联测 |
| P1 | [草稿写入](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L4355-L4361) 吞掉存储异常，[调用方](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L4961-L4968) 仍提示成功 | 模拟空间不足时不误报成功，可重试，原草稿保留 |
| P1 | [媒体链接缓存](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L237-L249) 只按媒体 ID 复用 | 导入同 ID 的新照片后显示新内容，旧链接及时释放 |
| P1 | [新增回忆](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L5933-L5936)和[生成回顾](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L5965-L5978)都用 `Number(journeyId)` 转换 ID | 保留原键类型，数字与 `trip_a` 均可关联回忆。回顾只使用目标行程的内容，避免将无效数字序列化为 `null` |
| P1 | [保存回忆](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L5917-L5962) 先写空记录，再逐个添加媒体 | 纯媒体全部失败不留下空记录，部分失败时保留成功内容，重试不重复 |
| P1 | [行程详情](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L6003-L6031) 的旧请求晚于新请求完成 | 连续打开 A、B，A 最后返回时，页面与当前记录仍指向 B |
| P2 | [空库初始化](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L289-L325) 同时读取两次，模拟中写入 10 条示例行程 | 保留现有 5 条示例行程行为，同一次初始化并发执行也只生成一组 |

**确认行为测试**　[现有断言](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/test/web-modules.test.js#L383-L391)要求源码里恰好有 2 个静态确认容器。改为逐页触发确认，检查当前页只有一个有效容器，取消、重复点击和页面切换都不会误删。保留禁用原生弹窗及多语言检查。

**回顾的影响范围**　[服务端](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/src/routes/ai.js#L325-L343)使用请求中的 `context` 生成回顾。当前确认的问题是客户端转换时丢失了字符串 ID，尚无证据表明该字段会导致服务端生成失败。

## B · 减少存储、内存与网络开销

### 05 · P1 · 按需读取行程与媒体

**先统一主键规则**　[新建记录](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L59-L61)使用数字 ID，[备份](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/backup.js#L158-L164)允许数字和字符串。[行程](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L332-L339)与[回忆](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L406-L411)从路径取到的是字符串。IndexedDB 区分 `7` 和 `"7"`，直接用路径参数执行 `get("7")` 会漏掉数字键。[备份比较](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/backup.js#L135-L155)又会把二者视为同一 ID。

- 在 11 的本地接口中保留原键类型。路径只提供文本时，查询原字符串键。若文本是可无损往返的非负安全整数，同时检查数字键。`"007"` 和 `"trip_a"` 只按字符串查找。
- 唯一命中时沿用实际主键及关联类型。两个候选同时命中时返回歧义错误，停止读写。导入预览时，检查备份内部、备份与本地库之间是否存在文本相同但类型不同的键。发现冲突时保留原件、阻止误覆盖，未经确认不批量改键。
- 用 `7`、`"7"`、`"007"` 和 `"trip_a"` 分别验证详情、编辑、删除、恢复、添加媒体和备份往返。另测两种键同库并存，冲突前后两条原记录及关联回忆均应不变。

**再减少读取量**　以下目标以相同模拟数据复测，主键查询次数与全表扫描次数分开统计。

[回忆查询](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L374-L389) 在筛选行程前为所有媒体创建链接。[新增媒体](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L406-L427) 每次重新扫描全部回忆。列表实际只需每段行程的计数和最多 3 张图片，见 [回忆列表](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L5733-L5756)。

| 模拟场景 | 当前调用量 | 验收目标 |
| --- | --- | --- |
| 1,000 条回忆，每条 3 张图，目标行程只有 1 条回忆 | 创建 3,000 个媒体链接 | 仅创建目标行程的 3 个链接 |
| 给同一条回忆添加 10 个媒体文件 | 10 次全表读取，累计读取 10,000 条记录 | 按主键读取目标记录，全表读取 0 次 |
| 读取已有行程的普通列表 | 2 次全表读取 | 最多 1 次 |

先按目标筛选再创建链接，复用已经读取的数据。单条记录按主键操作，多文件保存减少重复读写。若真实 IndexedDB 基准仍显示按行程查询过慢，再评估 `journeyId` 索引，单独设计升级和旧数据兼容验证。

### 06 · P1 · 降低大备份的内存峰值

**基线**　[导出流程](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L1134-L1183) 先汇总完整 Base64 数据，再整体编码压缩。[Android 桥接](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/backup.js#L260-L286) 在第一次写入前已生成全部分块。模拟 12 MiB 文件时一次生成 32 块，共 16 MiB Base64。该数字表示编码后的数据量，实际峰值内存仍需测量。

**导出**　先将桥接改为逐块读取、编码和发送，避免持有全部分块。再逐条处理媒体与压缩输出，保留旧版 `.rpd`、`.json` 导入和旧 APK 兼容路径。

**导入**　[准备预览](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L1231-L1295)会整包读取和解压、解析 JSON、将 Base64 转成 Blob，再对比本地记录与媒体指纹。分段记录峰值内存与耗时，先减少同时保留的编码副本，限制媒体比对的并发量。保留确认前零写入和确认后单事务提交，取消、解析失败或切换账号时释放预览数据。

**Android**　[文件复制](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/android/app/src/main/java/com/redpanda/app/MainActivity.java#L507-L534)移到后台，由复制任务持有临时文件至结束，防止 [Activity 销毁](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/android/app/src/main/java/com/redpanda/app/MainActivity.java#L671-L677)时提前清理。输出流关闭成功后才报告完成。回到主线程向仍有效的 WebView [发送结果](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/android/app/src/main/java/com/redpanda/app/MainActivity.java#L479-L482)，失败与成功只通知一次。

**验收**　在同一设备用相同样本分别记录导出、导入预览和提交的峰值内存及耗时。首块写入无需等待全部编码。核对回读的行程、回忆、媒体内容及设置。覆盖取消、磁盘空间不足、损坏文件、写入或关闭失败、复制期间销毁页面，检查无提前成功、重复通知或遗留临时文件。

### 07 · P1 · 合并重复请求，修正地图字段解析

**地图**　[选点刷新](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L7746-L7779) 并发调用附近搜索和逆地理编码。[附近搜索](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/src/routes/maps.js#L174-L213) 与 [逆地理编码](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/src/routes/maps.js#L304-L327) 都会调用 Google 的 `searchNearby`。模拟一次选点产生 3 次上游调用，其中 2 次请求体相同。

**兼容方案**　选点页仅使用 `/nearby` 的地点列表及 `/reverse` 的地址信息。建议给 `/reverse` 增加可选的 `includePois` 参数，省略或为 `true` 时保持[现有响应约定](../API.md#L256-L263)，返回 `address`、`component` 和 `pois`。选点页并发请求两个接口时仅向 `/reverse` 传 `includePois: false`，此时跳过 Google 附近搜索并返回 `pois: []`。高德分支保留原地址字段和相同响应结构。实施时同步接口文档。

**验收**　新客户端与新服务端配合时，单次正常选点仍有 2 次客户端请求，Google 上游目标从 3 次降至 2 次，地理编码和附近搜索各 1 次。分别模拟任一路失败和两路均失败，单路失败时保留另一侧的有效结果。覆盖两种地图服务。旧客户端配新服务端仍获得完整地点列表，新客户端配旧服务端仍能选点。

**测试修正**　[地图测试](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/test/google-places.test.js#L117-L141)在两次请求间共用 `calls`，取最后一次附近搜索可能误用前一个请求的记录。复核时仅保留前一次附近搜索，针对请求体的两条断言仍通过。改为每次请求前记录起点，只检查本次新增调用。针对 Google 的 `/reverse` 分别断言默认模式执行 1 次附近搜索、显式关闭时执行 0 次，并校验响应字段。

[当前解析器](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/src/routes/maps.js#L42-L45) 读取 `longName`、`shortName`。按 [Places API 的字段定义](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places#AddressComponent) 解析 `addressComponents[].longText` 和 `shortText`，按 [Geocoding API 的响应示例](https://developers.google.com/maps/documentation/geocoding/guides-v3/requests-reverse-geocoding) 解析 `address_components[].long_name` 和 `short_name`。在 [地图测试](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/test/google-places.test.js#L69-L79) 中分别使用两类响应，断言省、市、区字段。

**重连**　模拟已登录用户从离线后台回到前台，[重连回调](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L1338-L1385) 与 [前台恢复逻辑](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L8730-L8749) 叠加，触发 2 次 `/api/me` 和 4 次 `render()`。由一个入口负责会话同步，同一轮恢复最多同步一次、统一刷新一次。断网期间本地操作继续可用。

### 08 · P2 · 改善静态资源缓存与离线回退

- 为 [静态文件服务](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/src/static.js#L43-L71) 增加条件请求，资源未变化时返回 `304`，更新后返回新内容，保留 `sw.js` 的更新策略。
- [Service Worker](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/sw.js#L54-L82) 当前只在网络请求抛错时回退。模拟缓存已存在但导航返回 `503` 时，缓存查询次数为 0。为应用外壳补充超时与适当的服务端错误回退，继续排除 `/api/`。
- [宽屏背景](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L3730-L3735)共 3 张，仓库文件合计 10,636,960 字节，约 10.14 MiB。[当前逻辑](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/sw.js#L65-L72)已按需缓存成功返回的同源静态资源。继续让手机首装只预缓存[对应的 JPG](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/sw.js#L22-L28)，不追加全部宽屏 PNG。
- 分别验证两种离线情况。应用外壳已缓存、该宽屏图从未加载时，回退至同一幅画的预缓存 JPG。宽屏图曾成功缓存时，离线优先使用原 PNG。联网恢复后重新请求宽屏资源，不把回退图片当作宽屏原图永久缓存。

## C · 明确架构边界

### 09 · P1 · 按职责拆分共享前端

[上轮模块化拆分](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/ROADMAP.md#L64)后，`web/app.js` 曾缩减至 4,925 行，本次审查时已增至 8,829 行。先拆可独立测试的业务函数，再拆跨页面共享状态。以下路径均相对于 `web/`，实施时沿用现有模块，按实际需要新增文件。

| 职责 | 建议归属 |
| --- | --- |
| 启动、模块装配与路由 | `app.js`、`js/router.js` |
| 远端请求、会话、连接管理 | `js/api.js`、`js/session.js`、`connection.js` |
| IndexedDB、行程、回忆 | `js/storage.js`、`js/journeys.js`、`js/memories.js` |
| 草稿与 AI 行程规划 | `js/drafts.js`、`js/planner.js` |
| 证件、签证与地图适配 | `js/documents.js`、`js/maps.js` |
| 备份、媒体、地区、国家与语言 | 沿用 `web/js/` 下现有模块 |

每次只迁出一组职责，保留原有模板、CSS 与手势效果。每组迁移同时完成以下检查。

- **测试**　[前端模块测试](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/test/web-modules.test.js#L191-L356)有 5 处直接读取 `app.js`，涉及昵称、背景、地图配置、备份和系统返回。迁出前先补对应行为测试。仍需检查源码的跨文件约束，按实际加载清单读取相关脚本，保留原断言覆盖的行为。
- **浏览器**　同步[普通脚本加载顺序](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/index.html#L70-L85)与[预缓存清单](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/sw.js#L4-L36)，增删脚本时递增 `CACHE_VERSION`。验证首次安装、从旧缓存升级及更新中断后离线重开。新版本脚本齐全，更新失败时旧版仍能启动。
- **Android**　核对[资源复制](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/scripts/build-android.sh#L57-L60)后的 APK 包含全部脚本，用 `file://` 从冷启动进入迁出的功能，检查命名空间、加载顺序和系统返回。

### 10 · P1 · 管理页面生命周期

在模拟文档对象上连续执行 20 次 [设置详情渲染](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L6405)，[地图事件注册](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L7893-L7900) 累计新增 20 个 `click` 和 20 个 `touchend` 监听器。即使打开的是「关于」页也会发生。

全局事件只绑定一次。页面退出时清理页面级监听器、定时器、地图实例与不再使用的媒体链接。异步回调写入前核对当前页面、记录 ID 和会话。重复进入、退出 20 次后，监听器数量保持稳定，一次操作只处理一次。

### 11 · P1 · 分离本地数据操作与远端请求

[统一请求入口](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/app.js#L863-L890)在[本地处理器](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/web/js/storage.js#L478)返回 `null` 后会继续请求网络。模拟未支持的方法 `PATCH /api/journeys/42` 可触发这条路径。当前未发现业务代码调用该方法，审查时未向真实服务器发送数据。分批处理可避免在旧入口和新接口上重复改造。

| 时点 | 实施范围与验收 |
| --- | --- |
| A 批已完成 | 在现有入口保留本地路由。命中本地路径但方法未支持时直接返回本地错误。正常读写、无效方法、存储失败均调用 `fetch` 0 次。精确区分本地常用地址与远端地图子路径 |
| B 批已完成 | `localRepository` 统一账号绑定、主键解析和事务接口。回忆列表、详情、批量追加与导入复查已使用该接口，保留原本地路由兼容现有调用 |
| C 批已完成 | 所有业务调用已迁出旧本地路由，认证、邮件、AI 和地图统一由远端模块处理。已验证离线读写、在线请求及远端失败后的本地数据完整性 |

### 12 · P2 · 降低服务端会话写入频率

[认证逻辑](https://github.com/jhello/red-panda/blob/994584a4c765641df734766fe309b13083a9f443/server/src/app.js#L75-L94) 每次成功都会更新用户活跃时间和会话。模拟同一用户连续认证 100 次，记录到 100 次 `touchSeen` 和 100 次 `touchSession`。这是数据库方法调用计数，尚未测量磁盘写入量。

先测量实际 SQLite 写入耗时，再考虑将两次更新放进同一事务，合并短时间内重复的活跃状态写入。用固定时钟覆盖会话临近过期、滑动续期、手动退出和多设备场景，保持现有会话有效期和看板在线状态语义。

## D · 回归与验收

### 审查基线

审查基线包含 76 个测试用例。初审时运行[前端模块测试](../../server/test/web-modules.test.js)和[连接管理测试](../../server/test/connection.test.js)，共 25 项通过。另对 11 个前端 JS 文件逐个执行了语法检查。

评审复核用原始函数和内存数据模拟了返回后重复删除、换号后 AI 回复、四种时间控件渲染及地图测试共用调用记录。当时涉及 IndexedDB、DOM、网络或 Android 桥接的计数只用于定位和设计用例。

### A 批验收记录

2026-12-29 完成 01--04 和 11 的本地请求保护。Node.js 22.24.0 和 26.9.0 各执行一次完整回归，均为 100 项通过、0 项跳过。未调整页面设计、服务端接口、IndexedDB 版本或对象仓库。

- **删除与恢复**　普通删除只标记一次。永久删除在同一事务内复查回收站状态并移除关联回忆，提交后才释放媒体链接。已验证重复删除、取消确认、恢复后收到旧请求、删除中途失败回滚。
- **账号隔离**　导入预览、规划回复、地址搜索和页面更新绑定原会话。草稿保存在账号库的 `settings` 中，沿用不导入、不导出草稿的备份范围。笔记读取行程的 `description`。历史共用键 `red-panda.drafts` 和 `trip-notes:*` 原样保留，不自动认领。
- **时间与回忆**　已验证从确认地址到正式保存、编辑、重开和 `.rpd` 压缩备份往返。用户选择优先于 AI，覆盖跨日、全天、未定、空结果与超时。媒体写入部分失败后可更改备注或重选文件重试，保留已成功的附件。
- **行为回归**　[浏览器用例](../../server/test/web-flows.test.js)使用隔离的 Chrome 配置与真实 IndexedDB，覆盖旧密码错误、会话失效、旧页面迟到响应、主键类型、并发初始化和本地请求边界。登录、AI 与地图场景使用测试响应。11 个共享前端脚本逐文件语法检查通过。
- **界面与离线**　同一主题、屏幕尺寸及示例行程下，登录、首页、列表、详情和设置的中、英、德三语共 15 组静态截图与基线逐字节一致。浏览器实测从 `v88` 更新至 `v89`、断网重开和恢复联网。单账号升级样本中，原有行程及共用键均保留，旧共用笔记没有覆盖本账号笔记。
- **Android**　Android 12 模拟器的 WebView 91 缺少 `AbortSignal.timeout` 和 `Array.prototype.at`，已修复连接探测与行程保存的兼容问题。使用本地测试服务和 `file://` 调试 APK 验证登录、创建、编辑、离线冷启动、删除后系统返回、取消永久删除及带照片恢复。因本机缺少 SDK 36 平台，临时使用 SDK 37.0 编译并保持目标版本 36，未验证正式构建或真机。

### B 批验收记录

2026-12-29 完成 05--08 和 11 的本地读写接口。以下对照使用 A 批提交 `6ddc97e` 和 B 批工作区。Node.js 22.24.0 和 26.9.0 各运行完整测试，均为 131 项通过、0 项跳过。11 个共享前端脚本逐文件检查通过。

#### 本地读写

[真实 IndexedDB 测试](../../server/test/web-storage.test.js)使用两段行程，分别含 1 条和 999 条回忆，每条 3 张图片。每项测量前释放媒体链接，分别计数主键操作、全表读取和新建链接。

| 操作 | A 批 | B 批 |
| --- | ---: | ---: |
| 回忆列表创建的图片链接 | 3,000 | 6 |
| 回忆列表全表读取行程的次数 | 2 | 1 |
| 目标行程的回忆详情创建的图片链接 | 3 | 3 |
| 该详情全表读取行程的次数 | 1 | 0 |
| 普通行程列表全表读取行程的次数 | 1 | 1 |
| 独立追加 10 个附件时全表读取回忆的次数 | 0 | 0 |
| 一次提交 10 个附件时的 `memories.get` / `put` 次数 | 18 / 9 | 2 / 1 |

每段行程最多取 3 张缩略图。批量保存时先用首个有效附件创建记录，其余分批追加，批次失败后逐个重试。两版均新增 1 条回忆，B 批额外用 2 次 `getKey` 避开数字与字符串撞号。列表和详情仍各读一次回忆全表，未新增索引或修改数据库结构。

数字 `7`、字符串 `"7"`、`"007"` 和 `"trip_a"` 分别通过编辑、删除、恢复、追加及备份往返。路径命中两种主键时拒绝操作。导入在预览和提交事务内分别检查冲突，覆盖另一页面在预览后插入同号记录的情况。

#### 备份与 Android

[备份基准](../../server/test-support/backup-benchmark.js)在同一台 macOS 设备上使用 Chrome 159、真实 IndexedDB 和模拟的 Android 接收端。每版独立运行 3 次，每次新建浏览器配置。1 段行程、3 条回忆，每条含 4 个不同的 1 MiB 附件。导出后改写 3 条备注，再预览并确认恢复。两版压缩文件均为 12,637,290 字节。

| 指标的三次中位数 | A 批 | B 批 |
| --- | ---: | ---: |
| 首块送达 | 324.2 ms | 17.1 ms |
| 导出峰值 / 耗时 | 205.70 MiB / 345.6 ms | 161.03 MiB / 253.5 ms |
| 导入预览峰值 / 耗时 | 317.41 MiB / 120.9 ms | 199.80 MiB / 76.6 ms |
| 确认写入峰值 / 耗时 | 222.53 MiB / 8.7 ms | 176.97 MiB / 9.3 ms |

每段开始前执行垃圾回收。`ps` 在浏览器外采样，取渲染进程常驻内存（RSS）的最大值，每次采样后等 3 ms。峰值包含阶段开始时已占用的内存，不含浏览器主进程和 Android 原生进程，可能漏掉短暂尖峰。确认写入多了事务内主键复查，实测中位耗时增加 0.6 ms，三次样本不足以判断稳定差异。

- **兼容性**　A、B 互相读取对方导出的 `.rpd`，旧版 `.json` 与旧 APK 单次保存路径通过测试。新导出按记录压缩，媒体按 384 KiB 分段。导入仍需完整解析 JSON，计算指纹仍需读取单个完整附件，同时最多比较两个 Blob。未覆盖超大单个视频。
- **失败处理**　[浏览器测试](../../server/test/web-backup.test.js)覆盖损坏文件、截断附件、同号附件、空间不足、流关闭失败和换号。预览前后不写入旅行记录，取消释放预览，确认后在一个事务内写入。浏览器和 Android 均等待输出流成功关闭再报告保存成功。
- **Android**　使用 SDK 36 构建调试 APK，在 Android 12 模拟器的 WebView 91 中通过系统文件选择器保存并重新选择备份。6 段行程、1 条回忆、3 个同号附件和 1 条设置均识别为相同，附件逐字节一致。另用测试文件提供方模拟慢写、取消、打开失败和重复回调。页面销毁后后台复制完成才清理暂存文件，失效页面不接收通知。[JDK 测试](../../android/app/src/test/java/com/redpanda/app/BackupCopyTest.java)覆盖 6 条复制路径，含写入和关闭失败。

#### 网络、离线与界面

- **选点**　[浏览器选点](../../server/test/web-network.test.js)和[服务端路由](../../server/test/google-places.test.js)使用模拟地图 SDK 和上游响应。客户端每次仍发 2 个请求。Google 上游从 3 次降为 2 次，高德保持 2 次。覆盖省市区字段、单路失败、双路失败和新旧端组合。旧服务端仍会多查一次 Google 附近地点。
- **重连**　离线回前台的健康探测保持 1 次，`/api/me` 从 2 次减至 1 次，渲染从 4 次减至 1 次。覆盖无原生 `AbortSignal.timeout`、响应体迟迟未完成和同步期间再次离线。
- **静态资源**　固定使用 A 批的 22 个预缓存资源，首次响应体合计 2,582,532 字节。复用服务端给出的验证标识发起第二轮请求，`304` 从 0/22 增至 22/22，响应体从 2,582,532 字节降至 0，不含请求和响应头。`sw.js` 保持禁止存储。[条件请求测试](../../server/test/static-cache.test.js)覆盖资源变化、标识优先级与无效日期。
- **离线**　[Service Worker 测试](../../server/test/web-offline.test.js)覆盖 `v90` 安装、旧缓存清理、应用外壳 4 秒超时、响应体中断和服务端错误。`404` 和 `/api/` 不用离线副本替代。首装未下载宽屏 PNG 时，断网可显示的背景从 0/3 增至 3/3，使用对应 JPG。联网后 3 张均切回 PNG，再次离线仍可使用原图。
- **界面**　中、英、德三语分别检查登录、首页、行程列表、行程详情、回忆列表、回忆详情和设置。在相同数据、浅色主题与 405 × 840 视口下，21 组静态截图与 A 批逐字节一致。

B 批未测量 SQLite 写入耗时，补测结果见下方 C 批记录。

### C 批验收记录

2026-12-30 以 B 批提交 `37caeb2` 为对照，完成 09--12。Node.js 22.24.0 和 26.9.0 各运行 168 项测试，全部通过，均无跳过。24 个共享前端脚本逐文件检查通过。没有新增依赖、构建步骤或数据库迁移。

#### 共享前端与数据边界

[应用入口](../../web/app.js)从 9,194 行减至 1,512 行。新增 13 个普通脚本，通过 `window.RedPanda` 装配。下表列出现行入口。

| 职责 | 模块 |
| --- | --- |
| 路由、系统返回和底部导航 | [router.js](../../web/js/router.js)、[navigation.js](../../web/js/navigation.js)、[app.js](../../web/app.js) |
| 远端请求、会话和认证表单 | [api.js](../../web/js/api.js)、[session.js](../../web/js/session.js)、[auth.js](../../web/js/auth.js) |
| 本地数据、行程和回忆 | [storage.js](../../web/js/storage.js)、[journeys.js](../../web/js/journeys.js)、[memories.js](../../web/js/memories.js) |
| 草稿与规划 | [drafts.js](../../web/js/drafts.js)、[planner.js](../../web/js/planner.js) |
| 个人页、设置、证件与地图 | [settings.js](../../web/js/settings.js)、[documents.js](../../web/js/documents.js)、[maps.js](../../web/js/maps.js) |
| 备份预览与导入导出 | [database.js](../../web/js/database.js)、[backup.js](../../web/js/backup.js) |

业务模块直接调用 `localRepository` 的具名方法。旧路径适配器仅供升级中断时的 `v90` 入口使用，未支持的方法直接返回本地错误。`remoteApi` 只接受明确列出的远端路径。8 个本地或未知路径均被拒绝，离线操作未发出请求，模拟远端 `503` 后仍能读取本机资料和行程。

#### 页面退出与迟到的响应

- [地图生命周期](../../server/test/web-map-lifecycle.test.js)在真实 Chrome 中模拟两套地图 SDK。连续重绘「关于」20 次，新增的 `click` 和 `touchend` 监听器由各 20 个变为 0 个。交替进出高德和 Google 各 10 次后，拖动监听器、SDK 监听器和定位标记均无残留。20 次选点发出 40 次客户端请求。
- [页面生命周期](../../server/test/web-lifecycle.test.js)覆盖导航、回忆、证件、备份、规划和账号切换。账号页初次渲染有 2 个到期计时器，再渲染 20 次后由原先的 42 个变为 2 个，退出后归零。导航连续收放 20 次，待处理的过渡监听器从 20 个降至 1 个，过渡结束或页面退出后归零。回忆页退出释放媒体链接，列表或详情迟到时不创建新链接。
- 登录结果只在本次表单和本地资料仍有效时生效。用真实 IndexedDB 事务延迟资料读取，覆盖 A、B 登录先后完成的两种顺序、改去注册、改去找回密码及正常登录。5 种场景断网重开后，账号、昵称、草稿、笔记、回忆和证件归属正确。后台刷新切号后，从回忆详情返回仍打开该账号的回忆列表。
- 证件读取失败时禁止用空列表覆盖已有证件，保存失败后重试只保留成功记录。退出备份页释放预览，旧文件读取不能替换新选择。离开规划页保留已发送的草稿，忽略迟到的 AI 回答和表格。首页「全部行程」现在复用现有列表入口，系统返回回到首页。

#### 离线升级和界面

- [模块检查](../../server/test/web-modules.test.js)按 [HTML](../../web/index.html) 的实际装载顺序核对 [Service Worker](../../web/sw.js) 和旧入口。`v91` 首次预缓存从 22 项增至 35 项，包含 23 个外部脚本。已安装的 HTML 与脚本从同一版本读取。更新 HTML 或脚本时同步更新缓存版本和带版本号的入口。
- [离线测试](../../server/test/web-offline.test.js)覆盖首次安装、模块缺失、下载中断、版本化入口 `404`、旧缓存混用及恢复联网。另以 `37caeb2` 原始前端和 Worker 实测，首页和存储脚本同时 `503` 时仍能启动旧版并断网重开，联网安装完整后再断网可启动新版。兼容旧 Worker 的双故障保护依赖[项目静态服务](../../server/src/static.js)保留未带版本号的旧入口，第三方静态托管未验证。
- 用 Chrome 的 `file://` 入口、同一测试数据、固定时间、浅色主题和 412 × 915 视口，对比中、英、德三语各 18 屏。54 对 PNG 逐字节一致，共 20,356,920 个像素无差异。两版均有编辑页显示 `edit.cancel` 和足迹数量重复的旧文案，本批未改。静态截图不覆盖完整手势和动效。

#### Android WebView

- SDK 36 调试 APK 在隔离的 Android 12 模拟器、WebView 91 上以 `file:///android_asset/www/index.html` 启动。包内 38 个前端资源齐全，除 `config.js` 指向本机模拟服务，另 37 个均与工作区相同。实际解析的 23 个外部脚本与 HTML 清单顺序一致，源码逐一比对 APK 内容相同。
- B 批原版在此内核上打开规划页只显示背景。内核不认识 `100dvh`，展开自定义变量后失效的高度声明覆盖了 `100vh`。经单独确认，只对不支持动态视口单位的 Android WebView 增加[高度回退](../../web/css/journey-memories.css)，并避让原生底栏。851 像素高的视口中，规划面板从 0 恢复为 803 像素。已用原生点击和输入验证键盘弹出前后均可操作。
- 本机模拟登录和 AI，验证三语、首页下拉菜单、行程列表、详情、回忆、证件、地图未配置提示、草稿与系统返回。暂停模拟服务后强制停止应用并冷启动，首页在健康探测超时前显示。5 条行程及回忆、证件、草稿仍可读取，恢复服务后重新同步账号。
- 未验证真机、正式签名构建、真实 AI、邮件和地图供应商。旧 WebView 的列表标题与顶部栏重叠仍待单独评审。冷启动和重复打开耗时对照、完整手势和动效回归留给 D 批。

#### 会话续期实测

[认证事务](../../server/src/db.js)在取得写锁后复查会话与到期时间，将用户活跃时间和滑动续期一起提交。仅在时间戳和应续期的到期时间已相同时跳过重复写入，不按秒取整。[定向测试](../../server/test/session-activity.test.js)覆盖到期前 1 毫秒、精确到期、手动登出、多设备、看板在线边界、写入失败回滚及等待写锁期间的撤销。

[对照脚本](../../server/test-support/session-benchmark.js)使用 macOS arm64、Node.js 26.9.0、本机磁盘 SQLite 和同一会话。每轮串行调用 `/api/me` 100 次，预热 1 轮后取 7 轮认证耗时的中位轮。固定时钟控制每毫秒的请求数。耗时从查询会话到续期结束，不含 HTTP 传输和路由后续查询。

| 每毫秒认证次数 | 更新行数，B → C | 认证总耗时，B → C | WAL 字节，B → C |
| ---: | ---: | ---: | ---: |
| 1 | 200 → 200 | 9.059 → 8.477 ms | 1,236,032 → 1,236,032 |
| 10 | 200 → 20 | 8.268 → 1.097 ms | 494,432 → 123,632 |
| 100 | 200 → 2 | 4.798 → 0.464 ms | 420,272 → 12,392 |

不同毫秒的请求仍各更新两行。WAL 是每轮开始前截断、结束后读取的 SQLite 预写日志文件大小，不能直接换算成物理磁盘写入量。固定时钟下的密集请求用于验证重复写入合并，线上收益取决于同一会话的请求间隔。

### 实施后的检查清单

- [x] **A 批**　从用户入口复测删除后返回、换号时导入与 AI 回写、确认地址到行程重开。检查操作前后的记录、草稿、媒体及旧数据可见性。补齐回收站确认和本地读写零网络调用测试。
- [x] **B 批**　用数字与字符串主键执行备份往返和冲突测试。分别记录导入与导出内存、地图每次请求的上游调用数。覆盖首次离线缺图、已缓存和恢复联网。
- [x] **C 批**　迁出模块后完成行为测试、旧版升级、离线冷启动及 Android 脚本装载。已复测监听器数量和会话续期。
- [ ] **性能**　固定设备、数据规模和网络条件，记录改动前后的查询次数、媒体链接数、请求次数、峰值内存与耗时。分别测量冷启动和重复打开。
- [ ] **离线与跨端**　在 HTML5 与 Android WebView 验证启动、断网、恢复联网、账号切换、导入导出和系统返回。浏览器单独验证 Service Worker 更新及离线回退。
- [ ] **UI 一致性**　使用相同账号数据、语言、主题和屏幕尺寸对比改动前后截图，人工检查页面布局、图标、手势与动效，覆盖中、英、德三语。
- [ ] **测试覆盖**　将本轮模拟场景转为项目内定向测试。跨模块联调后再运行完整回归，记录失败项及未覆盖的设备或环境。

### 验证命令

在项目根目录执行。现有 [CI 语法检查](../../.github/workflows/test.yml#L25-L26) 一次传入多个文件。本机 Node.js 26.9.0 实测第二个路径无效时仍返回成功。本次在 Node.js 22 和 26 下均逐文件检查，未更改 CI 配置。

```sh
# 逐个检查共享前端脚本
for file in web/*.js web/js/*.js; do
  node --check "$file" || exit 1
done

# 前端模块与连接管理定向测试
node --test server/test/web-modules.test.js server/test/connection.test.js

# 浏览器回归。可用 CHROME_BIN 指定 Chrome 或 Chromium 路径，未找到浏览器时该组会跳过
node --test server/test/web-flows.test.js

# B 批本地读写、备份、地图、静态资源与离线行为
node --test server/test/web-storage.test.js server/test/web-backup.test.js \
  server/test/web-network.test.js server/test/google-places.test.js \
  server/test/static-cache.test.js server/test/web-offline.test.js

# C 批模块装载、页面生命周期、升级回退与会话续期
node --test server/test/web-loading.test.js server/test/web-modules.test.js \
  server/test/web-lifecycle.test.js server/test/web-map-lifecycle.test.js \
  server/test/web-offline.test.js server/test/session-activity.test.js

# 在相同 Node.js 版本下复测 B 批与当前版的 SQLite 写入
mkdir -p .tmp
sessions=$(mktemp -d .tmp/session-bench.XXXXXX)
git archive 37caeb2 server/src server/package.json | tar -x -C "$sessions"
node server/test-support/session-benchmark.js "$sessions/server"
node server/test-support/session-benchmark.js

# 备份对照。需要 Chrome 和支持 rss 的 ps，每条命令输出三行原始测量值
mkdir -p .tmp
base=$(mktemp -d .tmp/backup-bench.XXXXXX)
git archive 6ddc97e web | tar -x -C "$base"
node server/test-support/backup-benchmark.js "$base/web"
node server/test-support/backup-benchmark.js

# 原生文件复制。仅需 JDK 17+
mkdir -p .tmp
classes=$(mktemp -d .tmp/backup-java.XXXXXX)
javac --release 17 -d "$classes" \
  android/app/src/main/java/com/redpanda/app/BackupCopy.java \
  android/app/src/test/java/com/redpanda/app/BackupCopyTest.java
java -Djava.io.tmpdir="$classes" -cp "$classes" com.redpanda.app.BackupCopyTest

# 跨模块联调后的完整回归
(cd server && node --test)

# Android 相关改动在具备 SDK 和 JDK 的环境中构建
./scripts/build-android.sh
```
