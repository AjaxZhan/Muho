import { useMemo } from 'react';
import { getLocale, tr } from '../i18n';
import { MuhoNode, nodeDisplayName } from '../types/muho';
import { parentChoices } from '../utils/nodeTree';
import { Select, SelectOption } from './Select';

interface ParentNodeSelectProps {
  nodes: MuhoNode[];
  editingId?: string;
  value: string;
  onChange: (id: string) => void;
  size: 'sm' | 'md';
}

export function ParentNodeSelect({ nodes, editingId, ...props }: ParentNodeSelectProps) {
  const options = useMemo<SelectOption[]>(() => [
    { value: '', label: tr('无（独立根节点）') },
    ...parentChoices(nodes, editingId).map(({ node, depth, path }) => {
      const name = nodeDisplayName(node);
      return {
        value: node.id,
        label: editingId && name !== node.id ? `${name} (${node.id})` : node.id,
        meta: node.hc.machine,
        depth,
        title: path,
      };
    }),
  ], [getLocale(), nodes, editingId]);

  return <Select {...props} mono options={options} minMenuWidth={260} className="w-full" />;
}
