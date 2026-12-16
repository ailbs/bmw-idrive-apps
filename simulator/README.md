# 转向辅助模拟器

在项目根目录运行 `npm run simulator`，用支持 WebGL 2 的浏览器打开 [本地预览](http://127.0.0.1:8078)。使用 Node.js 22.4 或更新版本、npm 和 Python 3。无需安装 npm 依赖、BMW SDK 或 Docker。

- 右侧点「左转」或「右转」，观察中控画面。首次运行预设为开启侧摄、左上角、双侧触发、关灯后延迟两秒。模拟器单独保存设置。
- 在「设置」中开启「盲区预警」，模拟左转或右转，再在右侧调整两侧后视镜灯。只有画面同侧的灯会触发琥珀色光带。试试常亮、闪烁和无效值，确认视频持续播放。模拟器使用合成信号，不验证车辆诊断权限。
- 点「双闪」或「倒挡」检查画面收起。点「关灯」退出倒挡。
- 在应用设置中改选仪表盘，观察右侧的模拟地图区域。它只展示路由和裁切，无法验证原厂羽化与 BC 切换。
- 可分别选择左右视频。浏览器在本地静音循环播放，画面等比居中裁切。文件不会上传，刷新后需重新选择。
- 在设置中滚动，点 Home 再点 Open app 验证菜单记忆。Restart 会重启应用进程。
- `npm run simulator -- --lang en --port 8090` 可切换应用语言和端口。语言参数只作用于车机应用。按 Ctrl+C 停止。
- `npm run test:simulator` 自动使用临时目录和空闲端口，不改变手动测试的设置。

## 代码边界

| 目录或文件 | 职责 |
| --- | --- |
| `stage.py` | 调用项目的离线构建流程，输出到 `.local/dist/`，和车机构建隔离 |
| `kit/tools/` | 本机 HTTP 服务、渲染协议、车机界面和信号接口模拟 |
| `turn-view.js` | 模拟转向信号、挡位、摄像头应答和帧到达，复用应用后台逻辑、Route 和 centreLayout |
| `kit/emu/web/side-view.js` | 浏览器测试图和本地视频预览 |
| `kit/emu/wasm/`、`kit/renderd/` | 上游渲染模块的对应源码、重建脚本和许可 |

本目录仅用于开发。应用和视频服务无需调用模拟器。设置保存在 `.local/settings/`，不随仓库提交。模拟器不访问车辆，不执行原生视频解码。真实摄像头、视频延迟和原厂显示行为仍需台架或实车验证。

## 致谢

模拟器基于 [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps/tree/410cd78f720b46b60399f57e25d50f0588dc4cda/kit/emu) 的车机模拟工具和 WebGL 渲染器开发。相关源码和许可证见[第三方声明](../THIRD_PARTY_NOTICES.md)。如需重建 WebAssembly 模块，在本目录执行 `bash kit/emu/wasm/build.sh`，需要 Docker。
