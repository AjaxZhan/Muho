import { randomBytes } from 'node:crypto';
import type { HcClient } from '@muho/hc-client';

interface HerdrLayoutNode {
  id: string;
  type: string;
  content?: { terminal?: string; [key: string]: unknown };
  children?: HerdrLayoutNode[];
  [key: string]: unknown;
}

interface HerdrTabDoc {
  id: string;
  name: string;
  root: HerdrLayoutNode;
  [key: string]: unknown;
}

interface HerdrSpaceDoc {
  id: string;
  name: string;
  folder: string;
  tabs: HerdrTabDoc[];
  [key: string]: unknown;
}

interface HerdrAppDoc {
  spaces: HerdrSpaceDoc[];
  [key: string]: unknown;
}

export interface SyncHerdrTerminalInput {
  machine: string;
  spaceName: string;
  existingSpaceId?: string;
  tabName: string;
  cwd: string;
  address: string;
  previousAddress?: string | null;
}

export interface SyncHerdrTerminalResult {
  spaceId: string;
  tabId: string;
  createdSpace: boolean;
  createdTab: boolean;
}

const HERDR_APP_DOC_NAME = 'herdr-app';

function toLocalAddress(address: string): string {
  const slashIdx = address.indexOf('/');
  return slashIdx >= 0 ? address.slice(slashIdx + 1) : address;
}

function genHerdrId(prefix: 'sp' | 'tb' | 'p'): string {
  return `${prefix}${randomBytes(16).toString('hex')}`;
}

function findBlockByTerminal(
  node: HerdrLayoutNode | undefined,
  localAddr: string,
): HerdrLayoutNode | null {
  if (!node) return null;
  if (node.type === 'block' && node.content?.terminal === localAddr) {
    return node;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findBlockByTerminal(child, localAddr);
      if (found) return found;
    }
  }
  return null;
}

function pruneTerminalFromNode(
  node: HerdrLayoutNode | undefined,
  localAddr: string,
): { node: HerdrLayoutNode | null; removed: boolean } {
  if (!node) return { node: null, removed: false };
  if (node.type === 'block') {
    if (node.content?.terminal === localAddr) {
      return { node: null, removed: true };
    }
    return { node, removed: false };
  }
  if (!Array.isArray(node.children)) {
    return { node, removed: false };
  }
  let removed = false;
  const nextChildren: HerdrLayoutNode[] = [];
  for (const child of node.children) {
    const res = pruneTerminalFromNode(child, localAddr);
    if (res.removed) removed = true;
    if (res.node) nextChildren.push(res.node);
  }
  if (!removed) return { node, removed: false };
  if (nextChildren.length === 0) return { node: null, removed: true };
  return { node: { ...node, children: nextChildren }, removed: true };
}

function normalizeHerdrDoc(raw: unknown): HerdrAppDoc {
  if (raw && typeof raw === 'object' && Array.isArray((raw as HerdrAppDoc).spaces)) {
    return structuredClone(raw as HerdrAppDoc);
  }
  return { spaces: [] };
}

/**
 * Keeps Muho-managed terminals visible inside the Herdr desktop app by updating
 * each machine's native `hc-core` `"herdr-app"` document (`doc.get` / `doc.set`)
 * and attaching matching `herdr.space` / `herdr.tab` / `herdr.seen` labels.
 *
 * Uses per-machine serialization + optimistic CAS version retry so concurrent
 * Muho operations never clobber existing Herdr Spaces or Tabs.
 */
export class HerdrSpaceSyncService {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly hc: HcClient) {}

  private enqueue<T>(machine: string, fn: () => Promise<T>): Promise<T> {
    const key = machine || 'local';
    const prev = this.queues.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => {},
      () => {},
    );
    this.queues.set(key, tail);
    void tail.finally(() => {
      if (this.queues.get(key) === tail) {
        this.queues.delete(key);
      }
    });
    return run;
  }

  private async mutateHerdrDoc<T>(
    machine: string,
    mutator: (doc: HerdrAppDoc) => { changed: boolean; result: T },
  ): Promise<T | null> {
    if (!this.hc.docGet || !this.hc.docSet) return null;
    const on = machine && machine !== 'local' ? machine : undefined;
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = await this.hc.docGet({ name: HERDR_APP_DOC_NAME, on });
      const doc = normalizeHerdrDoc(current.value);
      const { changed, result } = mutator(doc);
      if (!changed) {
        return result;
      }
      try {
        await this.hc.docSet({
          name: HERDR_APP_DOC_NAME,
          on,
          value: doc,
          version: current.version,
        });
        return result;
      } catch (err) {
        const isConflict =
          err &&
          typeof err === 'object' &&
          'kind' in err &&
          (err as { kind?: string }).kind === 'conflict';
        if (!isConflict || attempt === 3) {
          throw err;
        }
      }
    }
    return null;
  }

  async discoverSpacesFromDoc(machine = 'local'): Promise<Array<{ id: string; name: string }>> {
    if (!this.hc.docGet) return [];
    const on = machine && machine !== 'local' ? machine : undefined;
    try {
      const res = await this.hc.docGet({ name: HERDR_APP_DOC_NAME, on });
      const doc = normalizeHerdrDoc(res.value);
      return doc.spaces
        .filter((sp) => typeof sp.id === 'string' && sp.id.length > 0)
        .map((sp) => ({
          id: sp.id,
          name: sp.name?.trim() || sp.folder?.split('/').filter(Boolean).pop() || sp.id,
        }));
    } catch {
      return [];
    }
  }

  async syncTerminalToHerdrSpace(
    input: SyncHerdrTerminalInput,
  ): Promise<SyncHerdrTerminalResult | null> {
    const machine = input.machine || 'local';
    const localAddr = toLocalAddress(input.address);
    const prevLocalAddr = input.previousAddress ? toLocalAddress(input.previousAddress) : null;

    return this.enqueue(machine, async () => {
      const res = await this.mutateHerdrDoc<SyncHerdrTerminalResult>(machine, (doc) => {
        // 1. Already present in herdr-app doc? Keep its space & tab idempotent
        for (const sp of doc.spaces) {
          for (const tab of sp.tabs ?? []) {
            if (findBlockByTerminal(tab.root, localAddr)) {
              let changed = false;
              if (input.tabName && tab.name !== input.tabName) {
                tab.name = input.tabName;
                changed = true;
              }
              return {
                changed,
                result: {
                  spaceId: sp.id,
                  tabId: tab.id,
                  createdSpace: false,
                  createdTab: false,
                },
              };
            }
          }
        }

        // 2. Replacing a previous terminal address (restart / resume) in-place?
        if (prevLocalAddr && prevLocalAddr !== localAddr) {
          for (const sp of doc.spaces) {
            for (const tab of sp.tabs ?? []) {
              const block = findBlockByTerminal(tab.root, prevLocalAddr);
              if (block && block.content) {
                block.content.terminal = localAddr;
                if (input.tabName) tab.name = input.tabName;
                return {
                  changed: true,
                  result: {
                    spaceId: sp.id,
                    tabId: tab.id,
                    createdSpace: false,
                    createdTab: false,
                  },
                };
              }
            }
          }
        }

        // 3. Find matching space or create a new named Space for this Mission / group
        let targetSpace = doc.spaces.find(
          (sp) =>
            sp.id === input.spaceName ||
            (input.existingSpaceId && sp.id === input.existingSpaceId) ||
            (sp.name && sp.name === input.spaceName),
        );
        let createdSpace = false;
        if (!targetSpace) {
          targetSpace = {
            id: genHerdrId('sp'),
            name: input.spaceName,
            folder: input.cwd || '/',
            tabs: [],
          };
          doc.spaces.push(targetSpace);
          createdSpace = true;
        }
        if (!Array.isArray(targetSpace.tabs)) {
          targetSpace.tabs = [];
        }

        const tabId = genHerdrId('tb');
        const paneId = genHerdrId('p');
        targetSpace.tabs.push({
          id: tabId,
          name: input.tabName,
          root: {
            id: tabId,
            type: 'row',
            children: [
              {
                id: paneId,
                type: 'block',
                content: { terminal: localAddr },
              },
            ],
          },
        });

        return {
          changed: true,
          result: {
            spaceId: targetSpace.id,
            tabId,
            createdSpace,
            createdTab: true,
          },
        };
      });

      if (res) {
        await this.hc
          .terminalLabel(input.address, {
            'herdr.space': res.spaceId,
            'herdr.tab': res.tabId,
            'herdr.seen': '0',
          })
          .catch(() => {});
      }
      return res;
    });
  }

  async removeTerminalFromHerdrSpace(input: {
    machine: string;
    address: string;
  }): Promise<boolean> {
    const machine = input.machine || 'local';
    const localAddr = toLocalAddress(input.address);
    return this.enqueue(machine, async () => {
      const removed = await this.mutateHerdrDoc<boolean>(machine, (doc) => {
        let anyRemoved = false;
        const nextSpaces: HerdrSpaceDoc[] = [];
        for (const sp of doc.spaces) {
          let spaceRemoved = false;
          const nextTabs: HerdrTabDoc[] = [];
          for (const tab of sp.tabs ?? []) {
            const pruned = pruneTerminalFromNode(tab.root, localAddr);
            if (pruned.removed) {
              anyRemoved = true;
              spaceRemoved = true;
            }
            if (pruned.node) {
              nextTabs.push({ ...tab, root: pruned.node });
            }
          }
          if (nextTabs.length > 0 || !spaceRemoved) {
            nextSpaces.push(spaceRemoved ? { ...sp, tabs: nextTabs } : sp);
          }
        }
        if (!anyRemoved) {
          return { changed: false, result: false };
        }
        doc.spaces = nextSpaces;
        return { changed: true, result: true };
      });
      return Boolean(removed);
    });
  }
}
