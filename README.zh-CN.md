# BMW iDrive Apps

[English](README.md) · **简体中文**

适用于 BMW iDrive 7（MGU）的车机应用与配套工具，可通过 [MGU Store](https://github.com/robertnisipeanu/mgu-store) 安装。

## 应用

### [转向辅助](docs/turn-view-assist/README.zh-CN.md)

打开转向灯，仪表盘或中控屏会显示对应一侧的摄像头画面。你可以选择触发方向、中控窗口位置和大小，以及转向灯关闭后画面保留的时间。

需要原厂环视系统，并且能单独调取左右侧摄像头。当前版本尚未经过实车验证，仅供台架或驻车测试。

![转向辅助总览](docs/images/overview-zh-CN.png)

## 安装

1. 访问私有仓库需要先在 **Settings → Accounts** 中[授权读取仓库](https://github.com/robertnisipeanu/mgu-store#private-repositories)。
2. 在 MGU Store 中打开 **Sources → Add source**，输入 `ailbs/bmw-idrive-apps`。 选择 **Branch → main**。
3. 在商店中选择应用，核对[依赖清单](docs/development.md#mgu-store)后安装。

## 致谢

感谢 [mlurker HUD Signals](https://github.com/mlurker/bmw-idrive7-apps/tree/main/tools/mlurker-hud-signals) 对后视镜预警灯信号和读取周期的记录。

感谢 [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps/tree/410cd78f720b46b60399f57e25d50f0588dc4cda/kit/emu) 提供车机模拟器和浏览器渲染器。转向辅助在此基础上加入了转向与挡位模拟、摄像头应答和本地视频预览。模拟器仅用于开发。

感谢 [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) 提供车机界面工具包，感谢 [idrive-apps](https://github.com/robertnisipeanu/idrive-apps) 提供视频解码和仪表显示组件，也感谢 [MGU Store](https://github.com/robertnisipeanu/mgu-store) 提供应用分发平台。摄像头接入参考了 [car-apps 中的 Drive Recorder](https://github.com/IterioDev/car-apps) 和 [amn-sideview-cam](https://github.com/tiraUnderCode23/AQ_MGU/tree/main/apps/_sources/m850i-amn-idrive7-apps/native/amn-sideview-cam) 的实现。

特别感谢 IterioDev 的 [Turn View](https://github.com/IterioDev/car-apps/tree/main/apps/iteriodev_turnview)。转向辅助在核对摄像头状态、适配仪表地图尺寸和提示视频通道占用时，借鉴了这个项目的做法。

## 开源协议

应用采用 [MIT 许可证](LICENSE)，独立视频解码器采用 [GPL-3.0-or-later](native/LICENSE)。其他组件和字体的来源及许可见[第三方声明](THIRD_PARTY_NOTICES.md)。

[项目架构](docs/architecture.md) · [开发指南](docs/development.md)
