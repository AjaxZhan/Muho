import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { tr } from '../i18n';
import type { Mission } from '../types/muho';
import { nodeDropResolver, type DropPosition } from '../utils/nodeTree';

interface DropTarget {
  missionId: string;
  id: string | null;
  position: DropPosition;
}

interface Gesture {
  row: HTMLElement;
  label: string;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  resolve?: ReturnType<typeof nodeDropResolver>;
  frame?: number;
}

function targetAt({ row, x, y, resolve }: Gesture): DropTarget | null {
  if (!resolve) return null;
  const hit = document.elementFromPoint(x, y);
  let target = hit?.closest<HTMLElement>('[data-node-id], [data-mission-row]');
  // Include the narrow gutter between rows, where the insertion line sits.
  if (hit === row.parentElement) {
    target = document.elementFromPoint(x, y + 3)?.closest<HTMLElement>('[data-node-id]')
      ?? document.elementFromPoint(x, y - 3)?.closest<HTMLElement>('[data-node-id]');
  }
  const missionId = row.dataset.missionId;
  if (!target || !missionId || target.dataset.missionId !== missionId) return null;
  const id = target.dataset.nodeId ?? null;
  const rect = target.getBoundingClientRect();
  const position = resolve(id, (y - rect.top) / rect.height);
  return position ? { missionId, id, position } : null;
}

export function useNodeReorder(
  onReorder?: (missionId: string, ids: string[]) => void,
  onReparent?: (missionId: string, nodeId: string, parent: string | null) => void,
) {
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const preview = useRef<HTMLDivElement>(null);
  const [marker, setMarker] = useState<DropTarget | null>(null);

  function cancel() {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    if (current.frame !== undefined) cancelAnimationFrame(current.frame);
    if (current.row.hasPointerCapture(current.pointerId)) {
      current.row.releasePointerCapture(current.pointerId);
    }
    if (preview.current) preview.current.hidden = true;
    setMarker(null);
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !gesture.current) return;
      event.stopPropagation();
      cancel();
    }
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, []);

  function update(current: Gesture) {
    if (!current.row.isConnected) {
      cancel();
      return;
    }
    const list = current.row.closest<HTMLElement>('[data-tour="mission-list"]');
    if (list) {
      const rect = list.getBoundingClientRect();
      const { x, y } = current;
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        const delta = y < rect.top + 22 ? -6 : y > rect.bottom - 22 ? 6 : 0;
        const previous = list.scrollTop;
        list.scrollTop += delta;
        if (previous !== list.scrollTop) {
          current.frame = requestAnimationFrame(() => update(current));
        }
      }
    }
    const next = targetAt(current);
    if (preview.current) {
      const label = next?.position === 'inside'
        ? next.id === null ? tr('移到根级') : tr('设为子节点')
        : next?.position === 'invalid' ? tr('无法移到此处') : current.label;
      if (preview.current.textContent !== label) preview.current.textContent = label;
    }
    setMarker(previous => {
      if (previous?.missionId === next?.missionId && previous?.id === next?.id &&
          previous?.position === next?.position) return previous;
      return next;
    });
  }

  function start(event: PointerEvent<HTMLElement>, label: string) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    if (!onReorder && !onReparent) return;
    const target = event.target as Element;
    if (target.closest('button')) return;
    // Keep ordinary touch swipes available for scrolling the node list.
    if (event.pointerType === 'touch' && !target.closest('[data-node-grip]')) return;
    const { currentTarget: row, pointerId, clientX: x, clientY: y } = event;
    row.setPointerCapture(pointerId);
    gesture.current = { row, label, pointerId, startX: x, startY: y, x, y };
  }

  function move(event: PointerEvent<HTMLElement>, mission: Mission) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    if (!current.resolve) {
      const source = current.row.dataset.nodeId;
      if (!source || Math.hypot(x - current.startX, y - current.startY) < 4) return;
      current.resolve = nodeDropResolver(mission.nodes, source, Boolean(onReparent));
    }
    suppressClick.current = true;
    current.x = x;
    current.y = y;
    if (preview.current) {
      preview.current.hidden = false;
      preview.current.style.transform = `translate(${x + 12}px, ${y + 8}px)`;
    }
    if (current.frame !== undefined) cancelAnimationFrame(current.frame);
    update(current);
  }

  function finish(event: PointerEvent<HTMLElement>, mission: Mission) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    cancel();
    const source = current.row.dataset.nodeId;
    if (!source || !current.resolve || mission.id !== current.row.dataset.missionId) return;
    // A live snapshot may have changed the tree during the drag.
    const target = targetAt({
      ...current, x: event.clientX, y: event.clientY,
      resolve: nodeDropResolver(mission.nodes, source, Boolean(onReparent)),
    });
    if (!target || target.position === 'invalid') return;
    if (target.position === 'inside') {
      onReparent?.(mission.id, source, target.id);
      return;
    }
    if (target.id === null) return;
    const ids = mission.nodes.map(node => node.id);
    const from = ids.indexOf(source);
    if (from === -1) return;
    ids.splice(from, 1);
    const to = ids.indexOf(target.id);
    if (to === -1) return;
    const insert = target.position === 'before' ? to : to + 1;
    if (insert === from) return;
    ids.splice(insert, 0, source);
    onReorder?.(mission.id, ids);
  }

  function dropMark(missionId: string, nodeId: string | null) {
    if (marker?.missionId !== missionId || marker.id !== nodeId) return null;
    return marker.position;
  }

  return { start, move, finish, cancel, preview, suppressClick, dropMark };
}
