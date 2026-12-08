import { capture, filters } from './sdr.mjs';

const byId = id => document.getElementById(id);
const form = byId('capture-form');
const frequencyInput = byId('frequency');
const button = byId('capture');
const status = byId('status');
const log = byId('log');
const canvas = byId('waveform');
const metrics = ['device', 'usb-id', 'tuned', 'sample-rate', 'format', 'received', 'hex'];
const numbers = new Intl.NumberFormat('zh-CN');
const mhz = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });
let waveform;

function setStatus(message, kind = '') {
  status.textContent = message;
  status.dataset.kind = kind;
}

function addLog(message) {
  const item = document.createElement('li');
  const time = document.createElement('time');
  time.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  item.append(time, message);
  log.append(item);
  log.scrollTop = log.scrollHeight;
}

function drawWaveform() {
  const { width, height } = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!waveform || !ctx) return;
  const values = waveform.channels.flat();
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const padding = Math.max(1, Math.ceil((maximum - minimum) * 0.1));
  const bottom = minimum - padding;
  const top = maximum + padding;
  ctx.scale(dpr, dpr);
  waveform.channels.forEach((samples, channel) => {
    ctx.strokeStyle = channel === 0 ? '#68e4c9' : '#91aaff';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    samples.forEach((value, index) => {
      const x = 4 + index * (width - 8) / Math.max(1, samples.length - 1);
      const y = height * (top - value) / (top - bottom);
      if (index === 0) ctx.moveTo(x, y);
      ctx.lineTo(samples.length === 1 ? x + 2 : x, y);
    });
    ctx.stroke();
  });
  byId('axis').textContent = `纵轴 ${bottom} 至 ${top} · ${waveform.channels[0].length} 个样本`;
}

function showResult(result) {
  waveform = result.preview;
  byId('empty').hidden = true;
  const legend = byId('legend');
  const [first, second] = waveform.labels;
  legend.textContent = first;
  if (second) {
    const q = document.createElement('span');
    q.style.color = 'var(--blue)';
    q.textContent = ` / ${second}`;
    legend.append(q);
  }
  byId('tuned').textContent = `${mhz.format(result.frequency / 1e6)} MHz`;
  byId('sample-rate').textContent = result.sampleRate === null ? '固件未报告' : `${numbers.format(result.sampleRate)} S/s`;
  byId('format').textContent = waveform.format;
  byId('received').textContent = `${numbers.format(result.bytes)} B · ${result.elapsed.toFixed(1)} ms`;
  byId('hex').textContent = result.hex;
  drawWaveform();
}

new ResizeObserver(drawWaveform).observe(canvas);

if (!window.isSecureContext || !navigator.usb) {
  setStatus('WebUSB 不可用。请在桌面 Chrome 或 Edge 中通过 localhost 或 HTTPS 打开。', 'error');
  addLog('当前页面无法访问 navigator.usb');
} else {
  button.disabled = false;
  setStatus('WebUSB 可用。连接接收机后，选择设备并采样。');
  addLog('浏览器支持 WebUSB');
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled) return;
  const frequency = Math.round(frequencyInput.valueAsNumber * 1e6);
  button.disabled = true;
  frequencyInput.disabled = true;
  metrics.forEach(id => { byId(id).textContent = '—'; });
  byId('legend').textContent = '';
  byId('axis').textContent = '';
  byId('empty').hidden = false;
  waveform = undefined;
  drawWaveform();
  log.replaceChildren();
  setStatus('等待选择 USB 设备…');
  addLog('请求 USB 设备授权');
  let device;
  try {
    device = await navigator.usb.requestDevice({ filters });
    const id = [device.vendorId, device.productId].map(value => value.toString(16).toUpperCase().padStart(4, '0')).join(':');
    byId('device').textContent = device.productName || 'USB 接收机';
    byId('usb-id').textContent = id;
    addLog(`已授权 ${device.productName || 'USB 接收机'}（${id}）`);
    const result = await capture(device, frequency, {
      onStep: message => { addLog(message); setStatus(message); },
    });
    showResult(result);
    setStatus(`采样成功，读到 ${numbers.format(result.bytes / 2)} 个样本。${device.opened ? ' USB 仍处于打开状态，请查看日志。' : ''}`, 'success');
  } catch (error) {
    if (!device && error.name === 'NotFoundError') {
      setStatus('没有选择设备。若列表为空，请检查设备型号和 USB 驱动。');
      addLog('设备选择结束，未获得授权');
    } else {
      setStatus(error.message, 'error');
      addLog(error.message);
      for (let cause = error.cause; cause; cause = cause.cause) {
        addLog(`${cause.name} · ${cause.message}`);
      }
    }
  } finally {
    frequencyInput.disabled = false;
    button.disabled = false;
  }
});
