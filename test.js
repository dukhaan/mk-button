// Membandingkan byte buatan web dengan keluaran OrderTaskAssembler dari mokoSupport.jar,
// lalu menjalankan alur koneksi terhadap simulator.
import test from 'node:test';
import assert from 'node:assert/strict';
import { KEY, ascii, decode, encode, parseResponse, readCmd, toHex, u16, writeCmd } from './public/protocol.js';
import { Device } from './public/device.js';
import { MockTransport } from './public/mock.js';

const hex = (bytes) => toHex(bytes, ' ');
const n = { time: 0x0a01, interval: 0x0b02 };

test('perintah identik dengan SDK Android', () => {
  const cases = [
    [readCmd(KEY.battery), 'ea 00 4a 00'],
    [readCmd(KEY.deviceName), 'ea 00 51 00'],
    [readCmd(KEY.verifyPassword), 'ea 00 23 00'],
    [readCmd(KEY.slotParams, [1]), 'ea 00 34 01 01'],
    [writeCmd(KEY.factoryReset), 'ea 01 28 00'],
    [writeCmd(KEY.powerOff), 'ea 01 26 00'],
    [writeCmd(KEY.dismissAlarm), 'ea 01 41 00'],
    [writeCmd(KEY.password, ascii('ABCD1234')), 'ea 01 55 08 41 42 43 44 31 32 33 34'],
    [writeCmd(KEY.newPassword, ascii('ABCD1234')), 'ea 01 24 08 41 42 43 44 31 32 33 34'],
    [writeCmd(KEY.deviceName, ascii('ABCD1234')), 'ea 01 51 08 41 42 43 44 31 32 33 34'],
    [writeCmd(KEY.clickInterval, u16(0x0a01)), 'ea 01 25 02 0a 01'],
    [writeCmd(KEY.axis, encode.axis({ rate: 1, scale: 2, threshold: 0x0c03 })), 'ea 01 21 04 01 02 0c 03'],
    [writeCmd(KEY.slotLed, encode.slotNotify(1, { time: 0x0b02, interval: 0x0c03 })), 'ea 01 3b 05 01 0b 02 0c 03'],
    [writeCmd(KEY.remoteBuzzer, encode.notify(n)), 'ea 01 40 04 0a 01 0b 02'],
    [writeCmd(KEY.dismissLed, encode.notify(n)), 'ea 01 43 04 0a 01 0b 02'],
    [writeCmd(KEY.slotParams, encode.slotParams(2, { enable: 1, ranging: -59, interval: 1000, txPower: -40 })), 'ea 01 34 06 02 01 c5 03 e8 d8'],
    [writeCmd(KEY.slotTrigger, encode.slotTrigger(1, { enable: 2, ranging: 3, interval: 0x0d04, txPower: 5, time: 0x0f06 })), 'ea 01 35 08 01 02 03 0d 04 05 0f 06'],
    [writeCmd(KEY.frameType, encode.frameAlarm(3)), 'ea 01 33 02 03 00'],
    [writeCmd(KEY.frameType, encode.frameUid(2, '00112233445566778899', 'aabbccddeeff')), 'ea 01 33 12 02 01 00 11 22 33 44 55 66 77 88 99 aa bb cc dd ee ff'],
    [writeCmd(KEY.frameType, encode.frameIBeacon(1, 'e2c56db5dffb48d2b060d0f5a71096e0', 258, 65535)), 'ea 01 33 16 01 02 e2 c5 6d b5 df fb 48 d2 b0 60 d0 f5 a7 10 96 e0 01 02 ff ff'],
  ];
  for (const [actual, expected] of cases) assert.equal(hex(actual), expected);
});

test('parsing balasan', () => {
  assert.equal(parseResponse(Uint8Array.from([0xea, 0, 0x4a, 0])), null);
  const res = parseResponse(Uint8Array.from([0xeb, 0, 0x34, 6, 2, 1, 0xc5, 0x03, 0xe8, 0xd8]));
  assert.deepEqual(decode.slotParams(res.payload), { slot: 2, enable: 1, ranging: -59, interval: 1000, txPower: -40 });
  assert.equal(decode.systemTime(encode.systemTime(1760000000000)), 1760000000000);
});

for (const type of ['cr', 'd']) {
  test(`simulasi ${type}: sambung, deteksi, tulis, baca ulang`, async () => {
    const device = new Device(new MockTransport(type, { delay: 0 }));
    const info = await device.open({ settle: 0 });
    assert.equal(info.type, type);
    await device.write(KEY.deviceName, ascii('Tes'));
    assert.deepEqual(await device.read(KEY.deviceName), ascii('Tes'));
  });
}

test('password salah ditolak, password benar diterima', async () => {
  const open = (password) => new Device(new MockTransport('cr', { password: 'rahasia', delay: 0 })).open({ password, settle: 0 });
  await assert.rejects(open('keliru'), /Password salah/);
  await assert.rejects(open(''), /butuh password/);
  assert.equal((await open('rahasia')).type, 'cr');
});

test('timeout tidak menyumbat antrean', async () => {
  const transport = new MockTransport('cr', { delay: 0 });
  const device = new Device(transport, { timeout: 20 });
  await device.open({ settle: 0 });
  const original = transport.write.bind(transport);
  transport.write = async () => {};
  await assert.rejects(device.read(KEY.battery), /Timeout/);
  transport.write = original;
  assert.equal((await device.read(KEY.battery)).length, 2);
});
