# 转向辅助 · Turn View Assist

[English](README.md) · **简体中文**

转向辅助让你在 BMW iDrive 7 的仪表盘或中控屏上查看车身两侧的实时画面。打左转向灯，屏幕显示左侧画面。打右转向灯，画面随之切到右侧。

![总览，当前选择仪表盘](docs/images/overview-zh-CN.png)

> **测试版** · 目前尚未经过实车验证，仅供台架或驻车测试。本文图片均为软件预览。

## 选好画面显示的位置

在「总览」点按「显示位置」，选项会在下方展开。点选后自动保存，点列表外可取消。选择「仪表盘」，画面会等比例铺满仪表中央的地图区域。以 1088 × 480 的地图区域为例，左右各裁去约 7.5%。选择「中控屏」后，可在「设置 → 中控画面位置」选择左上角或右上角。左右转向只切换摄像头，窗口位置保持不变。一次只在一块屏幕上显示。

「显示侧面摄像头」默认关闭。首次开启时，请保持驻车，分别打左、右转向灯，对照车外实物核对两侧画面。如果画面停滞、方向不符或遮挡车辆提示，请关闭此功能。

| 设置 | 可选项 | 默认值 |
| --- | --- | --- |
| 显示位置 | 仪表盘、中控屏 | 仪表盘 |
| 中控画面位置（仅中控屏） | 左上角、右上角 | 左上角 |
| 触发方向 | 左右两侧、仅左侧、仅右侧 | 左右两侧 |
| 转向灯关闭后延迟收起 | 立即收起，或延迟 1、2、3 秒 | 立即收起 |
| 盲区预警 | 开启或关闭 | 关闭 |

开启后，画面同侧边缘的琥珀色光带会随后视镜预警灯常亮或闪烁。此功能需要原厂变道警告和兼容的诊断接口。信号不可用时也不会显示光带，请始终观察后视镜。

点按「显示侧面摄像头」整行即可切换开关，方框内打勾表示已开启。显示位置、触发方向和收起延迟都在当前页展开。红色高亮跟随旋钮移动，实心圆点表示已保存的选项。按下旋钮确认，向左拨动或点列表外取消。

全屏设置页左侧列出设置项，右侧说明当前设置的效果。点按顶部的「总览」或「关于」即可切换页面。设置历史和日志二维码页保留「返回」。

在列表第一行向上拨动旋钮可回到顶部菜单。转动选择「总览」「设置」或「关于」，按下打开。

界面跟随车机语言，支持简体中文和英文，其他语言默认显示英文。

延迟收起只会延长当前实时画面的显示时间。反向打灯、开启双闪或挂入倒挡时，延迟会立即结束。应用不录制视频。

<details>
<summary>查看设置和关于页面</summary>

![设置](docs/images/settings-zh-CN.png)
![关于](docs/images/about-zh-CN.png)

</details>

## 适用车型与安装

需要搭载 BMW iDrive 7 MGU 和原厂环视系统的车辆，且车机能单独调出左、右摄像头画面。只有前后摄像头的车辆不适用。

使用仪表盘时，请将车机的「组合仪表 → 中央显示区域」设为「地图视图」。仪表读数还可能遮住部分画面，请在驻车时对照实物检查两侧边缘。

摄像头确认视角后，如果 3 秒内没有显示画面，或画面中断后 3 秒内没有恢复，应用会释放摄像头。视频服务重连不会重新计时。关闭转向灯后再次打灯即可重试。

如果总览提示「仪表视频通道已占满」，请检查其他应用是否正在使用仪表视频。比如 Waze on cluster 同时在仪表和抬头显示器上显示地图时，可以改成仅在抬头显示器上显示。转向灯仍亮且视频流持续时，转向辅助每 5 秒重试一次。也可以把转向辅助切换到中控屏。

应用通过 [MGU Store](https://github.com/robertnisipeanu/mgu-store) 安装。软件源提供可用版本后，在商店中选择「转向辅助」，核对依赖后安装。配套视频服务已包含解码器。即使只使用一块屏幕，也需要安装仪表和中控两套显示服务。详见[依赖清单和构建说明](docs/development.md)。

## 本地体验

在项目根目录运行 `npm run simulator`，打开[本地模拟器](http://127.0.0.1:8078)，即可测试转向触发、画面位置和延迟收起，也可以载入本地视频。详见[模拟器说明](simulator/)。

## 致谢

感谢 [mlurker HUD Signals](https://github.com/mlurker/bmw-idrive7-apps/tree/main/tools/mlurker-hud-signals) 对后视镜预警灯信号和读取周期的记录。

感谢 [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps/tree/410cd78f720b46b60399f57e25d50f0588dc4cda/kit/emu) 提供车机模拟器和浏览器渲染器。转向辅助在此基础上加入了转向与挡位模拟、摄像头应答和本地视频预览。模拟器仅用于开发。

感谢 [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) 提供车机界面工具包，感谢 [idrive-apps](https://github.com/robertnisipeanu/idrive-apps) 提供视频解码和仪表显示组件，也感谢 [MGU Store](https://github.com/robertnisipeanu/mgu-store) 提供应用分发平台。摄像头接入参考了 [car-apps 中的 Drive Recorder](https://github.com/IterioDev/car-apps) 和 [amn-sideview-cam](https://github.com/tiraUnderCode23/AQ_MGU/tree/main/apps/_sources/m850i-amn-idrive7-apps/native/amn-sideview-cam) 的实现。

特别感谢 IterioDev 的 [Turn View](https://github.com/IterioDev/car-apps/tree/main/apps/iteriodev_turnview)。转向辅助在核对摄像头状态、适配仪表地图尺寸和提示视频通道占用时，借鉴了这个项目的做法。

## 开源协议

应用采用 [MIT 许可证](LICENSE)，独立视频解码器采用 [GPL-3.0-or-later](native/LICENSE)。其他组件和字体的来源及许可见[第三方声明](THIRD_PARTY_NOTICES.md)。

[项目架构](docs/architecture.md) · [开发指南](docs/development.md)
