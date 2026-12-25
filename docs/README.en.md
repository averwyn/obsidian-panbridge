# PanBridge for Baidu Netdisk

PanBridge syncs Obsidian notes and attachments directly with your own Baidu Netdisk storage. It uses Baidu's developer APIs and OAuth. No WebDAV endpoint, shared app credentials or relay server is required. The interface is in Simplified Chinese.

**Requirements** include Obsidian 1.12.3 or later, a Baidu account, and a Baidu Netdisk developer application with file access. Baidu controls eligibility, quotas and permissions. PanBridge is free and independent of Baidu and Obsidian. Baidu offers optional paid plans. A membership does not replace a developer application.

**Files are stored in plaintext on Baidu Netdisk.** Back up your vault first. Test with a few non-sensitive files and keep other sync tools off for the same vault.

## Installation

Open **Settings → Community plugins → Browse** and search for `PanBridge`, or select **Add to Obsidian** on the [community listing](https://community.obsidian.md/plugins/panbridge). Install and enable the plugin in each vault you want to sync.

For manual installation, download the `panbridge-*.zip` package from [GitHub Releases](https://github.com/averwyn/obsidian-panbridge/releases/latest). Extract the `panbridge` folder into your vault's `.obsidian/plugins/` directory. If you use a custom configuration directory, use that directory instead. The folder should directly contain `manifest.json`, `main.js` and `styles.css`. Reload Obsidian and enable **PanBridge for Baidu Netdisk** under **Settings → Community plugins**.

## Connect and sync

1. Use your own application on the [Baidu Netdisk developer platform](https://pan.baidu.com/union). It must support the authorization code flow, `redirect_uri=oob`, the `basic,netdisk` scopes, and read/write access to its app folder.
2. In **Settings → PanBridge for Baidu Netdisk**, enter the AppKey in **百度应用标识** and select the SecretKey from Obsidian's keychain in **百度应用密钥**. Never put the SecretKey in the AppKey field.
3. Select **设置目录**. Enter the exact app name and a dedicated subfolder. Check the preview, for example `/apps/MyNotesApp/Notes`. Use the same account, app and folder on every device for this vault. Keep separate vaults in separate folders.
4. Select **连接账号**, approve access on Baidu's page and paste the one-time code into the dialog. In the cloud icon's sync center, use **检查连接** to prepare the folder and **测试传输** to upload and read back a hidden test file.
5. Check **查看本地范围** to review local files. This preview is offline. Exclude sensitive paths on each device in **排除规则**, one rule per line, such as `private/**` or `*.zip`. Hidden paths, configuration folders and temporary files are skipped.
6. Start with an empty remote folder. Choose **预览同步** on the first device, check the plan and select **执行同步**. Verify the files in Netdisk before connecting a second device with an empty vault. Automatic sync and deletion propagation are off by default.

## Direction and preview

Choose **同步方向** on each device. **双向同步** (two-way) is the default for existing and new users. **仅上传** sends files from this device. **仅下载** receives files from an existing Netdisk folder and disables the transfer test. One-way sync leaves independent destination edits alone, skips active deletion records and preserves divergent versions. Return to two-way sync for conflict resolution or recovery. Changing direction pauses automatic sync and disables deletion propagation.

**预览同步** scans local files and reads remote listings and records without transferring note or attachment contents. Filtering only changes the display. Confirmation rescans the full selection and stops if the visible versions or settings changed. Missing hashes may require a download during execution. Regular uploads recheck the target directory before committing. There is still a race between this check and the write.

Two-way sync stops before 10 or more potential deletions in total, or at least 3 affecting 25% or more on either side. The counts use the recorded common versions for outgoing deletions and the in-scope local files for incoming deletions. Check the folder and exclusions, then preview and confirm on each affected device.

## Conflict handling and recovery

When both sides have changed, the plugin archives the versions under `.baidu-sync/` on Netdisk. The remote copy occupies the original path while you decide. Use **处理冲突** to choose a version, keep both or publish a manual merge. There is no distributed file lock.

With deletion propagation off, a local deletion may be downloaded again. When enabled on every device, the first run confirms the scope. Subsequent runs can send matching local copies to Obsidian's trash handler. The remote file is retained. **恢复文件** restores one selected file if the retained content still matches and the local path is free. A rename can be treated as separate paths.

Regular uploads are limited to 512 MiB. Mobile downloads over 32 MiB use staged range requests. Uploads, hashing and conflict handling can still need a full file in memory. Mobile operating systems may suspend background work.

## Privacy

OAuth uses `openapi.baidu.com`. File operations contact Baidu Netdisk and its PCS download services. The plugin sends selected file contents, paths, sizes and checksums to Baidu. Conflict and deletion records can contain file versions, device identifiers, optional device names, timestamps and decisions. Records and retained files consume your quota until manually removed. The plugin does not call Baidu's delete API. Uploads can overwrite existing paths.

The SecretKey and OAuth tokens use Obsidian SecretStorage. Local `data.json` includes the AppKey, secret references, account details, paths, caches and sync summaries. Never share it. There is no telemetry or author-operated service. To disconnect, stop automatic sync, disable the plugin, revoke access on Baidu and remove unused dedicated secrets in Obsidian.

If you used the private `baidu-sync` build, disable it first. That ID belongs to another project in the community directory. Install the public `panbridge` build separately, reauthorize and re-enter your original folder and exclusions. Do not copy the old settings file.

See the [Chinese guide](./README.zh-CN.md), [development instructions](../CONTRIBUTING.md) and [0BSD license](../LICENSE).
