import { BluetoothTransport, Device } from './device.js';
import { MockTransport } from './mock.js';
import {
  AXIS_RATES, AXIS_SCALES, AXIS_UNITS, FRAME_TYPES, KEY, NOTIFY_TYPES, SLOTS, TX_POWER,
  ascii, decode, encode, fromHex, text, toHex, toInt8, toU16, u16,
} from './protocol.js';

const $ = (id) => document.getElementById(id);

let device = null;
let info = null; // { type, firmwareType, software, hasAcc }
let slot = 0;
let tab = 'device';

// ---------- util UI ----------

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

let toastTimer;
function toast(message, error = false) {
  const t = $('toast');
  t.textContent = message;
  t.className = `show${error ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), error ? 6000 : 2500);
}

function ask(message, { input = false } = {}) {
  const d = $('dialog');
  $('dialog-text').textContent = message;
  $('dialog-input').hidden = !input;
  $('dialog-input').value = '';
  d.returnValue = 'cancel';
  d.showModal();
  return new Promise((resolve) => {
    d.addEventListener('close', () => {
      const ok = d.returnValue === 'ok';
      resolve(input ? (ok ? $('dialog-input').value : null) : ok);
    }, { once: true });
  });
}

function logLine(dir, channel, hex) {
  const log = $('log');
  const time = new Date().toLocaleTimeString('id-ID', { hour12: false });
  log.textContent = `${log.textContent}${time} ${dir} ${channel.padEnd(8)} ${hex}\n`.split('\n').slice(-300).join('\n');
  log.scrollTop = log.scrollHeight;
}

async function run(button, task, success) {
  if (button) button.disabled = true;
  try {
    await task();
    if (success) toast(success);
  } catch (e) {
    toast(e.message, true);
  } finally {
    if (button) button.disabled = false;
  }
}

function button(label, task, { success, className = '', confirm } = {}) {
  const b = el('button', { type: 'button', textContent: label, className });
  b.onclick = async () => {
    if (confirm && !(await ask(confirm))) return;
    await run(b, task, success);
  };
  return b;
}

// ---------- field ----------

function row(label, control, hint) {
  return el('div', { className: 'field' }, el('label', { textContent: label, htmlFor: control.id }), control, hint && el('small', { textContent: hint }));
}

let fieldId = 0;
const nextId = () => `f${++fieldId}`;

function numberInput(min, max) {
  return el('input', { id: nextId(), type: 'number', min, max, step: 1 });
}

function textInput(maxLength) {
  return el('input', { id: nextId(), maxLength, autocomplete: 'off', spellcheck: false });
}

function checkbox() {
  return el('input', { id: nextId(), type: 'checkbox' });
}

function select(options) {
  return el('select', { id: nextId() }, ...options.map(([value, label]) => el('option', { value, textContent: label })));
}

const txSelect = () => select(TX_POWER.map((p) => [p, `${p > 0 ? '+' : ''}${p} dBm`]));

function intValue(input, label) {
  const n = Number(input.value);
  if (input.value === '' || !Number.isInteger(n) || n < Number(input.min) || n > Number(input.max)) {
    input.focus();
    throw new Error(`${label}: isi angka ${input.min}–${input.max}`);
  }
  return n;
}

// Kartu form: baca dulu dari perangkat. Tombol simpan baru aktif kalau pembacaan berhasil,
// supaya nilai kosong di form tidak pernah menimpa konfigurasi perangkat.
function card(title, { rows = [], load, save, extra = [], note }) {
  const fieldset = el('div', {}, ...rows);
  const actions = el('div', { className: 'actions' }, ...extra);
  const status = el('p', { className: 'note' });
  const node = el('section', { className: 'card' }, el('h2', { textContent: title }), fieldset, note && el('p', { className: 'note', textContent: note }), status, actions);

  let saveButton;
  const refresh = async () => {
    status.textContent = 'Membaca…';
    if (saveButton) saveButton.disabled = true;
    try {
      await load();
      status.textContent = '';
      if (saveButton) saveButton.disabled = false;
    } catch (e) {
      status.textContent = `Gagal membaca: ${e.message}`;
    }
  };

  if (save) {
    saveButton = el('button', { type: 'button', textContent: 'Simpan', disabled: true });
    saveButton.onclick = () => run(saveButton, async () => {
      await save();
      await refresh();
    }, 'Tersimpan');
    actions.append(saveButton);
  }
  if (load) {
    actions.prepend(button('Baca ulang', refresh, { className: 'secondary' }));
    refresh();
  }
  return node;
}

async function readExact(key, length, payload) {
  const data = await device.read(key, payload);
  if (data.length < length) throw new Error(`Balasan 0x${key.toString(16)} tidak lengkap (perangkat mungkin tidak mendukung)`);
  return data;
}

// ---------- blok notifikasi (LED / getar / buzzer) ----------

const CHANNELS = {
  led: { label: 'LED', slot: KEY.slotLed, remote: KEY.remoteLed, dismiss: KEY.dismissLed },
  vibration: { label: 'Getar', slot: KEY.slotVibration, remote: KEY.remoteVibration, dismiss: KEY.dismissVibration },
  buzzer: { label: 'Buzzer', slot: KEY.slotBuzzer, remote: KEY.remoteBuzzer, dismiss: KEY.dismissBuzzer },
};
const channelNames = () => (info.type === 'cr' ? ['led', 'vibration', 'buzzer'] : ['led', 'buzzer']);

// Satuan interval berbeda: CR mengirim input × 100, D mengirim input apa adanya.
const intervalFactor = () => (info.type === 'cr' ? 100 : 1);

function notifyInputs(name) {
  const time = numberInput(1, 6000);
  const interval = numberInput(info.type === 'cr' ? 1 : 0, 100);
  const label = CHANNELS[name].label;
  return {
    name,
    node: el('div', {}, row(`Durasi ${label}`, time, '× 100 ms'), row(`Interval ${label}`, interval, '× 100 ms')),
    set(v) {
      time.value = v.time;
      interval.value = Math.round(v.interval / intervalFactor());
    },
    get: () => ({ time: intValue(time, `Durasi ${label}`), interval: intValue(interval, `Interval ${label}`) * intervalFactor() }),
  };
}

function notifyEditor() {
  const types = NOTIFY_TYPES[info.type];
  const type = select(types);
  const blocks = channelNames().map(notifyInputs);
  const used = () => types.find(([v]) => v === Number(type.value))?.[2] ?? [];
  const toggle = () => blocks.forEach((b) => (b.node.hidden = !used().includes(b.name)));
  type.onchange = toggle;
  return {
    rows: [row('Tipe notifikasi', type), ...blocks.map((b) => b.node)],
    blocks,
    type,
    setType(v) {
      type.value = v;
      toggle();
    },
    active: () => blocks.filter((b) => used().includes(b.name)),
  };
}

// ---------- tab ----------

function deviceTab() {
  const summary = el('dl');
  const name = textInput(10);
  const id = textInput(12);
  const isParamsInfo = info.type === 'd' && info.firmwareType === 1;

  const loadSummary = async () => {
    const items = [['Tipe', `BXP-B-${info.type.toUpperCase()}${info.type === 'd' ? ` (firmware tipe ${info.firmwareType})` : ''}`]];
    const mac = await device.tryRead(KEY.mac);
    if (mac?.length === 6) items.push(['MAC', toHex(mac, ':').toUpperCase()]);
    const battery = await device.tryRead(KEY.battery);
    if (battery?.length === 2) items.push(['Tegangan baterai', `${toU16(battery)} mV`]);
    if (isParamsInfo) {
      const pct = await device.tryRead(KEY.batteryPercent);
      if (pct?.length === 1) items.push(['Sisa baterai', `${pct[0]}%`]);
    }
    for (const [label, infoName, key] of [
      ['Model', 'model', KEY.modelNumber],
      ['Software', 'software', KEY.softwareRevision],
      ['Firmware', 'firmware', KEY.firmwareRevision],
      ['Hardware', 'hardware', KEY.hardwareRevision],
      ['Manufaktur', 'manufacturer', KEY.manufacturer],
    ]) {
      const value = isParamsInfo ? text((await device.tryRead(key)) ?? []) : await device.transport.readInfo(infoName);
      if (value) items.push([label, value]);
    }
    if (isParamsInfo) {
      const d = await device.tryRead(KEY.productDate);
      if (d?.length === 4) items.push(['Tanggal produksi', `${toU16(d)}-${String(d[2]).padStart(2, '0')}-${String(d[3]).padStart(2, '0')}`]);
    }
    summary.replaceChildren(...items.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
  };

  const pass1 = el('input', { id: nextId(), type: 'password', maxLength: 16, autocomplete: 'new-password' });
  const pass2 = el('input', { id: nextId(), type: 'password', maxLength: 16, autocomplete: 'new-password' });

  return [
    card('Informasi perangkat', { rows: [summary], load: loadSummary }),
    card('Identitas', {
      rows: [row('Nama perangkat', name, '1–10 karakter'), row('Device ID (hex)', id, '1–6 byte')],
      load: async () => {
        name.value = text(await device.read(KEY.deviceName));
        id.value = toHex(await device.read(KEY.deviceId));
      },
      save: async () => {
        if (!/^[\x20-\x7e]{1,10}$/.test(name.value)) throw new Error('Nama harus 1–10 karakter ASCII');
        const idBytes = fromHex(id.value);
        if (idBytes.length < 1 || idBytes.length > 6) throw new Error('Device ID harus 1–6 byte');
        await device.write(KEY.deviceName, ascii(name.value));
        await device.write(KEY.deviceId, idBytes);
      },
    }),
    card('Ganti password', {
      rows: [row('Password baru', pass1, 'Maks. 16 karakter'), row('Ulangi password', pass2)],
      note: 'Perangkat akan memutus koneksi setelah password diganti. Catat password barunya.',
      extra: [button('Ganti password', async () => {
        if (!/^[\x20-\x7e]{1,16}$/.test(pass1.value)) throw new Error('Password harus 1–16 karakter ASCII');
        if (pass1.value !== pass2.value) throw new Error('Password tidak sama');
        if (!(await ask('Ganti password perangkat sekarang?'))) return;
        await device.write(KEY.newPassword, ascii(pass1.value));
      })],
    }),
    card('Tindakan', {
      extra: [
        info.type === 'd' && info.firmwareType === 1 && button('Reset penghitung baterai', () => device.write(KEY.resetBattery), {
          className: 'secondary', success: 'Penghitung baterai direset', confirm: 'Pastikan baterai sudah diganti baru. Lanjutkan?',
        }),
        button('Matikan beacon', () => device.write(KEY.powerOff), {
          className: 'danger', confirm: 'Matikan beacon? Pastikan perangkat punya tombol untuk menyalakannya lagi.',
        }),
        button('Factory reset', () => device.write(KEY.factoryReset), {
          className: 'danger', confirm: 'Kembalikan semua konfigurasi ke setelan pabrik?',
        }),
      ].filter(Boolean),
    }),
  ];
}

function alarmTab() {
  const picker = select(SLOTS.map((s, i) => [i, s]).slice(0, info.hasAcc ? 4 : 3));
  if (!info.hasAcc && slot === 3) slot = 0;
  picker.value = slot;
  picker.onchange = () => {
    slot = Number(picker.value);
    render();
  };
  const current = slot;

  const advEnable = checkbox();
  const ranging = numberInput(-100, 0);
  const advInterval = numberInput(1, 500);
  const advTx = txSelect();
  const trigEnable = checkbox();
  const beforeTrigger = checkbox();
  const trigTime = numberInput(1, 65535);
  const trigInterval = numberInput(1, 500);
  const trigTx = txSelect();
  const inactivity = numberInput(1, 65535);
  const notify = notifyEditor();

  const hasFrame = info.type === 'd' && info.firmwareType === 1;
  const frameType = select(FRAME_TYPES);
  const namespace = textInput(20);
  const instance = textInput(12);
  const beaconUuid = textInput(32);
  const major = numberInput(0, 65535);
  const minor = numberInput(0, 65535);
  const uidRows = el('div', {}, row('Namespace ID (hex)', namespace, '10 byte'), row('Instance ID (hex)', instance, '6 byte'));
  const ibeaconRows = el('div', {}, row('UUID (hex)', beaconUuid, '16 byte'), row('Major', major), row('Minor', minor));
  const toggleFrame = () => {
    uidRows.hidden = frameType.value !== '1';
    ibeaconRows.hidden = frameType.value !== '2';
  };
  frameType.onchange = toggleFrame;
  toggleFrame();

  const load = async () => {
    const p = decode.slotParams(await readExact(KEY.slotParams, 6, [current]));
    advEnable.checked = p.enable === 1;
    ranging.value = p.ranging;
    advInterval.value = p.interval / 20;
    advTx.value = p.txPower;
    const t = decode.slotTrigger(await readExact(KEY.slotTrigger, 8, [current]));
    trigEnable.checked = t.enable === 1;
    trigInterval.value = t.interval / 20;
    trigTx.value = t.txPower;
    trigTime.value = t.time;
    beforeTrigger.checked = (await readExact(KEY.advBeforeTrigger, 2, [current]))[1] === 1;
    if (current === 3) inactivity.value = toU16(await readExact(KEY.inactivityTime, 2));
    if (hasFrame) {
      const f = decode.frame(await readExact(KEY.frameType, 2, [current]));
      frameType.value = f.type;
      namespace.value = f.namespace ?? '';
      instance.value = f.instance ?? '';
      beaconUuid.value = f.uuid ?? '';
      major.value = f.major ?? 0;
      minor.value = f.minor ?? 0;
      toggleFrame();
    }
    notify.setType((await readExact(KEY.notifyType, 2, [current]))[1]);
    for (const block of notify.blocks) {
      // Parameter kanal yang tidak dibaca dibiarkan kosong; hanya divalidasi bila kanalnya dipakai.
      const data = await device.tryRead(CHANNELS[block.name].slot, [current]);
      if (data?.length === 5) block.set(decode.slotNotify(data));
    }
  };

  const save = async () => {
    // Validasi dan susun semua perintah dulu, baru kirim.
    const writes = [];
    const add = (key, payload) => writes.push([key, payload]);
    const rangingValue = intValue(ranging, 'Ranging data');
    if (current === 3) add(KEY.inactivityTime, u16(intValue(inactivity, 'Waktu diam')));
    add(KEY.slotParams, encode.slotParams(current, {
      enable: Number(advEnable.checked), ranging: rangingValue, interval: intValue(advInterval, 'Adv interval') * 20, txPower: Number(advTx.value),
    }));
    add(KEY.advBeforeTrigger, [current, Number(beforeTrigger.checked)]);
    add(KEY.slotTrigger, encode.slotTrigger(current, {
      enable: Number(trigEnable.checked), ranging: rangingValue, interval: intValue(trigInterval, 'Trigger adv interval') * 20,
      txPower: Number(trigTx.value), time: intValue(trigTime, 'Lama advertising'),
    }));
    if (hasFrame) {
      if (frameType.value === '1') add(KEY.frameType, encode.frameUid(current, namespace.value, instance.value));
      else if (frameType.value === '2') add(KEY.frameType, encode.frameIBeacon(current, beaconUuid.value, intValue(major, 'Major'), intValue(minor, 'Minor')));
      else add(KEY.frameType, encode.frameAlarm(current));
    }
    for (const block of notify.active()) add(CHANNELS[block.name].slot, encode.slotNotify(current, block.get()));
    add(KEY.notifyType, [current, Number(notify.type.value)]);
    for (const [key, payload] of writes) await device.write(key, payload);
  };

  const heading = (label) => el('h2', { textContent: label });
  return [
    el('section', { className: 'card' }, row('Slot alarm', picker)),
    card(`${SLOTS[current]} alarm`, {
      rows: [
        heading('Slot advertisement'),
        row('Advertising aktif', advEnable),
        ...(hasFrame ? [row('Frame type', frameType), uidRows, ibeaconRows] : []),
        row('Adv interval', advInterval, '× 20 ms (1–500)'),
        row('Ranging data (dBm)', ranging, '-100 sampai 0'),
        row('Tx power', advTx),
        heading('Alarm mode'),
        row('Alarm aktif', trigEnable),
        row('Tetap advertising sebelum trigger', beforeTrigger),
        ...(current === 3 ? [row('Waktu diam (detik)', inactivity)] : []),
        row('Lama advertising (detik)', trigTime),
        row('Trigger adv interval', trigInterval, '× 20 ms (1–500)'),
        row('Trigger Tx power', trigTx),
        heading('Notifikasi saat trigger'),
        ...notify.rows,
      ],
      load,
      save,
    }),
  ];
}

function switchTab() {
  const switches = [
    ['Connectable', KEY.connectable, 'Matikan connectable? Perangkat tidak akan bisa dihubungkan lagi untuk dikonfigurasi.', 'off'],
    ['Verifikasi password', KEY.verifyPassword, 'Aktifkan password? Pastikan kamu tahu password perangkat saat ini.', 'on'],
    info.type === 'cr' && ['Matikan beacon lewat tombol', KEY.buttonPowerOff],
    ['Reset beacon lewat tombol', KEY.buttonReset],
    ['Scan response packet', KEY.scanResponse],
    ['Dismiss alarm lewat tombol', KEY.dismissByButton],
  ].filter(Boolean);

  const rows = [];
  const loaders = [];
  for (const [label, key, warning, warnWhen] of switches) {
    const box = checkbox();
    box.disabled = true;
    rows.push(row(label, box));
    const load = async () => {
      box.checked = (await readExact(key, 1))[0] === 1;
      box.disabled = false;
    };
    loaders.push(load);
    box.onchange = async () => {
      const next = box.checked;
      if (warning && next === (warnWhen === 'on') && !(await ask(warning))) {
        box.checked = !next;
        return;
      }
      box.disabled = true;
      await run(null, async () => {
        await device.write(key, [Number(next)]);
      }, `${label}: ${next ? 'aktif' : 'nonaktif'}`);
      await run(null, load);
    };
  }
  return [card('Quick switch', {
    rows,
    note: 'Perubahan langsung ditulis ke perangkat.',
    load: async () => {
      for (const load of loaders) await load();
    },
  })];
}

function reminderTab() {
  const remote = channelNames().map((name) => {
    const block = notifyInputs(name);
    return card(`Remote reminder: ${CHANNELS[name].label}`, {
      rows: [block.node],
      load: async () => block.set(decode.notify(await readExact(CHANNELS[name].remote, 4))),
      extra: [button('Bunyikan sekarang', () => device.write(CHANNELS[name].remote, encode.notify(block.get())), { success: 'Perintah terkirim' })],
    });
  });

  const dismiss = notifyEditor();
  const dismissCard = card('Dismiss alarm', {
    rows: dismiss.rows,
    load: async () => {
      dismiss.setType((await readExact(KEY.dismissType, 1))[0]);
      for (const block of dismiss.blocks) {
        const data = await device.tryRead(CHANNELS[block.name].dismiss);
        if (data?.length === 4) block.set(decode.notify(data));
      }
    },
    save: async () => {
      const writes = dismiss.active().map((b) => [CHANNELS[b.name].dismiss, encode.notify(b.get())]);
      writes.push([KEY.dismissType, [Number(dismiss.type.value)]]);
      for (const [key, payload] of writes) await device.write(key, payload);
    },
    extra: [button('Dismiss alarm sekarang', () => device.write(KEY.dismissAlarm), { className: 'secondary', success: 'Alarm di-dismiss' })],
  });

  return [dismissCard, ...remote];
}

function settingTab() {
  const click = numberInput(5, 15);
  const cards = [card('Interval klik efektif', {
    rows: [row('Interval', click, '× 100 ms (5–15)')],
    load: async () => (click.value = toU16(await readExact(KEY.clickInterval, 2)) / 100),
    save: () => device.write(KEY.clickInterval, u16(intValue(click, 'Interval klik') * 100)),
  })];

  const counts = [
    ['Single press', KEY.countSingle, KEY.clearSingle],
    ['Double press', KEY.countDouble, KEY.clearDouble],
    ['Long press', KEY.countLong, KEY.clearLong],
  ].map(([label, key, clearKey]) => ({ label, key, clearKey, value: el('span', { textContent: '-' }) }));
  const clock = el('span', { textContent: '-' });
  const loadEvents = async () => {
    for (const c of counts) c.value.textContent = toU16(await readExact(c.key, 2));
    if (info.type === 'cr') clock.textContent = new Date(decode.systemTime(await readExact(KEY.systemTime, 8))).toISOString();
  };
  cards.push(card('Alarm event', {
    rows: [
      el('dl', {}, ...counts.flatMap((c) => [el('dt', { textContent: c.label }), el('dd', {}, c.value)]),
        ...(info.type === 'cr' ? [el('dt', { textContent: 'Waktu perangkat (UTC)' }), el('dd', {}, clock)] : [])),
    ],
    load: loadEvents,
    extra: [
      ...counts.map((c) => button(`Hapus ${c.label.toLowerCase()}`, async () => {
        await device.write(c.clearKey);
        await loadEvents();
      }, { className: 'secondary', confirm: `Hapus penghitung ${c.label}?` })),
      info.type === 'cr' && button('Sinkronkan waktu', async () => {
        await device.write(KEY.systemTime, encode.systemTime(Date.now()));
        await loadEvents();
      }, { success: 'Waktu disinkronkan' }),
    ].filter(Boolean),
  }));

  if (info.hasAcc) {
    const enable = checkbox();
    const time = numberInput(1, 65535);
    cards.push(card('Power saving', {
      rows: [row('Mode hemat daya', enable), row('Waktu diam (detik)', time, 'Setelah diam selama ini, advertising berhenti sampai perangkat bergerak.')],
      load: async () => {
        enable.checked = (await readExact(KEY.powerSaving, 1))[0] === 1;
        time.value = toU16(await readExact(KEY.powerSavingTime, 2));
      },
      save: async () => {
        if (enable.checked) await device.write(KEY.powerSavingTime, u16(intValue(time, 'Waktu diam')));
        await device.write(KEY.powerSaving, [Number(enable.checked)]);
      },
    }));

    const scale = select(AXIS_SCALES.map((s, i) => [i, s]));
    const rate = select(AXIS_RATES.map((r, i) => [i, r]));
    const threshold = numberInput(1, 2048);
    const unit = el('span', { className: 'note' });
    const showUnit = () => (unit.textContent = `Satuan threshold: × ${AXIS_UNITS[scale.value] ?? '?'} mg`);
    scale.onchange = showUnit;
    const live = el('p', { textContent: 'X: -   Y: -   Z: -' });
    accView = live;
    let streaming = false;
    const stream = button('Mulai data live', async () => {
      await device.transport.setAccNotify(!streaming);
      streaming = !streaming;
      stream.textContent = streaming ? 'Stop data live' : 'Mulai data live';
    }, { className: 'secondary' });
    cards.push(card('Accelerometer 3-axis', {
      rows: [row('Full-scale', scale), row('Sampling rate', rate), row('Motion threshold', threshold, '1–2048'), unit, live],
      load: async () => {
        const a = decode.axis(await readExact(KEY.axis, 4));
        rate.value = a.rate;
        scale.value = a.scale;
        threshold.value = a.threshold;
        showUnit();
      },
      save: () => device.write(KEY.axis, encode.axis({ rate: Number(rate.value), scale: Number(scale.value), threshold: intValue(threshold, 'Threshold') })),
      extra: [stream],
    }));
  }
  return cards;
}

let accView = null;
function showAcc(bytes) {
  if (!accView || bytes.length < 10) return;
  const axis = (i) => (toInt8(bytes[i]) << 8) | bytes[i + 1];
  accView.textContent = `X: ${axis(4)} mg   Y: ${axis(6)} mg   Z: ${axis(8)} mg`;
}

const TABS = {
  device: ['Perangkat', deviceTab],
  alarm: ['Alarm mode', alarmTab],
  switch: ['Quick switch', switchTab],
  reminder: ['Reminder', reminderTab],
  setting: ['Setting', settingTab],
};

function render() {
  if (accView) {
    accView = null;
    device.transport.setAccNotify(false).catch(() => {});
  }
  $('tabs').replaceChildren(...Object.entries(TABS).map(([id, [label]]) => {
    const b = el('button', { type: 'button', textContent: label });
    b.setAttribute('aria-current', id === tab);
    b.onclick = () => {
      tab = id;
      render();
    };
    return b;
  }));
  $('panel').replaceChildren(...TABS[tab][1]());
}

// ---------- koneksi ----------

function setConnected(on, label) {
  $('connect').hidden = on;
  $('workspace').hidden = !on;
  $('disconnect').hidden = !on;
  $('status').textContent = on ? label : 'Belum terhubung';
  if (!on) {
    accView = null;
    $('panel').replaceChildren();
    if ($('dialog').open) $('dialog').close('cancel');
  }
}

async function open(transport) {
  const reasons = { 2: 'Password diganti. Hubungkan ulang dengan password baru.', 3: 'Factory reset berhasil. Perangkat terputus.', 4: 'Perangkat memutus koneksi.' };
  const current = new Device(transport, {
    log: logLine,
    onAcc: showAcc,
    onDisconnect: (reason) => {
      if (device !== current) return;
      device = null;
      setConnected(false);
      toast(reasons[reason] ?? 'Koneksi terputus', !reasons[reason]);
    },
  });
  $('status').textContent = 'Menghubungkan…';
  try {
    info = await current.open({
      variant: $('variant').value,
      password: $('password').value,
      askPassword: () => ask('Masukkan password perangkat', { input: true }),
    });
  } catch (e) {
    current.close();
    setConnected(false);
    throw e;
  }
  device = current;
  tab = 'device';
  slot = 0;
  setConnected(true, `${transport.name} · BXP-B-${info.type.toUpperCase()}`);
  render();
}

$('scan').onclick = () => run($('scan'), async () => {
  const transport = new BluetoothTransport();
  try {
    await transport.pick($('prefix').value.trim());
  } catch (e) {
    if (e.name === 'NotFoundError') return; // pengguna menutup dialog pemilihan
    throw e;
  }
  await open(transport);
});

$('demo').onclick = () => run($('demo'), () => open(new MockTransport($('variant').value === 'd' ? 'd' : 'cr')));

$('disconnect').onclick = () => device?.close();

if (!BluetoothTransport.supported()) {
  $('unsupported').hidden = false;
  $('scan').disabled = true;
}
