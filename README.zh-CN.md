# BMW iDrive Apps

[English](README.md) · **简体中文**

适用于 BMW iDrive 7（MGU）的车机应用与配套工具，可通过 [MGU Store](https://github.com/robertnisipeanu/mgu-store) 安装。

## 应用

### [转向辅助](docs/turn-view-assist/README.zh-CN.md)

打转向灯时，仪表盘或中控屏会自动显示左后方或右后方的路况。车旁和车后的景象连在同一幅画面里。转向灯关闭后，画面默认再显示 2 秒，也可以设成立即收起。

需要兼容的 BMW 原厂环视系统。**这个版本还没有经过实车验证，仅供驻车或台架测试。** 请先[停车核对左右画面](docs/turn-view-assist/README.zh-CN.md#驻车核对左右画面)。

![转向辅助总览（软件预览）](docs/images/overview-zh-CN.png)

## 安装

1. 如果仓库是私有的，请先在 **Settings → Accounts** 中[授权读取仓库](https://github.com/robertnisipeanu/mgu-store#private-repositories)。
2. 在 MGU Store 中打开 **Sources → Add source**，输入 `ailbs/bmw-idrive-apps`。选择 **Branch → main**。
3. 在商店中选择应用，核对[依赖清单](docs/development.md#mgu-store)后安装。

## 致谢

- [mlurker HUD Signals](https://github.com/mlurker/bmw-idrive7-apps/tree/main/tools/mlurker-hud-signals) 记录了后视镜预警灯的信号和读取周期。
- [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps/tree/410cd78f720b46b60399f57e25d50f0588dc4cda/kit/emu) 提供了车机模拟器和浏览器渲染器。我们在此基础上加入了转向、挡位和摄像头应答模拟，以及本地视频预览。这些工具只用于开发。
- [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) 提供了车机界面工具包，[idrive-apps](https://github.com/robertnisipeanu/idrive-apps) 提供了视频解码和仪表显示组件，[MGU Store](https://github.com/robertnisipeanu/mgu-store) 负责分发应用。
- 摄像头接入参考了 [car-apps 中的 Drive Recorder](https://github.com/IterioDev/car-apps) 和 [amn-sideview-cam](https://github.com/tiraUnderCode23/AQ_MGU/tree/main/apps/_sources/m850i-amn-idrive7-apps/native/amn-sideview-cam) 的实现。
- 特别感谢 IterioDev 的 [Turn View](https://github.com/IterioDev/car-apps/tree/main/apps/iteriodev_turnview)。我们借鉴了它检查摄像头状态、适配仪表地图尺寸和提示视频通道占用的做法。

## 开源协议

应用采用 [MIT 许可证](LICENSE)，独立视频解码器采用 [GPL-3.0-or-later](native/LICENSE)。其他组件和字体的来源及许可见[第三方声明](THIRD_PARTY_NOTICES.md)。

[项目架构](docs/architecture.md) · [开发指南](docs/development.md)
