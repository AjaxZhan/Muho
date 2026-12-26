import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Mission } from '../types/muho';

type Position = 'before' | 'after' | 'invalid';
interface DropTarget {
  missionId: string;
  id: string;
  position: Position;
}

interface Gesture {
  row: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  dragging: boolean;
  frame?: number;
}

function targetAt({ row, x, y }: Gesture): DropTarget | null {
  const hit = document.elementFromPoint(x, y);
  let target = hit?.closest<HTMLElement>('[data-node-id]');
  // Include the narrow gutter between rows, where the insertion line sits.
  if (hit === row.parentElement) {
    target = document.elementFromPoint(x, y + 3)?.closest<HTMLElement>('[data-node-id]')
      ?? document.elementFromPoint(x, y - 3)?.closest<HTMLElement>('[data-node-id]');
  }
  if (!target || target === row || target.parentElement !== row.parentElement) return null;
  const { nodeId: id, missionId } = target.dataset;
  if (!id || !missionId) return null;
  if (target.dataset.parentId !== row.dataset.parentId) return { missionId, id, position: 'invalid' };

  const rect = target.getBoundingClientRect();
  const offset = y - rect.top - rect.height / 2;
  // Dropping on a row's center should swap adjacent siblings in either direction.
  const before = Math.abs(offset) < 4 ? rect.top < row.getBoundingClientRect().top : offset < 0;
  return { missionId, id, position: before ? 'before' : 'after' };
}

export function useNodeReorder(onReorder?: (missionId: string, ids: string[]) => void) {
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
    setMarker(previous => {
      if (previous?.missionId === next?.missionId && previous?.id === next?.id &&
          previous?.position === next?.position) return previous;
      return next;
    });
  }

  function start(event: PointerEvent<HTMLElement>, label: string) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    if (!onReorder) return;
    const target = event.target as Element;
    if (target.closest('button')) return;
    // Keep ordinary touch swipes available for scrolling the node list.
    if (event.pointerType === 'touch' && !target.closest('[data-node-grip]')) return;
    const { currentTarget: row, pointerId, clientX: x, clientY: y } = event;
    row.setPointerCapture(pointerId);
    gesture.current = { row, pointerId, startX: x, startY: y, x, y, dragging: false };
    if (preview.current) preview.current.textContent = label;
  }

  function move(event: PointerEvent<HTMLElement>) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    if (!current.dragging && Math.hypot(x - current.startX, y - current.startY) < 4) return;
    current.dragging = true;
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
    const target = current.dragging && targetAt({ ...current, x: event.clientX, y: event.clientY });
    cancel();
    if (!target || target.position === 'invalid') return;

    const source = current.row.dataset.nodeId;
    if (!source || mission.id !== target.missionId) return;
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

  function dropMark(missionId: string, nodeId: string) {
    if (marker?.missionId !== missionId || marker.id !== nodeId) return null;
    return marker.position;
  }

  return { start, move, finish, cancel, preview, suppressClick, dropMark };
}
