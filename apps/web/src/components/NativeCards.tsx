import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { native, useNativeStatus, type NativeScreen } from '../lib/native.ts';
import { Button, Card, ErrorNote } from './ui.tsx';

const SCREENS: { screen: NativeScreen; label: string; hint: string }[] = [
  { screen: 'phone', label: 'Body scale and sync', hint: 'Armed state, last capture, waiting logs' },
  { screen: 'weigh', label: 'Weigh now', hint: 'Live weight from the body scale' },
  { screen: 'held', label: 'Held weigh-ins', hint: 'Claim or discard readings that may not be yours' },
  { screen: 'health', label: 'Apple Health', hint: 'What is written and read' },
  { screen: 'measure', label: 'Waist and calipers', hint: 'Quick measurement entry' },
  { screen: 'backup', label: 'Backup', hint: 'Save what only this phone knows' },
  { screen: 'diagnostics', label: 'Diagnostics', hint: 'Versions, logs, permissions' },
];

/** Inside the iPhone app: the way to its own screens. */
export function NativeCard() {
  if (!native) return null;
  return (
    <Card>
      <h2 className="text-ink mb-1 text-[15px] font-semibold">This iPhone</h2>
      <ul className="divide-line divide-y">
        {SCREENS.map((s) => (
          <li key={s.screen}>
            <button
              type="button"
              onClick={() => native?.open(s.screen)}
              className="flex min-h-13 w-full items-center justify-between gap-3 py-2 text-left"
            >
              <span>
                <span className="text-ink block text-sm font-medium">{s.label}</span>
                <span className="text-muted block text-[12px]">{s.hint}</span>
              </span>
              <span aria-hidden className="text-faint">›</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="text-faint mt-2 text-xs">iPhone app {native.appVersion}</p>
    </Card>
  );
}

/** Inside the iPhone app, above the day: only when something needs a look. */
export function NativeStrip() {
  const status = useNativeStatus();
  if (!native || !status) return null;
  const parts = [
    status.held > 0 ? `${status.held} held weigh-in${status.held === 1 ? '' : 's'}` : null,
    status.failed > 0 ? `${status.failed} not accepted` : null,
    status.waiting > 0 ? `${status.waiting} waiting to send` : null,
    status.scaleOk ? null : status.scale,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <button
      type="button"
      onClick={() => native?.open(status.held > 0 ? 'held' : 'phone')}
      className="bg-surface text-muted mb-3 flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px]"
    >
      <span>{parts.join(' · ')}</span>
      <span aria-hidden className="text-faint">›</span>
    </button>
  );
}

/** In the browser: makes the one-time link that connects the iPhone app. */
export function PairPhoneCard() {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ['native-devices'],
    queryFn: api.nativeDevices,
    enabled: !native,
    retry: false,
  });
  const pair = useMutation({ mutationFn: api.nativePairing });
  const forget = useMutation({
    mutationFn: api.nativeForget,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['native-devices'] }),
  });
  const [copied, setCopied] = useState(false);

  // The server has no such route until the feature is switched on.
  if (native || !status.data) return null;

  return (
    <Card>
      <h2 className="text-ink mb-1 text-[15px] font-semibold">iPhone app</h2>
      <p className="text-muted mb-3 text-[13px]">
        Make a link, open it on the iPhone or paste it into the app. It works once, for ten
        minutes.
      </p>
      {pair.data ? (
        <div className="space-y-2">
          <p className="bg-surface text-ink figure rounded-xl px-3 py-3 text-[13px] break-all select-all">
            {pair.data.link}
          </p>
          <Button
            className="w-full"
            onClick={() => {
              void navigator.clipboard.writeText(pair.data.link).then(() => setCopied(true));
            }}
          >
            {copied ? 'Copied' : 'Copy link'}
          </Button>
        </div>
      ) : (
        <Button className="w-full" disabled={pair.isPending} onClick={() => pair.mutate()}>
          Pair an iPhone
        </Button>
      )}
      {pair.error && <ErrorNote>Couldn't make a link. Try again.</ErrorNote>}
      {status.data.devices.length > 0 && (
        <ul className="divide-line mt-3 divide-y">
          {status.data.devices.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 py-2">
              <span className="text-ink text-sm">
                {d.name}
                <span className="text-faint block text-xs">
                  {d.lastSeenAt ? `Last seen ${new Date(d.lastSeenAt).toLocaleString()}` : 'Not seen yet'}
                </span>
              </span>
              <button
                type="button"
                disabled={forget.isPending}
                onClick={() => forget.mutate(d.id)}
                className="text-danger min-h-9 px-2 text-[13px] font-medium"
              >
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
