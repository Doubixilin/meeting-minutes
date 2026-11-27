# 第三方组件和模型的声明

“会议纪要”自己的代码以 MIT 许可证发布（见 [LICENSE](LICENSE)）。
应用运行时用到下面这些第三方的程序和模型。它们不在源码仓库里（由 `npm install` 和 `npm run models` 下载），但会被打进 **Windows 安装包**随应用一起分发，各自适用自己的许可条款。许可全文在 [licenses/](licenses/) 目录，安装后也在应用的 `resources` 文件夹里。

这份声明是按各项目公开的许可信息整理的（核对日期：2026-11-27），不构成法律意见。

## 语音模型

| 模型 | 用途 | 来源 | 许可 |
|---|---|---|---|
| Fun-ASR-Nano（Fun-ASR-Nano-2512，int8） | 高精度转文字 | [FunAudioLLM/Fun-ASR-Nano-2512](https://huggingface.co/FunAudioLLM/Fun-ASR-Nano-2512)，由 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 转换成 ONNX 格式 | Apache License 2.0 |
| Qwen3-0.6B 的分词文件 | Fun-ASR-Nano 的一部分 | [Qwen/Qwen3-0.6B](https://huggingface.co/Qwen/Qwen3-0.6B) | Apache License 2.0 |
| SenseVoice Small（int8） | 快速转文字、录音时的半句预览 | [FunAudioLLM/SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)，由 sherpa-onnx 转换成 ONNX 格式 | FunASR Model Open Source License Agreement 1.1（模型页面在不同站点另标有 Apache License 2.0，这里按要求更多的一份处理） |
| CT-Transformer 标点模型（中英，vocab272727，int8） | 补标点 | [iic/punc_ct-transformer_zh-cn-common-vocab272727-pytorch](https://modelscope.cn/models/iic/punc_ct-transformer_zh-cn-common-vocab272727-pytorch)，由 sherpa-onnx 转换成 ONNX 格式 | Apache License 2.0 |
| 3D-Speaker ERes2Net-Base（中文，16k） | 声纹：区分和识别说话人 | [iic/speech_eres2net_base_sv_zh-cn_3dspeaker_16k](https://www.modelscope.cn/models/iic/speech_eres2net_base_sv_zh-cn_3dspeaker_16k)，[3D-Speaker](https://github.com/modelscope/3D-Speaker) | Apache License 2.0 |
| Silero VAD | 断句 | [snakers4/silero-vad](https://github.com/snakers4/silero-vad) | MIT，Copyright (c) 2020-present Silero Team |

上面的模型都**没有改动**，只是把原始模型转换成了 ONNX 格式并做了 int8 量化（转换和量化由 sherpa-onnx 项目完成，本项目直接使用它发布的文件）。SenseVoice、Fun-ASR、CT-Transformer、3D-Speaker 由阿里巴巴达摩院 / 通义实验室的团队发布，模型名称保持原样。

## 文字识别模型

| 模型 | 用途 | 来源 | 许可 |
|---|---|---|---|
| PP-OCRv5 mobile 文字检测模型 | 找出截图上每一行字的位置 | [PaddlePaddle/PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR)，由 [RapidOCR](https://github.com/RapidAI/RapidOCR) 转换成 ONNX 格式（v3.4.0） | Apache License 2.0 |
| PP-OCRv5 mobile 文字识别模型和字表 | 认出每一行是什么字 | 同上 | Apache License 2.0 |

这两个文字识别模型同样**没有改动**，由 RapidOCR 项目从 PaddleOCR 发布的原始模型转换成 ONNX 格式，本项目直接使用它发布的文件。PP-OCRv5 由百度飞桨（PaddlePaddle）团队发布。

## 程序和运行库

| 组件 | 用途 | 来源 | 许可 |
|---|---|---|---|
| sherpa-onnx | 在本机运行上面的模型 | [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | Apache License 2.0 |
| ONNX Runtime | sherpa-onnx 依赖的推理库；文字识别另用一份（npm 包 onnxruntime-node） | [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime) | MIT，Copyright (c) Microsoft Corporation |
| FFmpeg 6.1.1（Windows，gyan.dev 的 essentials 构建） | 解码导入的音视频、压缩录音、整理录屏、从视频里截图 | 经 [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) 取得；构建来自 [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) | GNU GPL v3 或更新版本 |
| Electron（含 Chromium、Node.js） | 应用的运行框架 | [electron/electron](https://github.com/electron/electron) | MIT；Chromium 等组件的许可见安装目录里的 `LICENSES.chromium.html` |

### 关于 FFmpeg

- FFmpeg 是一个独立的可执行文件，“会议纪要”通过命令行调用它，两者没有链接在一起。
- 它的许可全文在安装目录的 `resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg.exe.LICENSE`。
- 对应的源代码：<https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz>。这个构建启用的选项可以运行 `ffmpeg.exe -version` 查看，构建说明见 <https://www.gyan.dev/ffmpeg/builds/>。
- **macOS 版没有发布安装包**：ffmpeg-static 给 Apple 芯片下载的那个 FFmpeg 构建启用了 `--enable-nonfree`，它自己声明不可再分发。在 Mac 上请从源码运行或自己打包（那样 FFmpeg 是你自己下载、自己使用的）。

## 写纪要用的 AI 工具

Kimi Code、ZCode、DeepSeek Harness、Codex、Claude Code、opencode、Ollama 等都**不随应用分发**。应用只是调用你电脑上已经安装的工具，使用它们须遵守各自的服务条款。
