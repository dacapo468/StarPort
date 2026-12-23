# Third-Party Components & Non-MIT Asset Notices

StarPort's code and eligible original assets are licensed under the [MIT License](LICENSE), subject to its scope notice. The bundled third-party components, external dependencies, and special-license assets below retain their own terms.

## 1. Bundled Third-Party Code & Fonts

- **MAGI 2.8.0**, Misaka16384 — **MIT**: https://github.com/Misaka16384/magi
  - Pinned commit: `e95f14a4a1601008cee9a00aa2b5e78c49842794`.
  - `src/magi-hosts.json` is generated from MAGI's `src/magi/core/hosts.py`.
  - The UI serves MAGI's vendored Marked, KaTeX, and Archivo files unchanged.
  - Original license: `public/vendor/MAGI-LICENSE.txt`.
  - Only the generated host registry and necessary licensed UI assets are distributed; the full MAGI checkout is not required to run StarPort.
- **Marked 15.0.12**, MarkedJS and Christopher Jeffrey — **MIT**: https://github.com/markedjs/marked
  - Files: `public/vendor/marked.min.js` and `public/vendor/marked-LICENSE.md`.
- **KaTeX**, Khan Academy and other contributors — **MIT**: https://github.com/KaTeX/KaTeX
  - Files: `public/vendor/katex.min.js`, `public/vendor/katex.min.css`, `public/vendor/katex-fonts/`.
  - Original license: `public/vendor/katex-LICENSE.txt`.
  - The font files in `public/vendor/katex-fonts/` are licensed under the **SIL Open Font License 1.1** (KaTeX code itself is MIT). See the copyright, reserved font names and complete terms in `public/vendor/katex-fonts/OFL.txt`.
- **Archivo**, Omnibus-Type — **SIL Open Font License 1.1**: https://github.com/Omnibus-Type/Archivo
  - Files: `public/vendor/fonts/archivo-latin-var.woff2` and `public/vendor/fonts/Archivo-OFL.txt`.
- **CodeMirror 6** (`codemirror` 6.0.2, `@codemirror/view` 6.43.15, `@codemirror/state` 6.7.6, `@codemirror/legacy-modes` 6.5.5), Marijn Haverbeke and contributors — **MIT**: https://codemirror.net/
  - Files: `public/vendor/codemirror.mjs` and `public/vendor/codemirror-LICENSE.txt`.
  - Versions: `public/vendor/latex-vendor.json` reads the named packages. The notice file lists every component included in the bundle (built via `scripts/vendor/build-latex-vendor.mjs`).
- **PDF.js 5.7.284**, Mozilla and contributors — **Apache-2.0**: https://github.com/mozilla/pdf.js
  - Files: `public/vendor/pdfjs/` (`pdf.min.mjs`, `pdf.worker.min.mjs`, `pdf_viewer.min.mjs`, `pdf_viewer.min.css`, and `LICENSE`).
  - Modification notice (Apache-2.0 Section 4(b)): `public/vendor/pdfjs/pdf_viewer.min.css` is a subsetted and minified stylesheet generated from upstream PDF.js by `scripts/vendor/build-latex-vendor.mjs`, and `pdf_viewer.min.mjs` is minified from the upstream viewer module, with upstream legal comments retained and a modification notice added.

## 2. Declared External Dependencies (Not Vendored in Repository)

- **sharp 0.35.6** decodes uploaded profile pictures. The JavaScript package uses Apache-2.0. npm installs a platform-specific native package with libvips and its codecs. The native package includes the applicable license notices. [sharp](https://github.com/lovell/sharp)
- **DOMPurify 3.5.1**, Cure53 and contributors — **Apache-2.0 OR MPL-2.0**: https://github.com/cure53/DOMPurify
  - Installed via npm (`node_modules/dompurify`); license files are preserved by npm.
- **ZXing Core (`com.google.zxing:core` 3.5.3)**, ZXing authors — **Apache-2.0**: https://github.com/zxing/zxing
  - Referenced by the optional Android companion app (`apps/mobile/android/app/build.gradle`); fetched by Gradle at build time. The APK includes the upstream license and third-party notices at `assets/licenses/ZXing-LICENSE.txt`. The source ZIP and desktop candidate do not contain a compiled APK.
- **Anthropic Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`)**, Anthropic PBC — **Proprietary / Anthropic Commercial Terms** (NOT open source): https://code.claude.com/docs/en/legal-and-compliance
  - Declared only as an npm dependency in `package.json` for source installations. Installers omit the SDK and its platform binaries. StarPort installs the pinned SDK into user data on first use.
- Preinstalled app dependencies and packages bundled with npm retain their own licenses. The installer generates `DEPENDENCY-LICENSES.json` from the actual package directories. Node’s license is in `runtime/LICENSE`. sharp and its native libraries include upstream notices, LGPL/GPL texts and the corresponding source locations in `licenses/`.

## 3. Companion Character Artwork (Non-MIT / Non-Commercial)

- Portraits, chibi sprites, rigged parts, paired artwork and companion avatars follow the separate artwork statement. It applies CC BY-NC-SA 4.0 to StarPort’s licensable contributions and records the upstream terms and open evidence.
- Full per-character license table, upstream links, modification notices, and non-affiliation disclaimers: [`public/world/CHARACTER-ART-LICENSE.md`](public/world/CHARACTER-ART-LICENSE.md).

## 4. Built-in Background Music (AI-Generated)

- Files:
  - `public/world/music/builtin_sunlit_starport_home.m4a`
  - `public/world/music/builtin_luminous_starport_haven.m4a`
  - `public/world/music/builtin_luminous_sanctuary_bgm.m4a`
- The maintainer generated these tracks with Google Flow Music on a paid plan. The files retain their original artist metadata.
- The maintainer grants the [MIT license](LICENSE) only for rights the maintainer holds and can license in these tracks. This grant conveys no rights belonging to Google or other third parties.
- [Google Flow Music](https://www.flowmusic.app/pricing) explains how the [Google Terms of Service](https://policies.google.com/terms) and [Generative AI Prohibited Use Policy](https://policies.google.com/terms/generative-ai/use-policy) apply to generated music. Check the applicable terms and third-party rights before reusing a track separately.
- Please retain the embedded C2PA content credentials (`Producer.ai Generated Audio`) and SynthID watermarks when redistributing these files. Statutory copyright eligibility of AI-generated audio varies by jurisdiction.

## 5. Little Planet sound effects

All 117 OGG files are StarPort NumPy synthesis and licensed under MIT. The [per-file register](public/world/SOUND-EFFECTS.md) records 89 sounds with traceable scripts and 28 early sounds with matching bank files.

## 6. External Harness Runtimes & Trademarks

All third-party AI CLIs, desktop apps, SDKs, models, and subscription services (including Codex, Claude Code, Antigravity, DeepSeek, Ollama, Gemini, Qwen, Kimi, GLM, MiniMax, Hunyuan, and Grok) remain separate software/services governed by their respective providers' terms. StarPort runs locally against tools installed and signed in by the user, does not redistribute provider credentials, and is not affiliated with or endorsed by any AI vendor.

## 7. Optional Windows computer control

[QuietUse](apps/background-agent/README.md), a separate MCP server in this repository, can dynamically load [MaaFramework 6.0.0 for Windows x64](https://github.com/MaaXYZ/MaaFramework/releases/tag/v6.0.0), distributed by its authors under the [GNU Lesser General Public License v3.0](https://github.com/MaaXYZ/MaaFramework/blob/v6.0.0/LICENSE.md). See the [corresponding upstream source](https://github.com/MaaXYZ/MaaFramework/tree/v6.0.0) and [LGPL and GPL license texts](src/computer-use/licenses/LGPL-3.0-only.txt). QuietUse downloads unmodified runtime files directly from upstream on request and saves the license next to them. Third-party libraries included in that download retain their respective licenses.

You may use a modified, ABI-compatible 6.x build by setting `STARPORT_MAA_DIR` to its DLL directory before launching QuietUse. StarPort imposes no restrictions on modifying the library or reverse engineering the combined work to debug such modifications.

## 8. Optional dictation downloads

Offline dictation downloads [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) and the [X-ASR model](https://github.com/Gilgamesh-J/X-ASR) on request. Both projects use the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). The native runtime includes [ONNX Runtime](https://github.com/microsoft/onnxruntime) under its [MIT license](https://github.com/microsoft/onnxruntime/blob/main/LICENSE). Third-party components retain their upstream terms. The StarPort installer contains the plugin code and pinned download metadata. The model and native speech runtime are separate downloads.
