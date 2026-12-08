# WebUSB SDR 测试台

在浏览器中授权接收机、初始化、调谐，并读取 4 个短数据块。页面显示 USB ID、采样率、字节数、读取耗时、原始十六进制字节、波形以及逐步诊断日志。

## 本地运行

在项目目录启动静态文件服务器。以下命令使用 Python 3：

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

用桌面 Chrome 或 Edge 打开 [http://localhost:8000](http://localhost:8000)。插入设备，点击 **选择设备并采样**，在浏览器弹窗中选中接收机。默认调谐频率为 100 MHz。读到数据后会自动停止接收并关闭 USB 设备。可将 `index.html`、`app.mjs` 和 `sdr.mjs` 一起放在任意 HTTPS 静态服务器上，`.mjs` 文件需以 JavaScript MIME 类型提供。页面无需构建或后端。

## 设备与数据格式

| 设备 | USB VID:PID | 预览数据 |
| --- | --- | --- |
| RTL-SDR（RTL2832U，R820 / R828 / R860 系列调谐器） | `0BDA:2832`、`0BDA:2838` | 无符号 8 位 I/Q，约 1.024 MS/s |
| HackRF One | `1D50:6089` | 有符号 8 位 I/Q，8 MS/s，仅接收 |
| Airspy R2 / Mini | `1D50:60A1` | 12 位实数 ADC，16 位小端容器，优先选最低的固件采样率档位 |

RTL-SDR 初始化使用 [Web RTL-SDR 3.0.7](https://www.npmjs.com/package/@jtarrio/webrtlsdr/v/3.0.7)，在选中设备后从 jsDelivr 加载。HackRF One 和 Airspy R2 / Mini 的接收流程参考 [libhackrf](https://github.com/greatscottgadgets/hackrf/blob/main/host/libhackrf/src/hackrf.c) 和 [libairspy](https://github.com/airspy/airspyone_host/blob/master/libairspy/src/airspy.c)，本地脚本即可运行。Airspy HF+ 系列使用另一套 USB 协议，当前页面仅支持表中列出的 USB 设备。

## 根据失败步骤排查

- **WebUSB 不可用**。使用支持 WebUSB 的桌面浏览器，在 `localhost` 或 HTTPS 下直接打开页面。[Chrome WebUSB 文档](https://developer.chrome.com/docs/capabilities/usb)
- **设备列表为空或 USB 接口占用失败**。确认设备型号和 USB ID，关闭 SDR 软件和其他正在访问设备的标签页。Windows 上检查是否绑定 WinUSB。RTL-SDR 通常需要为 `Bulk-In, Interface 0` 绑定 WinUSB。更改驱动前核对设备名称和 USB ID。[Chrome 的 Windows 驱动说明](https://developer.chrome.com/docs/capabilities/build-for-webusb) · [RTL-SDR WinUSB 配置示例](https://github.com/krakenrf/krakensdr_suite/blob/main/WINDOWS.md)
- **RTL-SDR 驱动加载失败**。检查浏览器能否访问 `cdn.jsdelivr.net`。
- **已授权但读取失败**。查看日志中第一个失败步骤。若已进入接收模式，可重新插拔设备，换一个直连 USB 口后重试。

短采样成功表示浏览器读到了接收机的 USB 样本。可接上天线再测试。页面的读取耗时只针对本次批量读取，持续吞吐量需要更长的测试。

## 自动检查

```powershell
node --test
```

测试使用模拟 WebUSB 设备，覆盖三种设备的数据格式和读失败时的清理行为。实物验证时，分别选择各设备，确认日志读到了非空的 Bulk IN 数据并释放设备。
