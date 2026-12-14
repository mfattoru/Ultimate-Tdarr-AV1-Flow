const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {reserveCapacity,releaseCapacity} = require('../src/reservations');
const {
  findQuarantineCandidate,
  storeQuarantineCandidate,
  updateQuarantineFailure,
  removeQuarantineCandidate,
  removeQuarantineCandidatesForSource
} = require('../src/quarantine');

function makeFixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tdarr-quarantine-suite-'));
  t.after(() => fs.rmSync(base, {recursive:true,force:true}));
  const library = path.join(base, 'library');
  const cache = path.join(base, 'cache');
  fs.mkdirSync(library);fs.mkdirSync(cache);
  const sourcePath = path.join(library, 'source.mkv');
  fs.writeFileSync(sourcePath, 'original media bytes');
  return {base,library,cache,sourcePath};
}

function makeCandidate(fixture, name, contents='complete candidate bytes') {
  const scratch = path.join(fixture.base, 'scratch', `tdarr-av1-${name}`);
  fs.mkdirSync(scratch, {recursive:true});
  const candidatePath = path.join(scratch, 'candidate.mkv');
  fs.writeFileSync(candidatePath, contents);
  return candidatePath;
}

function store(fixture, candidatePath, overrides={}) {
  return storeQuarantineCandidate({
    root:fixture.cache,
    sourcePath:fixture.sourcePath,
    candidatePath,
    marker:'ArcAV1_QSV_V15',
    kind:'qsv_av1_encode',
    validationReport:{outcome:'inconclusive',stage:'audio_decode'},
    libraryRoots:[fixture.library],
    ...overrides
  });
}

test('a rename that reports EXDEV stores the complete candidate through a reserved copy', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tdarr-quarantine-exdev-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const library = path.join(root, 'library');
  const cache = path.join(root, 'cache');
  const scratch = path.join(root, 'scratch', 'tdarr-av1-job');
  fs.mkdirSync(library);
  fs.mkdirSync(cache);
  fs.mkdirSync(scratch, {recursive:true});
  const sourcePath = path.join(library, 'source.mkv');
  const candidatePath = path.join(scratch, 'candidate.mkv');
  fs.writeFileSync(sourcePath, 'original media bytes');
  fs.writeFileSync(candidatePath, 'complete candidate bytes');

  const originalRename = fs.renameSync;
  let simulatedExdev = false;
  const canonicalCandidatePath = fs.realpathSync(candidatePath);
  const quarantineDirectory = path.join(fs.realpathSync(cache), 'tdarr-av1-quarantine');
  fs.renameSync = function(from, to, ...args) {
    if (!simulatedExdev && from === canonicalCandidatePath && path.dirname(to) === quarantineDirectory) {
      simulatedExdev = true;
      const error = Error('simulated cross-filesystem rename');
      error.code = 'EXDEV';
      throw error;
    }
    return originalRename.call(this, from, to, ...args);
  };
  const previousReserve = global.reserveCapacity;
  const previousRelease = global.releaseCapacity;
  global.reserveCapacity = reserveCapacity;
  global.releaseCapacity = releaseCapacity;
  t.after(() => {
    fs.renameSync = originalRename;
    if (previousReserve === undefined) delete global.reserveCapacity;
    else global.reserveCapacity = previousReserve;
    if (previousRelease === undefined) delete global.releaseCapacity;
    else global.releaseCapacity = previousRelease;
  });

  const entry = await storeQuarantineCandidate({
    root: cache,
    sourcePath,
    candidatePath,
    marker: 'ArcAV1_QSV_V15',
    kind: 'qsv_av1_encode',
    validationReport: {outcome:'inconclusive',stage:'audio_decode',failure:{code:'decode_unverified'}},
    libraryRoots: [library]
  });

  assert.equal(simulatedExdev, true);
  assert.equal(fs.readFileSync(entry.candidatePath, 'utf8'), 'complete candidate bytes');
  assert.equal(fs.readFileSync(candidatePath, 'utf8'), 'complete candidate bytes');
  assert.equal(fs.existsSync(entry.manifestPath), true);
  const ledger = path.join(fs.realpathSync(cache), '.tdarr-av1-reservations');
  assert.deepEqual(fs.readdirSync(ledger).filter(name => name.endsWith('.json')), []);
});

test('stored candidates can be found, updated and explicitly removed', async t => {
  const fixture=makeFixture(t),candidatePath=makeCandidate(fixture,'roundtrip');
  const entry=await store(fixture,candidatePath);
  assert.equal(fs.existsSync(candidatePath),false,'same-filesystem storage moves the candidate into quarantine');
  assert.equal(fs.readFileSync(entry.candidatePath,'utf8'),'complete candidate bytes');
  assert.match(entry.sourceHash,/^[a-f0-9]{64}$/);

  const found=await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]});
  assert.equal(found.id,entry.id);
  assert.equal(await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,sourceHash:'f'.repeat(64),libraryRoots:[fixture.library]}),null);

  const report={outcome:'rejected',stage:'video_decode',failure:{code:'frame_mismatch'}};
  const updated=await updateQuarantineFailure(found,report);
  assert.deepEqual(updated.validationReport,report);
  assert.deepEqual(JSON.parse(fs.readFileSync(updated.manifestPath,'utf8')).validationReport,report);

  await removeQuarantineCandidate(updated);
  assert.equal(fs.existsSync(updated.candidatePath),false);
  assert.equal(fs.existsSync(updated.manifestPath),false);
  assert.equal(await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),null);
});

test('quarantine removal also deletes associated precheck evidence',async t=>{
  const fixture=makeFixture(t),entry=await store(fixture,makeCandidate(fixture,'precheck-cleanup'));
  const evidencePath=`${entry.candidatePath}.prechecks.gz`;
  fs.writeFileSync(evidencePath,'cached evidence');
  await removeQuarantineCandidate(entry);
  assert.equal(fs.existsSync(evidencePath),false);
});
test('force-fresh purge also deletes associated precheck evidence',async t=>{
  const fixture=makeFixture(t),entry=await store(fixture,makeCandidate(fixture,'precheck-purge'));
  const evidencePath=`${entry.candidatePath}.prechecks.gz`;
  fs.writeFileSync(evidencePath,'cached evidence');
  assert.equal(await removeQuarantineCandidatesForSource({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),1);
  assert.equal(fs.existsSync(evidencePath),false);
});

test('a missing candidate can be removed without leaving its manifest reusable', async t => {
  const fixture=makeFixture(t),entry=await store(fixture,makeCandidate(fixture,'missing'));
  fs.unlinkSync(entry.candidatePath);
  await removeQuarantineCandidate(entry);
  assert.equal(fs.existsSync(entry.manifestPath),false);
});

test('lookup skips a damaged newer manifest and still returns an older verified candidate', async t => {
  const fixture=makeFixture(t),entry=await store(fixture,makeCandidate(fixture,'lookup'));
  const sourceKey=crypto.createHash('sha256').update(fixture.sourcePath).digest('hex');
  const id=`${sourceKey}-${entry.sourceHash}-${'f'.repeat(24)}`;
  const directory=path.join(fixture.cache,'tdarr-av1-quarantine');
  fs.writeFileSync(path.join(directory,`${id}.json`),JSON.stringify({
    version:1,id,sourcePath:fixture.sourcePath,sourceHash:entry.sourceHash,
    candidateName:`${id}.mkv`,candidateHash:entry.candidateHash,
    marker:'untrusted-marker',kind:'qsv_av1_encode',validationReport:{}
  }));
  const found=await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]});
  assert.equal(found.id,entry.id,'invalid entries must not block a separately verified candidate');
});

test('changed candidate bytes are never returned from quarantine lookup', async t => {
  const fixture=makeFixture(t),entry=await store(fixture,makeCandidate(fixture,'tamper'));
  fs.writeFileSync(entry.candidatePath,'changed after verification');
  assert.equal(await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),null);
});

test('force-fresh purge removes every candidate for only the requested source', async t => {
  const fixture=makeFixture(t);
  const first=await store(fixture,makeCandidate(fixture,'purge-a1'));
  const second=await store(fixture,makeCandidate(fixture,'purge-a2'));
  const otherSource=path.join(fixture.library,'other.mkv');
  fs.writeFileSync(otherSource,'other original');
  const otherCandidate=makeCandidate(fixture,'purge-b');
  const other=await store(fixture,otherCandidate,{sourcePath:otherSource});

  assert.equal(await removeQuarantineCandidatesForSource({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),2);
  assert.equal(fs.existsSync(first.manifestPath),false);
  assert.equal(fs.existsSync(second.candidatePath),false);
  assert.equal(fs.existsSync(other.manifestPath),true);
  assert.equal(await removeQuarantineCandidatesForSource({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),0);
});

test('purge tolerates a missing quarantine directory and a missing candidate file', async t => {
  const fixture=makeFixture(t);
  assert.equal(await removeQuarantineCandidatesForSource({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),0);
  const entry=await store(fixture,makeCandidate(fixture,'purge-missing'));
  fs.unlinkSync(entry.candidatePath);
  assert.equal(await removeQuarantineCandidatesForSource({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),1);
  assert.equal(fs.existsSync(entry.manifestPath),false);
});

test('validation reports are safely serialized and truncated before manifest storage', async t => {
  const fixture=makeFixture(t),candidatePath=makeCandidate(fixture,'report');
  const report={outcome:'rejected',stage:'video_decode',failure:{code:'diagnostic',message:'x'.repeat(40000)}};
  const entry=await store(fixture,candidatePath,{validationReport:report});
  const safe=JSON.parse(fs.readFileSync(entry.manifestPath,'utf8')).validationReport;
  assert.equal(safe.truncated,true);
  assert.equal(safe.failure.message.length,1200);

  const circular={};circular.self=circular;
  const second=await store(fixture,makeCandidate(fixture,'circular'),{validationReport:circular});
  assert.deepEqual(JSON.parse(fs.readFileSync(second.manifestPath,'utf8')).validationReport,{
    outcome:'inconclusive',stage:'unknown',message:'Validation report was not JSON serializable'
  });
});

test('source changes during quarantine storage roll the candidate back to its job cache', async t => {
  const fixture=makeFixture(t),candidatePath=makeCandidate(fixture,'rollback');
  let checks=0;
  await assert.rejects(store(fixture,candidatePath,{assertSourceUnchanged(){if(++checks===4)throw Error('source changed during install');}}),/source changed during install/);
  assert.equal(fs.readFileSync(candidatePath,'utf8'),'complete candidate bytes');
  const directory=path.join(fixture.cache,'tdarr-av1-quarantine');
  assert.deepEqual(fs.readdirSync(directory),[],'failed storage removes its installed candidate and manifest');
});

test('quarantine refuses library-local roots, missing library scope, invalid identities and empty candidates', async t => {
  const fixture=makeFixture(t),candidatePath=makeCandidate(fixture,'invalid');
  await assert.rejects(store(fixture,candidatePath,{libraryRoots:[]}),/Cannot confirm quarantine is outside scanned libraries/);
  await assert.rejects(store(fixture,candidatePath,{root:fixture.library}),/inside scanned library/);
  await assert.rejects(store(fixture,candidatePath,{sourceHash:'not-a-hash'}),/Invalid quarantine source hash/);
  await assert.rejects(store(fixture,candidatePath,{marker:'unknown'}),/Invalid quarantine source hash/);
  await assert.rejects(store(fixture,candidatePath,{kind:'unknown'}),/Invalid quarantine source hash/);
  const empty=makeCandidate(fixture,'empty','');
  await assert.rejects(store(fixture,empty),/empty candidate/);
});

test('failed post-install manifest write restores a moved candidate', async t => {
  const fixture=makeFixture(t),candidatePath=makeCandidate(fixture,'manifest-rollback');
  const originalRename=fs.renameSync;
  let failedManifest=false;
  fs.renameSync=function(from,to,...args){
    if(!failedManifest&&String(from).endsWith('.tmp')&&String(to).endsWith('.json')){
      failedManifest=true;throw Error('simulated manifest install failure');
    }
    return originalRename.call(this,from,to,...args);
  };
  try {
    await assert.rejects(store(fixture,candidatePath),/simulated manifest install failure/);
  } finally {fs.renameSync=originalRename;}
  assert.equal(failedManifest,true);
  assert.equal(fs.readFileSync(candidatePath,'utf8'),'complete candidate bytes');
  assert.deepEqual(fs.readdirSync(path.join(fixture.cache,'tdarr-av1-quarantine')),[]);
});

test('findQuarantineCandidate returns null when quarantine dir is missing and skips damaged manifests', async t => {
  const fixture=makeFixture(t);
  assert.equal(await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),null);

  const candidatePath=makeCandidate(fixture,'damaged');
  const entry=await store(fixture,candidatePath);
  const qDir=path.dirname(entry.manifestPath);
  // Write a corrupt manifest with the same source key prefix so it is read and skipped
  const badManifest=path.join(qDir,`${entry.sourceKey}-${entry.sourceHash}-${'0'.repeat(24)}.json`);
  fs.writeFileSync(badManifest,'{not valid json');
  const found=await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]});
  assert.equal(found.id,entry.id);
});

test('storeQuarantineCandidate truncates oversized validation reports cleanly', async t => {
  const fixture=makeFixture(t),candidatePath=makeCandidate(fixture,'big-report');
  const entry=await store(fixture,candidatePath,{
    validationReport:{outcome:'rejected',stage:'video_decode',failure:{code:'x',message:'a'.repeat(50000)}}
  });
  assert.equal(entry.validationReport.truncated,true);
  assert.equal(entry.validationReport.failure.message.length,1200);
});

test('quarantine manifests persist optional stageSignatures and update them safely while staying compatible with legacy manifests', async t => {
  const fixture=makeFixture(t);
  const sigs1={encode:'1'.repeat(64),candidateFrames:'2'.repeat(64),decode:'3'.repeat(64)};
  const entry=await store(fixture,makeCandidate(fixture,'sigs'),{stageSignatures:sigs1});
  assert.deepEqual(entry.stageSignatures,sigs1);
  const found=await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]});
  assert.deepEqual(found.stageSignatures,sigs1);

  const sigs2={encode:'1'.repeat(64),candidateFrames:'2'.repeat(64),decode:'4'.repeat(64)};
  const updated=await updateQuarantineFailure(found,{outcome:'rejected',stage:'video_decode'},sigs2);
  assert.deepEqual(updated.stageSignatures,sigs2);

  // Corrupt stageSignatures field causes findQuarantineCandidate to reject the tampered manifest
  const raw=JSON.parse(fs.readFileSync(updated.manifestPath,'utf8'));
  raw.stageSignatures={encode:'not-a-hash'};
  fs.writeFileSync(updated.manifestPath,JSON.stringify(raw));
  assert.equal(await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),null);

  // Legacy manifest without stageSignatures remains loadable
  delete raw.stageSignatures;
  fs.writeFileSync(updated.manifestPath,JSON.stringify(raw));
  const legacy=await findQuarantineCandidate({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]});
  assert.equal(legacy.id,entry.id);
  assert.equal(legacy.stageSignatures,null);
});

test('retiring a candidate with keepSourcePrecheck preserves source-scoped prechecks while deleting candidate artifacts', async t => {
  const fixture=makeFixture(t),entry=await store(fixture,makeCandidate(fixture,'retire'));
  const sourcePrecheckPath=path.join(entry.quarantineRoot,`${entry.sourceKey}-${entry.sourceHash}.prechecks.gz`);
  const framesPath=`${entry.candidatePath}.frames.gz`;
  fs.writeFileSync(sourcePrecheckPath,'source precheck payload');
  fs.writeFileSync(framesPath,'candidate frames payload');

  await removeQuarantineCandidate(entry,{keepSourcePrecheck:true});
  assert.equal(fs.existsSync(entry.candidatePath),false);
  assert.equal(fs.existsSync(entry.manifestPath),false);
  assert.equal(fs.existsSync(framesPath),false);
  assert.equal(fs.existsSync(sourcePrecheckPath),true,'source precheck must survive candidate retirement');

  // Force-fresh purge removes orphaned source-scoped .prechecks.gz too
  assert.equal(await removeQuarantineCandidatesForSource({root:fixture.cache,sourcePath:fixture.sourcePath,libraryRoots:[fixture.library]}),0);
  assert.equal(fs.existsSync(sourcePrecheckPath),false);
});

test('findQuarantineCandidate and storeQuarantineCandidate emit monotonic hashing progress updates', async t => {
  const fixture = makeFixture(t);
  const bigBytes = Buffer.alloc(3 * 1024 * 1024 + 123, 0x5a);
  fs.writeFileSync(fixture.sourcePath, bigBytes);
  const candPath = makeCandidate(fixture, 'progress', Buffer.alloc(2 * 1024 * 1024 + 77, 0x3c));
  const storeEvents = [];
  const stored = await storeQuarantineCandidate({
    root: fixture.cache,
    sourcePath: fixture.sourcePath,
    candidatePath: candPath,
    marker: 'ArcAV1_QSV_V15',
    kind: 'qsv_av1_encode',
    validationReport: { outcome: 'inconclusive', stage: 'audio_decode' },
    libraryRoots: [fixture.library],
    onProgress: info => storeEvents.push(info)
  });
  assert.ok(stored && stored.id);
  assert.ok(storeEvents.length >= 2, `expected store progress updates, got ${storeEvents.length}`);
  assert.equal(storeEvents.at(-1).ratio, 1);

  const findEvents = [];
  const found = await findQuarantineCandidate({
    root: fixture.cache,
    sourcePath: fixture.sourcePath,
    libraryRoots: [fixture.library],
    onProgress: info => findEvents.push(info)
  });
  assert.equal(found.id, stored.id);
  assert.ok(findEvents.length >= 2, `expected find progress updates, got ${findEvents.length}`);
  for (let i = 1; i < findEvents.length; i++) {
    assert.ok(findEvents[i].overallRatio >= findEvents[i - 1].overallRatio, 'overallRatio must stay monotonic');
  }
  assert.equal(findEvents.at(-1).overallRatio, 1);
});

test('quarantine covers invalid stageSignatures, 0-byte hash, mid-hash mutation, non-job candidate, cross-device rollback, and directory errors', async t => {
  const fixture = makeFixture(t);
  const candPath = makeCandidate(fixture, 'err');

  // Invalid stageSignatures type
  await assert.rejects(store(fixture, candPath, { stageSignatures: ['bad'] }), /Invalid quarantine stageSignatures/);

  // Candidate outside tdarr-av1-* job directory
  const outsideCand = path.join(fixture.base, 'outside.mkv');
  fs.writeFileSync(outsideCand, 'abc');
  await assert.rejects(store(fixture, outsideCand), /job-owned Tdarr cache directory/);

  // 0-byte source file hashing in findQuarantineCandidate (when manifest exists)
  const zeroCand = makeCandidate(fixture, 'zero');
  const storedForZero = await store(fixture, zeroCand);
  const zeroSource = path.join(fixture.library, 'empty.mkv');
  fs.writeFileSync(zeroSource, Buffer.alloc(0));
  const emptyKey = crypto.createHash('sha256').update(fs.realpathSync(zeroSource)).digest('hex');
  fs.writeFileSync(path.join(storedForZero.quarantineRoot, `${emptyKey}-bad.json`), '{}');
  assert.equal(await findQuarantineCandidate({ root: fixture.cache, sourcePath: zeroSource, libraryRoots: [fixture.library] }), null);

  // Mid-hash ctimeNs mutation
  const origFstat = fs.fstatSync;
  let fstatCalls = 0;
  t.mock.method(fs, 'fstatSync', (fd, opts) => {
    const st = origFstat.call(fs, fd, opts);
    fstatCalls += 1;
    if (fstatCalls === 2) {
      return { isFile: () => true, size: st.size, dev: st.dev, ino: st.ino, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs + 1n };
    }
    return st;
  });
  await assert.rejects(store(fixture, candPath), /changed while hashing/);
  t.mock.restoreAll();

  // Invalid manifest fields on updateQuarantineFailure
  const badEntry = await store(fixture, candPath);
  fs.writeFileSync(badEntry.manifestPath, JSON.stringify({ version: 2 }));
  await assert.rejects(updateQuarantineFailure(badEntry, { outcome: 'rejected' }), /Invalid quarantine manifest fields/);
  await removeQuarantineCandidatesForSource({ root: fixture.cache, sourcePath: fixture.sourcePath, libraryRoots: [fixture.library] });

  // Cross-device copy + failure rollback + releaseCapacity error swallowed in finally
  global.reserveCapacity = reserveCapacity;
  global.releaseCapacity = async () => { throw new Error('release fail'); };
  const origStatSync = fs.statSync;
  const crossCand = makeCandidate(fixture, 'xdev');
  const realCrossCand = fs.realpathSync(crossCand);
  const realQDir = fs.realpathSync(path.join(fixture.cache, 'tdarr-av1-quarantine'));
  t.mock.method(fs, 'statSync', (target, opts) => {
    const st = origStatSync.call(fs, target, opts);
    if (opts?.bigint && target === realCrossCand) return { ...st, dev: 111n, isFile: () => true, isDirectory: () => false };
    if (opts?.bigint && target === realQDir) return { ...st, dev: 222n, isFile: () => false, isDirectory: () => true };
    return st;
  });
  let assertCount = 0;
  await assert.rejects(store(fixture, crossCand, {
    assertSourceUnchanged: () => {
      assertCount += 1;
      if (assertCount >= 4) throw new Error('post-install source drift');
    }
  }), /post-install source drift/);
  t.mock.restoreAll();
  delete global.reserveCapacity;
  delete global.releaseCapacity;

  // Non-file candidate path error in removeQuarantineCandidatesForSource
  const dirCand = makeCandidate(fixture, 'dirpurge');
  const dirEntry = await store(fixture, dirCand);
  fs.unlinkSync(dirEntry.candidatePath);
  fs.mkdirSync(dirEntry.candidatePath);
  await assert.rejects(
    removeQuarantineCandidatesForSource({ root: fixture.cache, sourcePath: fixture.sourcePath, libraryRoots: [fixture.library] }),
    /not a removable file/
  );
  fs.rmdirSync(dirEntry.candidatePath);

  // Regular file blocking tdarr-av1-quarantine directory creation/lookup
  const blockedCache = path.join(fixture.base, 'blocked-cache');
  fs.mkdirSync(blockedCache);
  fs.writeFileSync(path.join(blockedCache, 'tdarr-av1-quarantine'), 'not-a-dir');
  await assert.rejects(
    findQuarantineCandidate({ root: blockedCache, sourcePath: fixture.sourcePath, libraryRoots: [fixture.library] }),
    /Invalid quarantine directory/
  );
  await assert.rejects(
    removeQuarantineCandidatesForSource({ root: blockedCache, sourcePath: fixture.sourcePath, libraryRoots: [fixture.library] }),
    /Invalid quarantine directory/
  );
});


test('quarantine covers path/hash/stageSignature guards, safeReport truncation, hash throttling/EOF, and EXDEV/rollback errors', async t => {
  const fixture = makeFixture(t);
  const candPath = makeCandidate(fixture, 'edge');
  const fileAsDir = path.join(fixture.base, 'file-as-dir');
  fs.writeFileSync(fileAsDir, 'x');

  await assert.rejects(findQuarantineCandidate({ root: 'relative', sourcePath: fixture.sourcePath, libraryRoots: [fixture.library] }), /absolute existing directory/);
  await assert.rejects(findQuarantineCandidate({ root: fileAsDir, sourcePath: fixture.sourcePath, libraryRoots: [fixture.library] }), /must be a directory/);
  await assert.rejects(findQuarantineCandidate({ root: fixture.cache, sourcePath: fixture.sourcePath, libraryRoots: null }), /library folder is unavailable/);
  await assert.rejects(findQuarantineCandidate({ root: fixture.cache, sourcePath: fixture.sourcePath, libraryRoots: [fileAsDir] }), /not a directory/);
  await assert.rejects(findQuarantineCandidate({ root: fixture.cache, sourcePath: 'relative', libraryRoots: [fixture.library] }), /must be absolute/);
  await assert.rejects(findQuarantineCandidate({ root: fixture.cache, sourcePath: fixture.library, libraryRoots: [fixture.library] }), /regular file/);

  await assert.rejects(store(fixture, candPath, { stageSignatures: { unknown: 'a'.repeat(64) } }), /Unknown quarantine stageSignatures/);
  await assert.rejects(store(fixture, candPath, { sourceHash: 'bad' }), /Invalid quarantine source hash/);
  await assert.rejects(store(fixture, 'relative'), /candidate path must be absolute/);

  // safeReport circular object & oversized report without failure fields
  const circular = {};
  circular.self = circular;
  const circEntry = await store(fixture, candPath, { validationReport: circular, stageSignatures: { encode: null } });
  assert.equal(circEntry.validationReport.outcome, 'inconclusive');
  assert.equal(circEntry.stageSignatures, null);

  const hugeReport = { big: 'x'.repeat(40000) };
  const hugeEntry = await store(fixture, makeCandidate(fixture, 'huge'), { validationReport: hugeReport });
  assert.equal(hugeEntry.validationReport.truncated, true);

  // updateQuarantineFailure entry mismatch & removeQuarantineCandidate unlink error
  await assert.rejects(updateQuarantineFailure(null, {}), /Invalid quarantine entry handle/);
  await assert.rejects(updateQuarantineFailure({ ...hugeEntry, manifestPath: '/wrong/path.json' }, {}), /do not match their identifier/);
  await assert.rejects(updateQuarantineFailure({ ...hugeEntry, sourceHash: '0'.repeat(64) }, {}), /no longer matches its manifest/);

  fs.mkdirSync(`${hugeEntry.candidatePath}.prechecks.gz`);
  await assert.rejects(removeQuarantineCandidate(hugeEntry));
  fs.rmdirSync(`${hugeEntry.candidatePath}.prechecks.gz`);
  await removeQuarantineCandidate(hugeEntry);
  await removeQuarantineCandidate(circEntry);

  // findQuarantineCandidate with minIntervalMs throttling & invalid sourceHash
  await store(fixture, makeCandidate(fixture, 'throttle'));
  await assert.rejects(findQuarantineCandidate({ root: fixture.cache, sourcePath: fixture.sourcePath, sourceHash: 'bad', libraryRoots: [fixture.library] }), /Invalid source SHA-256/);
  const found = await findQuarantineCandidate({
    root: fixture.cache,
    sourcePath: fixture.sourcePath,
    libraryRoots: [fixture.library],
    minIntervalMs: 60000,
    onProgress: () => {}
  });
  assert.ok(found);
  await removeQuarantineCandidate(found);

  // Early EOF in quarantineHashFile
  const eofCand = makeCandidate(fixture, 'eof');
  t.mock.method(fs, 'readSync', () => 0);
  await assert.rejects(store(fixture, eofCand), /changed or ended during hashing/);
  t.mock.restoreAll();

  // EXDEV without reserveCapacity
  const exdevCand = makeCandidate(fixture, 'exdev');
  const origRename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === fs.realpathSync(exdevCand)) {
      const err = new Error('EXDEV');
      err.code = 'EXDEV';
      throw err;
    }
    return origRename.call(fs, from, to);
  });
  await assert.rejects(store(fixture, exdevCand), /requires the reservation ledger/);
  t.mock.restoreAll();

  // Rollback rename failure after moved = true
  const rbCand = makeCandidate(fixture, 'rollback');
  let renameCount = 0;
  t.mock.method(fs, 'renameSync', (from, to) => {
    renameCount += 1;
    if (renameCount === 1) return origRename.call(fs, from, to);
    throw new Error('rollback rename failed');
  });
  await assert.rejects(store(fixture, rbCand), /candidate remains at/);
  t.mock.restoreAll();
});


test('quarantine covers symlink directory/candidate checks, sourceHash drift, and copy verification failure', async t => {
  const fixture = makeFixture(t);
  const realDir = path.join(fixture.base, 'real-q');
  fs.mkdirSync(realDir);
  const symCache = path.join(fixture.base, 'sym-cache');
  fs.mkdirSync(symCache);
  fs.symlinkSync(realDir, path.join(symCache, 'tdarr-av1-quarantine'));
  await assert.rejects(
    store({ ...fixture, cache: symCache }, makeCandidate(fixture, 'symdir')),
    /not a regular directory/
  );

  // sourceHash mismatch before storage
  await assert.rejects(
    store(fixture, makeCandidate(fixture, 'hashdrift'), { sourceHash: '0'.repeat(64) }),
    /Source SHA-256 changed/
  );

  // Symlink candidate & bad manifest fields skipped during findQuarantineCandidate
  const validEntry = await store(fixture, makeCandidate(fixture, 'symcand'));
  const origBytes = fs.readFileSync(validEntry.candidatePath);
  const targetFile = path.join(fixture.base, 'target.mkv');
  fs.writeFileSync(targetFile, origBytes);
  fs.unlinkSync(validEntry.candidatePath);
  fs.symlinkSync(targetFile, validEntry.candidatePath);
  assert.equal(await findQuarantineCandidate({ root: fixture.cache, sourcePath: fixture.sourcePath, libraryRoots: [fixture.library] }), null);

  // Restore valid file, then test updateQuarantineFailure rename failure
  fs.unlinkSync(validEntry.candidatePath);
  fs.writeFileSync(validEntry.candidatePath, origBytes);
  const origRename = fs.renameSync;
  t.mock.method(fs, 'renameSync', () => { throw new Error('manifest rename failed'); });
  await assert.rejects(updateQuarantineFailure(validEntry, { outcome: 'rejected' }), /manifest rename failed/);
  t.mock.restoreAll();
  await removeQuarantineCandidate(validEntry);

  // EXDEV copy hash mismatch
  global.reserveCapacity = reserveCapacity;
  global.releaseCapacity = releaseCapacity;
  t.after(() => { delete global.reserveCapacity; delete global.releaseCapacity; });
  const xCand = makeCandidate(fixture, 'xcopy');
  const origStatSync = fs.statSync;
  const realXCand = fs.realpathSync(xCand);
  const realQDir = fs.realpathSync(path.join(fixture.cache, 'tdarr-av1-quarantine'));
  t.mock.method(fs, 'statSync', (target, opts) => {
    const st = origStatSync.call(fs, target, opts);
    if (opts?.bigint && target === realXCand) return { ...st, dev: 111n, isFile: () => true, isDirectory: () => false };
    if (opts?.bigint && target === realQDir) return { ...st, dev: 222n, isFile: () => false, isDirectory: () => true };
    return st;
  });
  t.mock.method(fs, 'copyFileSync', (_src, dst) => { fs.writeFileSync(dst, 'corrupted-copy'); });
  await assert.rejects(store(fixture, xCand), /failed SHA-256 verification/);
  t.mock.restoreAll();
});


test('quarantine covers oversized manifest skip and successful EXDEV copy with progress', async t => {
  const fixture = makeFixture(t);
  const qDir = path.join(fixture.cache, 'tdarr-av1-quarantine');
  fs.mkdirSync(qDir, { recursive: true });
  const sourceKey = require('node:crypto').createHash('sha256').update(fs.realpathSync(fixture.sourcePath)).digest('hex');
  const oversizedId = `${sourceKey}-${'a'.repeat(64)}-${'b'.repeat(24)}`;
  fs.writeFileSync(path.join(qDir, `${oversizedId}.json`), 'x'.repeat(70000));
  assert.equal(await findQuarantineCandidate({ root: fixture.cache, sourcePath: fixture.sourcePath, libraryRoots: [fixture.library] }), null);

  global.reserveCapacity = reserveCapacity;
  global.releaseCapacity = releaseCapacity;
  t.after(() => { delete global.reserveCapacity; delete global.releaseCapacity; });
  const xCand = makeCandidate(fixture, 'xcopy-ok');
  const origStatSync = fs.statSync;
  const realXCand = fs.realpathSync(xCand);
  const realQDir = fs.realpathSync(qDir);
  t.mock.method(fs, 'statSync', (target, opts) => {
    const st = origStatSync.call(fs, target, opts);
    if (opts?.bigint && target === realXCand) return { ...st, dev: 111n, isFile: () => true, isDirectory: () => false };
    if (opts?.bigint && target === realQDir) return { ...st, dev: 222n, isFile: () => false, isDirectory: () => true };
    return st;
  });
  const entry = await store(fixture, xCand, { onProgress: () => {} });
  assert.ok(entry.id);
  t.mock.restoreAll();
  await removeQuarantineCandidate(entry);
});
