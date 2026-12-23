# DogSC Studio

**Windows 录屏与剪辑工具，基于 [神烦老狗的 DogSC](https://github.com/laogou717/dogsc) 和 [wyfirstname 的 Windows 移植版](https://github.com/wyfirstname/dogsc-desktop) 二次开发。** 本项目由社区独立维护，属于非官方版本。

录制一次操作演示，剪掉停顿，放大关键步骤，加上字幕，最后导出视频或 GIF。也可以直接导入已有素材开始剪辑。

![DogSC Studio 首页，包含开始录制、导入视频、素材库和最近工程](docs/studio.png)

## 可以做什么

| 工作环节 | 功能 |
| --- | --- |
| 录制 | 全屏、窗口、区域及摄像头模式，系统声音和麦克风分轨，暂停、标记和异常中断恢复 |
| 剪辑 | 多素材拼接、分割、裁切、波纹删除、定格、变速、画中画与撤销 |
| 演示 | 光标跟随、局部放大、镜头运动、转场、箭头标注与隐私遮挡 |
| 字幕 | 导入和导出 SRT，可选本地语音识别、中英翻译及 Windows 语音合成 |
| 导出 | MP4、GIF、M4A、PNG 单帧与批量导出，可选硬件编码 |
| 辅助编辑 | 可选 Codex、Antigravity 命令适配器和本地 MCP 服务，先预览建议，再决定是否应用 |

摄像头、音频设备和硬件编码的可用性取决于本机设备与驱动。处理敏感内容时，先用短片确认录制范围，导出后再逐段检查遮挡。

## 从源码运行

面向 Windows x64。开发环境使用 Node.js 24、pnpm 11 和 Git。首次安装需要联网获取依赖、Electron 和 FFmpeg。

```powershell
git clone https://github.com/Latina-collab/dogsc-studio.git
cd dogsc-studio
pnpm install --frozen-lockfile
pnpm run dev:electron
```

只编译应用可运行 `pnpm run build`。生成 Windows 便携版可运行 `pnpm run dist`。

打包产物位于 `release/`。启动目录版请保留整个 `win-unpacked` 目录，双击其中的 `DogSC.exe`。单文件版名称以 `-portable.exe` 结尾。应用内沿用 DogSC 名称。

## 存储与可选功能

录制、工程、素材、导出和缓存默认位于 `%USERPROFILE%\Videos\DogSC Studio`。可以在首页的「存储」中调整各类目录，也可以在启动前设置 `DOGSC_DATA_DIR` 指定数据根目录。

基础录制、剪辑和导出无需 AI 账号。源码仓库不含模型、Python 环境或账号凭据。

- **离线字幕和翻译**使用数据根目录下的 `models` 文件夹，也可以用 `DOGSC_MODELS_DIR` 指向其他位置。程序查找该目录中的 `.venv\Scripts\python.exe`、`asr\faster-whisper-tiny` 和 `argos-packages`。语音识别脚本依赖 faster-whisper 和 NumPy，翻译脚本依赖 CTranslate2、SentencePiece 及相应方向的 Argos 模型包。
- **外部助手**在「字幕与 AI」中配置。发送请求时，提示词、工程摘要或所选字幕及时间码可能交给外部服务。请确认内容适合分享，并只配置可信的本地命令。
- **本地 MCP** 可在助手面板按需开启。只在可信环境使用，结束后可在同一面板关闭。

## 验证

下面的命令检查工程模型、剪辑逻辑、存储与合成媒体导出。请先完成构建。

```powershell
pnpm run verify:model
pnpm run verify:editing
pnpm run verify:batch1
node --test scripts/verify-stage1-storage.mjs
$env:DOGSC_FFMPEG = (Resolve-Path .\node_modules\ffmpeg-static\ffmpeg.exe).Path
pnpm run verify:windows
```

`scripts/` 还包含单独的设备与界面测试。部分脚本会采集屏幕或音频，请在无敏感内容的测试环境中按需运行。

## 项目来源与致谢

1. [laogou717/dogsc](https://github.com/laogou717/dogsc) · 神烦老狗开发的 macOS 原版，提供了录制、剪辑与运镜设计。
2. [wyfirstname/dogsc-desktop](https://github.com/wyfirstname/dogsc-desktop/tree/8d422bbb122599e2ba692db89095016c210b758b) · 本仓库直接采用的 Windows 移植基础，以 Electron、React 和 TypeScript 实现。
3. **DogSC Studio** · 在上述工作上重新设计首页和剪辑界面，扩展多轨编辑、字幕与辅助编辑，改进工程恢复、隐私遮挡和导出取消保护。

感谢两位作者和所有上游贡献者。源码采用 [MIT 许可](LICENSE)，保留 [DogSC 原始版权与许可](LICENSE.upstream)。第三方依赖、FFmpeg 与可选模型的说明见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。
