# DogSC Studio · 来源与第三方组件

本文档列出 DogSC Windows 便携版及源码仓所依赖或集成的第三方开源组件、运行时、字体策略及可选离线模型的许可边界与出处说明。

---

## 1. DogSC 核心项目

本项目是对 [DogSC](https://github.com/laogou717/dogsc) 的非官方二次开发，直接基于 [wyfirstname/dogsc-desktop](https://github.com/wyfirstname/dogsc-desktop/tree/8d422bbb122599e2ba692db89095016c210b758b) 的 Windows 移植版。感谢原作者神烦老狗、Windows 移植作者 wyfirstname 以及两项目的贡献者。

- 原版 DogSC 的 MIT 许可与原始版权声明保留在 [LICENSE.upstream](LICENSE.upstream)。
- Windows 移植版在 [package.json](https://github.com/wyfirstname/dogsc-desktop/blob/8d422bbb122599e2ba692db89095016c210b758b/package.json) 中声明 MIT 许可，作者为 DogSC Windows port contributors。
- 本仓库的修改按 [MIT](LICENSE) 发布。Swift 与 TypeScript 文件的对应关系见 [mappings.json](mappings.json)。

---

## 2. 桌面运行时与前端框架（随便携包发布）

| 组件 | 用途 | 许可证 | 项目主页 |
| --- | --- | --- | --- |
| Electron (`^33.2.0`) | 跨平台桌面容器与进程隔离 | MIT License | https://www.electronjs.org |
| Chromium / V8 / Node.js | 渲染引擎与 JS 运行时 | BSD-3-Clause / MIT（完整声明见发行目录 `LICENSES.chromium.html`） | https://www.chromium.org |
| React / ReactDOM (`^18.3.1`) | 渲染层 UI 框架 | MIT License | https://react.dev |
| Ant Design (`^5.22.2`) & `@ant-design/icons` | 中文桌面组件库与图标 | MIT License | https://ant.design |
| TypeScript / Vite / esbuild（构建期） | 编译与打包工具 | Apache-2.0 / MIT | https://vitejs.dev |

---

## 3. 内置 FFmpeg 可执行文件（`resources/ffmpeg/ffmpeg.exe`）

- **来源包**：`ffmpeg-static` (`^5.2.0`)，提供 Windows x64 静态编译二进制文件，随便携包置于 `resources/ffmpeg/ffmpeg.exe`，供音视频探测、硬件/软件录制、多轨混音、静音检测与成片导出调用。
- `ffmpeg-static` 的 npm 包标注为 GPL-3.0-or-later。此源码仓库不包含 FFmpeg 二进制文件。分发自行构建的程序前，请核对所用 FFmpeg 构建的许可证、构建选项和对应源码。
- **对应源码与构建信息**：
  - FFmpeg 上游官网与源码：https://ffmpeg.org/download.html
  - `ffmpeg-static` 构建清单与说明：https://github.com/eugeneware/ffmpeg-static
  - 完整许可证文本：https://www.gnu.org/licenses/gpl-3.0.html

---

## 4. 字体使用声明

- DogSC Windows 在界面排版、字幕烧录（F2/F4）与文字标题（C9）渲染中**直接调用目标 Windows 宿主操作系统已安装的系统字体**（如 `Microsoft YaHei UI`、`Segoe UI`、`SimHei` 等），并通过运行时 Canvas 字体可用性探测提供安全回退链。
- **DogSC 便携包不打包、不二次分发任何商业版权字体文件（`.ttf` / `.otf` / `.ttc`）**，避免字体再分发授权风险。

---

## 5. 可选本地离线 AI 模型与推理组件（未内置于便携安装包，用户按需安装至隔离目录）

为保持便携包体积轻量，本地离线语音识别（F1）与离线神经翻译（F2）模型权重**不随基础便携包分发**；用户若需完全断网的本地离线识别/翻译能力，可按需部署至项目隔离模型目录（`<dataRoot>/models/` 或 `DOGSC_MODELS_DIR`）：

| 组件 / 权重 | 用途 | 许可证 | 项目主页 |
| --- | --- | --- | --- |
| `faster-whisper` / Whisper (`tiny`) | F1 本地离线语音转字幕（CTranslate2 int8） | MIT License | https://github.com/SYSTRAN/faster-whisper |
| `CTranslate2` | 高性能 CPU/int8 神经推理引擎 | MIT License | https://github.com/OpenNMT/CTranslate2 |
| `SentencePiece` | 子词分词器 | Apache-2.0 License | https://github.com/google/sentencepiece |
| `Argos Translate` (`zh↔en` OpenNMT 模型包) | F2 本地离线中英双向神经翻译 | 请核对具体模型包及训练数据的许可 | https://github.com/argosopentech/argos-translate |

两个内置 Python 脚本使用本地模型。外部命令、Codex 和其他助手的网络行为取决于用户选择的服务与配置。
