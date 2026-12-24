import { tr } from '../i18n';
import type { MuhoNode } from '../types/muho';

export function messageQueueHint(node?: MuhoNode): string {
  if (node?.reconcileState === 'machine_offline') return tr('设备离线，重新连接后自动发送');
  if (node?.agentLost || node?.status === 'disconnected') return tr('恢复会话后自动发送');
  switch (node?.status) {
    case 'blocked':
      return tr('请先处理终端提示，随后自动发送');
    case 'need_human':
      return tr('有待确认事项，请查看收件箱');
    case 'working':
      return tr('本轮结束后自动发送，无需操作');
    case 'idle':
    case 'done':
      return tr('等待系统自动发送，无需重发');
    default:
      return tr('已排队，打开节点查看进度');
  }
}
