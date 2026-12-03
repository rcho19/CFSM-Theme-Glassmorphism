# 上游参考与同步边界

## 2026-12-03 背景上限调整（v1.3.2-test.3）

按用户要求，主题亮暗图片选择上限从每张 512 KiB 提高为 800 KiB，选择器与保存 schema 共用字节上限。配置解析按 Base64 实际解码字节数验证，覆盖 800 KiB 和超出一字节的边界；CFSM 原生后台上传与上游媒体表现不变。

## 2026-12-03 背景上传适配（v1.3.2-test.2）

CFSM 后台上传将图片嵌入 appearance_options.custom_bg / custom_bg_mobile 并注入 CSS，不提供 `/themes/user-assets/` 上传目录。本轮修复主题默认背景覆盖该 CSS 的问题：读取有效的桌面/手机图片，再交给既有媒体层。另按用户要求在主题设置内提供亮暗独立文件入口，以 Data URL 通过原有 theme_options 快照保存，每张最多 512 KiB。上游媒体加载效果、图层、过渡和失败回退不变；不改 Worker、数据库、CSP、三网或多来源数据链路。

- 基础移植：allury/CFSM-Glassmorphism，d593caf，MIT。
- 原主题：sanrokamlan-prog/komari-theme-Glassmorphism，14f26ac，MIT。
- CFSM 规范：用户指定的 [theme-ai-prompt.md](https://github.com/rcho19/CF-Server-Monitor/blob/main/theme-ai-prompt.md)，2026-11-11 阅读；与 theme-develop.md 配套使用。

本轮复制原主题 Sparkline.vue、sparklinePath.ts、pingChartAxisScale.ts，保留头部来源注释。Sparkline 相关设计源于 towersip MIT 分支 a41270e；原主题 LICENSE 的版权信息保留在仓库 LICENSE 中。原作者及移植作者署名不得删除。

新版组件按 CFSM 两小时采样窗口适配，未复制 Komari RPC、任务管理和地理查询。同步目标包括 69878cb 曲线比例/防过冲、d68e4e1 失效绑定可移除、14f26ac 窗口丢包不被最近恢复值抹去。小曲线直接复用原组件；任务选择改为 CFSM 八目标字段；完整图表入口复用节点详情。

用户补充规范后，先前的五分钟 REST 刷新提议已经作废。C-01 历史停留在初始窗口属于该接口预算下的快照边界，现通过时间与过期标记说明，不通过轮询隐藏这一限制。旧版断线轮询也已关闭。

视觉必要差异：显示两小时快照、按 origin/节点 ID 绑定、后台关闭时隐藏、没有采集任务管理。列表保留紧凑的多线路文字摘要，卡片提供完整小曲线与色块。未声明与原主题所有新功能或所有像素完全一致。

## 2026-12-03 本地迁移 v3.4.5

本轮参照 [Komari main `7df6dfa`](https://github.com/sanrokamlan-prog/komari-theme-Glassmorphism/compare/14f26ac...7df6dfa)，包含主更新与后续修正。对照范围见 [迁移前审计](UPSTREAM_AUDIT_2026-12-03.md)。

- 详情延迟统计以所选范围最后一个真实历史样本为准。末样本无有效值时，「最新」显示 `-`，平均延迟仍使用数值样本。网络速率轴补 `/s`。
- realistic 和 tiled 复用四张官方 WebP 贴图。贴图从 2,985,320 字节减至 439,242 字节。realistic 在空闲时初始化，卸载可取消排程。背景视频与总览时钟按可见性启停，时钟也随首页激活状态和卡片设置启停。
- 列表按上游整体玻璃表格布局，提供可键盘操作的列头排序和指标提示，超过 30 行时使用虚拟滚动。内存、硬盘、流量按显示的使用比例排序，隐藏/缺失数据排在末尾，离线置底继续遵循主题设置。排序相同的节点保留原顺序。
- 空格为 AND，`|` 或逗号为 OR，`-` 或 `!` 排除，例如 `hk|jp 2c 4g -离线`。支持可信地区别名、厂商和运营者填入的公开标签、在线状态、核数、内存和可达性标志。价格与流量筛选遵守原有可见性。首页可用 `/`、Ctrl/Cmd+K 打开搜索，详情页可用 `[`/`]` 或 Alt+左右键切节点。
- 保留 CFSM 两小时真实采样桶、九档历史周期、多来源归属和无 REST 定时轮询约束。IP 地理查询、原版自定义历史及桶内峰值依赖 Komari 数据能力，仍按 CFSM 边界处理。

依赖审计恢复完整的 `bun audit`。GitHub 已撤回 picomatch 公告，本轮移除到期例外和本地补丁。另将审计发现的 ESLint 间接依赖 `cross-spawn` 从 7.0.6 升至 7.1.2。来源为 [picomatch 公告](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)及 [cross-spawn 公告](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)。

本地验证通过冻结安装、Bun lint/类型检查、Node 22 的 Vue SFC 检查、70 个文件的 838 项测试、构建、dist 校验、源码与产物敏感信息模式扫描及完整依赖审计。产物资源总量为 3712.7 KiB，构建仍报告既有的大分块提示。

本地 Chrome 用合成数据覆盖 320/375/768/1440px 与明暗模式，验证搜索和控制栏对齐、48 节点虚拟列表、CPU 双向排序、键盘导航、搜索缩小结果后恢复滚动起点、从三网入口查看末样本失败的详情统计，以及 realistic 和 tiled 的 WebP 请求。验收范围限于本地构建和合成数据。

另用本地生成的 WebM 验证背景视频正常播放，以及触发页面可见性变化时视频和总览时钟暂停、恢复。
