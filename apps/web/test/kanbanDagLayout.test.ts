import { describe, expect, test } from 'bun:test';
import type { KanbanCard } from '../src/types/muho.ts';
import {
  computeKanbanDagLayout,
  dagEdgeId,
  getRelatedChain,
  wouldCreateCycle,
} from '../src/utils/kanbanDagLayout.ts';

function makeCard(
  id: string,
  overrides: Partial<KanbanCard> = {},
): KanbanCard {
  return {
    id,
    title: `Task ${id}`,
    status: 'todo',
    priority: 'P1',
    assigneeNodeId: null,
    summary: '',
    dependsOn: [],
    updatedAt: '12:00',
    version: 1,
    customValues: {},
    ...overrides,
  };
}

describe('kanbanDagLayout', () => {
  test('layers DAG by longest path, separates isolated cards, and classifies ready vs blocked', () => {
    const cards: KanbanCard[] = [
      makeCard('A', { status: 'done', priority: 'P0' }),
      makeCard('B', { status: 'todo', dependsOn: ['A'] }),
      makeCard('C', { status: 'running', dependsOn: ['A'] }),
      makeCard('D', { status: 'todo', dependsOn: ['B', 'C'] }),
      makeCard('E', { status: 'backlog', dependsOn: ['D'] }),
      makeCard('ISO-1', { status: 'todo' }),
    ];

    const res = computeKanbanDagLayout(cards, 'LR');

    expect(res.layerCount).toBe(4);
    expect(res.connectedCount).toBe(5);
    expect(res.isolatedCount).toBe(1);

    expect(res.metaById.A.layer).toBe(0);
    expect(res.metaById.B.layer).toBe(1);
    expect(res.metaById.C.layer).toBe(1);
    expect(res.metaById.D.layer).toBe(2);
    expect(res.metaById.E.layer).toBe(3);
    expect(res.metaById['ISO-1'].isolated).toBe(true);

    // LR coordinates advance monotonically by layer
    expect(res.positions.A.x).toBeLessThan(res.positions.B.x);
    expect(res.positions.B.x).toBeLessThan(res.positions.D.x);
    expect(res.positions.D.x).toBeLessThan(res.positions.E.x);

    // Isolated card sits below connected band
    const maxConnectedY = Math.max(
      res.positions.A.y,
      res.positions.B.y,
      res.positions.C.y,
      res.positions.D.y,
      res.positions.E.y,
    );
    expect(res.positions['ISO-1'].y).toBeGreaterThan(maxConnectedY);

    // Semantic statuses: B (dep A is done) & ISO-1 (no deps) are ready; D (deps B, C not done) is blocked
    expect(res.metaById.A.semanticStatus).toBe('done');
    expect(res.metaById.B.semanticStatus).toBe('ready');
    expect(res.metaById.C.semanticStatus).toBe('running');
    expect(res.metaById.D.semanticStatus).toBe('blocked');
    expect(res.metaById.D.depDoneCount).toBe(0);
    expect(res.metaById.D.depTotalCount).toBe(2);
    expect(res.metaById.E.semanticStatus).toBe('backlog');
    expect(res.metaById['ISO-1'].semanticStatus).toBe('ready');

    expect(res.summary).toEqual({
      total: 6,
      done: 1,
      review: 0,
      running: 1,
      ready: 2,
      blocked: 1,
      backlog: 1,
    });

    // Critical path over non-done nodes: B/C -> D -> E (length 3; A is already done)
    expect(res.criticalLength).toBe(3);
    expect(res.criticalNodeIds.has('A')).toBe(false);
    expect(res.criticalNodeIds.has('D')).toBe(true);
    expect(res.criticalNodeIds.has('E')).toBe(true);
  });

  test('computes full ancestor and descendant focus chain', () => {
    const cards: KanbanCard[] = [
      makeCard('ROOT', { status: 'review' }),
      makeCard('M1', { dependsOn: ['ROOT'] }),
      makeCard('M2', { dependsOn: ['ROOT'] }),
      makeCard('JOIN', { dependsOn: ['M1', 'M2'] }),
      makeCard('LEAF', { dependsOn: ['JOIN'] }),
      makeCard('SIDE', { dependsOn: ['ROOT'] }),
    ];

    const res = computeKanbanDagLayout(cards, 'TB');
    const chain = getRelatedChain('M1', res.metaById);

    expect([...chain.ancestors]).toEqual(['ROOT']);
    expect(chain.descendants.has('JOIN')).toBe(true);
    expect(chain.descendants.has('LEAF')).toBe(true);
    expect(chain.descendants.has('SIDE')).toBe(false);
    expect(chain.relatedNodes.has('M2')).toBe(false);
    expect(chain.relatedEdges.has(dagEdgeId('ROOT', 'M1'))).toBe(true);
    expect(chain.relatedEdges.has(dagEdgeId('M1', 'JOIN'))).toBe(true);
    expect(chain.relatedEdges.has(dagEdgeId('JOIN', 'LEAF'))).toBe(true);
  });

  test('detects self-loops and transitive cycles before adding depends_on', () => {
    const cards: KanbanCard[] = [
      makeCard('A'),
      makeCard('B', { dependsOn: ['A'] }),
      makeCard('C', { dependsOn: ['B'] }),
      makeCard('D'),
    ];

    // Self-loop
    expect(wouldCreateCycle(cards, 'A', 'A')).toBe(true);
    // Direct cycle: A depends on B (while B depends on A)
    expect(wouldCreateCycle(cards, 'A', 'B')).toBe(true);
    // Transitive cycle: A depends on C (A -> B -> C -> A)
    expect(wouldCreateCycle(cards, 'A', 'C')).toBe(true);
    // Valid edges: C depends on A (diamond/skip-layer) or C depends on D
    expect(wouldCreateCycle(cards, 'C', 'A')).toBe(false);
    expect(wouldCreateCycle(cards, 'C', 'D')).toBe(false);
    expect(wouldCreateCycle(cards, 'D', 'C')).toBe(false);
  });
});
