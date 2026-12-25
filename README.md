# PanBridge for Baidu Netdisk

Sync notes and attachments between devices using the storage you already have in Baidu Netdisk. PanBridge connects directly to Baidu through its developer APIs, so you can sync a vault without a WebDAV endpoint or a relay server.

**[中文完整指南](./docs/README.zh-CN.md)** · [English guide](./docs/README.en.md) · [Install in Obsidian](https://community.obsidian.md/plugins/panbridge) · [Download ZIP](https://github.com/averwyn/obsidian-panbridge/releases/latest)

**You need your own Baidu Netdisk developer application with file access.** A Baidu account alone is insufficient. PanBridge has no paid features. Baidu offers optional paid plans and controls storage quotas and access to its APIs. The interface is in Simplified Chinese.

## Installation

In Obsidian 1.12.3 or later, open **Settings → Community plugins → Browse**, search for **PanBridge**, then install and enable it. You can also open the [community listing](https://community.obsidian.md/plugins/panbridge) and select **Add to Obsidian**.

If the directory has not refreshed on your device, download `panbridge-<version>.zip` from [GitHub Releases](https://github.com/averwyn/obsidian-panbridge/releases/latest). Extract the `panbridge` folder into your vault's `.obsidian/plugins/` directory. Reload Obsidian and enable the plugin. Keep any older personal build with the ID `baidu-sync` disabled.

## Usage

Back up your vault. Start with a few non-sensitive files and an empty remote folder. Keep other sync tools off for this vault.

1. Open the [Baidu Netdisk developer platform](https://pan.baidu.com/union) and check that your application can list, upload and download files in its app folder.
2. In the plugin settings, enter the AppKey and select your SecretKey from the Obsidian keychain. Enter the exact Baidu app name and a dedicated subfolder for this vault.
3. Authorize your account through Baidu. Open the sync center from the cloud icon, check the connection and run the transfer test.
4. Preview the local files. Exclude any private paths before the first manual sync. Verify the files in Netdisk before connecting another device to the same app and folder.

![Previewing the target folder in Baidu Netdisk](./docs/images/remote-folder.png)

### Conflicts and recovery

When two devices edit the same note, PanBridge archives both versions in Netdisk. You can choose one, keep both or save your own merge. Automatic sync and deletion propagation are off by default. If you enable deletion propagation, other devices can remove matching local copies. Recovery depends on the retained remote file and its deletion record. Keep an independent backup.

### Privacy

Baidu handles sign-in and file transfers. Selected files, relative paths, sizes and checksums go directly to Baidu. Conflict records can contain past versions and device identifiers. **Files are stored without end-to-end encryption.** The plugin uses Obsidian SecretStorage for the SecretKey and OAuth tokens. It sends no telemetry. Never share your local `data.json`, authorization code or signed download links.

## 安装

在 **设置 → 第三方插件 → 浏览** 中搜索 `PanBridge`，或从[插件市场](https://community.obsidian.md/plugins/panbridge)安装。需要自己的百度网盘开发者应用，无需 WebDAV。插件本身免费，百度网盘会员服务可选。

## 首次配置

先备份仓库。按[中文图文指南](./docs/README.zh-CN.md#首次配置)填写 AppKey、选择 SecretKey，设置网盘目录并授权。文件以原文存入网盘，请先检查同步范围，再手动同步。自用版用户请先阅读[迁移说明](./docs/README.zh-CN.md#从自用测试版迁移)。

![百度同步中心中的网盘目录、连接检查与同步范围](./docs/images/sync-center.png)

## Development

See [Contributing](./CONTRIBUTING.md) for build commands, testing and privacy precautions. [Report an issue](https://github.com/averwyn/obsidian-panbridge/issues) with a minimal example and redacted logs.

An independent community project based on the [Obsidian sample plugin](https://github.com/obsidianmd/obsidian-sample-plugin), licensed under [0BSD](./LICENSE). The bundle includes [spark-md5](https://github.com/satazor/js-spark-md5) (WTFPL 2.0) for file checksums.
