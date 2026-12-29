# 运行说明

网站运行在 GitHub Pages、GitHub Actions 和 Cloudflare Workers 上。默认分支为 `main`，日常阅读、采集与发布不依赖常驻服务器。

| 部分 | 职责 |
| --- | --- |
| GitHub Pages | 提供页面、静态资源和公开数据 |
| GitHub Actions | 定时采集、内容整理、检查和发布 |
| [Cloudflare Workers](cloudflare/README.md) | 定时采集触发、手动刷新、停更补跑和去处记录同步 |

修改默认分支时，需要同时检查工作流的触发分支、云函数的目标分支，以及 Pages 环境的部署规则。

站点地址统一由 `NEWS_SITE_URL` 提供，值为 HTTPS 根地址，不带路径或结尾斜杠。在 Actions 和 Workers 的部署设置中分别配置同一值；Pages 的自定义域名继续在 Pages 设置中管理。构建时生成 canonical、站点地图和 HTTPS 入口，云函数据此校验请求来源、读取发布状态及推荐资料。更换域名时更新这三处配置并重新部署，无需修改源码。测试统一使用示例域名。

## 房源补查（可选）

早上采集和下午补查仍由现有任务执行。备用主机只读取当天上午的公开房源数据，按配置中的地址补查网络中断或服务端临时错误的列表。单线程运行，最多 4 分钟发起请求，不采集详情，不调用模型，不触发工作流。每天 09:45 检查，若主机忙或早报未到，10:30、11:15、13:30 仍有机会。一次采集开始后当天不再重跑。没有符合条件的失败列表时不请求房产平台。

- 主机使用 `home-recovery/` 中的 systemd 单元，需有主机的串行准入工具 `zacai-heavy`。以只读方式安装 `scripts/{home_recovery,collect_home_candidates,site_config}.py` 和 `news/home-watchlist.json` 到 `/opt/zrbac-news-homes/` 下的对应子目录。更新采集规则时同步这四个文件。
- 建立无登录权限的 `zrbac-homes` 系统用户和同名组，让它拥有 `/var/lib/zrbac-news-homes/`。在 `/etc/zrbac-news-homes.env` 配置 `NEWS_SITE_URL`，安装和启用 `zrbac-news-homes.timer`。通过 `journalctl -u zrbac-news-homes.service` 检查准入和成功列表数。
- 在第一方 HTTPS 站点内单独加载 `home-recovery/location.conf`，仅提供一个只读 JSON 文件。仓库变量 `NEWS_HOME_RECOVERY_ORIGIN` 为该站点的 HTTPS 根地址。可选 `NEWS_HOME_RECOVERY_IPV4` 用于指定该虚拟主机的公网地址，连接仍校验证书和主机名。地址或证书发生变化时要同步检查。读者浏览器不访问这个接口。
- 发布时只接受与当天早报时间一致、且能按配置核实来源和房源编号的补查数据。页面不完整、时间不匹配、接口超时或停用时继续沿用原有采集。要停用时清空 `NEWS_HOME_RECOVERY_ORIGIN` 并停用定时器。

## 兼容入口

本目录的 `news-refresh-cloud-location.conf` 和 `news-refresh-limit.conf` 将旧刷新地址转到云函数，也可为周末手动检索提供备用线路。配置备用线路时，在同一 HTTPS 站点加载刷新和去处同步的配置。日常采集由云函数定时触发。

去处同步支持可选的备用线路。在已有的第一方 HTTPS 站点加载 `news-outing-sync-location.conf`，再把该站点的 HTTPS 根地址填入 Pages 构建变量 `NEWS_OUTING_RELAY_ORIGIN`。网页优先检查云函数直连，直连慢时也检查备用线路。探测只读取连接状态，设备码只提交一次。后续记录请求沿用通畅的线路，两条线路共用云函数里的验证和记录。省略这个变量时，网页直接连接云函数。

## 排查顺序

1. 新闻采集、去处定时和手动检索、代码发布查看 `Update and publish news`。每日联合刷新也在这个工作流中。手动市场更新与后续新闻摘要查看 `Update local sections`。各任务发布前合并最新快照，只替换本栏目。
2. 查看网站 `data/status.json` 的更新时间，区分已发布和仍在排队。
3. 查看页面“来源状态”，确认是否只有个别来源异常。
4. 若页面内容较旧，联网刷新；离线资源不完整时，在相应页面重新准备。

临时采集失败会保留现有数据。完整快照及其备份都不可用时停止发布，不用空数据覆盖历史。
