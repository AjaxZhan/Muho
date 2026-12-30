import { useEffect, useState } from 'react';
import { Activity, ArrowDown, ArrowUp } from 'lucide-react';
import { tr } from '../i18n';
import { getProxyTraffic, type ProxyTraffic } from '../utils/desktopBridge';
import { formatByteSize } from '../utils/fileSandbox';

const SAMPLE_MS = 2000;
const TIMEOUT_MS = 4000;
let nextProbeId = 0;

type Sample = ProxyTraffic & { time: number };
type Latency = number | 'timeout' | null;

export function trafficRates(previous: Sample, current: Sample) {
  const seconds = (current.time - previous.time) / 1000;
  if (seconds <= 0 || current.sent < previous.sent || current.received < previous.received) {
    return null;
  }
  return {
    up: Math.round((current.sent - previous.sent) / seconds),
    down: Math.round((current.received - previous.received) / seconds),
  };
}

interface Props {
  socket: WebSocket | null;
  showTraffic: boolean;
}

export function RemoteConnectionStats({ socket, showTraffic }: Props) {
  const [latency, setLatency] = useState<Latency>(null);
  const [rates, setRates] = useState<ReturnType<typeof trafficRates>>(null);

  useEffect(() => {
    if (!socket) {
      setLatency(null);
      setRates(null);
      return;
    }

    let pending: { id: number; start: number } | null = null;
    let previous: Sample | null = null;
    let timer: number | undefined;
    let reading = false;
    let generation = 0;

    const readTraffic = async () => {
      if (!showTraffic || reading) return;
      const version = generation;
      reading = true;
      const totals = await getProxyTraffic().catch(() => null);
      reading = false;
      if (version !== generation) return;
      const current = totals && { ...totals, time: performance.now() };
      setRates(previous && current ? trafficRates(previous, current) : null);
      previous = current;
    };

    const sample = () => {
      if (socket.readyState !== WebSocket.OPEN) return;
      void readTraffic();
      const now = performance.now();
      if (!pending || now - pending.start >= TIMEOUT_MS) {
        if (pending) setLatency('timeout');
        pending = { id: ++nextProbeId, start: now };
        socket.send(JSON.stringify({ type: 'ping', id: pending.id }));
      }
      timer = window.setTimeout(sample, SAMPLE_MS);
    };

    const onMessage = (event: MessageEvent) => {
      if (!pending || typeof event.data !== 'string' || event.data.length > 96) return;
      try {
        const message = JSON.parse(event.data);
        if (message?.type !== 'pong' || message.id !== pending.id) return;
        const elapsed = performance.now() - pending.start;
        pending = null;
        setLatency(elapsed >= TIMEOUT_MS ? 'timeout' : Math.round(elapsed));
      } catch {
        // Other system events are handled by App.
      }
    };

    const stop = () => {
      window.clearTimeout(timer);
      generation++;
      pending = null;
      previous = null;
    };
    const onVisibilityChange = () => {
      stop();
      setLatency(null);
      setRates(null);
      if (!document.hidden) sample();
    };
    socket.addEventListener('message', onMessage);
    document.addEventListener('visibilitychange', onVisibilityChange);
    onVisibilityChange();
    return () => {
      stop();
      socket.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [socket, showTraffic]);

  const delay = latency === 'timeout' ? tr('超时') : latency === null ? '— ms' : `${latency} ms`;
  const up = rates ? `${formatByteSize(rates.up)}/s` : '—';
  const down = rates ? `${formatByteSize(rates.down)}/s` : '—';
  const description = !socket
    ? tr('正在等待 Server 连接')
    : showTraffic
      ? tr('本机到 Server 往返延迟 {0}，Muho 上行 {1}，下行 {2}', delay, up, down)
      : tr('本机到 Server 往返延迟 {0}，更新 Muho Desktop 可查看上下行速率', delay);

  return (
    <div
      role="group"
      title={description}
      aria-label={description}
      className="-mt-1 mb-2 flex shrink-0 flex-wrap items-center justify-between gap-x-1 whitespace-nowrap px-3.5 text-[10.5px] tabular-nums text-secondary"
    >
      <span className="inline-flex items-center gap-1">
        <Activity className={`h-3 w-3 ${latency === 'timeout' ? 'text-amber-500' : 'text-muted'}`} />
        {socket ? delay : tr('正在等待 Server 连接')}
      </span>
      {socket && showTraffic && (
        <>
          <span className="inline-flex items-center gap-0.5">
            <ArrowUp className="h-3 w-3 text-muted" />{up}
          </span>
          <span className="inline-flex items-center gap-0.5">
            <ArrowDown className="h-3 w-3 text-muted" />{down}
          </span>
        </>
      )}
    </div>
  );
}
