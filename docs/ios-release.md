# Weave iOS 交付与上架手册

Weave 1.0 按 iPhone 竖屏、年满 18 岁设计。Noa 主页连接私人记忆、多个计划、双方介绍和真人私信。邮箱验证、图文发布和用户搜索沿用现有服务。生产环境使用独立 SQLite 数据卷，关闭开发数据导入。Noa 默认由 Weave 服务器处理。

## 部署 API

1. 准备运行 Docker Compose 的 Linux 主机，把一个正式 API 域名指向主机并开放 80 和 443。用空卷开始生产部署。
2. 将 `.env.production.example` 复制为 `.env.production`。填写 `WEAVE_API_DOMAIN`（主机名，无协议）、可接收举报的 `SUPPORT_EMAIL`，以及 `openssl rand -hex 32` 生成的 `JWT_SECRET`。填写 `SMTP_HOST`、`SMTP_FROM` 及邮件服务提供的认证信息。`SMTP_MODE` 使用 `starttls` 或 `ssl`，通常对应 587 或 465 端口。使用服务商已验证的发件地址，并在 DNS 按服务商要求配置 SPF 和 DKIM。若同时部署浏览器客户端，将其完整 origin 写入 `CORS_ORIGINS`，多个 origin 用空格隔开。

   邮箱验证和密码找回共用此 SMTP 配置。验收时分别检查两种邮件能被实际收件邮箱收到，并验证密码重设后旧密码和已登录的会话均失效。
3. 启动服务。Caddy 会为配置的域名申请 TLS 证书。API 容器无对外发布的端口。单独的出站网络用于连接邮件服务。

```sh
docker compose --env-file .env.production -f compose.production.yml up -d --build
docker compose --env-file .env.production -f compose.production.yml ps
```

访问正式域名的 `/healthz`、`/privacy`、`/terms` 和 `/support`，核对 HTTPS、响应和真实支持邮箱。安排专人审核共享照片并处理举报。此部署配置为单机单实例。更新时保留 `weave_data` 和 `weave_deletions` 卷。数据库、照片路径及备份恢复见 [生产数据存储](data-storage.md)。

可选的托管回复需要在服务器填写 `AI_PROVIDER=openai-compatible`、用户可识别的 `AI_PROVIDER_NAME`、HTTPS `AI_BASE_URL`、`AI_API_KEY` 和 `AI_TEXT_MODEL`。服务端密钥只进入 API 容器。用户在 Noa Memory 中同意后，服务商可接收符合条件的当前输入。记忆、聊天历史、匹配和涉及其他用户的问答由 Weave 处理。正式启用前核对供应商数据使用政策与发布材料中的披露。

用生产主机上的交互命令建立管理员。密码由命令提示输入。把管理员账号与普通用户、审核账号分开。

```sh
docker compose --env-file .env.production -f compose.production.yml exec api \
  python -m apps.api.app.operator moderator '<moderator-email>' '<moderator-username>'

docker compose --env-file .env.production -f compose.production.yml exec api \
  python -m apps.api.app.operator review-pair '<review-email-a>' '<review-email-b>'
```

App Review 账号只在审核账号之间参与匹配。用双方账号验证相互选择、分别确认可见范围及发送私信。管理员可从应用的 Admin 页查看举报、移除被举报内容和暂停帐号。

正式环境使用独立的生产数据卷。部署镜像不含 Untitled UI 本地演示头像。发布前用普通账号确认 Discover 和 Noa 只显示正式社区可见资料，用审核账号单独验收，并检查示例头像地址返回 404。见 [本地示例资料说明](local-development.md)。

## 构建 TestFlight 版本

1. 使用 Node 22，运行 `npm ci` 和 `npm run build`。本地签名需要 Xcode。云构建使用 EAS 的 `sdk-57` 镜像。Apple 自 2026 年 4 月 28 日起要求使用 Xcode 26 或更新版本和 iOS 26 或更新 SDK 上传应用。见 [Apple 上传要求](https://developer.apple.com/news/upcoming-requirements/) 和 [EAS 构建镜像](https://docs.expo.dev/build-reference/infrastructure/)。
2. 在 `apps/expo` 目录通过 `npx eas-cli@latest login` 登录团队的 Expo 账户，然后运行 `npx eas-cli@latest init`。如 CLI 提示手动写入项目 ID，将给出的真实 UUID 填入 `app.json` 的 `expo.extra.eas.projectId`，并确认项目归属。
3. 确认 `expo.ios.bundleIdentifier` 在 Apple Developer 团队下可用，再用同一标识创建 App Store Connect 条目。仓库的默认标识为 `com.dolabudaes.weave`。如已有标识，改用团队注册的值。
4. 在 EAS `production` 环境创建公开变量 `EXPO_PUBLIC_API_URL`，值为已部署的 HTTPS origin。若构建模拟器版本，在 `preview` 环境也配置对应的 API origin。发布配置会拒绝缺失地址或本地 HTTP 地址。

```sh
cd apps/expo
npx eas-cli@latest build --platform ios --profile production
npx eas-cli@latest submit --platform ios --profile production
```

首次构建和上传由团队提供签名与 App Store Connect 授权。上传成功后在 TestFlight 配置内部测试组，通过 iPhone 实测。见 [Expo iOS 提交流程](https://docs.expo.dev/submit/ios/)。

## 真机验收

- 新安装后用真实邮箱注册，确认验证邮件送达、错误或过期验证码被拒绝，再完成成年与社区规则确认。重启 App 检查登录恢复。
- 在 Discover 按昵称及用户名搜索。验证用户关闭搜索可见性或封锁后不再出现在搜索结果。试发文字、私有照片和共享照片，确认公开照片审核前后和举报移除后的可见性。
- 在 Noa 确认、修改和删除一条记忆，发布两个独立计划。让第二个账号只打开介绍偏好，检查候选出现、站内通知、拒绝和双向同意。更改已获授权的资料后验证私信会暂停，重新确认后可双向聊天。
- 检查带有明显威胁的内容被过滤。举报一条帖子和一条收到的私信。在管理员账号确认举报可见、可处理，移除内容后重新打开原页面验证。
- 封锁对方后用两边账号检验推荐、会话和旧链接的访问。确认删号后会话终止，旧凭据失效。
- 用两个测试账号完整验证活动发布、封面审核、申请与批准、邀请、群聊、改期和取消。核对站内提醒的去重、已读状态、跳转和偏好关闭后新通知的行为。封锁或移除参与者后，复核旧链接、封面和群聊历史的访问权限。
- 在真机验证弱网与登录过期、跨时区和夏令时的活动输入、失去权限后的刷新、系统分享和账号数据导出。用预发布主机验证 SMTP、HTTPS、大于 128 KB 的活动封面上传，以及数据库和照片的备份恢复。系统推送需另行配置 APNs 并测试送达。
- 检查 iPhone 刘海和灵动岛、键盘、长文本、VoiceOver、减弱动态效果和触觉反馈。使用实际 TestFlight 界面抓取商店截图。

## App Store Connect 材料

| 字段 | 草稿或来源 |
| --- | --- |
| 名称 / 副标题 | Weave / Meet through shared interests |
| 简介 | Tell Noa who you’d like to meet. Weave suggests introductions based on shared interests. A conversation opens when both people choose to connect and confirm what they share. |
| 关键词 | friendship,interests,community,introductions,chat |
| 类别 | Social Networking |
| 支持 / 隐私 URL | 正式 HTTPS API 的 `/support` 和 `/privacy` |
| 年龄分级 | 按实况回答用户生成内容、私信、举报和屏蔽相关问题。产品入口要求年满 18 岁。 |
| 隐私标签 | 结合实际部署核对邮箱、用户 ID、用户内容、照片、私信及客服数据。应用中的声明包含与账户关联的功能与个性化数据。填写前核对服务商、支持流程和 SDK 的数据行为。 |
| 审核信息 | 填写团队的实际审核联系人和审核账号 A。在备注中说明第二账号的用途以及如何触发相互匹配、使用举报、封锁和删号。 |
| 截图 | 从签名包抓取 iPhone 实际画面。包含主页、Noa、匹配详情、对话和设置入口。按 Apple 的 iPhone 灵动岛屏幕分辨率上传。 |

在 TestFlight 完成验收后，选择构建并提交 App Review。见 [审核细则](https://developer.apple.com/app-store/review/guidelines/)、[隐私标签说明](https://developer.apple.com/app-store/app-privacy-details/) 和 [截图规格](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications)。
