<p align="center"><img src="docs/banner.jpg" alt="ComfyUI-GeN13" width="100%"></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-TW.md">繁體中文</a> · <b>简体中文</b> · <a href="README.ja.md">日本語</a></p>

# ComfyUI-GeN13

ComfyUI 自定义节点包，围绕图生视频与人像工作流设计：在大型工作流各处同步同一个数值的遥控节点、可串接的提示词切换、可遮住预览的图片节点、视频时间轴校色、可实时预览的照片级调色、人像美颜，以及 Run 按钮旁的实时资源监控。

所有节点的显示名称都以 **(GeN13)** 结尾，在画布上双击、输入 `GeN13` 就能全部列出。

## 特色

### Monitor：整台电脑的状态，一眼看完

Run 按钮旁的实时监控栏。RUN 显示正在执行的节点、耗时、整个队列的整体进度与排队数量，手机页面、API 或其他浏览器标签页提交的队列也能看到。进度依同一工作流以往的耗时估算，进度条平稳前进，不会一个节点一个节点跳；跑完保留最后的进度条；本页提交的可点一下跳到该节点。CPU、RAM、GPU、VRAM、功耗各有数值、趋势折线与用量条，出问题前先变红：RAM 与 VRAM 达 95%，GPU 核心达 83 °C。它不是节点，画布上不用放任何东西。在“设置 → GeN13 → 资源监控”可以单独显示或隐藏各格、调整刷新间隔。

<p align="center"><img src="docs/monitor.gif" alt="运行中的资源监控栏" width="100%"></p>

<p align="center"><img src="docs/monitor.png" alt="资源监控栏的深色与浅色主题" width="100%"></p>

| 显卡 | 监控能读到的项目 |
|---|---|
| NVIDIA（Windows、Linux） | 使用率、核心温度、VRAM、功耗与功耗上限，通过 NVML（`nvidia-ml-py`） |
| AMD（Linux） | 使用率、温度、VRAM、功耗与功耗上限，直接读 amdgpu 驱动，不用另外安装 |
| AMD 或 Intel（Windows） | 使用率与 VRAM，来源与任务管理器相同；Windows 不提供这两家的温度与功耗 |
| Apple 芯片、只有 CPU | RUN、CPU、RAM |

读不到的项目会自动隐藏，不会显示空格。

### Remote：设一次，到处都能控制

在每个需要同一个数值的地方，各放一个 Remote Int / Float / String / Boolean。`channel` 名称相同的节点互为分身，数值、步进与 bypass 全部同步；改任何一个，其他分身立即跟着变，子图里也一样。不用再从一个 Primitive 拉长线横跨整个工作流，也不用滚回去找那一个设置。

<p align="center"><img src="docs/remote.gif" alt="Remote 动画演示" width="80%"></p>

<p align="center"><img src="docs/remote.png" alt="Remote 节点与单一 Primitive 的比较" width="100%"></p>

### Text Switch：切换提示词，串接不限数量

直接在有标题的框里打提示词，选一框输出。多个并排用 chain 串接，框数不限；编号一路接续，由第一个或画布任何角落的 Remote Text Switch 选框。`auto next` 每次送出自动跳到下一个有内容的框，而且只有选中那一框的上游会运行。串接的每一个节点都有选号栏 ‹ #07 标题 ›，在任何一个节点选都会改整条串接，串接再长也看得到选中哪一框，‹ › 自动略过空白框。已选中的 #NN 再按一次可折叠，EXPAND ALL／COLLAPSE ALL 整条串接一起动，右键 → Clear all boxes 清空单个节点，把 chain 输出拖到空白处会自动长出下一个并连好。

<p align="center"><img src="docs/textswitch.gif" alt="Text Switch 动画演示" width="80%"></p>

<p align="center"><img src="docs/textswitch.png" alt="Text Switch 串接与 Remote Text Switch" width="100%"></p>

### 隐私图片节点：屏幕共享不怕露图

Load、Save、Preview Image Private 的节点预览可以盖上马赛克、毛玻璃、渐变、色板或纯色，按住预览图才显示原图，右键 → Open Image／Save Image 可打开或下载原文件。图片本身完全不会被改动，直播或共享屏幕都安心。

<p align="center"><img src="docs/privacy.gif" alt="隐私遮罩动画演示" width="80%"></p>

<p align="center"><img src="docs/privacy.jpg" alt="隐私遮罩样式" width="100%"></p>

### Color Match Temporal：修正图生视频的偏色

生成的视频常常越播越偏蓝或偏暖。Color Match Temporal 把每一帧拉回首帧图的色调，并沿时间轴平滑，不会闪烁。默认的 `white balance` 只修色偏、亮度照原片；它量的是画面中没动的背景，大面积白衣服或特写都骗不了它；换镜头后，每个镜头各自对齐自己的开头。最后由 `skin_anchor` 把每帧的肤色对准参考图的肤色，修正切到近景后皮肤重绘偏红的问题。

<p align="center"><img src="docs/colormatch.jpg" alt="模拟偏色经 Color Match Temporal 校正" width="100%"></p>

### Degrease：皮肤干净，五官不动

去除生成人像与视频常见的油腻感与过度细节。六种效果，每一种都从 0（关闭）到 100（全开）：去斑、磨皮、去油光、匀肤、减立体、冷白皮（脸与身体等量提亮，黄收得比红多、偏粉白，往脖子与发际自然晕开，唇色保留）。眼睛、睫毛、眉毛、嘴唇自动保护，只处理皮肤。

<p align="center"><img src="docs/degrease.jpg" alt="Degrease 从 0 到 100 的效果" width="100%"></p>

### Color Grade 与 Color Wheels：照片级调色，实时预览

**Color Grade** 是完整的照片调色面板：白平衡、色调、外观、锐化、减少杂色、暗角与颗粒，参数排列参照 Adobe Lightroom Classic：`temperature`、`tint`、`exposure`、`contrast`、`highlights`、`shadows`、`whites`、`blacks`、`texture`、`clarity`、`dehaze`、`vibrance`、`saturation` 等。0 为不动，正负两个方向都能调。每一项都拿 Lightroom Classic 的导出图实测校准，同样的数值得到同样的效果。AUTO WB、AUTO TONE 跑一次就把数值填回滑块；Alt + 点单项回默认，右键 Reset all 整个重置。

<p align="center"><img src="docs/colorgrade.jpg" alt="Color Grade 风格示例与单项滑块" width="100%"></p>

**Color Wheels** 是三区色轮调色：阴影、中间调、高光三个色轮，加上全局、混合（Blending）与平衡（Balance），同样以 Lightroom Classic 导出图校准。点外圈选色相、点内部选强度；每一区都有眼睛开关，关掉可比较，数值保留。

<p align="center"><img src="docs/colorwheels.jpg" alt="Color Wheels 风格示例、Balance 与 Blending" width="100%"></p>

**PREVIEW 实时预览**：运行过一次后，点任一个节点的 PREVIEW，旁边会打开一个钉在工作流上的预览框，拖动任何滑块都实时更新，无需重新运行。鼠标在预览图上滚轮可在框内缩放，FIT / 1:1 切换显示方式，按住 BEFORE 看原图。Color Grade 与 Color Wheels 串接时只开一个预览框、看整条串接的结果，标题栏的 GRADE / WHEELS 开关可以单看其中一个。两个节点都能处理视频（每一帧套同一组调色），也能把调色存成 `.cube` LUT。

<p align="center"><img src="docs/preview.gif" alt="PREVIEW 跟着滑块与色轮实时更新" width="100%"></p>

### 连线更快

把连线放到空白处，符合该接点的 GeN13 节点会排在搜索框与连线菜单最前面，连线也会落在该接的输入（Trigger → Counter 的 `reset`、Remote Text Switch → Text Switch 的 `select_num`）。在 Text Switch 与 Text Concatenate 上，连线放在哪一框就接到那一框，已接线的框也能直接换掉。在内置的 Load／Save／Preview Image 或 Primitive 上右键，可原地转换成 Private 或 Remote 版，设置与连线都保留。两项都可以在“设置 → GeN13 → 连线”关闭。

## 安装

**ComfyUI Manager**：搜索 `GeN13` 安装。

**手动安装**：

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/heigen13/ComfyUI-GeN13
pip install -r ComfyUI-GeN13/requirements.txt
```

重开 ComfyUI 即可。ComfyUI Manager 会一并安装唯一的额外包 `nvidia-ml-py`（NVIDIA 官方的 NVML 库，资源监控用它读取 NVIDIA 显卡的使用率、温度与功耗）。手动安装时，请用 ComfyUI 自己的 Python 执行上面那行 `pip`（便携版为 `python_embeded\python.exe -m pip`）。其余全部使用 ComfyUI 本身已有的 torch、numpy、Pillow、psutil。
选用：**Resize** 的 `nvidia_rtx_vsr` 缩放需要 `nvidia-vfx` 套件与 RTX 显卡。

**示例工作流**：Text Switch 串接、Remote 双段生图、人像美颜、视频校色四份现成工作流，在 ComfyUI 的 Templates 面板 ComfyUI-GeN13 下，或见 [`example_workflows`](example_workflows)。

## 节点一览

### 视频／色彩

| 节点 | 功能 |
|---|---|
| **Color Grade** | 照片调色：白平衡、色调、外观、锐化、减少杂色、暗角与颗粒，以 Adobe Lightroom Classic 导出图校准。实时 PREVIEW、AUTO WB / AUTO TONE，图片与视频均可，可输出 `.cube`。 |
| **Color Wheels** | 三区色轮调色：阴影、中间调、高光与全局色轮，加 Blending、Balance。与 Color Grade 共用实时 PREVIEW；图片与视频均可，可输出 `.cube`。 |
| **Color Match Temporal** | 生成视频的每一帧对齐参考图（通常是首帧），并沿时间轴平滑。`white balance` 只修色偏；`mkl`、`reinhard` 连亮度一起对齐。自动检测换镜头；`skin_anchor` 把肤色拉回参考图的肤色。可输出 `.cube` LUT。 |
| **Degrease** | 图片与视频的人像美颜：去斑、磨皮、去油光、匀肤、减立体、冷白皮，各项 0 为关闭。五官自动保护，只处理皮肤。 |
| **Remote Video** | 首帧依比例与像素量缩放，输出宽、高、秒数、FPS，以及符合 MiniMax H3、Wan 2.1 / 2.2、LTX 的合法帧数；channel 相同的分身互相同步。 |

### 图片

| 节点 | 功能 |
|---|---|
| **Load Image Private** | 节点预览可盖隐私遮罩的 Load Image，按住预览图显示原图；输出宽高，支持拖放与上传。 |
| **Save Image Private** | 保存为 PNG(8 或 16-bit)、JPG、BMP、PNG + JPG 或 WEBP(无损或有损)，可设文件名前缀、流水号位数与质量，可选择写入或移除提示词与工作流，预览同样可盖遮罩。 |
| **Preview Image Private** | 预览图片（临时、不保存到 output），预览可盖遮罩。 |
| **Load Latest Image Private** | 从文件夹依最新、最旧或文件名取图，支持文件名筛选、子文件夹与连续多张，写入中的文件自动略过；`auto next` OFF／RANDOM／NEXT 每次送出自动换图。 |
| **Load Image Orient** | 只用 Pillow 解码的简易载图，iOS 截屏不会被转向。 |
| **Load Image SD** | 加载图片并读出 A1111 / Forge 生成参数（提示词、负面提示词、种子、步数、CFG、采样器、调度器、尺寸、clip skip），在 ComfyUI 重现旧图。 |

### Latent

| 节点 | 功能 |
|---|---|
| **Resize** | 一个节点决定 latent 尺寸：创建空 latent、图片编码成 latent，或缩放既有 latent。比例、宽高、像素量三栏联动，支持 crop／resize／pad／pad_edge／stretch，对齐倍数 8～64，可同时缩放四张图与遮罩。 |

### 文字

| 节点 | 功能 |
|---|---|
| **Text Switch** | 每个节点最多 25 个可命名、可折叠的提示词框，串接后数量不限；串接每一个节点都有的选号栏 ‹ ›、`auto next` 与 `select_num`（INT 输入）可控制选框。右键 → Clear all boxes 清空。 |
| **Text Concatenate** | 在框内打字并串接，各框可开关、可独奏，空白框自动略过。 |
| **Text Replace** | 多条规则同一轮搜索替换（A↔B 一步对调）：每条可选区分大小写、全字匹配或正则表达式，实时预览，删词后自动收掉多余逗号。输出 `select`（1 = 没有替换、2 = 有替换）可接 Switch Any 切换两路。 |
| **Prompt Cache** | 把上游文字（如 LLM 写的脚本）保存为文件，之后不必加载上游模型就能重用；保留一代自动备份与不限数量的收藏。 |
| **Show Any** / **Show Any Lite** | 任何类型都能接，显示并直通输出；有剪切、复制、粘贴按钮，内容随工作流保存。Show Any 可手动编辑（MANUAL），切到 AUTO 再切回来，上游文字没变时会找回手打的内容。 |

### 工具与遥控

| 节点 | 功能 |
|---|---|
| **Remote Int / Float / String / Boolean** | `channel` 名称相同的分身互相同步（数值、步进、bypass），子图里也一样；任意一个接线，就由该上游控制整组。 |
| **Remote Text Switch** | Text Switch 遥控器，显示选中框的编号与标题，‹ › 自动略过空白框。输出 `select_num` 接 Text Switch 的 `select_num`；`auto next` 与 Text Switch 同一种 OFF／RANDOM／NEXT 开关。 |
| **Counter** | 每次送出计数，可设范围、每个数字维持几次、按钮归零、上游归零，以及每小时或每天自动归零；bypass 时停住。 |
| **Trigger** | 按下按钮或上游改变时输出新值，接 Counter 的 reset。 |
| **Number** | 一个数字同时输出 INT、FLOAT、STRING，可选小数转整数的方式。 |
| **Switch Any** | 多路选号开关，任何类型都能接，select 选几号就输出第几路；只有选中的那一路会执行，`index` 输出可让两个联动，各路可自定义名称；`auto next` OFF／RANDOM／NEXT 每次送出自动换路。 |

## 备注

- 节点说明以英文为主，附繁体中文、简体中文与日文翻译：ComfyUI 语言设为其中一种时自动切换。
- 在 ComfyUI 0.40 的经典画布（Nodes 1.0）、ComfyUI 前端 1.58 的深色与浅色主题开发与测试；图片预览也支持 Nodes 2.0。
- Remote 与 Text Switch 的图为示意图；隐私遮罩、Color Match、Degrease、Color Grade、Color Wheels 的范例都是节点实际输出，PREVIEW 动图是实际预览框逐步录制，资源监控的图是实际监控栏套上示范数值。

## 赞助

GeN13 免费使用。如果这些节点帮你省了时间，欢迎在 Ko-fi 请我喝杯咖啡。

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/gen13)

## 免责声明

GeN13 按现状提供，不附任何担保（见 GPL-3.0 第 15、16 条）。如何使用由使用者自行负责，并须遵守所在地的法律。请勿用于制作或修改违法、侵犯著作权或肖像权的内容，处理真人影像请先取得当事人同意。隐私遮罩只遮住画面上的预览，不会加密或保护图片文件本身。Adobe 与 Lightroom 是 Adobe Inc. 的商标或注册商标。GeN13 与 Adobe 无任何关联，也未获其赞助或认可；文中提到该名称，仅用于说明调色节点的校准依据。

## 授权

Copyright (C) 2026 GeN's Studio Inc.

采用 GNU General Public License v3.0（与 ComfyUI 本体相同）。可以自由使用、修改、分享，也可以用于商业案子；但若散布修改过的版本，必须同样以 GPL-3.0 公开源代码。全文见 [LICENSE](LICENSE)。

`docs/` 内的图片 © 2026 GeN's Studio Inc.
