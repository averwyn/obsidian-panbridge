# 参与 PanBridge 开发

## 报告问题

请在 [GitHub 问题区](https://github.com/averwyn/obsidian-panbridge/issues)写明插件版本、Obsidian 版本、操作系统、复现步骤、预期结果和实际结果。遇到同步问题时，请说明哪台设备先修改了文件、是否开启了 **传播删除**。

请用虚构的文件名和内容举例。删除日志和截图中的账号标识、访问令牌、应用密钥、授权码和完整请求链接。不要上传整个仓库、插件配置文件或私人笔记。

## 在本地测试

使用 Node.js 22 或 24 和 npm，在仓库根目录依次运行以下命令。

```sh
npm ci
npm test
npm run lint -- --max-warnings=0
npm run build
```

自动化测试使用模拟存储，无需百度账号。手动测试时，请在独立的测试仓库中创建 `.obsidian/plugins/panbridge/` 目录，将 `main.js`、`manifest.json` 和 `styles.css` 复制进去，重新加载 Obsidian 后启用插件。测试真实传输时，请使用专门的网盘子目录。

## 提交改动

请说明改动影响哪些操作、已完成哪些验证。修复同步、冲突处理或文件筛选问题时，请补充回归测试。如果配置步骤或隐私行为改变，请同步更新[首页](./README.md)、[中文指南](./docs/README.zh-CN.md)和[英文指南](./docs/README.en.md)。请勿提交生成的 `main.js` 或安装压缩包。
