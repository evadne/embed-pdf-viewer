import { afterEach, expect, test, vi } from 'vitest';
import type { PdfRuntimeModule } from '@embedpdf/engine-runtime';
import { openHttpPdf } from '../../services/src/document-session/lifecycle/HttpRangeFile';

const block = 65536;
const url = 'https://pdf.example/sample';
type Reply = { status: number; bytes: number; headers?: Record<string, string> };
function response(start: number, length: number, etag = '"a"'): Reply {
  const count = Math.min(block, length - start);
  return {
    status: 206,
    bytes: count,
    headers: { 'Content-Range': `bytes ${start}-${start + count - 1}/${length}`, ETag: etag },
  };
}
function fixture(...replies: Reply[]) {
  const calls: Record<string, string>[] = [];
  class Xhr {
    headers: Record<string, string> = {};
    reply!: Reply;
    response!: ArrayBuffer;
    open() {}
    get status() {
      return this.reply.status;
    }
    setRequestHeader(key: string, value: string) {
      this.headers[key] = value;
    }
    getResponseHeader(key: string) {
      return this.reply.headers?.[key] ?? null;
    }
    send() {
      calls.push(this.headers);
      this.reply = replies.shift()!;
      this.response = new ArrayBuffer(this.reply.bytes);
    }
  }
  vi.stubGlobal('XMLHttpRequest', Xhr);
  vi.stubGlobal('document', undefined);
  let read!: (param: number, offset: number, output: number, count: number) => number;
  const runtime = {
    kind: 'wasm',
    cb: {
      register: (_abi: string, fn: typeof read) => {
        read = fn;
        return 1n;
      },
      dispose: vi.fn(),
    },
    mem: { alloc: () => 8n, poke: vi.fn(), writeBytes: vi.fn(), free: vi.fn() },
  };
  return {
    open: () => openHttpPdf(runtime as unknown as PdfRuntimeModule, url),
    calls,
    runtime,
    read: (start: number, n: number) => read(0, start, 16, n),
  };
}
afterEach(() => vi.unstubAllGlobals());

test('pins the resource, caches repeat reads and clips the final range at EOF', () => {
  const f = fixture(response(0, block + 4), response(block, block + 4));
  const access = f.open();
  if (access instanceof Uint8Array) throw new Error('expected partial source');
  expect(f.read(block - 2, 6)).toBe(1);
  expect(f.read(block, 4)).toBe(1);
  expect(f.read(block, 5)).toBe(0);
  expect(f.calls).toEqual([
    { Range: 'bytes=0-65535' },
    { Range: 'bytes=65536-65539', 'If-Match': '"a"' },
  ]);
  access.assertReadable();
  access.close();
  expect(f.runtime.cb.dispose).toHaveBeenCalledOnce();
});
test.each([
  response(block, block + 8, '"b"'),
  response(block, block + 12),
  response(block - 1, block + 8),
  { ...response(block, block + 8), bytes: 2 },
  { status: 200, bytes: block + 8 },
  { status: 412, bytes: 0 },
])('a failed subsequent range invalidates the document', (bad) => {
  const f = fixture(response(0, block + 8), bad);
  const access = f.open();
  if (access instanceof Uint8Array) throw new Error('expected partial source');
  expect(f.read(block, 1)).toBe(0);
  expect(f.read(0, 1)).toBe(0);
  expect(() => access.assertReadable()).toThrow();
  access.close();
});
test('a complete 200 uses the existing byte loader with a single request', () => {
  const f = fixture({ status: 200, bytes: block * 2 });
  expect(f.open()).toHaveLength(block * 2);
  expect(f.calls).toHaveLength(1);
});
test('a weak validator forces one independent complete response', () => {
  const f = fixture(response(0, block + 4, 'W/"a"'), { status: 200, bytes: block + 8 });
  expect(f.open()).toHaveLength(block + 8);
  expect(f.calls).toEqual([{ Range: 'bytes=0-65535' }, {}]);
});
test('refuses malformed partial headers before allocating a callback', () => {
  const f = fixture({
    status: 206,
    bytes: block,
    headers: { 'Content-Range': 'bytes 1-65536/1000000', ETag: '"a"' },
  });
  expect(() => f.open()).toThrow(/Invalid PDF byte range/);
});
