# PanBridge for Baidu Netdisk

用自己的百度网盘空间，在电脑、手机和平板之间双向同步 Obsidian 笔记与附件。两台设备改了同一篇笔记时，可以在任一设备选择版本、保留两份或提交手工合并结果。

PanBridge syncs notes and attachments across devices using your own Baidu Netdisk storage. It connects directly to Baidu through its developer APIs. You need a Baidu account and a developer application with file access. The interface is in Simplified Chinese.

[在 Obsidian 中安装](https://community.obsidian.md/plugins/panbridge) · [中文配置指南](#首次配置) · [English guide](./docs/README.en.md) · [报告问题](https://github.com/averwyn/obsidian-panbridge/issues)

我想把已有的百度网盘空间用来同步笔记，但手头没有能直接填进 WebDAV 客户端的网盘地址。PanBridge 通过百度网盘开放平台的应用接口访问网盘，用户在自己的设备上完成授权，文件直接在 Obsidian 与百度网盘之间传输。

**使用前请确认** 你有百度账号，以及能访问百度网盘文件的开发者应用。插件不提供公共密钥，能否创建应用、使用哪些权限和额度由百度决定。插件免费，界面为简体中文。需要 Obsidian 1.12.3 或更高版本。

**数据会以原文存入网盘。** 插件不提供端到端加密。首次使用请备份仓库，先用几篇不含敏感信息的笔记测试。请勿让两个同步工具同时管理同一仓库。

## Installation

Open [PanBridge in the community directory](https://community.obsidian.md/plugins/panbridge), select **Add to Obsidian**, then install and enable it in your vault. If your client has not picked up the listing yet, extract the `panbridge` folder from the [latest release ZIP](https://github.com/averwyn/obsidian-panbridge/releases/latest) into `.obsidian/plugins/` and reload Obsidian.

## Usage

Back up your vault first. In settings, enter your application's AppKey, select its SecretKey from the keychain and choose an empty folder in Baidu Netdisk. Authorize the account, preview the files and run a manual sync. Use the same application and folder on your other devices. Files go directly to Baidu without end-to-end encryption. See the [English setup and privacy guide](./docs/README.en.md) for exact steps, exclusions and conflict recovery.

## 安装

在 **设置 → 第三方插件 → 浏览** 中搜索 `PanBridge`，或从[官方插件市场](https://community.obsidian.md/plugins/panbridge)选择 **Add to Obsidian**。安装后启用插件。每台设备都需要单独配置。

### 手动安装

1. 在 [GitHub Releases](https://github.com/averwyn/obsidian-panbridge/releases/latest) 下载以 `panbridge-` 开头的 ZIP 安装包。GitHub 自动生成的 **Source code** 压缩包只含源码。
2. 解压，把整个 `panbridge` 文件夹放进仓库的 `.obsidian/plugins/` 目录。如果改过 Obsidian 配置目录，请使用实际目录。
3. 确认 `panbridge` 文件夹下直接包含 `main.js`、`manifest.json` 和 `styles.css`。也可以从同一版本的发布页分别下载这三个文件。
4. 重新加载 Obsidian，在 **设置 → 第三方插件** 中启用 **PanBridge for Baidu Netdisk**。

如果使用 BRAT，可添加仓库 `averwyn/obsidian-panbridge`。插件自身没有后台更新程序。

## 首次配置

### 准备百度应用

打开[百度网盘开放平台](https://pan.baidu.com/union)，在控制台选择你有权使用的应用，或按平台提示创建应用。需要支持授权码模式、`redirect_uri=oob` 和 `basic,netdisk` 授权范围，并能列出、创建、上传和下载应用目录中的文件。只有普通网盘账号、没有可用应用凭据时，无法完成本插件的授权。

在 **设置 → PanBridge for Baidu Netdisk → 账号与连接** 中填写下表。

| 百度应用中的信息 | 在插件里怎么填 |
| --- | --- |
| AppKey | 填入 **百度应用标识**。请勿填写数字 AppID 或 SecretKey。 |
| SecretKey | 在 **百度应用密钥** 旁打开 Obsidian 钥匙串，创建或选择存放该密钥的条目。 |
| 应用名称 | 选择 **设置目录**，填写与开放平台完全一致的应用名称。 |
| 仓库子目录 | 默认使用本地仓库名，可以改成 `学习笔记` 等固定名称。不同仓库要用不同子目录。 |

![设置网盘目录，在应用名称和仓库子目录下方预览最终路径](./docs/images/remote-folder.png)

示例中的目标路径为 `/apps/MyNotesApp/学习笔记`。在网盘客户端中可从 **我的应用数据** 查找对应目录。多台设备要使用相同的百度账号、应用和完整路径，即使它们的本地仓库名不同。

### 连接并同步

1. 选择 **连接账号**，在百度授权页确认账号和权限。把一次性授权码粘贴到插件窗口，选择 **完成连接**。
2. 选择 **打开同步中心 → 连接与排查 → 检查连接**。这一步会核对账号并准备目录。再选择 **测试传输**，插件会写入并读回一个内容为 `hello` 的隐藏测试文件。
3. 选择 **查看本地范围**。可搜索参与同步和排除的文件，按需调整 **同步范围 → 排除规则**。预览只检查本地文件，不预测远端操作。
4. 在第一台设备对着空的网盘子目录选择 **立即同步**。核对网盘文件和 **最近同步结果**。若目标目录已有内容，首次同步会双向比较。
5. 在第二台设备重复以上配置，建议先用空仓库下载。用一篇测试笔记检查两个方向的修改。确认工作正常后，再决定是否开启自动同步和传播删除。

日常可以用云朵图标、桌面状态栏或命令面板中的 **打开同步中心**。出现失败时，选择 **重试同步** 会重新比较当前内容。上次完整成功时间仅在没有失败、未解决冲突、超限跳过或待确认删除时更新。

![示例仓库中的百度同步中心，可检查网盘目录、同步范围和连接状态](./docs/images/sync-center.png)

## 文件如何变化

| 情形 | 处理方式 |
| --- | --- |
| 一端新增文件 | 将文件复制到另一端。 |
| 两端都有文件，只有一端修改 | 根据上次同步记录比较内容，传输修改后的版本。 |
| 同名文件内容不同，且两端都改过或没有可信的共同记录 | 先把两个版本归档到网盘。原路径暂时显示网盘版本，可在 **处理冲突** 中选择版本、保留两份或使用当前手工合并结果。 |
| 未开启传播删除时删掉本地文件 | 网盘仍保留的文件可能在下次同步时下载回来。 |
| 开启传播删除后删除已同步文件 | 写入删除记录。其他已启用设备会将匹配的本地副本交给 Obsidian 的删除处理机制。网盘正文保留。 |
| 删除与编辑同时发生 | 先保留修改内容，再按冲突流程处理。可接受删除、恢复修改或另存修改。 |

**恢复文件** 使用远端记录和仍保留的正文恢复所选文件。若原路径已被占用、文件被手工从网盘移除或内容校验不通过，恢复会停止。直接在网盘里删除文件不会生成插件的删除记录。重命名按路径变化处理，旧路径在关闭传播删除时可能重新出现。

## 自动同步和排除规则

- 默认仅手动同步，传播删除默认关闭。选择 **日常同步** 会在启动、停止编辑 30 秒后及每隔 5 分钟尝试同步。自定义模式可单独设置。授权或切换目录后自动同步会暂停，需要在确认结果后主动恢复。
- 请先在所有设备上确认版本和路径，再逐台启用 **传播删除**。首次启用、重新启用或切换同步目标后，第一轮先确认范围，后续同步才处理删除。同步期间保持 Obsidian 运行，移动系统可能暂停后台任务。
- 同步对象为 Obsidian 索引到的普通文件。跳过配置目录、隐藏路径、临时文件、旧冲突副本和不适合跨平台使用的路径。自定义规则每行一条，支持 `*`、`?` 和 `**`。例如 `private/**`、`*.zip`。请在每台设备上配置排除项。新增排除规则不会清除已经传到网盘的文件。
- 普通上传上限为 512 MiB，使用 4 MiB 分片。移动端超过 32 MiB 的普通下载使用分段和临时文件。计算本地内容摘要、上传与冲突处理仍可能整文件占用内存，低内存设备请排除超大附件。
- 插件没有实时协作锁，无法保证多个客户端同时写入时的原子性。冲突归档、删除记录和保留的正文长期占用网盘空间。同步不能替代独立备份。

## 隐私与网络

- 插件安装后默认不联网。用户发起连接时，浏览器和插件与 `openapi.baidu.com` 交换授权信息。检查账号、文件列表和传输使用 `pan.baidu.com`、百度 PCS 及其下载服务。手动或已启用的自动同步会发送参与同步的文件原文、相对路径、大小和内容摘要。
- 远端 `.baidu-sync/` 存储跨设备冲突、删除与恢复记录，包括版本正文、路径、摘要、设备标识、可选设备名、时间和处理决定。请勿手工清理该目录。插件不调用网盘删除接口，但同步新版本会写入已有路径。
- SecretKey、访问令牌和刷新令牌保存在当前仓库的 [Obsidian 密钥存储](https://docs.obsidian.md/plugins/guides/secret-storage)。应用标识、密钥引用、账号信息、目录、同步历史摘要、路径和缓存存在本机插件 `data.json`。请勿公开这个文件、授权码、完整请求链接或包含密钥的截图。
- 插件不经过作者服务器，不收集遥测。停止使用时，先暂停同步、禁用插件，按需在百度撤销授权，并在 Obsidian 钥匙串中清理不再使用的专属密钥。卸载插件不会清除网盘上的数据。

## 从自用测试版迁移

原自用版的 ID `baidu-sync` 已由其他项目在市场使用。**不要通过该 ID 更新自用版。** 请先备份，在各设备禁用旧插件，再将 PanBridge 安装到单独的 `panbridge` 目录。不要复制旧 `data.json`，请重新授权，填回原先的应用名称、仓库子目录和排除规则。远端记录仍沿用 `.baidu-sync/` 格式，本机将重新比较两端文件。先保持传播删除关闭，手动核对冲突和文件数量。

## 开发与反馈

使用 Node.js 22 或 24 和 npm，在仓库根目录运行以下命令。

```sh
npm ci
npm test
npm run lint
npm run build
```

`npm run dev` 启动监听构建。正式构建在根目录生成 `main.js`。设计记录涵盖[冲突归档](./docs/decisions/001-immutable-conflict-records.md)、[传输一致性](./docs/decisions/002-sync-content-consistency.md)与[目标绑定](./docs/decisions/003-sync-context-and-follow-up.md)。

[提交问题](https://github.com/averwyn/obsidian-panbridge/issues)时请附插件版本、Obsidian 版本、平台、复现步骤及脱敏错误码。请先替换真实账号、路径和笔记内容。

PanBridge 是独立社区项目，与百度和 Obsidian 均无官方隶属关系。基于 [Obsidian 官方示例模板](https://github.com/obsidianmd/obsidian-sample-plugin)开发，采用 [0BSD 许可](./LICENSE)。运行时包含 [spark-md5](https://github.com/satazor/js-spark-md5)（WTFPL 2.0），用于网盘接口和文件一致性校验。
