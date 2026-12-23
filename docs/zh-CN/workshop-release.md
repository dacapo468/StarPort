# 星港创意工坊发行指南

0.5.1 安装包附带 10 张默认立绘的透明 PNG 和签名清单、35 张立绘缩略图、10 张头像预览、小星球场景素材及 5 个官方可选插件的签名安装包。运行时只在用户选择安装后加载可选插件。工坊索引、插件发行文件、美术发行文件和镜像各自发布。生成本地目录不会创建远端仓库，也不能证明线上已可用。

## 构建与验收单个安装包

本版需包含 `voice-input` 的官方签名包。确认 `first-view/voice-input.zip` 可在离线时安装，主程序目录没有识别模型和语音运行库。核对[离线安装说明](voice-input.md)，检查同一段话能切换两种处理方式、停止后不发送、取消后音量恢复。

发行机可把 `STARPORT_WORKSHOP_LOCAL_PACKAGES` 指向与 `src/workshop/catalog-v2.json` 匹配的签名目录，包含 `packages/` 与 `previews/`。未指定本地目录时需要所有依赖包均已在线。执行 `node scripts/package-release.mjs --platform win-x64` 会逐包验证，生成只读的 `first-view/` 目录。缺少必需文件时应修正发行输入再构建。

仅复制一个 EXE 到断网干净环境。检查首次选择伙伴时立绘已清晰显示，默认图与对应 PNG 的 SHA-256 一致，图库能离线浏览 35 张缩略图。检查小星球首次打开无人入住。通过**插件 → 去创意工坊寻找插件**安装、停用、启用、卸载并重装引用核查，再通过左栏**创意工坊**确认能看到全部分类。卸载应用并重装后重复检查。最后在联网环境测试高清临时预览、下载并设置立绘及移除本地文件。确认临时缓存与安装记录独立，移除当前立绘会回到默认高清图。覆盖安装旧 0.4.0 后，检查旧版非默认 WebP 已清理，已下载立绘与自定义文件仍可用。

## 双目录发布

0.5.0 及以后的版本从工坊最新正式版读取 `catalog-v2.json`。同一个 Release 还应提供 `catalog.json`，供 0.4.0 继续使用。保留旧包和下载地址，旧目录不包含自由主题或语音插件。签发前核对两份目录的序号均高于已发布的版本，并分别检查每个条目的适用版本、签名和文件摘要。

使用 `--legacy-mirror <目录>` 可以从已验证的 0.4.0 本地镜像获取旧包和预览。发布前先上传新版美术和插件附件，再切换工坊最新版本。用匿名网络分别下载并核对两份目录，再用公开快照构建桌面安装包。完成安装、升级和卸载验证后发布主程序。

## 只更新部分官方插件

美术没有变化时，不必重建全部条目。0.5.1 只重发 LaTeX 编辑器和引用核查，其余条目沿用已发布的版本。`engine` 覆盖整个 0.5 系列，新插件也会提供给 0.5.0 用户，发布前须在 0.5.0 主程序上跑过插件测试。

```sh
npm run workshop:build -- --out ../release-files --only latex --only citation-check
```

先在工坊仓库建立同名标签的 Release，暂不设为 latest，上传 `releases/StarPort-Workshop/` 下的 ZIP。把 `index/official/` 中的条目更新到索引仓库的主分支，再按下文「社区 PR 和人工审核」的签名命令生成两份目录，将 `catalog-v2.json` 同步到 `src/workshop/`。目录上传后把该 Release 设为 latest。已下架的插件须留在索引中，旧客户端仍会用到。

## 首次发行

1. 确认维护者控制 GitHub 的 `dacapo468/StarPort`、`dacapo468/StarPort-Workshop`、`dacapo468/StarPort-Art` 及 Gitee 的 `dacapo468/StarPort-Workshop`。同名账号在不同平台不代表同一人。如果无法取得对应地址，先改 `src/workshop/sources.mjs` 和 `scripts/workshop/build.mjs`、重新签发和构建，再发版。
2. 核对美术来源及许可，尤其是 [署名说明](../../public/world/CHARACTER-ART-LICENSE.md) 内尚待确认的项目。保留每个素材包内的署名、上游许可和改动说明。未经核实的素材应先解决来源或移除后重新构建。主仓库用公开文件清单导出，不推送含原图的私有仓库或历史。
3. 发布主仓库的已审查代码并保护发行标签。索引工作流从固定的星港标签取得校验工具。主程序源代码的测试需要先取回正式美术包，首次上线时先准备好这些文件，待公开下载通过后再宣布安装器可用。
4. 分别把构建产物的 `index/` 和 `art/` 作为工坊仓库和美术仓库的初始内容。不要把 ZIP 上传到 Git 历史。保护工坊主分支、工作流、CODEOWNERS、审核记录和发行标签，强制所有作者 PR 由维护者审阅，并在新提交后撤销旧审批。限制发布权限，保持 Actions 只读，不给 PR 签名密钥。参阅 [GitHub Actions 安全使用指南](https://docs.github.com/en/actions/reference/security/secure-use)。
5. 在美术仓库的同版本 Release 上传 `releases/StarPort-Art/<标签>/` 中的立绘、小星球包和预览图。在工坊仓库的同名 Release 上传 `releases/StarPort-Workshop/<标签>/` 中的插件，检查同一 Release 的 `catalog-v2.json` 和 `catalog.json`。确保它可从工坊仓库的 `releases/latest/download/catalog.json` 匿名获取。后续目录更新可单独发布新的正式 Release 并设为 latest，保留旧版本文件地址。
6. 分源校验后发布一个安装器和对应 SHA-256。额外的 `StarPort-Workshop/` 本地目录为可选项，[离线安装说明](install.md#windows-x64)列出了文件位置。

## 国内镜像

`npm run workshop:mirror -- --from <签名目录> --out <新目录>` 只生成文件。它会逐包验证，输出两种布局。

- `gitee/` 按 Release 标签分目录。将 `assets-0` 到 `assets-f` 各目录内的附件原名上传至同名标签。已存在且哈希相同的附件可以复用。最后更新 `catalog` 标签中的 `catalog.json`，不要改动签名内容。附件使用 [Gitee 的按标签下载地址](https://blog.gitee.com/2022/08/18/update/)。发布前检查 `releases.json` 与[当前附件限制](https://help.gitee.com/repository/release/create)，包含历次保留的附件。若单个标签将超限，先调整镜像布局和客户端，或改用静态站。
- `site/` 是可以直接部署的静态站，包含四主题搜索页、署名、校验值和签名目录。保留 `packages/` 和 `previews/` 的相对路径。将 `STARPORT_WORKSHOP_MIRROR` 设为站点的 HTTPS 根地址可指定该站。HTTP 只限本机回环测试。

客户端默认仅从 GitHub 下载。Gitee 的美术仓保存原图，工坊镜像还需要独立的公开目录及按哈希命名的附件。发布工具可独立验证 Gitee。只有完整的匿名下载检查通过后，才应在客户端启用该镜像。

在无登录、无代理凭据的网络环境分别执行下列命令。应在中国大陆网络复核中国源。校验工具禁用跨源回退，不能把通过 GitHub 的下载算作镜像成功。检查返回的条目数量和目录序号与预期一致。

```sh
npm run workshop:mirror -- --verify github --edition catalog-v2.json
npm run workshop:mirror -- --verify github --edition catalog.json
npm run workshop:mirror -- --verify cn
npm run workshop:mirror -- --verify cn --mirror https://mirror.example.org/starport/
```

最后一条仅用于自建静态站，请替换示例地址。在实际桌面客户端各切换一次来源，确认无需账号即可安装，并验证断网时的目录缓存、重试和离线目录。任一源的签名、哈希、重定向或匿名访问异常都应先排查再宣布上线。

## 社区 PR 和人工审核

作者按[插件指南](plugins.md)提交 `community/<id>.json`。绝不在持有密钥的环境运行 PR 的工作流或作者脚本。自动检查只读清单和 ZIP，不执行代码。PR 不可提交工作流、官方条目、审批文件或签名。Actions 生成的 `catalog-v2.candidate.json` 和 `catalog.candidate.json` 没有签名，不能供客户端安装。

维护者在可信星港检出目录执行以下命令。`../index` 必须是核对过提交和远端来源的工坊主分支，`../current/` 需保存最新发布的两份有效签名目录。输出路径必须为空且尚不存在。

```sh
npm run workshop:index -- --index ../index --online --previous ../current/catalog-v2.json --legacy-catalog ../current/catalog.json --out ../candidate
```

逐一核对条目、作者、上游许可、ZIP 哈希和源码。仅在维护者本人完成审核并合并之后，在受保护的维护流程中加入或更新 `reviews/<id>.json`。作者提交的 PR 不可自批。字段为 `by`（维护者 `dacapo468`）、`id`、`version`、`sha256` 和 `listingSha256`。后四个值来自核对过的校验命令输出。每次更改代码、版本或条目说明都要重新核对。审核记录由仓库保护和维护者离线签名共同保证，字段本身不是身份认证。

```sh
npm run workshop:index -- --index ../index --online --previous ../current/catalog-v2.json --legacy-catalog ../current/catalog.json --out ../signed --sign-reviewed
npm run workshop:mirror -- --from ../signed --out ../china
```

先发布所有文件，最后切换目录。出现问题时发布更高序号的修正目录。有问题的包应撤下或以更高版本修复，不要原地替换同一版本的 ZIP。用户已安装的包不会因为目录下架而自动执行其他代码。

## 从源码构建和保管密钥

使用锁定的 Node 和依赖，按 `scripts/workshop/build.mjs` 构建。发行机应提供独立美术工作树（根下含 `public/world/`）和每一个旧正式版的解包根目录（含 `starport-release.json`）。美术仓库保留原图、清单和署名，输出的 `art/` 可直接作为下一次的 `--art-root`。主仓库只保留相同的清单和署名。每次发行可在 `companion-portraits/gallery.json` 中更改各伙伴的 `featured` 文件名，未指定时采用经典图。请将清单同步至两边，构建会检查一致性。

`--embed` 同步客户端目录及旧版本迁移清单。此命令生成官方基线，已有社区条目应保留在索引仓库，并在发布前以上述审核流程合并生成最终在线目录。

```sh
npm ci --ignore-scripts
npm run workshop:build -- --out ../release-files --art-root ../art-tree --embed --legacy-root ../0.3.0 --legacy-root ../0.3.1 --legacy-root ../0.3.2 --legacy-root ../0.3.3 --legacy-root ../0.3.4 --legacy-root ../0.3.5
npm run workshop:index -- --index ../release-files/index --local ../release-files/StarPort-Workshop --out ../validated
npm run workshop:mirror -- --from ../release-files/StarPort-Workshop --out ../mirror
```

主程序构建与公开快照保留公钥、签名目录及迁移规则。测试美术可通过 `STARPORT_WORKSHOP_LOCAL_PACKAGES` 指向独立 `StarPort-Workshop` 目录并执行 `npm run workshop:test-art`，不要将还原的图片加入公开文件清单。

官方包和目录使用独立 Ed25519 密钥。Windows 发行机的私钥由当前用户的 DPAPI 保护，位于仓库外的 `%LOCALAPPDATA%\StarPort-Signing`。单独复制密文不能保证在另一台机器解密。发布前请制定受控备份、恢复及轮换方案。其他受控签名环境可通过密钥管理工具提供 `STARPORT_OFFICIAL_SIGNING_KEY` 和 `STARPORT_CATALOG_SIGNING_KEY`。切勿将密钥、解密后的文件、环境转储或私有发布工作树放入 Git、CI、日志或分发包。更换公钥需要向客户端交付新的信任配置。
