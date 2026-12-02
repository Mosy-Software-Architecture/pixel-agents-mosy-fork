import * as fs from 'fs';

import { CONVERSATION_TITLE_SCAN_BYTES } from './constants.js';

/**
 * A transcript's lines, newest first: read from its end backwards a chunk
 * (CONVERSATION_TITLE_SCAN_BYTES) at a time, at most `maxBytes` back. A line
 * cut by the limit is not yielded. The file is closed when the reader stops,
 * early or not. A file that can't be read yields nothing.
 */
export function* linesFromEnd(transcript: string, maxBytes: number): Generator<string> {
  let fd: number;
  try {
    fd = fs.openSync(transcript, 'r');
  } catch {
    return;
  }
  try {
    const size = fs.fstatSync(fd).size;
    let end = size;
    // The start of the earliest line read so far, cut by the chunk's edge.
    let carry = Buffer.alloc(0);
    while (end > 0 && size - end < maxBytes) {
      const start = Math.max(0, end - CONVERSATION_TITLE_SCAN_BYTES);
      const chunk = Buffer.alloc(end - start);
      const read = fs.readSync(fd, chunk, 0, chunk.length, start);
      let buf = Buffer.concat([chunk.subarray(0, read), carry]);
      if (start > 0) {
        const firstBreak = buf.indexOf(0x0a);
        if (firstBreak === -1) {
          carry = buf;
          end = start;
          continue;
        }
        carry = buf.subarray(0, firstBreak);
        buf = buf.subarray(firstBreak + 1);
      }
      const lines = buf.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) yield lines[i];
      end = start;
    }
  } catch {
    return;
  } finally {
    fs.closeSync(fd);
  }
}
