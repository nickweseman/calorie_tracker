import { round } from './nutrients.ts';

/**
 * Etekcity Smart Nutrition Scale (ESN00) BLE GATT protocol decoder.
 *
 * Packet framing (from hertzg/metekcity and verified in listener/read_food.py):
 *   FE EF C0 A2 | type (1 B) | length (1 B) | payload[length] | checksum (1 B)
 *   checksum = (type + length + sum(payload)) & 0xFF
 *
 * Type 0xD0 (measurement) payload (5+ bytes):
 *   [0]    sign: 0 = +, 1 = -
 *   [1..2] magnitude: uint16 big-endian, tenths of the reported unit
 *   [3]    unit code (0 g, 1 lb:oz, 2 mL water, 3 fl oz water, 4 mL milk, 5 fl oz milk, 6 oz)
 *   [4]    settled: 1 = stable, 0 = settling
 */

export const ESN00_DEVICE_NAME = 'Etekcity Nutrition Scale';
export const ESN00_NAME_PREFIX = 'Etekcity';

export const ESN00_SERVICE_SHORT = 0x1910;
export const ESN00_SERVICE_UUID = '00001910-0000-1000-8000-00805f9b34fb';
export const ESN00_READ_UUID = '00002c10-0000-1000-8000-00805f9b34fb';
export const ESN00_WRITE_UUID = '00002c11-0000-1000-8000-00805f9b34fb';
export const ESN00_NOTIFY_UUID = '00002c12-0000-1000-8000-00805f9b34fb';

export const ESN00_HEADER = [0xfe, 0xef, 0xc0, 0xa2] as const;

export const ESN00_UNITS: Record<number, string> = {
  0: 'g',
  1: 'lb:oz',
  2: 'mL',
  3: 'fl oz',
  4: 'mL milk',
  5: 'fl oz milk',
  6: 'oz',
};

export const ESN00_PACKET_TYPES: Record<number, string> = {
  0xd0: 'measurement',
  0xd1: 'unit',
  0xd3: 'tare',
  0xd5: 'auto-off',
  0xe0: 'error',
  0xe4: 'item',
};

export const ESN00_TYPE_MEASUREMENT = 0xd0;

const GRAMS_PER_OZ = 28.349523125;
const MILK_DENSITY_G_PER_ML = 1.03;

export interface Esn00Packet {
  type: number;
  payload: Uint8Array;
  checksumOk: boolean;
}

export interface Esn00Measurement {
  /** Signed raw integer in tenths of the reported unit. */
  raw: number;
  /** Signed value in the scale's current unit (raw / 10). */
  value: number;
  unitCode: number;
  unit: string;
  /** Weight in grams when directly convertible (g, mL water, mL milk, oz); null otherwise. */
  grams: number | null;
  settled: boolean;
}

export type Esn00Event =
  | { kind: 'measurement'; measurement: Esn00Measurement }
  | { kind: 'other'; type: number; name: string; payload: Uint8Array };

function findHeader(data: Uint8Array, fromIndex: number): number {
  const limit = data.length - ESN00_HEADER.length;
  for (let i = fromIndex; i <= limit; i++) {
    if (
      data[i] === ESN00_HEADER[0] &&
      data[i + 1] === ESN00_HEADER[1] &&
      data[i + 2] === ESN00_HEADER[2] &&
      data[i + 3] === ESN00_HEADER[3]
    ) {
      return i;
    }
  }
  return -1;
}

/** Build a framed ESN00 packet with valid header and checksum. */
export function buildEsn00Packet(type: number, payload: Uint8Array): Uint8Array {
  const length = payload.length & 0xff;
  let sum = (type & 0xff) + length;
  for (let i = 0; i < length; i++) sum += payload[i]!;
  const out = new Uint8Array(6 + length + 1);
  out[0] = ESN00_HEADER[0];
  out[1] = ESN00_HEADER[1];
  out[2] = ESN00_HEADER[2];
  out[3] = ESN00_HEADER[3];
  out[4] = type & 0xff;
  out[5] = length;
  out.set(payload.subarray(0, length), 6);
  out[6 + length] = sum & 0xff;
  return out;
}

/** Split one BLE notification into framed ESN00 packets with checksum status. */
export function splitEsn00Packets(data: Uint8Array): Esn00Packet[] {
  const packets: Esn00Packet[] = [];
  let i = findHeader(data, 0);
  while (i !== -1 && i + 6 <= data.length) {
    const type = data[i + 4]!;
    const length = data[i + 5]!;
    const end = i + 6 + length;
    if (end >= data.length) break;
    const payload = data.subarray(i + 6, end);
    const checksum = data[end]!;
    let sum = type + length;
    for (let j = 0; j < payload.length; j++) sum += payload[j]!;
    packets.push({
      type,
      payload,
      checksumOk: (sum & 0xff) === checksum,
    });
    i = findHeader(data, end + 1);
  }
  return packets;
}

/** Convert an ESN00 reading value to grams when the unit has a direct conversion. */
export function esn00ValueToGrams(value: number, unitCode: number): number | null {
  switch (unitCode) {
    case 0: // g
    case 2: // mL water (1 g/mL)
      return round(value, 1);
    case 4: // mL milk (~1.03 g/mL)
      return round(value * MILK_DENSITY_G_PER_ML, 1);
    case 6: // oz
      return round(value * GRAMS_PER_OZ, 1);
    default:
      return null;
  }
}

/** Parse a 0xD0 measurement payload. Returns null if the payload is too short. */
export function parseEsn00Measurement(payload: Uint8Array): Esn00Measurement | null {
  if (payload.length < 5) return null;
  const sign = payload[0] === 1 ? -1 : 1;
  const magnitude = ((payload[1]! << 8) | payload[2]!) & 0xffff;
  const raw = sign * magnitude;
  // Avoid -0 when raw is 0 with sign bit set.
  const value = raw === 0 ? 0 : raw / 10;
  const unitCode = payload[3]!;
  const unit = ESN00_UNITS[unitCode] ?? `unit ${unitCode}`;
  const settled = payload[4] === 1;
  const grams = esn00ValueToGrams(value, unitCode);
  return { raw, value, unitCode, unit, grams, settled };
}

/**
 * Decode a raw BLE notification (Uint8Array or DataView) into valid ESN00 events.
 * Packets with invalid checksums or malformed payloads are skipped.
 */
export function decodeEsn00Notification(input: Uint8Array | DataView): Esn00Event[] {
  const bytes =
    input instanceof DataView
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : input;
  const events: Esn00Event[] = [];
  for (const packet of splitEsn00Packets(bytes)) {
    if (!packet.checksumOk) continue;
    if (packet.type === ESN00_TYPE_MEASUREMENT) {
      const measurement = parseEsn00Measurement(packet.payload);
      if (measurement) events.push({ kind: 'measurement', measurement });
      continue;
    }
    events.push({
      kind: 'other',
      type: packet.type,
      name: ESN00_PACKET_TYPES[packet.type] ?? `type 0x${packet.type.toString(16).toUpperCase().padStart(2, '0')}`,
      payload: packet.payload,
    });
  }
  return events;
}
