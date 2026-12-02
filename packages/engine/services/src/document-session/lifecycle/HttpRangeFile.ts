import type {
  Callback,
  PdfFileAccessHandle,
  PdfRuntimeModule,
  Ptr,
} from '@embedpdf/engine-runtime';

const BLOCK = 64 * 1024;
const MAX_BLOCKS = 128;
const MAX_LENGTH = 0xffffffff;

interface RangeAccess extends PdfFileAccessHandle {
  assertReadable(): void;
}

function get(url: string, range?: string, etag?: string): XMLHttpRequest {
  const request = new XMLHttpRequest();
  request.open('GET', url, false);
  request.responseType = 'arraybuffer';
  if (range) request.setRequestHeader('Range', range);
  if (etag) request.setRequestHeader('If-Match', etag);
  request.send();
  return request;
}

function partial(request: XMLHttpRequest, start: number, end: number, total?: number) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(request.getResponseHeader('Content-Range') ?? '');
  const length = Number(match?.[3]);
  const encoding = request.getResponseHeader('Content-Encoding');
  if (
    (encoding && encoding.toLowerCase() !== 'identity') ||
    request.status !== 206 ||
    !match ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > MAX_LENGTH ||
    (total !== undefined && total !== length) ||
    Number(match[1]) !== start ||
    Number(match[2]) !== Math.min(end, length - 1) ||
    !(request.response instanceof ArrayBuffer) ||
    request.response.byteLength !== Number(match[2]) - start + 1
  ) {
    throw new Error('Invalid PDF byte range');
  }
  return { length, bytes: new Uint8Array(request.response) };
}

function whole(request: XMLHttpRequest) {
  if (
    request.status !== 200 ||
    !(request.response instanceof ArrayBuffer) ||
    !request.response.byteLength ||
    request.response.byteLength > MAX_LENGTH
  ) {
    throw new Error('Unable to load complete PDF');
  }
  return new Uint8Array(request.response);
}

/** Map PDFium's synchronous file reads to HTTP in its dedicated browser worker. */
export function openHttpPdf(runtime: PdfRuntimeModule, url: string): RangeAccess | Uint8Array {
  if (
    runtime.kind !== 'wasm' ||
    typeof XMLHttpRequest === 'undefined' ||
    typeof document !== 'undefined'
  ) {
    throw new Error('HTTP range loading requires a PDFium browser worker');
  }
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Expected an HTTP(S) PDF URL');
  }
  const initial = get(url, 'bytes=0-' + (BLOCK - 1));
  if (initial.status === 200) return whole(initial);
  const { length, bytes } = partial(initial, 0, BLOCK - 1);
  if (length === bytes.length) return bytes;
  const etag = initial.getResponseHeader('ETag');
  // Without a strong validator two requests may refer to different files.
  if (!etag || !/^"[^"]*"$/.test(etag)) return whole(get(url));

  const blocks = new Map<number, Uint8Array>([[0, bytes]]);
  const { mem, cb } = runtime;
  const ptr = mem.alloc(12);
  let callback: Callback | undefined;
  let failure: Error | undefined;
  try {
    callback = cb.register('iiiii', (_param, position, output, count) => {
      if (failure) return 0;
      let offset = Number(position) >>> 0;
      let at = BigInt(Number(output) >>> 0);
      const end = offset + (Number(count) >>> 0);
      if (end > length) return 0;
      try {
        while (offset < end) {
          const start = Math.floor(offset / BLOCK) * BLOCK;
          let block = blocks.get(start);
          if (!block) {
            const response = get(
              url,
              'bytes=' + start + '-' + Math.min(start + BLOCK - 1, length - 1),
              etag,
            );
            if (response.getResponseHeader('ETag') !== etag)
              throw new Error('PDF changed during range loading');
            block = partial(response, start, start + BLOCK - 1, length).bytes;
          }
          blocks.delete(start);
          blocks.set(start, block);
          if (blocks.size > MAX_BLOCKS) blocks.delete(blocks.keys().next().value!);
          const slice = block.subarray(offset - start, Math.min(block.length, end - start));
          mem.writeBytes(at as Ptr, slice);
          offset += slice.length;
          at += BigInt(slice.length);
        }
      } catch (error) {
        failure = error instanceof Error ? error : new Error('Unable to read PDF byte range');
        return 0;
      }
      return 1;
    });
    mem.poke(ptr, 'i32', length, 0);
    mem.poke(ptr, 'i32', Number(callback), 4);
    mem.poke(ptr, 'i32', 0, 8);
    const registered = callback;
    return {
      ptr,
      assertReadable() {
        if (failure) throw failure;
      },
      close() {
        cb.dispose(registered);
        mem.free(ptr);
        blocks.clear();
      },
    };
  } catch (error) {
    if (callback !== undefined) cb.dispose(callback);
    mem.free(ptr);
    throw error;
  }
}
