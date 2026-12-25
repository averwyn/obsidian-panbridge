# Contributing to PanBridge

## Report a problem

[Open an issue](https://github.com/averwyn/obsidian-panbridge/issues) with the plugin version, Obsidian version, operating system and a short sequence of steps. Describe what you expected and what happened. For sync problems, include which device changed the file first and whether deletion propagation was on.

Use synthetic file names and content. Remove account identifiers, access tokens, app credentials, authorization codes and full request URLs. Do not attach a vault, a plugin settings file or private notes.

## Test a change

Use Node.js 22 or 24 with npm. From the repository root run the following commands.

```sh
npm ci
npm test
npm run lint -- --max-warnings=0
npm run build
```

Automated tests use simulated storage and require no Baidu account. For manual testing, copy `main.js`, `manifest.json` and `styles.css` into `.obsidian/plugins/panbridge/` in a disposable vault. Reload Obsidian and enable the plugin. Use a dedicated remote folder if testing real transfers.

## Submit a change

Describe the affected workflow and the checks you ran. Include a regression test when fixing sync, conflict resolution or file filtering. Keep the [Chinese](./docs/README.zh-CN.md) and [English](./docs/README.en.md) instructions consistent when setup or privacy changes. Leave generated bundles and release ZIP files out of commits.
