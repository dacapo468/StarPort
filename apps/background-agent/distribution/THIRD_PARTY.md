# Distribution inventory

QuietUse code and documentation are provided under the [MIT license](LICENSE). Other components retain their own terms. This is a build inventory. Review upstream notices and the final contents for each distribution.

| Component | Delivery and source |
| --- | --- |
| [Node.js 24.24.0](https://nodejs.org/dist/v24.24.0/) | The win-x64 build contains `runtime/node.exe` and the upstream `runtime/LICENSE.txt`. No npm installation is embedded. |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [sharp](https://github.com/lovell/sharp) | Versions and integrity values are in [package-lock.json](package-lock.json). The portable build also preserves the installed packages' notices and lists them in `DEPENDENCY-LICENSES.json`. |
| [libvips](https://github.com/libvips/libvips/releases/tag/v8.18.8) and codecs | The sharp binding uses replaceable shared libraries. The build includes GPL and LGPL texts, [binary dependency notices](scripts/release/licenses/sharp-libvips-v1.3.5-NOTICES.md), versions, and [build and source references](https://github.com/lovell/sharp-libvips/tree/v1.3.5) in `licenses/`. |
| [MaaFramework 6.0.0](https://github.com/MaaXYZ/MaaFramework/releases/tag/v6.0.0) | Optional separate Windows download initiated by the user. No MaaFramework archive or DLL is in either zip. [License text](src/computer-use/licenses/LGPL-3.0-only.txt) and [upstream source](https://github.com/MaaXYZ/MaaFramework/tree/v6.0.0). |
| Edge, Chrome, Windows PowerShell and optional [Ollama](https://ollama.com/) | User-provided software. No browser, model or user profile is distributed. |

The optional [draft and table examples](docs/validation.md#local-examples) use [Quill 2.0.3](https://github.com/slab/quill/tree/v2.0.3) and [Tabulator 6.3.1](https://github.com/olifolkerd/tabulator/tree/6.3.1). Their npm packages are installed separately under the example directory. Neither library is shipped in the archives. The six-step exercise needs no example dependencies.
