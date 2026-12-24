import type { HcClient } from '@muho/hc-client';
import { arch, cpus, freemem, hostname, networkInterfaces, release, totalmem, uptime, userInfo } from 'node:os';
import { MachineTelemetrySchema } from '@muho/shared';
import type {
  MachineDiskInfo,
  MachineGpuInfo,
  MachineGpuProcess,
  MachineProcessInfo,
  MachineTelemetry,
} from '@muho/shared';

export interface StaticHardwareCache {
  model: string | null;
  cpuModel: string | null;
  appleGpus: MachineGpuInfo[];
}

function decodeBase64Utf8(b64: string): string {
  if (!b64) return '';
  return Buffer.from(b64, 'base64').toString('utf8');
}

function parseFiniteNumber(value: string | undefined | null): number | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/[^\d.+-]/g, '');
  if (!cleaned) return null;
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? num : null;
}

function clampPercent(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}

function extractProcessName(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) return 'unknown';
  const appMatch = trimmed.match(/\/Contents\/MacOS\/([^\s]+)/);
  if (appMatch?.[1]) return appMatch[1];
  const firstToken = trimmed.split(/\s+/)[0] ?? trimmed;
  const base = firstToken.split('/').pop() ?? firstToken;
  return base.replace(/^-/, '') || trimmed.slice(0, 32);
}

export function buildTelemetryProbeScript(options?: {
  includeStatic?: boolean;
  processLimit?: number;
}): string {
  const includeStatic = options?.includeStatic ?? true;
  const procLimit = Math.max(10, Math.min(80, options?.processLimit ?? 40));

  return [
    'LC_ALL=C; LANG=C; export LC_ALL LANG',
    'OS=$(uname -s 2>/dev/null || echo Unknown)',
    'echo "===MUHO_SEC:OS==="',
    'echo "uname_s=$OS"',
    'echo "uname_r=$(uname -r 2>/dev/null)"',
    'echo "uname_m=$(uname -m 2>/dev/null)"',
    'echo "hostname=$(hostname 2>/dev/null)"',
    'echo "whoami=$(whoami 2>/dev/null)"',
    'if [ "$OS" = "Darwin" ]; then',
    '  echo "===MUHO_SEC:DARWIN_SW==="',
    '  sw_vers 2>/dev/null',
    '  echo "===MUHO_SEC:DARWIN_SYSCTL==="',
    '  echo "hw.model=$(sysctl -n hw.model 2>/dev/null)"',
    '  echo "cpu.brand=$(sysctl -n machdep.cpu.brand_string 2>/dev/null)"',
    '  echo "hw.ncpu=$(sysctl -n hw.ncpu 2>/dev/null)"',
    '  echo "hw.physicalcpu=$(sysctl -n hw.physicalcpu 2>/dev/null)"',
    '  echo "hw.memsize=$(sysctl -n hw.memsize 2>/dev/null)"',
    '  echo "vm.loadavg=$(sysctl -n vm.loadavg 2>/dev/null)"',
    '  echo "kern.boottime=$(sysctl -n kern.boottime 2>/dev/null)"',
    '  echo "vm.swapusage=$(sysctl -n vm.swapusage 2>/dev/null)"',
    '  echo "now_epoch=$(date +%s 2>/dev/null)"',
    '  echo "===MUHO_SEC:DARWIN_VMSTAT==="',
    '  vm_stat 2>/dev/null',
    '  echo "===MUHO_SEC:DARWIN_TOP==="',
    '  top -l 1 -n 0 2>/dev/null | grep -E "CPU usage|Processes:" | head -n 4',
    '  echo "===MUHO_SEC:IPS==="',
    '  ifconfig 2>/dev/null | awk \'/inet / && $2 != "127.0.0.1" {print $2}\' | head -n 6',
    includeStatic
      ? '  echo "===MUHO_SEC:DARWIN_STATIC==="; system_profiler SPHardwareDataType SPDisplaysDataType 2>/dev/null | grep -E "Model Name:|Model Identifier:|Chip:|Chipset Model:|Vendor:|Total Number of Cores:|VRAM|Metal Support:" | head -n 30'
      : '',
    '  echo "===MUHO_SEC:PROC_COUNT==="',
    '  ps -e 2>/dev/null | wc -l',
    '  echo "===MUHO_SEC:PROCS_CPU==="',
    `  ps -axo pid=,user=,pcpu=,pmem=,rss=,stat=,etime=,args= 2>/dev/null | sort -k3 -rn | head -n ${procLimit}`,
    '  echo "===MUHO_SEC:PROCS_MEM==="',
    `  ps -axo pid=,user=,pcpu=,pmem=,rss=,stat=,etime=,args= 2>/dev/null | sort -k5 -rn | head -n ${Math.min(25, procLimit)}`,
    'else',
    '  echo "===MUHO_SEC:LINUX_OS_RELEASE==="',
    '  cat /etc/os-release 2>/dev/null',
    '  echo "===MUHO_SEC:LINUX_DMI==="',
    '  echo "vendor=$(cat /sys/devices/virtual/dmi/id/sys_vendor 2>/dev/null)"',
    '  echo "product=$(cat /sys/devices/virtual/dmi/id/product_name 2>/dev/null)"',
    '  echo "===MUHO_SEC:LINUX_UPTIME==="',
    '  cat /proc/uptime 2>/dev/null',
    '  echo "===MUHO_SEC:LINUX_LOADAVG==="',
    '  cat /proc/loadavg 2>/dev/null',
    '  echo "===MUHO_SEC:LINUX_CPU_INFO==="',
    '  echo "nproc=$(nproc 2>/dev/null)"',
    '  lscpu 2>/dev/null | grep -E "^(Model name|CPU\\(s\\)|Core\\(s\\) per socket|Socket\\(s\\)|Hypervisor vendor):"',
    '  grep -m1 "^model name" /proc/cpuinfo 2>/dev/null',
    '  echo "===MUHO_SEC:LINUX_CPU_STAT==="',
    '  head -n 1 /proc/stat 2>/dev/null',
    '  sleep 0.15',
    '  head -n 1 /proc/stat 2>/dev/null',
    '  echo "===MUHO_SEC:LINUX_MEMINFO==="',
    '  cat /proc/meminfo 2>/dev/null',
    '  echo "===MUHO_SEC:IPS==="',
    '  (hostname -I 2>/dev/null || ip -4 -o addr show scope global 2>/dev/null | awk \'{print $4}\' | cut -d/ -f1) | tr " " "\\n" | grep -E "^[0-9]+\\." | grep -v "^127\\." | head -n 6',
    '  if command -v nvidia-smi >/dev/null 2>&1; then',
    '    echo "===MUHO_SEC:NVIDIA_SMI==="',
    '    nvidia-smi --query-gpu=index,uuid,name,driver_version,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit --format=csv,noheader,nounits 2>/dev/null',
    '    echo "===MUHO_SEC:NVIDIA_APPS==="',
    '    nvidia-smi --query-compute-apps=gpu_uuid,pid,process_name,used_gpu_memory --format=csv,noheader,nounits 2>/dev/null',
    '  elif command -v rocm-smi >/dev/null 2>&1; then',
    '    echo "===MUHO_SEC:ROCM_SMI==="',
    '    rocm-smi --showproductname --showuse --showmeminfo vram --showtemp --showpower --csv 2>/dev/null',
    '  elif command -v lspci >/dev/null 2>&1; then',
    '    echo "===MUHO_SEC:LSPCI_GPU==="',
    '    lspci 2>/dev/null | grep -iE "vga|3d|display" | head -n 8',
    '  fi',
    '  echo "===MUHO_SEC:PROC_COUNT==="',
    '  ps -e 2>/dev/null | wc -l',
    '  echo "===MUHO_SEC:PROCS_CPU==="',
    `  ps -eo pid=,user:32=,pcpu=,pmem=,rss=,stat=,etime=,args= --sort=-pcpu 2>/dev/null | head -n ${procLimit}`,
    '  echo "===MUHO_SEC:PROCS_MEM==="',
    `  ps -eo pid=,user:32=,pcpu=,pmem=,rss=,stat=,etime=,args= --sort=-rss 2>/dev/null | head -n ${Math.min(25, procLimit)}`,
    'fi',
    'echo "===MUHO_SEC:DISKS==="',
    'df -kP 2>/dev/null',
  ]
    .filter(Boolean)
    .join('\n');
}

function splitSections(raw: string): Map<string, string> {
  const sections = new Map<string, string>();
  const lines = raw.split(/\r?\n/);
  let currentKey: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (currentKey !== null) {
      sections.set(currentKey, buffer.join('\n').trim());
    }
  };

  for (const line of lines) {
    const match = line.match(/^===MUHO_SEC:([A-Z0-9_]+)===$/);
    if (match?.[1]) {
      flush();
      currentKey = match[1];
      buffer = [];
    } else if (currentKey !== null) {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

function parseKeyValueLines(text: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  if (!text) return map;
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    map[key] = val;
  }
  return map;
}

function parseDarwinStatic(text: string | undefined): StaticHardwareCache {
  if (!text) return { model: null, cpuModel: null, appleGpus: [] };
  let modelName: string | null = null;
  let modelId: string | null = null;
  let chip: string | null = null;
  const gpus: MachineGpuInfo[] = [];
  let currentGpu: MachineGpuInfo | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim();
    const val = line.slice(colonIdx + 1).trim();
    if (!val) continue;

    if (key === 'Model Name') modelName = val;
    else if (key === 'Model Identifier') modelId = val;
    else if (key === 'Chip') chip = val;
    else if (key === 'Chipset Model') {
      currentGpu = {
        index: gpus.length,
        name: val,
        vendor: val.toLowerCase().includes('apple')
          ? 'apple'
          : val.toLowerCase().includes('amd') || val.toLowerCase().includes('radeon')
            ? 'amd'
            : val.toLowerCase().includes('nvidia')
              ? 'nvidia'
              : val.toLowerCase().includes('intel')
                ? 'intel'
                : 'other',
        driver_version: null,
        utilization_percent: null,
        memory_used_bytes: null,
        memory_total_bytes: null,
        temperature_c: null,
        power_draw_w: null,
        power_limit_w: null,
        cores: null,
        processes: [],
      };
      gpus.push(currentGpu);
    } else if (key === 'Total Number of Cores' && currentGpu) {
      const cores = parseFiniteNumber(val);
      if (cores && cores > 0) currentGpu.cores = Math.round(cores);
    } else if (key === 'Metal Support' && currentGpu) {
      currentGpu.driver_version = val;
    } else if (key.startsWith('VRAM') && currentGpu) {
      const mb = parseFiniteNumber(val);
      if (mb && mb > 0) {
        const isGb = /\bGB\b/i.test(val);
        currentGpu.memory_total_bytes = Math.round(mb * (isGb ? 1024 ** 3 : 1024 ** 2));
      }
    }
  }

  const model = modelName && modelId ? `${modelName} (${modelId})` : modelName || modelId || null;

  return { model, cpuModel: chip, appleGpus: gpus };
}

function parseDisks(text: string | undefined, isDarwin: boolean): MachineDiskInfo[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/).slice(1);
  const disks: MachineDiskInfo[] = [];
  const seenMounts = new Set<string>();

  const ignoredFs = new Set([
    'tmpfs',
    'devtmpfs',
    'devfs',
    'overlay',
    'squashfs',
    'proc',
    'sysfs',
    'cgroup',
    'cgroup2',
    'udev',
    'map',
    'none',
  ]);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/);
    if (!match) continue;
    const fs = match[1] ?? '';
    const totalKb = Number.parseInt(match[2] ?? '0', 10);
    const usedKb = Number.parseInt(match[3] ?? '0', 10);
    const availKb = Number.parseInt(match[4] ?? '0', 10);
    const mount = (match[6] ?? '').trim();

    if (!mount || totalKb <= 0) continue;
    const fsBase = fs.split('/')[0] ?? fs;
    if (ignoredFs.has(fs) || ignoredFs.has(fsBase)) continue;
    if (
      mount.startsWith('/dev') ||
      mount.startsWith('/run') ||
      mount.startsWith('/sys') ||
      mount.startsWith('/proc') ||
      mount.startsWith('/snap')
    ) {
      continue;
    }
    if (isDarwin && mount.startsWith('/System/Volumes/') && mount !== '/System/Volumes/Data') {
      continue;
    }
    if (isDarwin && mount.startsWith('/private/var/vm')) continue;

    const normalizedMount = isDarwin && mount === '/System/Volumes/Data' ? '/' : mount;
    if (seenMounts.has(normalizedMount)) {
      if (isDarwin && mount === '/System/Volumes/Data') {
        const idx = disks.findIndex((d) => d.mount === '/');
        if (idx >= 0) disks.splice(idx, 1);
      } else {
        continue;
      }
    }
    seenMounts.add(normalizedMount);

    const totalBytes = totalKb * 1024;
    const availBytes = availKb * 1024;
    const effectiveUsedBytes =
      isDarwin && totalBytes >= availBytes ? totalBytes - availBytes : usedKb * 1024;
    const pct = totalBytes > 0 ? Math.round((effectiveUsedBytes / totalBytes) * 1000) / 10 : 0;

    disks.push({
      mount: normalizedMount,
      filesystem: fs,
      total_bytes: totalBytes,
      used_bytes: Math.max(0, effectiveUsedBytes),
      available_bytes: availBytes,
      usage_percent: Math.min(100, Math.max(0, pct)),
    });
  }

  disks.sort((a, b) => {
    if (a.mount === '/') return -1;
    if (b.mount === '/') return 1;
    const aIsDev = a.filesystem.startsWith('/dev/');
    const bIsDev = b.filesystem.startsWith('/dev/');
    if (aIsDev !== bIsDev) return aIsDev ? -1 : 1;
    return b.total_bytes - a.total_bytes;
  });
  return disks.slice(0, 8);
}

function parseProcessList(
  cpuText: string | undefined,
  memText: string | undefined,
): MachineProcessInfo[] {
  const byPid = new Map<number, MachineProcessInfo>();

  const ingest = (text: string | undefined) => {
    if (!text) return;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const match = line.match(
        /^(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/,
      );
      if (!match) continue;
      const pid = Number.parseInt(match[1] ?? '0', 10);
      if (!Number.isFinite(pid) || pid <= 0) continue;
      if (byPid.has(pid)) continue;
      const user = match[2] ?? '';
      const cpuPct = Number.parseFloat(match[3] ?? '0');
      const memPct = Number.parseFloat(match[4] ?? '0');
      const rssKb = Number.parseInt(match[5] ?? '0', 10);
      const state = match[6] ?? null;
      const elapsed = match[7] ?? null;
      const command = (match[8] ?? '').trim();
      if (command.includes('===MUHO_SEC:') || command.startsWith('ps -')) continue;
      byPid.set(pid, {
        pid,
        user,
        cpu_percent: Number.isFinite(cpuPct) ? Math.round(cpuPct * 10) / 10 : 0,
        mem_percent: Number.isFinite(memPct) ? Math.round(memPct * 10) / 10 : 0,
        rss_bytes: Number.isFinite(rssKb) ? rssKb * 1024 : 0,
        state,
        elapsed,
        name: extractProcessName(command),
        command: command.length > 260 ? `${command.slice(0, 257)}...` : command,
      });
    }
  };

  ingest(cpuText);
  ingest(memText);

  return Array.from(byPid.values()).sort((a, b) => {
    if (b.cpu_percent !== a.cpu_percent) return b.cpu_percent - a.cpu_percent;
    return b.rss_bytes - a.rss_bytes;
  });
}

function parseNvidiaGpus(
  smiText: string | undefined,
  appsText: string | undefined,
): MachineGpuInfo[] {
  if (!smiText) return [];
  const gpus: MachineGpuInfo[] = [];
  const byUuid = new Map<string, MachineGpuInfo>();

  for (const rawLine of smiText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(',').map((p) => p.trim());
    if (parts.length < 7) continue;
    const index = Number.parseInt(parts[0] ?? '0', 10);
    const uuid = parts[1] ?? '';
    const name = parts[2] ?? 'NVIDIA GPU';
    const driver = parts[3] && !parts[3].startsWith('[') ? parts[3] : null;
    const util = clampPercent(parseFiniteNumber(parts[4]));
    const memUsedMb = parseFiniteNumber(parts[5]);
    const memTotalMb = parseFiniteNumber(parts[6]);
    const temp = parseFiniteNumber(parts[7]);
    const powerDraw = parseFiniteNumber(parts[8]);
    const powerLimit = parseFiniteNumber(parts[9]);

    const gpu: MachineGpuInfo = {
      index: Number.isFinite(index) ? index : gpus.length,
      name,
      vendor: 'nvidia',
      driver_version: driver,
      utilization_percent: util,
      memory_used_bytes: memUsedMb !== null ? Math.round(memUsedMb * 1024 * 1024) : null,
      memory_total_bytes: memTotalMb !== null ? Math.round(memTotalMb * 1024 * 1024) : null,
      temperature_c: temp !== null ? Math.round(temp) : null,
      power_draw_w: powerDraw !== null ? Math.round(powerDraw * 10) / 10 : null,
      power_limit_w: powerLimit !== null ? Math.round(powerLimit * 10) / 10 : null,
      cores: null,
      processes: [],
    };
    gpus.push(gpu);
    if (uuid) byUuid.set(uuid, gpu);
  }

  if (appsText) {
    for (const rawLine of appsText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split(',').map((p) => p.trim());
      if (parts.length < 3) continue;
      const uuid = parts[0] ?? '';
      const pid = Number.parseInt(parts[1] ?? '0', 10);
      const procName = extractProcessName(parts[2] ?? '');
      const memMb = parseFiniteNumber(parts[3]);
      const targetGpu = byUuid.get(uuid) ?? gpus[0];
      if (targetGpu && Number.isFinite(pid) && pid > 0) {
        const entry: MachineGpuProcess = {
          pid,
          name: procName,
          memory_bytes: memMb !== null ? Math.round(memMb * 1024 * 1024) : null,
        };
        targetGpu.processes.push(entry);
      }
    }
  }

  return gpus;
}

function parseLspciGpus(text: string | undefined): MachineGpuInfo[] {
  if (!text) return [];
  const gpus: MachineGpuInfo[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const desc = line.replace(/^[0-9a-f:.]+\s+[^:]+:\s*/i, '').trim();
    if (!desc) continue;
    const lower = desc.toLowerCase();
    if (
      lower.includes('cirrus') ||
      lower.includes('bochs') ||
      lower.includes('qxl') ||
      lower.includes('virtio') ||
      lower.includes('standard vga') ||
      lower.includes('vmware svga') ||
      lower.includes('aspeed')
    ) {
      continue;
    }
    const vendor: MachineGpuInfo['vendor'] = lower.includes('nvidia')
      ? 'nvidia'
      : lower.includes('amd') || lower.includes('ati') || lower.includes('radeon')
        ? 'amd'
        : lower.includes('intel')
          ? 'intel'
          : 'other';
    gpus.push({
      index: gpus.length,
      name: desc,
      vendor,
      driver_version: null,
      utilization_percent: null,
      memory_used_bytes: null,
      memory_total_bytes: null,
      temperature_c: null,
      power_draw_w: null,
      power_limit_w: null,
      cores: null,
      processes: [],
    });
  }
  return gpus;
}

function parseLinuxCpuUsage(statText: string | undefined): {
  usage: number | null;
  user: number | null;
  system: number | null;
} {
  if (!statText) return { usage: null, user: null, system: null };
  const lines = statText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('cpu '));
  if (lines.length < 2) return { usage: null, user: null, system: null };

  const parseFields = (line: string): number[] =>
    line
      .replace(/^cpu\s+/, '')
      .split(/\s+/)
      .map((n) => Number.parseInt(n, 10))
      .filter((n) => Number.isFinite(n));

  const first = parseFields(lines[0] ?? '');
  const second = parseFields(lines[1] ?? '');
  if (first.length < 4 || second.length < 4) return { usage: null, user: null, system: null };

  const total1 = first.reduce((acc, v) => acc + v, 0);
  const total2 = second.reduce((acc, v) => acc + v, 0);
  const totalDiff = total2 - total1;
  if (totalDiff <= 0) return { usage: 0, user: 0, system: 0 };

  const idle1 = (first[3] ?? 0) + (first[4] ?? 0);
  const idle2 = (second[3] ?? 0) + (second[4] ?? 0);
  const idleDiff = Math.max(0, idle2 - idle1);

  const userDiff = Math.max(
    0,
    (second[0] ?? 0) + (second[1] ?? 0) - ((first[0] ?? 0) + (first[1] ?? 0)),
  );
  const sysDiff = Math.max(0, (second[2] ?? 0) - (first[2] ?? 0));

  return {
    usage: clampPercent(((totalDiff - idleDiff) / totalDiff) * 100),
    user: clampPercent((userDiff / totalDiff) * 100),
    system: clampPercent((sysDiff / totalDiff) * 100),
  };
}

export function parseTelemetryOutput(
  rawStdout: string,
  machine: string,
  options?: {
    collectedAt?: string;
    staticCache?: StaticHardwareCache | null;
  },
): { telemetry: MachineTelemetry; discoveredStatic?: StaticHardwareCache } {
  const collectedAt = options?.collectedAt ?? new Date().toISOString();
  const sections = splitSections(rawStdout);
  const osMap = parseKeyValueLines(sections.get('OS'));
  const unameS = osMap.uname_s || '';
  const isDarwin = unameS === 'Darwin';

  const ipAddresses = (sections.get('IPS') ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => Boolean(l) && l !== '127.0.0.1');

  const procCountRaw = parseFiniteNumber(sections.get('PROC_COUNT'));
  const processCount = procCountRaw !== null ? Math.max(0, Math.round(procCountRaw) - 1) : null;
  const processes = parseProcessList(sections.get('PROCS_CPU'), sections.get('PROCS_MEM'));
  const disks = parseDisks(sections.get('DISKS'), isDarwin);

  if (isDarwin) {
    const swLines = sections.get('DARWIN_SW') ?? '';
    const swProduct = swLines.match(/ProductName:\s*(.+)/)?.[1]?.trim() ?? 'macOS';
    const swVer = swLines.match(/ProductVersion:\s*(.+)/)?.[1]?.trim() ?? '';
    const osName = swVer ? `${swProduct} ${swVer}` : swProduct;

    const sysctl = parseKeyValueLines(sections.get('DARWIN_SYSCTL'));
    const parsedStatic = sections.has('DARWIN_STATIC')
      ? parseDarwinStatic(sections.get('DARWIN_STATIC'))
      : null;
    const staticInfo = parsedStatic ?? options?.staticCache ?? null;

    let uptimeSeconds: number | null = null;
    const bootSec = parseFiniteNumber(sysctl['kern.boottime']?.match(/sec\s*=\s*(\d+)/)?.[1]);
    const nowEpoch = parseFiniteNumber(sysctl.now_epoch);
    if (bootSec !== null && nowEpoch !== null && nowEpoch >= bootSec) {
      uptimeSeconds = Math.round(nowEpoch - bootSec);
    }

    let loadAvg: [number, number, number] | null = null;
    const loadMatches = sysctl['vm.loadavg']?.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
    if (loadMatches) {
      loadAvg = [
        Number.parseFloat(loadMatches[1] ?? '0'),
        Number.parseFloat(loadMatches[2] ?? '0'),
        Number.parseFloat(loadMatches[3] ?? '0'),
      ];
    }

    const topText = sections.get('DARWIN_TOP') ?? '';
    const cpuMatch = topText.match(
      /CPU usage:\s*([\d.]+)%\s*user,\s*([\d.]+)%\s*sys,\s*([\d.]+)%\s*idle/i,
    );
    const userPct = cpuMatch ? clampPercent(Number.parseFloat(cpuMatch[1] ?? '0')) : null;
    const sysPct = cpuMatch ? clampPercent(Number.parseFloat(cpuMatch[2] ?? '0')) : null;
    const idlePct = cpuMatch ? Number.parseFloat(cpuMatch[3] ?? '0') : null;
    const usagePct =
      idlePct !== null && Number.isFinite(idlePct)
        ? clampPercent(100 - idlePct)
        : userPct !== null && sysPct !== null
          ? clampPercent(userPct + sysPct)
          : null;

    const totalMem = parseFiniteNumber(sysctl['hw.memsize']);
    const vmStatText = sections.get('DARWIN_VMSTAT') ?? '';
    const pageSize = parseFiniteNumber(vmStatText.match(/page size of (\d+) bytes/i)?.[1]) ?? 16384;
    const vmPages = (label: string): number => {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = vmStatText.match(new RegExp(`${escaped}:\\s*(\\d+)`, 'i'));
      return m?.[1] ? Number.parseInt(m[1], 10) : 0;
    };
    const activePages = vmPages('Pages active');
    const wiredPages = vmPages('Pages wired down');
    const compressedPages = vmPages('Pages occupied by compressor');
    const freePages = vmPages('Pages free');
    const inactivePages = vmPages('Pages inactive');
    const speculativePages = vmPages('Pages speculative');

    let usedMem: number | null = null;
    let availMem: number | null = null;
    if (totalMem !== null && totalMem > 0) {
      const computedUsed = (activePages + wiredPages + compressedPages) * pageSize;
      if (computedUsed > 0 && computedUsed <= totalMem) {
        usedMem = computedUsed;
        availMem = Math.max(0, totalMem - usedMem);
      } else {
        availMem = Math.min(totalMem, (freePages + inactivePages + speculativePages) * pageSize);
        usedMem = Math.max(0, totalMem - availMem);
      }
    }

    const swapLine = sysctl['vm.swapusage'] ?? '';
    const parseSwapVal = (key: string): number | null => {
      const m = swapLine.match(new RegExp(`${key}\\s*=\\s*([\\d.]+)([KMGTP])?`, 'i'));
      if (!m?.[1]) return null;
      const num = Number.parseFloat(m[1]);
      const unit = (m[2] ?? 'M').toUpperCase();
      const mult =
        unit === 'T' ? 1024 ** 4 : unit === 'G' ? 1024 ** 3 : unit === 'K' ? 1024 : 1024 ** 2;
      return Math.round(num * mult);
    };

    const hwModel = sysctl['hw.model'] || null;
    const cpuModel = sysctl['cpu.brand'] || staticInfo?.cpuModel || null;
    const model = staticInfo?.model || (cpuModel && hwModel ? `${cpuModel} (${hwModel})` : hwModel);

    const gpus: MachineGpuInfo[] =
      staticInfo && staticInfo.appleGpus.length > 0
        ? staticInfo.appleGpus
        : cpuModel?.toLowerCase().includes('apple')
          ? [
              {
                index: 0,
                name: `${cpuModel} GPU`,
                vendor: 'apple',
                driver_version: 'Metal',
                utilization_percent: null,
                memory_used_bytes: null,
                memory_total_bytes: null,
                temperature_c: null,
                power_draw_w: null,
                power_limit_w: null,
                cores: null,
                processes: [],
              },
            ]
          : [];

    const telemetry: MachineTelemetry = {
      machine,
      collected_at: collectedAt,
      online: true,
      error: null,
      system: {
        hostname: osMap.hostname || null,
        model,
        os_name: osName,
        kernel: unameS && osMap.uname_r ? `${unameS} ${osMap.uname_r}` : osMap.uname_r || null,
        arch: osMap.uname_m || null,
        uptime_seconds: uptimeSeconds,
        ip_addresses: ipAddresses,
        username: osMap.whoami || null,
      },
      cpu: {
        model: cpuModel,
        cores_logical: parseFiniteNumber(sysctl['hw.ncpu']),
        cores_physical: parseFiniteNumber(sysctl['hw.physicalcpu']),
        usage_percent: usagePct,
        user_percent: userPct,
        system_percent: sysPct,
        load_avg: loadAvg,
      },
      memory: {
        total_bytes: totalMem,
        used_bytes: usedMem,
        available_bytes: availMem,
        usage_percent:
          totalMem && usedMem !== null ? clampPercent((usedMem / totalMem) * 100) : null,
        swap_total_bytes: parseSwapVal('total'),
        swap_used_bytes: parseSwapVal('used'),
      },
      gpus,
      disks,
      processes,
      process_count: processCount,
    };

    return {
      telemetry,
      ...(parsedStatic ? { discoveredStatic: parsedStatic } : {}),
    };
  }

  const osRelease = parseKeyValueLines(sections.get('LINUX_OS_RELEASE'));
  const prettyOs = (osRelease.PRETTY_NAME || osRelease.NAME || unameS || 'Linux').replace(
    /^["']|["']$/g,
    '',
  );

  const dmi = parseKeyValueLines(sections.get('LINUX_DMI'));
  const vendorClean = dmi.vendor && dmi.vendor !== 'None' ? dmi.vendor : '';
  const productClean = dmi.product && dmi.product !== 'None' ? dmi.product : '';

  const cpuInfoText = sections.get('LINUX_CPU_INFO') ?? '';
  const lscpuValue = (label: string): string | null => {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = cpuInfoText.match(new RegExp(`^${escaped}:\\s*(.+)$`, 'mi'));
    return m?.[1]?.trim() ?? null;
  };

  const cpuModel =
    lscpuValue('Model name') || cpuInfoText.match(/^model name\s*:\s*(.+)$/im)?.[1]?.trim() || null;
  const logicalCores =
    parseFiniteNumber(cpuInfoText.match(/^nproc=(\d+)/m)?.[1]) ??
    parseFiniteNumber(lscpuValue('CPU(s)'));
  const coresPerSocket = parseFiniteNumber(lscpuValue('Core(s) per socket'));
  const sockets = parseFiniteNumber(lscpuValue('Socket(s)')) ?? 1;
  const physicalCores = coresPerSocket !== null ? Math.round(coresPerSocket * sockets) : null;
  const hypervisor = lscpuValue('Hypervisor vendor');

  let deviceModel: string | null = null;
  if (
    vendorClean &&
    productClean &&
    !productClean.toLowerCase().includes(vendorClean.toLowerCase())
  ) {
    deviceModel = `${vendorClean} ${productClean}`;
  } else if (productClean) {
    deviceModel = productClean;
  } else if (vendorClean) {
    deviceModel = vendorClean;
  } else if (hypervisor) {
    deviceModel = `${hypervisor} Virtual Machine`;
  }

  const uptimeSeconds = parseFiniteNumber((sections.get('LINUX_UPTIME') ?? '').split(/\s+/)[0]);
  const loadParts = (sections.get('LINUX_LOADAVG') ?? '').split(/\s+/);
  const loadAvg: [number, number, number] | null =
    loadParts.length >= 3 &&
    Number.isFinite(Number.parseFloat(loadParts[0] ?? '')) &&
    Number.isFinite(Number.parseFloat(loadParts[1] ?? '')) &&
    Number.isFinite(Number.parseFloat(loadParts[2] ?? ''))
      ? [
          Number.parseFloat(loadParts[0] ?? '0'),
          Number.parseFloat(loadParts[1] ?? '0'),
          Number.parseFloat(loadParts[2] ?? '0'),
        ]
      : null;

  const cpuUsage = parseLinuxCpuUsage(sections.get('LINUX_CPU_STAT'));

  const memText = sections.get('LINUX_MEMINFO') ?? '';
  const memKb = (field: string): number | null => {
    const m = memText.match(new RegExp(`^${field}:\\s*(\\d+)`, 'm'));
    return m?.[1] ? Number.parseInt(m[1], 10) : null;
  };
  const memTotalKb = memKb('MemTotal');
  const memAvailKb =
    memKb('MemAvailable') ??
    (() => {
      const f = memKb('MemFree');
      const b = memKb('Buffers') ?? 0;
      const c = memKb('Cached') ?? 0;
      return f !== null ? f + b + c : null;
    })();
  const memTotalBytes = memTotalKb !== null ? memTotalKb * 1024 : null;
  const memAvailBytes = memAvailKb !== null ? memAvailKb * 1024 : null;
  const memUsedBytes =
    memTotalBytes !== null && memAvailBytes !== null
      ? Math.max(0, memTotalBytes - memAvailBytes)
      : null;
  const swapTotalKb = memKb('SwapTotal');
  const swapFreeKb = memKb('SwapFree');
  const swapTotalBytes = swapTotalKb !== null ? swapTotalKb * 1024 : null;
  const swapUsedBytes =
    swapTotalKb !== null && swapFreeKb !== null
      ? Math.max(0, (swapTotalKb - swapFreeKb) * 1024)
      : null;

  let gpus: MachineGpuInfo[] = [];
  if (sections.has('NVIDIA_SMI')) {
    gpus = parseNvidiaGpus(sections.get('NVIDIA_SMI'), sections.get('NVIDIA_APPS'));
  } else if (sections.has('LSPCI_GPU')) {
    gpus = parseLspciGpus(sections.get('LSPCI_GPU'));
  }

  const telemetry: MachineTelemetry = {
    machine,
    collected_at: collectedAt,
    online: true,
    error: null,
    system: {
      hostname: osMap.hostname || null,
      model: deviceModel,
      os_name: prettyOs,
      kernel: unameS && osMap.uname_r ? `${unameS} ${osMap.uname_r}` : osMap.uname_r || null,
      arch: osMap.uname_m || null,
      uptime_seconds: uptimeSeconds !== null ? Math.round(uptimeSeconds) : null,
      ip_addresses: ipAddresses,
      username: osMap.whoami || null,
    },
    cpu: {
      model: cpuModel,
      cores_logical: logicalCores,
      cores_physical: physicalCores,
      usage_percent: cpuUsage.usage,
      user_percent: cpuUsage.user,
      system_percent: cpuUsage.system,
      load_avg: loadAvg,
    },
    memory: {
      total_bytes: memTotalBytes,
      used_bytes: memUsedBytes,
      available_bytes: memAvailBytes,
      usage_percent:
        memTotalBytes && memUsedBytes !== null
          ? clampPercent((memUsedBytes / memTotalBytes) * 100)
          : null,
      swap_total_bytes: swapTotalBytes,
      swap_used_bytes: swapUsedBytes,
    },
    gpus,
    disks,
    processes,
    process_count: processCount,
  };

  return { telemetry };
}

async function windowsTelemetry(hc: HcClient, limit: number): Promise<MachineTelemetry> {
  const cpu = cpus();
  const total = totalmem();
  const free = freemem();
  const data = MachineTelemetrySchema.parse({
    machine: 'local',
    collected_at: new Date().toISOString(),
    online: true,
    system: {
      hostname: hostname(),
      os_name: 'Windows',
      kernel: release(),
      arch: arch(),
      username: userInfo().username,
      uptime_seconds: Math.floor(uptime()),
      ip_addresses: Object.values(networkInterfaces()).flatMap(entries =>
        entries?.filter(ip => !ip.internal && ip.family === 'IPv4').map(ip => ip.address) ?? []),
    },
    cpu: { model: cpu[0]?.model, cores_logical: cpu.length || null },
    memory: {
      total_bytes: total, used_bytes: total - free, available_bytes: free,
      usage_percent: total ? 100 * (total - free) / total : null,
    },
  });
  // Only request process names, never command lines containing private arguments.
  const script = `
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $cpu = Get-CimInstance Win32_Processor
    $procs = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.IDProcess -gt 0 })
    $disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object { $_.Size -gt 0 })
    @{
      usage = ($cpu | Measure-Object LoadPercentage -Average).Average
      cores = ($cpu | Measure-Object NumberOfCores -Sum).Sum
      count = $procs.Count
      processes = @($procs | Sort-Object PercentProcessorTime -Descending | Select-Object -First ${limit} IDProcess,Name,WorkingSet,PercentProcessorTime)
      disks = @($disks | Select-Object DeviceID,FileSystem,Size,FreeSpace)
    } | ConvertTo-Json -Depth 3 -Compress
  `;
  try {
    const probe = await hc.machineExec({
      argv: ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script], timeout: 10,
    });
    if (probe.code !== 0 || probe.truncated) return data;
    const details = JSON.parse(decodeBase64Utf8(probe.stdout)) as {
      usage: number | null;
      cores: number;
      count: number;
      processes: { IDProcess: number; Name: string; WorkingSet: number; PercentProcessorTime: number }[];
      disks: { DeviceID: string; FileSystem: string; Size: number; FreeSpace: number }[];
    };
    return MachineTelemetrySchema.parse({
      ...data,
      cpu: { ...data.cpu, usage_percent: details.usage, cores_physical: details.cores || null },
      process_count: details.count,
      processes: details.processes.map(p => ({
        pid: p.IDProcess, name: p.Name, command: p.Name, user: '',
        cpu_percent: p.PercentProcessorTime, rss_bytes: p.WorkingSet,
        mem_percent: total ? p.WorkingSet * 100 / total : 0,
      })),
      disks: details.disks.map(d => ({
        mount: d.DeviceID, filesystem: d.FileSystem, total_bytes: d.Size,
        available_bytes: d.FreeSpace, used_bytes: d.Size - d.FreeSpace,
        usage_percent: 100 * (d.Size - d.FreeSpace) / d.Size,
      })),
    });
  } catch {
    // CIM may be unavailable to restricted accounts.
    return data;
  }
}

export class MachineTelemetryService {
  private readonly hc: HcClient;
  private readonly staticCache = new Map<string, StaticHardwareCache>();
  private readonly telemetryCache = new Map<string, { data: MachineTelemetry; ts: number }>();
  private readonly cacheTtlMs: number;

  constructor(options: { hc: HcClient; cacheTtlMs?: number }) {
    this.hc = options.hc;
    this.cacheTtlMs = options.cacheTtlMs ?? 3_000;
  }

  clearCache(machine: string): void {
    this.staticCache.delete(machine);
    this.telemetryCache.delete(machine);
  }

  renameCache(oldName: string, newName: string): void {
    const staticEntry = this.staticCache.get(oldName);
    if (staticEntry) {
      this.staticCache.delete(oldName);
      this.staticCache.set(newName, staticEntry);
    }
    const liveEntry = this.telemetryCache.get(oldName);
    if (liveEntry) {
      this.telemetryCache.delete(oldName);
      this.telemetryCache.set(newName, {
        ...liveEntry,
        data: { ...liveEntry.data, machine: newName },
      });
    }
  }

  async collect(
    machine: string,
    options?: { refresh?: boolean; processLimit?: number },
  ): Promise<MachineTelemetry> {
    const refresh = options?.refresh ?? false;
    const cached = this.telemetryCache.get(machine);
    if (!refresh && cached && Date.now() - cached.ts < this.cacheTtlMs) {
      return cached.data;
    }

    if (machine === 'local' && process.platform === 'win32') {
      const limit = Math.min(80, Math.max(10, Math.trunc(options?.processLimit ?? 40)));
      const data = await windowsTelemetry(this.hc, limit);
      this.telemetryCache.set(machine, { data, ts: Date.now() });
      return data;
    }
    const existingStatic = this.staticCache.get(machine) ?? null;
    const script = buildTelemetryProbeScript({
      includeStatic: !existingStatic,
      processLimit: options?.processLimit ?? 40,
    });

    try {
      const res = await this.hc.machineExec({
        ...(machine !== 'local' ? { on: machine } : {}),
        line: script,
        timeout: 15,
      });
      const stdout = decodeBase64Utf8(res.stdout);
      const stderr = decodeBase64Utf8(res.stderr).trim();
      if (res.timed_out || (!stdout.includes('===MUHO_SEC:OS===') && res.code !== 0)) {
        const errMsg = res.timed_out
          ? 'Telemetry probe timed out'
          : stderr || `Probe exited with code ${String(res.code)}`;
        return this.offlineTelemetry(machine, errMsg);
      }
      const parsed = parseTelemetryOutput(stdout, machine, {
        staticCache: existingStatic,
      });
      if (parsed.discoveredStatic) {
        this.staticCache.set(machine, parsed.discoveredStatic);
      }
      this.telemetryCache.set(machine, { data: parsed.telemetry, ts: Date.now() });
      return parsed.telemetry;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return this.offlineTelemetry(machine, message);
    }
  }

  private offlineTelemetry(machine: string, error: string): MachineTelemetry {
    return {
      machine,
      collected_at: new Date().toISOString(),
      online: false,
      error,
      system: {
        hostname: null,
        model: null,
        os_name: null,
        kernel: null,
        arch: null,
        uptime_seconds: null,
        ip_addresses: [],
        username: null,
      },
      cpu: {
        model: null,
        cores_logical: null,
        cores_physical: null,
        usage_percent: null,
        user_percent: null,
        system_percent: null,
        load_avg: null,
      },
      memory: {
        total_bytes: null,
        used_bytes: null,
        available_bytes: null,
        usage_percent: null,
        swap_total_bytes: null,
        swap_used_bytes: null,
      },
      gpus: [],
      disks: [],
      processes: [],
      process_count: null,
    };
  }
}
