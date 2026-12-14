const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compareOpenFileToPath, hashFilePath, hashFileAsync, diffOriginalSnapshot } = require('../src/source_identity');

function withFiles(t, sourceBytes, currentBytes = sourceBytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdarr-source-identity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source.mkv');
  const current = path.join(dir, 'current.mkv');
  fs.writeFileSync(source, sourceBytes);
  fs.writeFileSync(current, currentBytes);
  return { source, current };
}

test('byte comparison accepts a relocated byte-identical file and returns its SHA-256', t => {
  const bytes = Buffer.from('same media payload '.repeat(200000));
  const { source, current } = withFiles(t, bytes);
  const fd = fs.openSync(source, 'r');
  t.after(() => fs.closeSync(fd));

  assert.deepEqual(compareOpenFileToPath(fd, current), {
    identical: true,
    hash: crypto.createHash('sha256').update(bytes).digest('hex')
  });
  assert.equal(hashFilePath(current), crypto.createHash('sha256').update(bytes).digest('hex'));
});

test('byte comparison rejects same-size content changes', t => {
  const sourceBytes = Buffer.alloc(2 * 1024 * 1024, 0x41);
  const changedBytes = Buffer.from(sourceBytes);
  changedBytes[changedBytes.length - 11] = 0x42;
  const { source, current } = withFiles(t, sourceBytes, changedBytes);
  const fd = fs.openSync(source, 'r');
  t.after(() => fs.closeSync(fd));

  assert.deepEqual(compareOpenFileToPath(fd, current), { identical: false });
});

test('byte comparison can read the original handle after the path is replaced by a moved copy', t => {
  const bytes = Buffer.from('original file handle remains readable '.repeat(50000));
  const { source } = withFiles(t, bytes);
  const fd = fs.openSync(source, 'r');
  t.after(() => fs.closeSync(fd));
  const movedCopy = `${source}.moved-copy`;
  fs.writeFileSync(movedCopy, bytes);
  fs.renameSync(movedCopy, source);

  assert.deepEqual(compareOpenFileToPath(fd, source), {
    identical: true,
    hash: crypto.createHash('sha256').update(bytes).digest('hex')
  });
});

test('byte comparison rejects a changed file size without reading it as a match', t => {
  const { source, current } = withFiles(t, Buffer.from('original'), Buffer.from('replacement'));
  const fd = fs.openSync(source, 'r');
  t.after(() => fs.closeSync(fd));

  assert.deepEqual(compareOpenFileToPath(fd, current), { identical: false });
});

test('diffOriginalSnapshot classifies unchanged, ctime-only, mover relocation, and drift cases', () => {
  const base = { realPath: '/media/movie.mkv', dev: 49n, ino: 100n, size: 500n, mtimeNs: 1000n, ctimeNs: 2000n };
  assert.deepEqual(diffOriginalSnapshot(base, base, base.realPath), {
    changed: [],
    sameStableMetadata: true,
    identityMoved: false,
    ctimeOnly: false
  });
  assert.deepEqual(diffOriginalSnapshot(base, { ...base, ctimeNs: 3000n }, base.realPath), {
    changed: ['ctime'],
    sameStableMetadata: true,
    identityMoved: false,
    ctimeOnly: true
  });
  assert.deepEqual(diffOriginalSnapshot(
    { ...base, dev: String(base.dev), ino: String(base.ino), size: String(base.size), mtimeNs: String(base.mtimeNs), ctimeNs: String(base.ctimeNs) },
    { ...base, ino: 200n, ctimeNs: 3000n },
    base.realPath
  ), {
    changed: ['inode', 'ctime'],
    sameStableMetadata: true,
    identityMoved: true,
    ctimeOnly: false
  });
  assert.deepEqual(diffOriginalSnapshot(base, { ...base, mtimeNs: 1001n, ctimeNs: 3000n }, base.realPath), {
    changed: ['mtime', 'ctime'],
    sameStableMetadata: false,
    identityMoved: false,
    ctimeOnly: false
  });
});

test('hashFileAsync matches hashFilePath, yields across chunks, and reports monotonic progress', async t => {
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 513, 0x7b);
  const { current } = withFiles(t, bytes);
  const expected = hashFilePath(current);
  const updates = [];
  let timerFired = false;
  const timer = setTimeout(() => { timerFired = true; }, 0);
  const actual = await hashFileAsync(current, {
    onProgress: info => updates.push(info)
  });
  clearTimeout(timer);
  assert.equal(actual, expected);
  assert.equal(timerFired, true, 'hashFileAsync must yield to the event loop across multi-chunk reads');
  assert.ok(updates.length >= 2, `expected multi-chunk progress updates, got ${updates.length}`);
  for (let i = 1; i < updates.length; i++) {
    assert.ok(updates[i].ratio >= updates[i - 1].ratio);
  }
  assert.equal(updates.at(-1).ratio, 1);
});

test('source_identity handles empty files, oversized stat guard, and mid-hash file mutations', async t => {
  const { current } = withFiles(t, Buffer.alloc(0));
  const emptyEvents = [];
  const emptyHash = await hashFileAsync(current, { onProgress: info => emptyEvents.push(info) });
  assert.equal(emptyHash, crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex'));
  assert.deepEqual(emptyEvents, [{ bytesRead: 0, totalBytes: 0, ratio: 1 }]);

  // Oversized guard in compareOpenFileToPath
  const { source, current: nonEmpty } = withFiles(t, Buffer.from('abc'));
  const fd = fs.openSync(source, 'r');
  t.after(() => fs.closeSync(fd));
  const origFstat = fs.fstatSync;
  t.mock.method(fs, 'fstatSync', (targetFd, opts) => {
    const st = origFstat.call(fs, targetFd, opts);
    if (opts?.bigint) {
      return {
        isFile: () => true,
        size: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
        dev: st.dev,
        ino: st.ino,
        mtimeNs: st.mtimeNs,
        ctimeNs: st.ctimeNs
      };
    }
    return st;
  });
  assert.throws(() => compareOpenFileToPath(fd, nonEmpty), /safe positional-read limit/);
  t.mock.restoreAll();

  // Mid-hash ctimeNs mutation in hashFileAsync
  let calls = 0;
  t.mock.method(fs, 'fstatSync', (targetFd, opts) => {
    const st = origFstat.call(fs, targetFd, opts);
    calls += 1;
    if (calls === 2) {
      return {
        isFile: () => true,
        size: st.size,
        dev: st.dev,
        ino: st.ino,
        mtimeNs: st.mtimeNs,
        ctimeNs: st.ctimeNs + 1n
      };
    }
    return st;
  });
  await assert.rejects(hashFileAsync(nonEmpty), /File changed during content verification/);
});

test('source_identity covers non-regular files, invalid chunkBytes, throttled progress, early EOF, and path/dev/size diffs', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdarr-source-identity-edge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => hashFilePath(dir), /Path is not a regular file/);
  await assert.rejects(hashFileAsync(dir), /Path is not a regular file/);

  const { source, current } = withFiles(t, Buffer.alloc(64, 0x61), Buffer.alloc(64, 0x61));
  const origFstat = fs.fstatSync;
  t.mock.method(fs, 'fstatSync', (targetFd, opts) => {
    const st = origFstat.call(fs, targetFd, opts);
    return opts?.bigint ? {
      isFile: () => true,
      size: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
      dev: st.dev,
      ino: st.ino,
      mtimeNs: st.mtimeNs,
      ctimeNs: st.ctimeNs
    } : st;
  });
  assert.throws(() => hashFilePath(current), /safe positional-read limit/);
  await assert.rejects(hashFileAsync(current), /safe positional-read limit/);
  t.mock.restoreAll();

  const progressCalls = [];
  await hashFileAsync(current, {
    chunkBytes: 0,
    minIntervalMs: 60000,
    onProgress: info => progressCalls.push(info)
  });
  assert.equal(progressCalls.length, 1);

  const multiEvents = [];
  const bigFile = path.join(dir, 'big.bin');
  fs.writeFileSync(bigFile, Buffer.alloc(100, 0x42));
  await hashFileAsync(bigFile, {
    chunkBytes: 20,
    minIntervalMs: 60000,
    onProgress: info => multiEvents.push(info)
  });
  assert.equal(multiEvents.at(-1).ratio, 1);

  // Early EOF (readSync returns 0)
  const fd = fs.openSync(source, 'r');
  t.after(() => fs.closeSync(fd));
  t.mock.method(fs, 'readSync', () => 0);
  assert.deepEqual(compareOpenFileToPath(fd, current), { identical: false });
  assert.throws(() => hashFilePath(current), /File changed or ended during content verification/);
  await assert.rejects(hashFileAsync(current), /File changed or ended during content verification/);
  t.mock.restoreAll();

  const base = { realPath: '/a.mkv', dev: 1n, ino: 2n, size: 10n, mtimeNs: 20n, ctimeNs: 30n };
  const diff = diffOriginalSnapshot(base, { ...base, dev: 9n, size: 11n }, '/b.mkv');
  assert.deepEqual(diff.changed, ['path', 'device', 'size']);
  assert.equal(diff.sameStableMetadata, false);
  assert.equal(diff.identityMoved, true);
});

