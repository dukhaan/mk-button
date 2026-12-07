// Protokol BLE MK Button (BXP-B-CR / BXP-B-D).
// Diturunkan dari mokoSupport.jar di dalam AAR pada MK-Button-Android_SDK.
//
// Request : EA <0=baca | 1=tulis> <key> <len> <payload...>
// Response: EB <0=baca | 1=tulis> <key> <len> <payload...>

const uuid = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;

export const SERVICE_CUSTOM = uuid('aa00');
export const SERVICE_INFO = uuid('180a');

export const CHAR = {
  params: uuid('aa01'),
  disconnect: uuid('aa02'),
  acc: uuid('aa06'),
  password: uuid('aa07'),
};

// Serial number (2a25) diblokir oleh Web Bluetooth, jadi tidak dicantumkan.
export const INFO_CHAR = {
  model: uuid('2a24'),
  firmware: uuid('2a26'),
  hardware: uuid('2a27'),
  software: uuid('2a28'),
  manufacturer: uuid('2a29'),
};

export const KEY = {
  mac: 0x20,
  axis: 0x21,
  connectable: 0x22,
  verifyPassword: 0x23,
  newPassword: 0x24,
  clickInterval: 0x25,
  powerOff: 0x26,
  factoryReset: 0x28,
  buttonPowerOff: 0x29, // hanya CR
  manufacturer: 0x2a, // 0x2a-0x2e hanya D firmware tipe 1
  firmwareRevision: 0x2b,
  softwareRevision: 0x2c,
  hardwareRevision: 0x2d,
  modelNumber: 0x2e,
  scanResponse: 0x2f,
  buttonReset: 0x31,
  frameType: 0x33, // hanya D firmware tipe 1
  slotParams: 0x34,
  slotTrigger: 0x35,
  advBeforeTrigger: 0x36,
  notifyType: 0x37,
  inactivityTime: 0x38,
  powerSaving: 0x39,
  powerSavingTime: 0x3a,
  slotLed: 0x3b,
  slotVibration: 0x3c,
  slotBuzzer: 0x3d,
  remoteLed: 0x3e,
  remoteVibration: 0x3f,
  remoteBuzzer: 0x40,
  dismissAlarm: 0x41,
  dismissByButton: 0x42,
  dismissLed: 0x43,
  dismissVibration: 0x44,
  dismissBuzzer: 0x45,
  dismissType: 0x46,
  clearSingle: 0x47,
  clearDouble: 0x48,
  clearLong: 0x49,
  battery: 0x4a,
  systemTime: 0x4b, // hanya CR
  sensorType: 0x4f,
  deviceId: 0x50,
  deviceName: 0x51,
  countSingle: 0x52,
  countDouble: 0x53,
  countLong: 0x54,
  password: 0x55,
  firmwareType: 0x57,
  productDate: 0x5a,
  resetBattery: 0x5d, // hanya D
  batteryPercent: 0x62,
};

export const PASSWORD_OK = 0xaa;
export const TX_POWER = [-40, -20, -16, -12, -8, -4, 0, 3, 4];
export const SLOTS = ['Single press', 'Double press', 'Long press', 'Abnormal inactivity'];
export const FRAME_TYPES = [[0, 'Alarm info'], [1, 'UID'], [2, 'iBeacon']];
export const AXIS_RATES = ['1 Hz', '10 Hz', '25 Hz', '50 Hz', '100 Hz'];
export const AXIS_SCALES = ['±2g', '±4g', '±8g', '±16g'];
export const AXIS_UNITS = [1, 2, 4, 12]; // mg per satuan threshold, mengikuti skala

// [nilai, label, memakai kanal apa]
export const NOTIFY_TYPES = {
  cr: [
    [0, 'Silent', []],
    [1, 'LED', ['led']],
    [2, 'Vibration', ['vibration']],
    [3, 'Buzzer', ['buzzer']],
    [4, 'LED + Vibration', ['led', 'vibration']],
    [5, 'LED + Buzzer', ['led', 'buzzer']],
  ],
  d: [
    [0, 'Silent', []],
    [1, 'LED', ['led']],
    [3, 'Buzzer', ['buzzer']],
    [5, 'LED + Buzzer', ['led', 'buzzer']],
  ],
};

export function u16(n) {
  return [(n >> 8) & 0xff, n & 0xff];
}

export function toU16(bytes, offset = 0) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

export function toInt8(byte) {
  return byte > 127 ? byte - 256 : byte;
}

export function toHex(bytes, sep = '') {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(sep);
}

export function fromHex(text) {
  const clean = text.replace(/[\s:-]/g, '');
  if (clean.length % 2 || /[^0-9a-f]/i.test(clean)) throw new Error('Hex tidak valid');
  return Array.from({ length: clean.length / 2 }, (_, i) => parseInt(clean.slice(i * 2, i * 2 + 2), 16));
}

export const text = (bytes) => new TextDecoder().decode(new Uint8Array(bytes)).replace(/\0+$/, '').trim();
export const ascii = (s) => [...new TextEncoder().encode(s)];

export const readCmd = (key, payload = []) => Uint8Array.from([0xea, 0, key, payload.length, ...payload]);
export const writeCmd = (key, payload = []) => Uint8Array.from([0xea, 1, key, payload.length, ...payload]);

export function parseResponse(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xeb) return null;
  return { flag: bytes[1], key: bytes[2], payload: [...bytes.slice(4, 4 + bytes[3])] };
}

// --- payload tulis yang punya struktur ---

export const encode = {
  slotParams: (slot, p) => [slot, p.enable, p.ranging & 0xff, ...u16(p.interval), p.txPower & 0xff],
  slotTrigger: (slot, p) => [slot, p.enable, p.ranging & 0xff, ...u16(p.interval), p.txPower & 0xff, ...u16(p.time)],
  slotNotify: (slot, p) => [slot, ...u16(p.time), ...u16(p.interval)],
  notify: (p) => [...u16(p.time), ...u16(p.interval)],
  axis: (p) => [p.rate, p.scale, ...u16(p.threshold)],
  frameAlarm: (slot) => [slot, 0],
  frameUid: (slot, namespace, instance) => [slot, 1, ...fixedHex(namespace, 10, 'Namespace ID'), ...fixedHex(instance, 6, 'Instance ID')],
  frameIBeacon: (slot, id, major, minor) => [slot, 2, ...fixedHex(id, 16, 'UUID'), ...u16(major), ...u16(minor)],
  systemTime: (ms) => {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setBigUint64(0, BigInt(ms));
    return [...new Uint8Array(buf.buffer)];
  },
};

function fixedHex(value, length, label) {
  const bytes = fromHex(value);
  if (bytes.length !== length) throw new Error(`${label} harus ${length} byte (${length * 2} karakter hex)`);
  return bytes;
}

// --- payload baca ---

export const decode = {
  slotParams: (b) => ({ slot: b[0], enable: b[1], ranging: toInt8(b[2]), interval: toU16(b, 3), txPower: toInt8(b[5]) }),
  slotTrigger: (b) => ({ slot: b[0], enable: b[1], ranging: toInt8(b[2]), interval: toU16(b, 3), txPower: toInt8(b[5]), time: toU16(b, 6) }),
  slotNotify: (b) => ({ time: toU16(b, 1), interval: toU16(b, 3) }),
  notify: (b) => ({ time: toU16(b, 0), interval: toU16(b, 2) }),
  axis: (b) => ({ rate: b[0], scale: b[1], threshold: toU16(b, 2) }),
  frame: (b) => {
    const type = b[1];
    if (type === 1) return { type, namespace: toHex(b.slice(2, 12)), instance: toHex(b.slice(12, 18)) };
    if (type === 2) return { type, uuid: toHex(b.slice(2, 18)), major: toU16(b, 18), minor: toU16(b, 20) };
    return { type };
  },
  systemTime: (b) => Number(new DataView(Uint8Array.from(b).buffer).getBigUint64(0)),
};
