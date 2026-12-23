# 星港自由主题 v2

v2 主题由一个目录交付。作者在目录中写 `theme.json` 和素材，用星港打包工具生成 ZIP，再从设置的「我的主题」导入并应用。现有 v1 主题可继续导入和应用。

```text
月光深海/
  theme.json
  assets/
    water.svg
    water-still.webp
    currents.webp
    currents-still.webp
    seal-idle.svg
    seal-working.svg
    seal-still.webp
```

```sh
node scripts/theme/pack-dir.mjs "./月光深海" "./月光深海.zip"
```

省略输出路径时，在主题目录旁生成同名 ZIP。打包工具只打包 `theme.json` 引用的素材和必要的配置、清单。工具用 `cleanImage` 将静态 PNG 和 WebP 规范化为无个人元数据的 WebP，清洗 SVG，校验动画和视频，再写入 `starport.json` 清单和媒体哈希。引用用相对于 `theme.json` 的路径，分隔符为 `/`。包内资源和媒体 ID 由星港生成。ZIP 及解压后文件总量各最多 24 MiB，最多 31 个条目，包含 `theme.json` 和 `starport.json`。

## 完整配置示例

```json
{
  "format": "starport-workshop-theme",
  "schemaVersion": 2,
  "name": "月光深海",
  "description": "浅水浮光和输入框旁的海豹。",
  "base": "dark",
  "colors": {
    "canvas": "#071724", "rail": "#081c2b", "card": "#112c3e",
    "text": "#e7f7fb", "muted": "#8cb6c8", "accent": "#5eead4",
    "code": "#06131e", "codeText": "#d8f3f8",
    "success": "#6ee7b7", "warning": "#f6c97a", "danger": "#f48b9c"
  },
  "radius": "soft",
  "shade": 0.78,
  "wallpaper": { "kind": "none" },
  "surfaces": {
    "rail": { "opacity": 0.86, "blur": 14 },
    "card": { "opacity": 0.68, "blur": 14 },
    "composer": { "opacity": 0.84, "blur": 14 },
    "leftRail": { "opacity": 0.4, "blur": 0 },
    "assistantMessage": { "color": "#112c3e", "radius": 12 },
    "codeBlock": { "color": "#06131e", "opacity": 0.8,
      "border": { "color": "#8cb6c8", "opacity": 0.2, "width": 1 } }
  },
  "surfaceOverrides": {
    "chat": { "rightRail": { "opacity": 0.52 } }
  },
  "typography": {
    "ui": { "family": "system", "scale": 1 },
    "heading": { "family": "serif", "scale": 1.05, "weight": 500 }
  },
  "scene": {
    "home": { "layers": [
      { "id": "water", "asset": "assets/water.svg", "still": "assets/water-still.webp",
        "fit": "cover", "x": 50, "y": 50, "opacity": 1, "blur": 0,
        "focus": { "x": 63, "y": 23, "width": 16, "height": 44 } }
    ] },
    "chat": { "layers": [
      { "id": "currents", "asset": "assets/currents.webp", "still": "assets/currents-still.webp",
        "fit": "cover", "x": 50, "y": 50, "opacity": 0.86, "blur": 0 }
    ] }
  },
  "mascot": {
    "anchor": "composer", "align": "right", "x": -32, "y": 4,
    "size": { "width": 144, "maxRatio": 0.25 },
    "states": { "idle": "assets/seal-idle.svg", "working": "assets/seal-working.svg" },
    "still": "assets/seal-still.webp"
  }
}
```

## 字段

| 根字段 | 要求 |
| --- | --- |
| `format`、`schemaVersion` | 必填，分别是 `"starport-workshop-theme"` 和 `2`。 |
| `name`、`description` | 必填。名称去除首尾空白后非空，最多 64 个 UTF-16 代码单元。说明可为空，最多 240 个代码单元。两者只接受纯文本。 |
| `base` | 必填，`dark` 或 `light`。 |
| `colors` | 必填。11 个键均为 `#RRGGBB`。键包括 `canvas`、`rail`、`card`、`text`、`muted`、`accent`、`code`、`codeText`、`success`、`warning`、`danger`。 |
| `radius`、`shade` | 必填。圆角为 `soft`、`standard` 或 `crisp`。`shade` 是 0.60–0.98，保留 v1 壁纸的淡化规则。 |
| `wallpaper` | 必填，沿用 v1 格式。全部用场景时设置为 `{"kind":"none"}`。 |
| `scene` | 选填。可配置 `home` 和 `chat`，每个视图含一个 `layers` 数组，最多 4 层。层从数组首项向上叠放。缺省视图回退至 `wallpaper`。显式空数组会清空该视图的壁纸。 |
| `mascot` | 选填，输入框挂件。 |
| `surfaces` | 选填。共用的分区面板样式，字段见下表。 |
| `surfaceOverrides` | 选填。以 `home`、`chat` 为键，各自使用与 `surfaces` 相同的结构。 |
| `typography` | 选填。`ui` 设置普通界面文字和消息正文，`heading` 设置首页主标题。子项均可选填 `family`、`scale`、`weight`。 |

| 面板键 | 生效范围 |
| --- | --- |
| `rail`、`card`、`composer` | 共用边栏、卡片、输入框配置。 |
| `leftRail`、`rightRail`、`topbar` | 左栏、右栏、顶栏，继承 `rail`。 |
| `homeCard`、`userMessage`、`assistantMessage`、`codeBlock` | 首页卡片、我的消息、伙伴消息、代码块，继承 `card`。代码块底色默认为 `colors.code`。 |

合并顺序为全局共用项 → 全局细分项 → 当前视图共用项 → 当前视图细分项。按字段覆盖，`border` 和 `shadow` 也逐字段合并。输入框直接用 `composer`。

| 面板属性（均选填） | 范围 |
| --- | --- |
| `color` | `#RRGGBB`。 |
| `opacity`、`blur`、`radius` | 分别为 0–1、0–24 px、0–24 px。 |
| `border` | `color` 为 `#RRGGBB`，`opacity` 为 0–1，`width` 为 0–3 px。内部绘制，布局尺寸保持原值。 |
| `shadow` | `color` 为 `#RRGGBB`，`opacity` 为 0–1，`x`、`y` 各为 −12–12 px，`blur` 为 0–32 px。 |

字体栈 `family` 可用 `system`、`serif` 或 `mono`，均来自设备已有字体。`scale` 为 0.88–1.12，`weight` 为 400–700 的整数。按钮、授权卡、报错、弹窗和菜单使用自身的尺寸及样式。

v1 的 `wallpaper.kind` 可为 `none`、`image`、`video` 或 `animated`。后三种都需要 `x`、`y`（0–100）和 `blur`（0–16 px）。`image` 使用静态 PNG 或 WebP 作为 `asset`，`video` 使用 MP4 或 WebM 并提供 WebP `poster`。`animated` 使用内置 `effect`（`starfield`、`rain-neon`、`aurora`、`embers`、`snowfall`）及 `strength`（0.1–1）。`none` 只包含 `kind`。

| `scene.*.layers[]` 字段 | 要求 |
| --- | --- |
| `id` | 必填。视图内唯一的稳定 ID，匹配 `^[a-z][a-z0-9-]{0,31}$`。调整素材或顺序时保留该 ID。 |
| `asset` | 必填。静态 PNG、静态或动态 WebP、SVG、MP4、WebM。 |
| `fit` | 必填，`cover`、`contain` 或 `none`。 |
| `x`、`y` | 必填，各为 0–100，映射到素材在图层内的位置百分比。 |
| `opacity`、`blur` | 必填，分别为 0–1 和 0–16 px。场景默认以全组不透明度呈现，图层使用各自的 `opacity`。 |
| `blend` | 选填，`normal`、`screen`、`multiply` 或 `overlay`。默认 `normal`。 |
| `focus` | 选填，原素材内的 `{x,y,width,height}` 百分比矩形。每项为 0–100，宽高必须大于 0，矩形必须在素材内。桌面按实际栏边和水平裁切余量定位，依次尽量减少窗口裁切、栏边切入和偏离原位置的距离。素材没有横向余量时保留原位置。手机及宽度不超过 650 px 的抽屉布局沿用原位置。减少动态效果时立即定位。 |
| `poster` | 仅视频层必填，静态 WebP。 |
| `still` | 选填，静态 PNG、静态 WebP 或无动画 SVG。在减少动态效果模式下优先于视频海报。 |

| `mascot` 字段 | 要求 |
| --- | --- |
| `anchor` | 必填，`composer`。挂件以最上方可见的队列、目标进度、工位等待区或输入框顶边为锚。 |
| `align` | 必填，`left`、`center` 或 `right`。 |
| `x`、`y` | 必填，像素偏移。`x` 为 −400–400（向右为正）。`y` 为 −40–40。0 表示挂件画布底边贴到锚点顶边，负值向上悬空，正值允许压住边框。下压最多 12 px，且至少保留输入框上内边距中的 2 px。 |
| `size` | 必填。`width` 为 48–240 px，`maxRatio` 为 0.1–0.4，限制其占输入框所在对话列的比例。可用空间不足时缩小，小于 48 px 或窗口窄于 720 px 时隐藏。 |
| `states` | 必填。`idle`、`working` 必须提供，`done`、`error` 选填。资源可为 PNG、WebP 或 SVG。缺少当前状态素材时使用 `idle`。完成或失败展示约 3.2 秒，手动停止或取消后回到 `idle`。切换对话按新对话重判。 |
| `still` | 选填，静态 PNG、静态 WebP 或无动画 SVG，减少动态效果时取代所有状态素材。注意透明边缘和底部对齐。 |

v2 的 `canvas`、`rail`、`card`、`code` 直接采用作者颜色。`shade` 只用于回退到 v1 壁纸时的淡化。场景共享全窗口画布。「聊天背景」开关控制对话场景的显示。有场景时，缺省表面使用 0.86 的不透明度和 8 px 的模糊。

星港在整理提案、保存新配置和导入时，以约 12 CSS px 的面积平均采样。首页和对话独立计算，左右栏、顶栏、卡片、双方消息和输入框各用自己的区域。采样涵盖常见宽高比、栏位开合后的内容范围和无壁纸底色。动态 SVG 用静态渲染结果、静帧和局部透明度估计，动态 WebP 抽取数帧，视频从海报估计。无法解码时取保守范围。

星港按合成后的亮度计算稳健范围，优先调整正文和小字颜色。范围内的目标都是 4.5∶1，必要时提高不透明度。少量超出范围的亮点可触发文字阴影，阴影不计入对比度。具有新字段的主题还会测量避让前后及过渡中的代表位置。代码块按壁纸、所属消息面板、代码块面板的次序叠加后校验 `codeText`。首页标题和链接、对话时间戳、输入区工具栏直接使用壁纸测量。宽幅明暗交错时，这些位置只调整文字颜色和阴影，仍低于 4.5∶1 的区域会显示在提案卡。

星港内部的 `backdrops` 字段由服务端生成。提案、主题包和直接保存请求提供的同名数据会被丢弃，分享包不携带计算结果。未带该字段的现有主题继续使用原有解析规则。账户页快照只保留 v1 色板及基础字段。主题包保留 `schemaVersion: 2`，工坊清单继续使用 `>=0.5.0 <1.0.0`，供当前 0.5.0 开发版和兼容的主题包使用。缺少新字段的旧主题沿用原渲染规则。较早版本导入含新字段的包时会提示配置无效，超出其原有体积限制的包会提示文件过大。

## 交稿前预览

在可用的 `/theme` 回合，`starport_theme_preview` 接受字符串参数 `draft`，内容与最终协议块相同，去掉 Markdown 围栏。预览和交稿共用字段校验、收件验证、素材整理与亮度测量。四张截图分别是两栏打开的首页与对话、两栏收起的对话与首页。使用本轮窗口的 CSS 尺寸，按 DPR 采集并将图像长边限制为 1600 像素。手机打开视图沿用抽屉行为，首页展示左栏，对话展示右栏。渲染用安装版的前端和固定示例，浏览器没有用户实例地址或令牌，网络只允许隔离页面的静态文件、固定响应和本轮整理后的素材。

每轮最多 8 次工具请求，其中最多 3 次进入浏览器预览。草稿校验失败只占请求次数。预览同时最多处理两轮，单次限时 55 秒。报告给出表面样式与对比度、焦点和素材异常。无法启动浏览器时仍返回配置与可计算的对比度。旧主题的半透明表面若未使用实测亮度，对比度报告为 `null`。截图和草稿不写入提案库，图片路径随回合清理。

| 通道 | 截图及报告 |
| --- | --- |
| Claude | 已确认模型支持图片时，用 SDK MCP 返回图片和报告。 |
| Codex | 用本轮命令桥，图片保存在已挂载的临时目录。继续原生线程时走同一命令，线程工具清单保持原样。 |
| Antigravity | ACP 通道可通过 MCP 收图。命令桥模式返回临时文件路径和报告。 |
| DeepSeek | 命令桥返回报告，已确认可看图时再返回临时文件路径。 |
| Ollama | 支持工具调用的模型可接收文字报告。 |
| 其他原生 CLI | 支持星港 MCP 工具且已确认模型可看图时可收 MCP 图片，否则取文字报告或直接交稿。 |

命令桥用 `starport_theme_preview --draft-file <本轮可读的 JSON 文件>`。预览不要求额外权限，若本机沙箱拒绝命令桥，按普通主题流程交付。纯文本模型和无法确认看图能力的模型只获得文字报告，只读回合不提供工具。完成自查后提交最终协议块，预览失败时可以直接交稿并如实说明。

## 资源限制和安全

- v2 静态 PNG、WebP 长边不超过 3840 px，最多 9,216,000 像素，每张文件不超过 8 MiB。动态 WebP 每边不超过 2560 px，最多 240 帧，累计解码像素最多 150,000,000，按画布宽 × 画布高 × 帧数计算。动态文件只接受动画和像素区块。视频沿用 v1 的校验，包括 16 MiB、3840×2160、60 秒和本地媒体轨道限制。
- SVG 不超过 1 MiB、5000 个元素和 48 层嵌套。SMIL 元素及 CSS 关键帧定义合计最多 400 个。清洗器解析严格子集，再序列化合法内容。允许常见基本图形、分组、渐变、裁切、遮罩和受限模糊。SVG 通过 `<img>` 渲染，并使用独立 CSP 和 `nosniff`。
- SVG 内部绘制引用使用 `url(#id)`，`<use href="#id">` 只能引用基本图形。禁止脚本、事件属性、外部及内嵌媒体、XML 实体与 DOCTYPE、`CDATA`、`<foreignObject>`、`<a>`、`<text>`、`<set>`、自定义命名空间和 `xlink:href`。可用 `title`、`desc` 写简短的纯文本描述。
- CSS 允许基础类型、类、ID、组合和少数结构伪类选择器。属性限几何、绘制、变换和动画相关项。规则限普通样式、`@keyframes` 和 `@media (prefers-reduced-motion: reduce|no-preference)`。不接受反斜杠转义、外部地址、`image-set()`、`expression()`、`@import` 或 `@font-face`。
- SMIL 接受 `animate`、`animateTransform`、`animateMotion`，仅允许白名单内的几何、颜色、透明度或变换动画。SVG 和主题 JSON 中不能携带可执行插件脚本。包内主题配置、保存及导出请求、本地主题缓存和 `starport-theme` 协议块均设 48 KiB 的 UTF-8 上限。
- 减少动态效果时使用 `still`，视频有海报可回退，其余素材照原样显示。只有含 SMIL 或 `@keyframes` 的 SVG 和多帧 WebP 缺少 `still` 时会收到打包警告。

### SVG 精确允许清单

- 元素为 `svg title desc defs g path rect circle ellipse line polyline polygon linearGradient radialGradient stop clipPath mask filter feGaussianBlur use style animate animateTransform animateMotion`。`filter` 只允许 `feGaussianBlur` 滤镜原语，`stdDeviation` 最多两个数值，每项绝对值不超过 32。`use` 仅能引用同一文件内的基本图形。
- SVG 结构属性为 `xmlns viewBox preserveAspectRatio id class role aria-labelledby aria-describedby d points gradientTransform gradientUnits filterUnits clipPathUnits maskUnits maskContentUnits spreadMethod offset stdDeviation href style`。适用的元素和取值仍受校验，例如 `xmlns` 仅用于根 SVG，`href` 仅接受 `use` 的 `#id`。
- SVG 绘制属性及可用于 CSS 的绘制属性为 `x y x1 y1 x2 y2 cx cy r rx ry fx fy fr width height stroke-width stroke-dashoffset opacity fill-opacity stroke-opacity stop-opacity fill stroke stop-color filter mask clip-path fill-rule clip-rule stroke-linecap stroke-linejoin stroke-dasharray stroke-miterlimit transform transform-origin transform-box visibility vector-effect`。
- CSS 另外允许 `animation animation-name animation-duration animation-delay animation-timing-function animation-direction animation-iteration-count animation-fill-mode animation-play-state`。选取元素、类或 ID 可使用组合器、逗号及 `:first-child :last-child :only-child :root :nth-child() :nth-last-child()`。允许普通规则、`@keyframes` 及 `prefers-reduced-motion` 媒体查询。
- SMIL 的通用属性为 `id from to by values dur begin end repeatDur repeatCount fill calcMode keyTimes keySplines additive accumulate`。`animate` 另收 `attributeName`，限几何、透明度、`fill stroke stop-color d points`。`animateTransform` 另收 `attributeName="transform"` 和 `type`，类型限 `translate scale rotate skewX skewY`。`animateMotion` 另收 `path rotate keyPoints`。
- 属性名区分大小写。禁止重复属性、`CDATA`、`DOCTYPE`、XML 实体、`xmlns:xlink`、`xlink:href`、`xml:base`。属性值和 `title`、`desc` 文本禁止双引号和 `< > &`。CSS 禁止转义、外链、注释和非允许的规则。清洗后会重新解析并校验字节一致性。

## 给主题作者

先完成首页和对话的底图，再用独立透明图层放亮点和动态素材。对白色光束与高对比纹理做局部构图，给中间的阅读区域留出低对比空间。把挂件各状态做成相同画布、相同底边，切换时可以保持位置稳定。为慢速设备和减少动态效果模式准备静帧。交付前在设置里实际导入，检查附件增高时的挂件和工作状态切换。

后续预留包括 token 级代码色板 `syntax`、独立聊天列装饰层 `chatColumn`，以及让 `/theme` 直接创建和编辑主题目录的入口。这些字段和流程目前尚未开放。
