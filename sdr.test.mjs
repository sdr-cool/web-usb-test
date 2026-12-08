import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capture } from './sdr.mjs';

function usbDevice(vendorId, productId, readStatus = 'ok') {
  const calls = [];
  const usb = {
    vendorId, productId,
    async open() { this.opened = true; },
    async selectConfiguration(number) {
      assert.equal(number, 1);
      this.configuration = { configurationValue: number };
    },
    async claimInterface(number) { assert.equal(number, 0); },
    async close() { calls.push(['close']); this.opened = false; },
    async clearHalt() {},
    async controlTransferOut({ request, value, index }, data) {
      calls.push(['out', request, value, index, Array.from(data ?? [])]);
      return { status: 'ok', bytesWritten: data?.byteLength ?? 0 };
    },
    async controlTransferIn({ request, index }, length) {
      calls.push(['in', request, index, length]);
      const data = new DataView(new ArrayBuffer(length));
      if (request === 25) {
        data.setUint32(0, index ? 6_000_000 : 2, true);
        if (index) data.setUint32(4, 3_000_000, true);
      }
      if (request === 19 || request === 20) data.setUint8(0, 1);
      return { status: 'ok', data };
    },
    async transferIn(endpoint) {
      calls.push(['bulk', endpoint]);
      return { status: readStatus, data: new DataView(Uint8Array.of(0, 8, 255, 15).buffer) };
    },
  };
  return { usb, calls };
}

test('HackRF sends a little-endian tune command and only enters receive mode', async () => {
  const { usb, calls } = usbDevice(0x1d50, 0x6089);
  const result = await capture(usb, 100_100_000);
  assert.deepEqual(calls.find(([direction, request]) => direction === 'out' && request === 16),
    ['out', 16, 0, 0, [100, 0, 0, 0, 160, 134, 1, 0]]);
  assert.deepEqual(calls.filter(([direction, request]) => direction === 'out' && request === 1).map(call => call[2]), [0, 1, 0]);
  assert.deepEqual(result.preview.channels, [[0, -1], [8, 15]]);
  assert.equal(result.bytes, 16);
  assert.deepEqual(calls.at(-1), ['close']);
});

test('Airspy selects the lowest advertised rate and reports real ADC words', async () => {
  const { usb, calls } = usbDevice(0x1d50, 0x60a1);
  const result = await capture(usb, 100_000_000);
  assert.deepEqual(calls.find(call => call[0] === 'in' && call[1] === 12), ['in', 12, 1, 1]);
  assert.equal(result.sampleRate, 6_000_000);
  assert.deepEqual(result.preview.channels, [[2048, 4095]]);
});

test('a stalled bulk transfer fails and still stops receive mode and closes USB', async () => {
  const { usb, calls } = usbDevice(0x1d50, 0x6089, 'stall');
  await assert.rejects(capture(usb, 100_000_000), /stall/);
  assert.deepEqual(calls.slice(-2), [['out', 1, 0, 0, []], ['close']]);
});

test('RTL tunes through its driver and reports unsigned IQ from USB', async () => {
  const { usb } = usbDevice(0x0bda, 0x2838);
  const driver = {
    async setSampleRate(rate) { assert.equal(rate, 1_024_000); return rate; },
    async setCenterFrequency(freq) { assert.equal(freq, 100_000_000); return 100_000_001; },
    async resetBuffer() {},
    async close() { await usb.close(); },
  };
  const result = await capture(usb, 100_000_000, {
    loadRtl: async () => ({ RTL2832U: { open: async () => driver } }),
  });
  assert.deepEqual(result.preview.channels, [[0, 255], [8, 15]]);
  assert.equal(result.frequency, 100_000_001);
  assert.equal(usb.opened, false);
});
