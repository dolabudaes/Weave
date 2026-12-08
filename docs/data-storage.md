# Weave 生产数据存储

首发采用一台 Linux 主机和一个 API 实例。业务数据和删除记录分别写入两个服务器持久卷。iPhone 用 Keychain 保存会话凭据，照片和业务数据统一由服务器管理。

| 数据 | 容器内位置 | 存储机制 |
| --- | --- | --- |
| 账号与验证状态、资料、帖子文字、Noa 记忆与计划、介绍授权、私信、站内提醒、举报和转化事件 | `/data/weave.db` | SQLite。密码只存哈希，邮件验证码只存带密钥的摘要和有效期。 |
| 用户上传的照片 | `/data/media/` | 私有 JPEG 文件。数据库保存所有者、文件名、可见范围和审核状态。读取走经过身份验证的 API。 |
| 活动、报名、收藏、活动讨论、兴趣关注、推荐偏好和站内通知 | `/data/weave.db` | SQLite。加入及审核在同一个写事务内检查身份、时间冲突和剩余名额。活动发布的请求键也在写事务内保存。活动封面以重新编码的 JPEG 存储，经审核后向具备访问权限的用户提供。 |
| 账号删除、内容下架、活动参与者移除 | `/deletions/tombstones.sqlite3` | 独立 SQLite 文件，记录内部 ID 与对应时间。API 启动时会在提供访问前应用这些记录。 |
| 会话签名密钥、邮件配置与可选的托管模型密钥 | 主机上的 `.env.production` 或主机的密钥管理器 | 仅提供给 API 容器，工作区和 iOS 构建均排除生产密钥文件。 |

`/data` 对应 Compose 的 `weave_data` 命名卷。`/deletions` 对应独立的 `weave_deletions` 卷。实际名称带 Compose 项目前缀。生产始终在同一项目下更新，可用 `docker volume ls` 和 `docker volume inspect` 查找卷。持久卷在容器重建时保留。避免在生产执行 `docker compose down -v`，该命令会删除数据卷。

开发默认使用 `apps/data/weave.db` 和 `apps/data/media/`。测试使用临时数据库和媒体目录。生产和测试应使用独立卷。审核用账号属于隔离的测试匹配池。

公开源码不附带示例头像和研究数据。服务器的业务数据仍按上述持久卷方案管理。见 [本地开发](local-development.md)。

API 启动后使用 SQLite WAL。持久卷需允许主数据库与同目录的 WAL、SHM 文件读写。升级通过增量建表和补列保留现有记录。`/healthz` 检查账号、活动和通知表可读性，存储异常返回 503。

## 备份和恢复

每天备份整个 `weave_data` 卷，把数据库与照片作为同一份快照。使用带加密的独立存储，首发备份保留期为 30 天。对数据卷启用主机磁盘加密，并限制主机与备份访问权限。

1. 在低流量时短暂停止生产 API 写入。以只读方式归档 `/data` 整个目录，包含 SQLite 配套文件和 `media/`。归档完成后重启 API，并检查 `/healthz`。
2. 备份归档应在加密存储上生成。用恢复作业记录备份时间、文件数量和校验和，照片体积与磁盘空间并入监控。
3. 独立保存最新的 `weave_deletions` 卷或其异地备份。运行中的删除库用 SQLite 在线备份接口复制。恢复历史业务快照时保留最新删除卷，跨主机恢复时单独导入最新删除库。删除记录至少要覆盖最旧的可用业务快照。
4. 恢复演练使用隔离主机或空卷。把归档恢复到新业务卷，将最新删除库放在独立卷，赋予容器 UID 10001 读写权限，再启动独立 API。执行 SQLite `PRAGMA integrity_check`，抽查账号和照片。验证封锁与访问权限，并确认已删除账号和已下架内容没有重新出现。
5. 删除账号会清除在线数据及关联照片。归档中的旧副本在保留期届满后轮转。异地删除库的同步间隔决定主机损毁时能重放到哪个时间点。

从同一个生产 Compose 项目导出快照时，可把下列归档输出到已挂载的加密备份目录。归档命令以只读方式读取文件。命令无论成功或失败都会尝试重新启动 API。

```sh
(
  set -eu
  umask 077
  trap 'docker compose --env-file .env.production -f compose.production.yml start api' EXIT
  docker compose --env-file .env.production -f compose.production.yml stop api
  archive="/mnt/weave-backup/weave-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
  docker compose --env-file .env.production -f compose.production.yml run --rm --no-deps -T \
    --entrypoint tar api -C /data -czf - . > "$archive.partial"
  mv "$archive.partial" "$archive"
)
```

目前生产配置以单实例为边界。需要多个 API 实例时，先迁移数据库至托管 PostgreSQL，把媒体迁至私有对象存储，保留同样的所有权和可见性规则。
