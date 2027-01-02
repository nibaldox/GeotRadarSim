// Minimal Node declarations used by this isolated harness; the project does not install @types/node.
declare const process: {
  env: Record<string, string | undefined>;
  version: string;
  versions: { v8: string };
  argv: string[];
  cpuUsage(previous?: { user: number; system: number }): { user: number; system: number };
  memoryUsage(): { rss: number; arrayBuffers: number };
  resourceUsage(): { maxRSS: number };
};
declare var gc: (() => void) | undefined;
declare module 'node:assert/strict' {
  export default function assert(value: unknown, message?: string): asserts value;
}
declare module 'node:crypto' {
  export function createHash(algorithm: string): { update(data: Uint8Array): { digest(encoding: 'hex'): string } };
}
declare module 'node:fs' {
  export function readFileSync(path: string): Uint8Array;
  export function mkdirSync(path: string, options: { recursive: boolean }): void;
  export function writeFileSync(path: string, data: string): void;
}
declare module 'node:os' {
  export function cpus(): { model: string }[];
  export function endianness(): string;
  export function loadavg(): number[];
}
declare module 'node:child_process' {
  export function execFileSync(command: string, args: string[], options: { encoding: 'utf8' }): string;
}
declare module 'node:perf_hooks' { export const performance: { now(): number }; }
declare module 'node:v8' { export function serialize(value: unknown): Uint8Array; }
