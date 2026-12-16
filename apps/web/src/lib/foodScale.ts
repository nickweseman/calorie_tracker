import {
  ESN00_NAME_PREFIX,
  ESN00_NOTIFY_UUID,
  ESN00_SERVICE_SHORT,
  ESN00_SERVICE_UUID,
  decodeEsn00Notification,
  type Esn00Measurement,
} from '@eats/shared';
import { useSyncExternalStore } from 'react';

/** Minimal structural types for Web Bluetooth (Chrome, Edge, Bluefy on iOS). */
interface WebBluetoothCharacteristic extends EventTarget {
  readonly value?: DataView | null;
  startNotifications(): Promise<WebBluetoothCharacteristic>;
  stopNotifications(): Promise<WebBluetoothCharacteristic>;
}

interface WebBluetoothService {
  getCharacteristic(uuid: string | number): Promise<WebBluetoothCharacteristic>;
}

interface WebBluetoothGattServer {
  readonly connected: boolean;
  connect(): Promise<WebBluetoothGattServer>;
  disconnect(): void;
  getPrimaryService(uuid: string | number): Promise<WebBluetoothService>;
}

interface WebBluetoothDevice extends EventTarget {
  readonly id?: string;
  readonly name?: string | null;
  readonly gatt?: WebBluetoothGattServer;
}

interface WebBluetooth {
  requestDevice(options: {
    filters?: Array<{ services?: Array<string | number>; namePrefix?: string }>;
    acceptAllDevices?: boolean;
    optionalServices?: Array<string | number>;
  }): Promise<WebBluetoothDevice>;
}

type NavigatorWithBluetooth = Navigator & { bluetooth?: WebBluetooth };

const NOTIFY_SHORT = 0x2c12;

export type FoodScaleStatus = 'disconnected' | 'connecting' | 'connected';

export interface FoodScaleSnapshot {
  supported: boolean;
  status: FoodScaleStatus;
  deviceName: string | null;
  reading: Esn00Measurement | null;
  stableGrams: number | null;
  updatedAt: number | null;
  error: string | null;
  canReconnect: boolean;
}

function getBluetooth(): WebBluetooth | null {
  if (typeof navigator === 'undefined') return null;
  const bt = (navigator as NavigatorWithBluetooth).bluetooth;
  return bt && typeof bt.requestDevice === 'function' ? bt : null;
}

export function isFoodScaleSupported(): boolean {
  return getBluetooth() !== null;
}

function isUserCancelError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'NotFoundError' || err.name === 'AbortError') return true;
  return /cancel/i.test(err.message);
}

function formatConnectError(err: unknown): string {
  if (err instanceof Error && err.message) {
    if (/GATT|service|characteristic|connect/i.test(err.message)) {
      return "Couldn't reach the scale. Make sure it's turned on and VeSync is closed, then try again.";
    }
    return err.message;
  }
  return "Couldn't connect to the food scale. Turn it on and close VeSync, then try again.";
}

const STABLE_MS = 500;
const CONNECT_TIMEOUT_MS = 12_000;

let activeDevice: WebBluetoothDevice | null = null;
let activeChar: WebBluetoothCharacteristic | null = null;
let connectInFlight: Promise<void> | null = null;
let stabilityTimer: ReturnType<typeof setTimeout> | null = null;
let candidateGrams: number | null = null;

let snapshot: FoodScaleSnapshot = {
  supported: isFoodScaleSupported(),
  status: 'disconnected',
  deviceName: null,
  reading: null,
  stableGrams: null,
  updatedAt: null,
  error: null,
  canReconnect: false,
};

function clearStabilityTimer() {
  if (stabilityTimer) {
    clearTimeout(stabilityTimer);
    stabilityTimer = null;
  }
  candidateGrams = null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

const listeners = new Set<() => void>();

function emit(patch: Partial<FoodScaleSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  for (const fn of listeners) fn();
}

function handleNotification(event: Event) {
  const target = event.target as WebBluetoothCharacteristic | null;
  const view = target?.value;
  if (!view) return;
  const events = decodeEsn00Notification(view);
  for (const ev of events) {
    if (ev.kind !== 'measurement') continue;
    const m = ev.measurement;
    const prev = snapshot.reading;
    if (
      prev &&
      prev.raw === m.raw &&
      prev.unitCode === m.unitCode &&
      prev.settled === m.settled
    ) {
      continue;
    }
    emit({ reading: m, updatedAt: Date.now(), error: null });
    if (m.settled && m.grams !== null && m.grams > 0) {
      const g = Math.round(m.grams * 10) / 10;
      if (candidateGrams === null || Math.abs(g - candidateGrams) > 0.5) {
        clearStabilityTimer();
        candidateGrams = g;
        stabilityTimer = setTimeout(() => {
          stabilityTimer = null;
          if (snapshot.status === 'connected' && snapshot.reading?.settled) {
            emit({ stableGrams: g });
          }
        }, STABLE_MS);
      }
    } else {
      clearStabilityTimer();
      if (snapshot.stableGrams !== null) {
        emit({ stableGrams: null });
      }
    }
  }
}

function handleDisconnected() {
  clearStabilityTimer();
  detachChar();
  emit({
    status: 'disconnected',
    reading: null,
    stableGrams: null,
    updatedAt: null,
    canReconnect: Boolean(activeDevice?.gatt),
  });
}

function detachChar() {
  if (!activeChar) return;
  activeChar.removeEventListener('characteristicvaluechanged', handleNotification);
  activeChar = null;
}

function detachDevice() {
  detachChar();
  if (activeDevice) {
    activeDevice.removeEventListener('gattserverdisconnected', handleDisconnected);
  }
}

async function requestScaleDevice(bt: WebBluetooth): Promise<WebBluetoothDevice> {
  try {
    return await bt.requestDevice({
      filters: [
        { services: [ESN00_SERVICE_UUID] },
        { namePrefix: ESN00_NAME_PREFIX },
      ],
      optionalServices: [ESN00_SERVICE_UUID],
    });
  } catch (err) {
    if (isUserCancelError(err)) throw err;
    // Some mobile Web Bluetooth implementations (including older Bluefy builds)
    // reject multi-filter arrays or 128-bit service filters; fall back to
    // acceptAllDevices with the ESN00 service listed as optional.
    if (err instanceof TypeError) {
      return await bt.requestDevice({
        acceptAllDevices: true,
        optionalServices: [ESN00_SERVICE_UUID],
      });
    }
    throw err;
  }
}

async function getPrimaryServiceWithFallback(
  server: WebBluetoothGattServer,
): Promise<WebBluetoothService> {
  try {
    return await server.getPrimaryService(ESN00_SERVICE_UUID);
  } catch {
    return await server.getPrimaryService(ESN00_SERVICE_SHORT);
  }
}

async function getNotifyCharacteristicWithFallback(
  service: WebBluetoothService,
): Promise<WebBluetoothCharacteristic> {
  try {
    return await service.getCharacteristic(ESN00_NOTIFY_UUID);
  } catch {
    return await service.getCharacteristic(NOTIFY_SHORT);
  }
}

async function attachAndListen(device: WebBluetoothDevice): Promise<void> {
  if (!device.gatt) {
    throw new Error('This browser does not expose GATT for the selected Bluetooth device.');
  }
  detachDevice();
  activeDevice = device;
  device.addEventListener('gattserverdisconnected', handleDisconnected);

  const server = device.gatt.connected
    ? device.gatt
    : await withTimeout(
        device.gatt.connect(),
        CONNECT_TIMEOUT_MS,
        'Timed out connecting to food scale. Make sure it is awake and VeSync is closed.',
      );
  const service = await withTimeout(
    getPrimaryServiceWithFallback(server),
    CONNECT_TIMEOUT_MS,
    'Timed out reading food scale GATT service.',
  );
  const char = await withTimeout(
    getNotifyCharacteristicWithFallback(service),
    CONNECT_TIMEOUT_MS,
    'Timed out subscribing to food scale notifications.',
  );

  activeChar = char;
  char.addEventListener('characteristicvaluechanged', handleNotification);
  await char.startNotifications();

  clearStabilityTimer();
  emit({
    status: 'connected',
    deviceName: device.name || 'Etekcity Nutrition Scale',
    reading: null,
    stableGrams: null,
    updatedAt: null,
    error: null,
    canReconnect: true,
  });
}

/**
 * Connect to the Etekcity Nutrition Scale via Web Bluetooth.
 * Must be triggered from a user gesture (button tap).
 */
export function connectFoodScale(opts?: { preferReconnect?: boolean }): Promise<void> {
  if (connectInFlight) return connectInFlight;
  const bt = getBluetooth();
  if (!bt) {
    emit({
      supported: false,
      status: 'disconnected',
      error: 'Web Bluetooth is not available in this browser.',
    });
    return Promise.resolve();
  }

  emit({ status: 'connecting', error: null });

  connectInFlight = (async () => {
    try {
      if (opts?.preferReconnect && activeDevice?.gatt) {
        try {
          await attachAndListen(activeDevice);
          return;
        } catch {
          // Fall through to fresh device picker if direct reconnect fails.
        }
      }
      const device = await requestScaleDevice(bt);
      await attachAndListen(device);
    } catch (err) {
      detachChar();
      if (isUserCancelError(err)) {
        emit({
          status: 'disconnected',
          error: null,
          canReconnect: Boolean(activeDevice?.gatt),
        });
      } else {
        emit({
          status: 'disconnected',
          reading: null,
          updatedAt: null,
          error: formatConnectError(err),
          canReconnect: Boolean(activeDevice?.gatt),
        });
      }
    } finally {
      connectInFlight = null;
    }
  })();

  return connectInFlight;
}

export function disconnectFoodScale(): void {
  clearStabilityTimer();
  const char = activeChar;
  const device = activeDevice;
  detachChar();
  if (char) {
    void char.stopNotifications().catch(() => {});
  }
  if (device?.gatt?.connected) {
    device.gatt.disconnect();
  }
  emit({
    status: 'disconnected',
    reading: null,
    stableGrams: null,
    updatedAt: null,
    error: null,
    canReconnect: Boolean(activeDevice?.gatt),
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): FoodScaleSnapshot {
  return snapshot;
}

export function useFoodScale(): FoodScaleSnapshot & {
  connect: (opts?: { preferReconnect?: boolean }) => Promise<void>;
  disconnect: () => void;
} {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    ...state,
    connect: connectFoodScale,
    disconnect: disconnectFoodScale,
  };
}
