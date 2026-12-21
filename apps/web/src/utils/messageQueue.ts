import type { MuhoNode } from '../types/muho';

export function messageQueueHint(node?: MuhoNode): string {
  if (node?.reconcileState === 'machine_offline') return '设备离线，重新连接后自动发送';
  if (node?.agentLost || node?.status === 'disconnected') return '恢复会话后自动发送';
  switch (node?.status) {
    case 'blocked':
      return '请先处理终端提示，随后自动发送';
    case 'need_human':
      return '有待确认事项，请查看收件箱';
    case 'working':
      return '本轮结束后自动发送，无需操作';
    case 'idle':
    case 'done':
      return '等待系统自动发送，无需重发';
    default:
      return '已排队，打开节点查看进度';
  }
}
