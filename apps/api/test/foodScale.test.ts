import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ESN00_TYPE_MEASUREMENT,
  buildEsn00Packet,
  decodeEsn00Notification,
  esn00ValueToGrams,
  parseEsn00Measurement,
  splitEsn00Packets,
} from '@eats/shared';

function makeMeasurementPayload(opts: {
  negative?: boolean;
  tenths: number;
  unitCode?: number;
  settled?: boolean;
}): Uint8Array {
  const { negative = false, tenths, unitCode = 0, settled = true } = opts;
  return new Uint8Array([
    negative ? 1 : 0,
    (tenths >> 8) & 0xff,
    tenths & 0xff,
    unitCode,
    settled ? 1 : 0,
  ]);
}

describe('ESN00 food scale protocol', () => {
  it('splits single and concatenated framed packets and verifies checksums', () => {
    const p1 = buildEsn00Packet(
      ESN00_TYPE_MEASUREMENT,
      makeMeasurementPayload({ tenths: 1425, settled: true }),
    );
    const p2 = buildEsn00Packet(0xd3, new Uint8Array([0x01]));
    const combined = new Uint8Array(2 + p1.length + p2.length);
    combined[0] = 0x00;
    combined[1] = 0xff;
    combined.set(p1, 2);
    combined.set(p2, 2 + p1.length);

    const packets = splitEsn00Packets(combined);
    assert.equal(packets.length, 2);
    assert.equal(packets[0]!.type, ESN00_TYPE_MEASUREMENT);
    assert.equal(packets[0]!.checksumOk, true);
    assert.equal(packets[1]!.type, 0xd3);
    assert.equal(packets[1]!.checksumOk, true);
  });

  it('flags bad checksums and ignores truncated trailing packets', () => {
    const valid = buildEsn00Packet(
      ESN00_TYPE_MEASUREMENT,
      makeMeasurementPayload({ tenths: 500 }),
    );
    const bad = new Uint8Array(valid);
    bad[bad.length - 1] = (bad[bad.length - 1]! + 1) & 0xff;

    const splitBad = splitEsn00Packets(bad);
    assert.equal(splitBad.length, 1);
    assert.equal(splitBad[0]!.checksumOk, false);
    assert.deepEqual(decodeEsn00Notification(bad), []);

    // Truncated packet missing checksum byte
    const truncated = valid.subarray(0, valid.length - 1);
    assert.deepEqual(splitEsn00Packets(truncated), []);
  });

  it('parses big-endian grams, settling state, negative weights, and zero', () => {
    // 142.5 g settled (1425 = 0x0591)
    const m1 = parseEsn00Measurement(
      makeMeasurementPayload({ tenths: 1425, unitCode: 0, settled: true }),
    );
    assert.deepEqual(m1, {
      raw: 1425,
      value: 142.5,
      unitCode: 0,
      unit: 'g',
      grams: 142.5,
      settled: true,
    });

    // -12.3 g settling
    const m2 = parseEsn00Measurement(
      makeMeasurementPayload({ negative: true, tenths: 123, unitCode: 0, settled: false }),
    );
    assert.deepEqual(m2, {
      raw: -123,
      value: -12.3,
      unitCode: 0,
      unit: 'g',
      grams: -12.3,
      settled: false,
    });

    // -0 should normalize to +0
    const mZero = parseEsn00Measurement(
      makeMeasurementPayload({ negative: true, tenths: 0, unitCode: 0, settled: true }),
    );
    assert.equal(Object.is(mZero?.value, 0), true);
    assert.equal(Object.is(mZero?.grams, 0), true);

    // Too short
    assert.equal(parseEsn00Measurement(new Uint8Array([0, 0, 1, 0])), null);
  });

  it('converts supported units to grams and returns null for compound/unsupported units', () => {
    assert.equal(esn00ValueToGrams(250, 0), 250); // g
    assert.equal(esn00ValueToGrams(250, 2), 250); // mL water
    assert.equal(esn00ValueToGrams(100, 4), 103); // mL milk
    assert.equal(esn00ValueToGrams(4, 6), 113.4); // 4 oz -> 113.4 g
    assert.equal(esn00ValueToGrams(12, 1), null); // lb:oz
    assert.equal(esn00ValueToGrams(8, 3), null); // fl oz water
    assert.equal(esn00ValueToGrams(8, 5), null); // fl oz milk
    assert.equal(esn00ValueToGrams(10, 99), null); // unknown
  });

  it('decodes sliced DataView notifications with non-zero byteOffset', () => {
    const packet = buildEsn00Packet(
      ESN00_TYPE_MEASUREMENT,
      makeMeasurementPayload({ tenths: 3180, unitCode: 0, settled: true }),
    );
    const backing = new Uint8Array(packet.length + 8);
    backing.fill(0xaa);
    backing.set(packet, 4);
    const view = new DataView(backing.buffer, 4, packet.length);

    const events = decodeEsn00Notification(view);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.kind, 'measurement');
    if (events[0]!.kind === 'measurement') {
      assert.equal(events[0]!.measurement.grams, 318);
      assert.equal(events[0]!.measurement.settled, true);
    }
  });

  it('decodes non-measurement events with human-readable names', () => {
    const autoOff = buildEsn00Packet(0xd5, new Uint8Array([0x00]));
    const events = decodeEsn00Notification(autoOff);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.kind, 'other');
    if (events[0]!.kind === 'other') {
      assert.equal(events[0]!.type, 0xd5);
      assert.equal(events[0]!.name, 'auto-off');
    }
  });
});
