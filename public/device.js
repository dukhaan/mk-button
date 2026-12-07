// Antrean perintah di atas "transport" (Web Bluetooth asli atau simulator).

import { CHAR, INFO_CHAR, KEY, PASSWORD_OK, SERVICE_CUSTOM, SERVICE_INFO, ascii, parseResponse, readCmd, text, toHex, writeCmd } from './protocol.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PASSWORD_KEYS = new Set([KEY.verifyPassword, KEY.newPassword, KEY.password]);

export class Device {
  constructor(transport, { log = () => {}, onDisconnect = () => {}, onAcc = () => {}, timeout = 3000 } = {}) {
    this.transport = transport;
    this.log = log;
    this.timeout = timeout;
    this.pending = null;
    this.tail = Promise.resolve();
    transport.onNotify = (channel, bytes) => this.#receive(channel, bytes, onAcc);
    transport.onDisconnect = () => {
      this.pending?.reject(new Error('Perangkat terputus'));
      onDisconnect(this.disconnectType);
    };
  }

  #receive(channel, bytes, onAcc) {
    this.log('RX', channel, toHex(bytes, ' '));
    if (channel === 'disconnect') {
      this.disconnectType = bytes[4];
      return;
    }
    if (channel === 'acc') {
      onAcc(bytes);
      return;
    }
    const res = parseResponse(bytes);
    const p = this.pending;
    if (res && p && p.channel === channel && p.key === res.key) p.resolve(res);
  }

  // Satu perintah berjalan pada satu waktu, sama seperti antrean OrderTask di SDK.
  #send(key, frame) {
    const channel = PASSWORD_KEYS.has(key) ? 'password' : 'params';
    const run = async () => {
      let timer;
      const reply = new Promise((resolve, reject) => {
        this.pending = { channel, key, resolve, reject };
        timer = setTimeout(() => reject(new Error(`Timeout menunggu balasan key 0x${key.toString(16)}`)), this.timeout);
      });
      reply.catch(() => {});
      try {
        // Isi password tidak ditulis ke log.
        const secret = (key === KEY.password || key === KEY.newPassword) && frame[1] === 1;
        this.log('TX', channel, secret ? `${toHex(frame.slice(0, 4), ' ')} **` : toHex(frame, ' '));
        await this.transport.write(channel, frame);
        return await reply;
      } finally {
        clearTimeout(timer);
        this.pending = null;
      }
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => {});
    return result;
  }

  async read(key, payload = []) {
    return (await this.#send(key, readCmd(key, payload))).payload;
  }

  async tryRead(key, payload = []) {
    try {
      return await this.read(key, payload);
    } catch (e) {
      if (!this.transport.connected) throw e;
      return null;
    }
  }

  async write(key, payload = []) {
    const res = await this.#send(key, writeCmd(key, payload));
    if (res.payload[0] === 0) throw new Error(`Perangkat menolak perintah 0x${key.toString(16)}`);
    return res.payload;
  }

  // Alur: sambung -> password (bila diminta) -> deteksi tipe. Hanya membaca, tidak mengubah konfigurasi.
  async open({ password = '', variant = 'auto', askPassword = async () => null, settle = 500 } = {}) {
    await this.transport.connect();
    await sleep(settle);

    const verify = await this.tryRead(KEY.verifyPassword);
    // Bila tidak dijawab sebelum login, anggap perlu password.
    if (!verify || verify[0] === 1) {
      const pwd = password || (await askPassword());
      if (pwd) {
        const res = await this.#send(KEY.password, writeCmd(KEY.password, ascii(pwd)));
        if (res.payload[0] !== PASSWORD_OK) throw new Error('Password salah');
      } else if (verify) {
        throw new Error('Perangkat ini butuh password');
      }
    }

    let software = (await this.transport.readInfo('software')) || '';
    let firmwareType = 0;
    if (variant !== 'cr' && !software.includes('BXP-B-CR')) {
      firmwareType = (await this.tryRead(KEY.firmwareType))?.[0] ?? 0;
      if (firmwareType === 1) software = text((await this.tryRead(KEY.softwareRevision)) ?? []);
    }
    const detected = software.includes('BXP-B-CR') ? 'cr' : software.includes('BXP-B-D') ? 'd' : null;
    if (variant === 'auto' && !detected) {
      throw new Error(`Tipe perangkat tidak dikenali (software: "${software || '-'}"). Pilih CR atau D secara manual.`);
    }
    const type = variant === 'auto' ? detected : variant;

    let hasAcc = true;
    if (type === 'd') {
      const sensor = await this.tryRead(KEY.sensorType);
      if (sensor?.length === 2) hasAcc = (sensor[1] & 1) === 1;
    }
    return { type, firmwareType, software, hasAcc };
  }

  close() {
    this.transport.disconnect();
  }
}

export class BluetoothTransport {
  connected = false;
  chars = {};

  static supported() {
    return typeof navigator !== 'undefined' && !!navigator.bluetooth;
  }

  // Harus dipanggil langsung dari klik pengguna.
  async pick(namePrefix) {
    const options = { optionalServices: [SERVICE_CUSTOM, SERVICE_INFO] };
    if (namePrefix) options.filters = [{ namePrefix }];
    else options.acceptAllDevices = true;
    this.device = await navigator.bluetooth.requestDevice(options);
    this.name = this.device.name || '(tanpa nama)';
  }

  async connect() {
    this.device.addEventListener('gattserverdisconnected', this.#lost);
    let server;
    for (let attempt = 1; ; attempt++) {
      try {
        server = await this.device.gatt.connect();
        break;
      } catch (e) {
        if (attempt === 3) throw e;
        await sleep(600);
      }
    }
    this.connected = true;

    let service;
    try {
      service = await server.getPrimaryService(SERVICE_CUSTOM);
    } catch {
      throw new Error('Service AA00 tidak ada. Ini bukan MK Button, atau perangkat tidak connectable.');
    }
    for (const name of ['params', 'disconnect', 'password']) await this.#subscribe(service, name);
    this.service = service;
    this.info = await server.getPrimaryService(SERVICE_INFO).catch(() => null);
  }

  async #subscribe(service, name) {
    const ch = await service.getCharacteristic(CHAR[name]);
    ch.addEventListener('characteristicvaluechanged', (e) => {
      const v = e.target.value;
      this.onNotify(name, new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    });
    await ch.startNotifications();
    this.chars[name] = ch;
  }

  async setAccNotify(on) {
    if (!this.chars.acc) {
      if (on) await this.#subscribe(this.service, 'acc');
      return;
    }
    await (on ? this.chars.acc.startNotifications() : this.chars.acc.stopNotifications());
  }

  async write(name, bytes) {
    const ch = this.chars[name];
    if (ch.properties.write) await ch.writeValueWithResponse(bytes);
    else await ch.writeValueWithoutResponse(bytes);
  }

  async readInfo(name) {
    try {
      const ch = await this.info.getCharacteristic(INFO_CHAR[name]);
      return text(new Uint8Array((await ch.readValue()).buffer));
    } catch {
      return null;
    }
  }

  #lost = () => {
    if (!this.connected) return;
    this.connected = false;
    this.chars = {};
    this.device.removeEventListener('gattserverdisconnected', this.#lost);
    this.onDisconnect?.();
  };

  disconnect() {
    this.device?.gatt.disconnect();
    this.#lost();
  }
}
