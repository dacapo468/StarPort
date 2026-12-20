# 星港创意工坊 · StarPort Workshop

这里存放工坊条目和公开验签密钥。星港客户端通过签名目录安装，浏览和下载无需 GitHub 账号。

## 提交作品

1. 阅读[插件指南](https://github.com/dacapo468/StarPort/blob/v0.4.0/docs/zh-CN/plugins.md)，在自己的仓库准备 `workshop-package.json`，用星港的 `npm run workshop:pack -- <文件夹> <输出.zip>` 打包。
2. 在自己的公开 GitHub Release 上传 ZIP。保留旧版，每次更改都发布新版本。给作品准备一个公开的 GitHub Discussion。
3. 复制打包命令输出的 JSON，填入 `title`、`titleEn`、`description`、`descriptionEn`、`author`、`license`、`discussion`、`url`。可选 WebP 缩略图用 `preview` 对象给出 `url`、`sha256` 和 `bytes`。包和预览都要使用包含具体版本号的 Release 文件地址。
4. 只提议 `community/<id>.json`。每个 PR 最多八个条目。请勿加入签名、审核标记、代码或二进制文件。自动检查只读取元数据及包内文件，不运行提交的插件。
5. 维护者审阅代码和署名后决定是否合并。代码插件每次更新都需重新审核。合并后还要由维护者离线签名并发布，客户端才可安装。

社区代码插件以本机账号完整权限运行。数据包只能包含对应格式的数据和已声明媒体。不得带入本机路径、账号、密钥、工作区、私人记忆或授权。

## English

Read the [author guide](https://github.com/dacapo468/StarPort/blob/v0.4.0/docs/plugins.md). Publish immutable ZIP files as versioned GitHub release assets. Submit up to eight `community/<id>.json` listings per PR. Include your discussion URL, English and Chinese labels, authorship, license, hashes, byte counts and release URL. Never submit a signature or a review flag. The read-only workflow checks the listing and its files without importing submitted code. Maintainer review, merge and offline signing are required before a listing reaches clients. Code plugins run with the full privileges of the current local account.

## 维护

保护 main、工作流和发布标签。要求 CODEOWNERS 审查，开启新提交后撤销旧审批。PR 仅生成未签名候选。维护者检查准确的 ZIP、文件清单和签名工具输出的条目指纹。本人审过代码后，在受保护的 `reviews/<id>.json` 记录 `by` 为 `dacapo468` 及相符的 `id`、`version`、`sha256` 和 `listingSha256`。签名命令只在可信星港检出中对已合并的 main 运行。私钥不进入索引或 Actions。

详细命令见[发行指南](https://github.com/dacapo468/StarPort/blob/v0.4.0/docs/zh-CN/workshop-release.md)。
