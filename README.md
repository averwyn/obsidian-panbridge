# PanBridge 百度网盘同步

用已有的百度网盘空间同步 Obsidian 笔记和附件。电脑和手机能双向编辑，也可以让电脑只上传、平板只下载。

[在 Obsidian 中安装](https://community.obsidian.md/plugins/panbridge) · [图文配置指南](./docs/README.zh-CN.md#首次配置) · [下载离线安装包](https://github.com/averwyn/obsidian-panbridge/releases/latest) · [反馈问题](https://github.com/averwyn/obsidian-panbridge/issues) · [English guide](./docs/README.en.md)

**需要自己的百度网盘开发者应用。** PanBridge 通过开放平台直连网盘，无需 WebDAV 或中转服务器。插件免费，网盘会员不能替代开发者授权。

## 安装

在 Obsidian 1.12.3 或更高版本中，打开 **设置 → 第三方插件 → 浏览**，搜索 `PanBridge`，安装并启用 **PanBridge for Baidu Netdisk**。

手动安装时，从[发布页](https://github.com/averwyn/obsidian-panbridge/releases/latest)下载以 `panbridge-` 开头的 ZIP 安装包，将解压出的 `panbridge` 文件夹放进仓库的 `.obsidian/plugins/` 目录，重启 Obsidian 后启用。用过自用测试版 `baidu-sync` 的用户，请先[按迁移说明停用旧版](./docs/README.zh-CN.md#从自用测试版迁移)。

## 首次配置

先备份仓库，用几篇非敏感笔记和空的网盘子目录试用。请勿同时用其他同步工具管理这个仓库。

1. 在[百度网盘开放平台](https://pan.baidu.com/union)确认自己的应用有列出、上传和下载文件的权限。
2. 打开 **设置 → PanBridge for Baidu Netdisk → 账号与连接**，填写 AppKey，从 Obsidian 钥匙串选择 SecretKey。点击 **设置目录**，填写应用名称和仓库子目录，核对下方显示的完整路径。
3. 点击 **连接账号**，在百度授权后将一次性授权码粘贴回插件，点击 **完成连接**。
4. 点击云朵图标打开 **百度同步中心**，选择 **同步方向**。在 **连接与排查** 中选择 **检查连接** 和 **测试传输**。仅下载需已有目录，跳过传输测试。
5. 选择 **查看本地范围**，在设置中排除私人文件。点击 **预览同步**，确认文件和方向后 **执行同步**。

![在设置目录窗口核对应用名称、仓库子目录和最终的网盘路径](./docs/images/remote-folder.png)

确认第一台设备上传成功后，用相同的百度账号、应用和路径连接第二台设备。建议从空仓库开始，逐台设置排除规则。

## 每台设备怎么选同步方向？

| 使用场景 | 在这台设备上选择 | 同步时会发生什么 |
| --- | --- | --- |
| 电脑、手机都写笔记 | 双向同步（默认） | 发送和接收修改。两边都改过时，保留冲突版本。 |
| 只从电脑发布笔记 | 仅上传 | 新增或更新网盘文件，跳过网盘上独立修改的内容。 |
| 用平板阅读，不回传批注 | 仅下载 | 接收网盘文件，跳过平板上独立修改的内容。 |

单向模式不传播删除。同名文件有分歧时保留两边。切换方向会暂停自动同步并关闭传播删除。[查看完整规则和示例](./docs/README.zh-CN.md#选择同步方向)

**预览同步** 可以筛选和搜索文件。筛选只影响显示，执行时会处理整个范围。触发批量删除保护后，需预览并确认才能继续。

## 同一篇笔记在两台设备上都改过怎么办？

双向同步会归档两个版本。在 **处理冲突** 中可以选择一个版本、保留两份或手动合并。

默认仅手动同步，**传播删除** 默认关闭，删掉的本地文件可能再次下载。开启后，其他设备可能移除本地副本。恢复需要网盘保留原文和删除记录。[了解删除与恢复](./docs/README.zh-CN.md#文件如何变化)

## 隐私与数据安全

**文件以原文存入百度网盘，插件不提供端到端加密。** 同步时，文件内容、相对路径、大小和校验值直接发送给百度。冲突记录可能包含旧版本和设备标识。插件不收集遥测数据。

SecretKey 和授权令牌保存在 Obsidian 钥匙串中。请勿公开插件的 `data.json`、授权码或带签名的下载链接。更多细节见[隐私与网络](./docs/README.zh-CN.md#隐私与网络)。

## 开发与反馈

[贡献指南](./CONTRIBUTING.md)说明了如何构建、测试和[报告问题](https://github.com/averwyn/obsidian-panbridge/issues)。反馈时请使用示例文件名，删去账号、密钥和私人笔记内容。

PanBridge 是独立社区项目，与百度和 Obsidian 均无官方隶属关系。基于 [Obsidian 示例插件](https://github.com/obsidianmd/obsidian-sample-plugin)开发，采用 [0BSD 许可](./LICENSE)。插件使用 [spark-md5](https://github.com/satazor/js-spark-md5)（WTFPL 2.0）校验文件。

<details>
<summary>English quick start</summary>

PanBridge syncs notes and attachments through your own Baidu Netdisk developer app. Choose two-way, upload-only or download-only sync per device. Preview changes, keep conflicting versions and review bulk deletions before they run. No WebDAV server is required. The interface is in Simplified Chinese.

## Installation

In Obsidian 1.12.3 or later, open **Settings → Community plugins → Browse**, search for **PanBridge**, then install and enable it. The plugin is free. You need a Baidu account and a developer application with file access, even if you have a paid Baidu storage plan.

## Usage

Back up your vault first. Files go directly to Baidu without end-to-end encryption. Follow the [English setup guide](./docs/README.en.md) to configure your developer app, choose an empty folder and authorize your account. Open the sync center from the cloud icon and check the connection. Exclude private files on each device. Preview the first sync, review the paths and run it manually. Check the uploaded files before connecting a second device to the same folder.

Use two-way sync if you edit notes on both devices. If you only write on a computer and read on a tablet, choose upload-only on the computer and download-only on the tablet. The tablet will keep independent local edits. One-way sync skips deletions and leaves conflicting versions in place. Changing direction pauses automatic sync and turns off deletion propagation.

The local scope view works offline. The online preview compares local files with the remote listing and sync records. Searching or filtering changes what you see. The confirmed run still covers all included files. If the plan changes, check the new preview before trying again.

## Recovery and privacy

Two-way sync can archive conflicting versions. You can choose one, keep both, or save a manual merge. Deletion propagation is optional and off by default. If a large batch of deletions is detected, check the folder and exclusion rules before confirming on each affected device. Recovery requires the original file and its deletion record to remain available in Netdisk.

The plugin stores secrets in Obsidian's keychain. Keep authorization codes, signed links and local settings private. There is no telemetry. Keep separate backups and avoid editing the same file on two devices at once.

</details>
