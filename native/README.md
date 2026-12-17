# 转向辅助 · ID7 视频解码器

这是独立进程。上车时只需要 Store 工具包内的可执行文件、配置和主机已有的系统库。工具由 systemd 启动，使用 hmi_5000 身份。应用在确认相机状态后请求显示，解码器不发相机控制命令。

## 源码和许可

- main.cpp、stream.h 和 test/ 使用 GPL-3.0-or-later。许可证见本目录 LICENSE。仓库根目录的 MIT 文本不覆盖本目录。
- upstream/ 中的原样文件来自 [idrive-apps 的 waze-on-cluster@0.16.7 标签](https://github.com/robertnisipeanu/idrive-apps/tree/waze-on-cluster%400.16.7/native)。本次使用的 GitHub 源码压缩包 SHA-256 为 `d9aa5148850f6d5cafb28c0123a7cfcb59f750733ab945c0b6c4056a10fc7322`。
- upstream/src/ 内的 log.* 来自 cluster-render/src，frame_clock.h、yuv_atlas.* 来自 cluster-render/kit，其他文件来自 waze-on-cluster/src。upstream/abi 和 upstream/test 取自 waze-on-cluster 的对应目录。
- 保留各文件的版权声明和许可证，包括 Robert Nisipeanu、mlurker@gmail.com、Intel 的声明。工具中的 decoder-licenses.txt 汇总 GPL、MPL、Intel、Zig 和 LLVM 运行库文本。发布二进制文件时应在同一版本提供本目录完整对应源码和构建步骤。

## 构建和验证

在项目根目录执行。宿主测试需要 C++14 编译器、Make 和 Node。交叉编译使用 Zig 0.13.0 和 Python 的 pyelftools 0.32。可通过 ZIG 环境变量指定编译器路径。

```sh
npm run test:native
make -C native target
make -C native package
npm test
```

- 宿主测试使用模拟的 AVB 接收库、模拟 Intel Media SDK 和真实 Unix 套接字，覆盖旧请求、解码延迟、画面不变以及切换显示位置。没有使用实车图像。
- target 生成 dist/native/turn-view-assist-decoder 并校验 ELF 架构、动态库、glibc 版本和主机专用符号。构建时从上游符号表生成仅供链接的库，不能打包进工具。目标为 Linux x86-64、glibc 2.27。静态检查无法证明目标固件能加载和运行程序。
- package 通过校验后将程序放在 tools/turn-view-assist-service/，与该目录的 component.json 一同发布。车机无需编译 C++。更新编译器或上游时需同步核对许可文本。

## 数据路径与限制

decoder.conf 指定 AVB_STREAM 和 DRM_DEVICE。前者选车内视频流，后者选硬件解码设备。解码器接收 RTP 封装的 H.264 包，按请求独立组帧。打灯且摄像头空闲时，先初始化解码器并开始收包，再请求对应视角。等待确认时连续解码，保留序列参数集和参考帧，不向屏幕发送图像。需在台架核对封装、参数集频率、首帧延迟和解码性能。

私有套接字是 /run/turn-view-assist/frames.sock。解码器接入后发出四字节 ASCII 标记 SC02。桥接进程以小端 32 位整数发送命令。负数表示预接收，解码器初始化并开启收包后原样返回该负数，不附带图像。收到同一编号的正数时继续解码并允许显示，切换编号则重新初始化。0 表示停止。每帧以相同的请求编号开始，后接 1088 × 408 的亮度平面和左右并排的两个半分辨率色度平面，共 665856 字节图像数据。

编号只标记本地接收时段。切换时清空解包器和解码器，丢弃旧请求包和旧请求帧。解码器和桥接进程均从允许显示时开始计时，前 120 毫秒丢弃过渡画面。解码器按输入包到达时间过滤积压数据，并在硬件提供时间戳时过滤延迟输出。若保护期结束前已收到序列参数集，且输出帧缺少有效时间戳，则丢弃该帧，在保护期结束后重置解包器和解码器一次，等待新的序列参数及可解码画面。此时首帧可能变慢，显示超时仍为 3 秒。未解析相机写入视频的 SEI 附加信息。如果相机在新请求开始后仍传旧侧画面，本地编号无法识别。需先用带有已知左右标志的台架数据核对每帧来源。未经验证不应在行驶中使用。
