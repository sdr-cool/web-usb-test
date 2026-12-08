const rtlDriverUrl = 'https://cdn.jsdelivr.net/npm/@jtarrio/webrtlsdr@3.0.7/dist/rtlsdr.js';
const blockSize = 65_536;
const blockCount = 4;

const profiles = [
  { vendorId: 0x0bda, productId: 0x2832, name: 'RTL-SDR', format: 'u8' },
  { vendorId: 0x0bda, productId: 0x2838, name: 'RTL-SDR', format: 'u8' },
  { vendorId: 0x1d50, productId: 0x6089, name: 'HackRF One', format: 's8' },
  { vendorId: 0x1d50, productId: 0x60a1, name: 'Airspy R2 / Mini', format: 'adc' },
];

export const filters = profiles.map(({ vendorId, productId }) => ({ vendorId, productId }));

function withTimeout(promise, milliseconds, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function setup(request, value, index) {
  return { requestType: 'vendor', recipient: 'device', request, value, index };
}

async function controlOut(usb, request, value = 0, index = 0, data) {
  const result = await usb.controlTransferOut(setup(request, value, index), data);
  if (result.status !== 'ok' || result.bytesWritten !== (data?.byteLength ?? 0)) {
    throw new Error(`Vendor OUT ${request}：${result.status}，写入 ${result.bytesWritten} 字节`);
  }
}

async function controlIn(usb, request, index, length) {
  const result = await usb.controlTransferIn(setup(request, 0, index), length);
  if (result.status !== 'ok' || result.data?.byteLength !== length) {
    throw new Error(`Vendor IN ${request}：${result.status}，读到 ${result.data?.byteLength ?? 0} 字节`);
  }
  return result.data;
}

function uint32s(...values) {
  const data = new Uint8Array(values.length * 4);
  const view = new DataView(data.buffer);
  values.forEach((value, index) => view.setUint32(index * 4, value, true));
  return data;
}

async function configureHackRf(usb, frequency) {
  const sampleRate = 8_000_000;
  const bandwidth = 6_000_000;
  await controlOut(usb, 6, 0, 0, uint32s(sampleRate, 1));
  await controlOut(usb, 7, bandwidth & 0xffff, bandwidth >>> 16);
  await controlOut(usb, 16, 0, 0, uint32s(Math.floor(frequency / 1e6), frequency % 1e6));
  for (const [request, gain] of [[19, 16], [20, 16]]) {
    const reply = await controlIn(usb, request, gain, 1);
    if (!reply.getUint8(0)) throw new Error(`HackRF 拒绝设置接收增益（请求 ${request}）`);
  }
  return sampleRate;
}

async function configureAirspy(usb, frequency, onStep) {
  let rates;
  try {
    const count = (await controlIn(usb, 25, 0, 4)).getUint32(0, true);
    if (count < 1 || count > 32) throw new Error(`无效采样率数量 ${count}`);
    const list = await controlIn(usb, 25, count, count * 4);
    rates = Array.from({ length: count }, (_, index) => list.getUint32(index * 4, true));
    if (rates.some(rate => rate === 0)) throw new Error('固件返回了无效的采样率');
  } catch (error) {
    onStep(`采样率查询失败，尝试旧版 Airspy 固件的默认档位 0。${error.message}`);
  }
  const rateIndex = rates ? rates.indexOf(Math.min(...rates)) : 0;
  await usb.clearHalt('in', 1);
  await controlIn(usb, 12, rateIndex, 1);
  await controlIn(usb, 26, 0, 1);
  await controlOut(usb, 13, 0, 0, uint32s(frequency));
  await usb.clearHalt('in', 1);
  // The firmware advertises complex rates. The bulk endpoint delivers real ADC samples.
  return rates ? rates[rateIndex] * 2 : null;
}

function previewSamples(data, format) {
  const length = Math.min(256, data.byteLength / 2);
  if (format === 'adc') {
    const adc = Array.from({ length }, (_, i) => data.getUint16(2 * i, true));
    return { labels: ['ADC'], channels: [adc], format: '12 位实数 ADC（16 位小端容器）' };
  }
  const read = format === 'u8' ? index => data.getUint8(index) : index => data.getInt8(index);
  const i = Array.from({ length }, (_, index) => read(2 * index));
  const q = Array.from({ length }, (_, index) => read(2 * index + 1));
  const unsigned = format === 'u8';
  return { labels: ['I', 'Q'], channels: [i, q],
    format: unsigned ? '8 位无符号 I/Q' : '8 位有符号 I/Q' };
}

export async function capture(usb, frequency, { onStep = () => {}, loadRtl = () => import(rtlDriverUrl) } = {}) {
  const profile = profiles.find(item => usb.vendorId === item.vendorId && usb.productId === item.productId);
  if (!profile) throw new Error('此设备的 USB ID 不在支持列表内');
  const isRtl = profile.format === 'u8';
  const isHackRf = profile.format === 's8';
  const [minimum, maximum] = isHackRf ? [1, 6000] : [24, 1700];
  if (!Number.isInteger(frequency) || frequency < minimum * 1e6 || frequency > maximum * 1e6) {
    throw new Error(`${profile.name} 的测试频率范围为 ${minimum}–${maximum} MHz`);
  }

  let rtl;
  let stopReceiver = false;
  let sampleRate;
  let stage = '';
  const begin = (message) => { stage = message; onStep(message); };
  try {
    let rtlModule;
    if (isRtl) {
      begin('加载 RTL-SDR 驱动（jsDelivr）');
      rtlModule = await withTimeout(loadRtl(), 10_000, '等待 CDN 超时');
    }
    begin('打开 USB 设备');
    await usb.open();
    if (usb.configuration?.configurationValue !== 1) await usb.selectConfiguration(1);

    begin(isRtl ? '占用 USB 接口 0，初始化 RTL2832U 和调谐器' : '占用 USB 接口 0');
    if (isRtl) {
      rtl = await rtlModule.RTL2832U.open(usb);
      begin('设置采样率、调谐并重置采样缓冲');
      sampleRate = await rtl.setSampleRate(1_024_000);
      frequency = await rtl.setCenterFrequency(frequency);
      await rtl.resetBuffer();
    } else {
      await usb.claimInterface(0);
      begin('设置空闲模式、采样率和调谐频率');
      await controlOut(usb, 1, 0);
      sampleRate = isHackRf ? await configureHackRf(usb, frequency) : await configureAirspy(usb, frequency, onStep);
      begin('切换到接收模式（RX）');
      stopReceiver = true;
      await controlOut(usb, 1, 1);
    }

    begin('读取 USB Bulk IN 端点 0x81');
    const started = performance.now();
    let bytes = 0;
    let firstBlock;
    for (let i = 0; i < blockCount; i++) {
      const { status, data } = await withTimeout(usb.transferIn(1, blockSize), 3000, '等待采样数据超时');
      if (status !== 'ok') throw new Error(`Bulk IN 状态为 ${status}`);
      if (!data?.byteLength || data.byteLength % 2) throw new Error(`无效的数据长度 ${data?.byteLength ?? 0}`);
      firstBlock ??= data;
      bytes += data.byteLength;
    }
    const elapsed = performance.now() - started;
    const hex = Array.from(new Uint8Array(firstBlock.buffer, firstBlock.byteOffset, Math.min(32, firstBlock.byteLength)),
      byte => byte.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    onStep(`已收到 ${bytes.toLocaleString('zh-CN')} 字节`);
    return { frequency, sampleRate, bytes, elapsed, hex, preview: previewSamples(firstBlock, profile.format) };
  } catch (error) {
    throw new Error(`${stage}失败。${error.name} · ${error.message}`, { cause: error });
  } finally {
    if (usb.opened) {
      try {
        if (stopReceiver) await withTimeout(controlOut(usb, 1, 0), 1000, '停止接收超时');
        if (rtl) await withTimeout(rtl.close(), 1000, 'RTL-SDR 关闭超时');
      } catch (error) {
        onStep(`停止设备时出现错误。${error.message}`);
      }
      if (usb.opened) {
        try {
          await withTimeout(usb.close(), 1500, '关闭 USB 超时，可拔插设备后重试');
        } catch (error) {
          onStep(`释放 USB 时出现错误。${error.message}`);
        }
      }
      if (!usb.opened) onStep('USB 已释放');
    }
  }
}
