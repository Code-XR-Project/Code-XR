# Third-party code in the Agent Kit

| Files | Project | Version | Licence |
|---|---|---|---|
| `vendor/ext-apps/app-with-deps.js` (bundled into `dist/view/cityView.js`) | [`@modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps), the MCP Apps view SDK | 2.2.0 | MIT, `vendor/ext-apps/LICENSE` |
| `test/vendor/app-bridge-host.js` (tests only, not shipped) | The same package's host side (`AppBridge`, `PostMessageTransport`), bundled to one IIFE | 2.2.0 | MIT, `vendor/ext-apps/LICENSE` |

Both are kept byte-identical to the published package and excluded from lint.
