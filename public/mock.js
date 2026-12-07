// Simulator untuk mencoba UI tanpa hardware. Nilai awalnya karangan, bukan default pabrik.

import { KEY, PASSWORD_OK, ascii, encode, u16 } from './protocol.js';

const SLOT_KEYS = new Set([KEY.frameType, KEY.slotParams, KEY.slotTrigger, KEY.advBeforeTrigger, KEY.notifyType, KEY.slotLed, KEY.slotVibration, KEY.slotBuzzer]);

export class MockTransport {
  connected = false;
  store = new Map();

  constructor(type = 'cr', { password = null, delay = 15 } = {}) {
    this.type = type;
    this.password = password;
    this.delay = delay;
    this.name = `Simulasi BXP-B-${type.toUpperCase()}`;
    this.#seed();
  }

  #seed() {
    const s = (key, payload) => this.store.set(String(key), payload);
    const perSlot = (key, slot, payload) => this.store.set(`${key}:${slot}`, payload);
    s(KEY.mac, [0xd1, 0x22, 0x33, 0x44, 0x55, 0x66]);
    s(KEY.deviceName, ascii('MK Button'));
    s(KEY.deviceId, [0x00, 0x01]);
    s(KEY.verifyPassword, [this.password ? 1 : 0]);
    s(KEY.firmwareType, [this.type === 'd' ? 1 : 0]);
    s(KEY.sensorType, [0, 1]);
    s(KEY.battery, u16(2987));
    s(KEY.batteryPercent, [86]);
    for (const k of [KEY.connectable, KEY.buttonPowerOff, KEY.buttonReset, KEY.scanResponse, KEY.dismissByButton]) s(k, [1]);
    s(KEY.clickInterval, u16(600));
    s(KEY.powerSaving, [0]);
    s(KEY.powerSavingTime, u16(60));
    s(KEY.axis, [2, 0, ...u16(100)]);
    s(KEY.inactivityTime, u16(30));
    s(KEY.dismissType, [1]);
    for (const k of [KEY.remoteLed, KEY.remoteVibration, KEY.remoteBuzzer, KEY.dismissLed, KEY.dismissVibration, KEY.dismissBuzzer]) {
      s(k, encode.notify({ time: 30, interval: this.type === 'cr' ? 500 : 5 }));
    }
    s(KEY.systemTime, encode.systemTime(Date.now()));
    s(KEY.countSingle, u16(3));
    s(KEY.countDouble, u16(1));
    s(KEY.countLong, u16(0));
    s(KEY.softwareRevision, ascii('BXP-B-D V2.0.0'));
    s(KEY.firmwareRevision, ascii('V2.0.0'));
    s(KEY.hardwareRevision, ascii('V1.0'));
    s(KEY.modelNumber, ascii('BXP-B-D'));
    s(KEY.manufacturer, ascii('Simulator'));
    s(KEY.productDate, [...u16(2025), 2, 6]);
    for (let slot = 0; slot < 4; slot++) {
      perSlot(KEY.slotParams, slot, encode.slotParams(slot, { enable: slot < 3 ? 1 : 0, ranging: -59, interval: 1000, txPower: 0 }));
      perSlot(KEY.slotTrigger, slot, encode.slotTrigger(slot, { enable: 1, ranging: -59, interval: 200, txPower: 0, time: 10 }));
      perSlot(KEY.advBeforeTrigger, slot, [slot, 0]);
      perSlot(KEY.frameType, slot, encode.frameAlarm(slot));
      perSlot(KEY.notifyType, slot, [slot, 1]);
      for (const k of [KEY.slotLed, KEY.slotVibration, KEY.slotBuzzer]) {
        perSlot(k, slot, encode.slotNotify(slot, { time: 30, interval: this.type === 'cr' ? 500 : 5 }));
      }
    }
  }

  async connect() {
    this.connected = true;
  }

  async readInfo(name) {
    if (this.type === 'd') return null;
    return { software: 'BXP-B-CR V1.0.2', firmware: 'V1.0.2', hardware: 'V1.0', model: 'BXP-B-CR', manufacturer: 'Simulator' }[name] ?? null;
  }

  async write(channel, frame) {
    const [, flag, key, length, ...payload] = frame;
    if (length !== payload.length) throw new Error('Panjang frame salah');
    const id = SLOT_KEYS.has(key) ? `${key}:${payload[0]}` : String(key);
    let reply;
    if (!flag) reply = this.store.get(id) ?? [];
    else if (key === KEY.password) reply = [!this.password || String.fromCharCode(...payload) === this.password ? PASSWORD_OK : 0];
    else {
      reply = [PASSWORD_OK];
      if (key === KEY.clearSingle) this.store.set(String(KEY.countSingle), [0, 0]);
      if (key === KEY.clearDouble) this.store.set(String(KEY.countDouble), [0, 0]);
      if (key === KEY.clearLong) this.store.set(String(KEY.countLong), [0, 0]);
      if (payload.length) this.store.set(id, payload);
    }
    setTimeout(() => {
      if (!this.connected) return;
      this.onNotify(channel, Uint8Array.from([0xeb, flag, key, reply.length, ...reply]));
      const reason = flag && { [KEY.newPassword]: 2, [KEY.factoryReset]: 3, [KEY.powerOff]: 4 }[key];
      if (reason) {
        this.onNotify('disconnect', Uint8Array.from([0xeb, 2, 0, 1, reason]));
        this.disconnect();
      }
    }, this.delay);
  }

  async setAccNotify(on) {
    clearInterval(this.accTimer);
    if (!on) return;
    this.accTimer = setInterval(() => {
      const axis = () => u16(Math.round(Math.random() * 40 - 20) & 0xffff);
      this.onNotify('acc', Uint8Array.from([0xeb, 2, 0, 6, ...axis(), ...axis(), ...u16(1000)]));
    }, 500);
  }

  disconnect() {
    if (!this.connected) return;
    this.connected = false;
    clearInterval(this.accTimer);
    this.onDisconnect?.();
  }
}
