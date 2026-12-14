const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  savePrecheckCache,
  loadPrecheckCache,
  removePrecheckCache,
  sourcePrecheckPathFor,
  saveSourcePrecheck,
  loadSourcePrecheck,
  removeSourcePrecheck,
  candidateFramesPathFor,
  saveCandidateFramesCache,
  loadCandidateFramesCache,
  removeCandidateFramesCache
} = require('../src/precheck_cache');

function fixture(t) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'tdarr-precheck-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const id=`${'a'.repeat(64)}-${'b'.repeat(64)}-${'c'.repeat(24)}`;
  const directory=path.join(root,'tdarr-av1-quarantine'); fs.mkdirSync(directory);
  const candidatePath=path.join(directory,`${id}.mkv`); fs.writeFileSync(candidatePath,'candidate');
  return {root,quarantineRoot:directory,id,candidatePath,sourceHash:'b'.repeat(64)};
}
function evidence() {
  return {frameScan:{frames:2,timestamps:[0,0.04],interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,staticInfo:{mastering:null,light:null,conflict:false},colorInfo:{expected:{},conflict:false}},audio:{streams:[{index:1,timeBase:'1/1000'}],repairs:[]}};
}
test('precheck evidence is reused only for the same source and implementation signature',t=>{
  const entry=fixture(t), data=evidence(), sig='d'.repeat(64);
  assert.equal(savePrecheckCache(entry,sig,data),true);
  assert.deepEqual(loadPrecheckCache(entry,sig),data);
  assert.equal(loadPrecheckCache(entry,'e'.repeat(64)),null);
  assert.equal(loadPrecheckCache({...entry,sourceHash:'f'.repeat(64)},sig),null);
  removePrecheckCache(entry);
  assert.equal(loadPrecheckCache(entry,sig),null);
});
test('corrupted or incomplete evidence cannot authorize reuse',t=>{
  const entry=fixture(t), sig='d'.repeat(64), data=evidence();
  assert.equal(savePrecheckCache(entry,sig,{...data,frameScan:{...data.frameScan,timestamps:[0]}}),false);
  assert.equal(savePrecheckCache(entry,sig,data),true);
  fs.writeFileSync(`${entry.candidatePath}.prechecks.gz`,'corrupt');
  assert.equal(loadPrecheckCache(entry,sig),null);
});

test('source-scoped precheck supports split video/audio invalidation and structured miss reasons',t=>{
  const entry={...fixture(t),sourceKey:'a'.repeat(64)};
  const data=evidence();
  const v1='1'.repeat(64), v2='2'.repeat(64), a1='3'.repeat(64), a2='4'.repeat(64);
  const miss=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1});
  assert.equal(miss.hit,'none');
  assert.equal(miss.videoReason,'missing');
  assert.equal(miss.audioReason,'missing');

  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1},data),true);
  const cachePath=sourcePrecheckPathFor(entry);
  assert.equal(cachePath,path.join(entry.quarantineRoot,`${entry.sourceKey}-${entry.sourceHash}.prechecks.gz`));
  assert.equal(fs.existsSync(cachePath),true);

  const fullHit=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1});
  assert.equal(fullHit.hit,'full');
  assert.equal(fullHit.videoReason,'matched');
  assert.equal(fullHit.audioReason,'matched');
  assert.deepEqual(fullHit.frameScan,data.frameScan);
  assert.deepEqual(fullHit.audio,data.audio);

  // Audio-only change reuses video frameScan while marking audio invalidated
  const audioMiss=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a2});
  assert.equal(audioMiss.hit,'video_only');
  assert.equal(audioMiss.videoReason,'matched');
  assert.equal(audioMiss.audioReason,'audio_signature_changed');
  assert.deepEqual(audioMiss.frameScan,data.frameScan);
  assert.equal(audioMiss.audio,null);

  // Video-only change invalidates video frameScan cleanly
  const videoMiss=loadSourcePrecheck(entry,{videoSignature:v2,audioSignature:a1});
  assert.equal(videoMiss.hit,'audio_only');
  assert.equal(videoMiss.videoReason,'video_signature_changed');
  assert.equal(videoMiss.audioReason,'matched');
  assert.equal(videoMiss.frameScan,null);
  assert.deepEqual(videoMiss.audio,data.audio);

  // Source precheck path is reusable across a new candidate ID (retired old candidate)
  const newCandidate={...entry,id:`${'a'.repeat(64)}-${'b'.repeat(64)}-${'e'.repeat(24)}`,candidatePath:path.join(entry.quarantineRoot,`${'a'.repeat(64)}-${'b'.repeat(64)}-${'e'.repeat(24)}.mkv`)};
  assert.equal(loadSourcePrecheck(newCandidate,{videoSignature:v1,audioSignature:a1}).hit,'full');

  // Changing sourceHash misses with source_hash_changed and removes cleanly
  const changedHash=loadSourcePrecheck({...entry,sourceHash:'f'.repeat(64),id:`${'a'.repeat(64)}-${'f'.repeat(64)}-${'c'.repeat(24)}`,candidatePath:path.join(entry.quarantineRoot,`${'a'.repeat(64)}-${'f'.repeat(64)}-${'c'.repeat(24)}.mkv`)},{videoSignature:v1,audioSignature:a1});
  assert.equal(changedHash.hit,'none');
  assert.equal(changedHash.videoReason,'missing');

  fs.writeFileSync(cachePath,'corrupt-bytes');
  const corrupt=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1});
  assert.equal(corrupt.hit,'none');
  assert.equal(corrupt.videoReason,'corrupt');

  removeSourcePrecheck(entry);
  assert.equal(fs.existsSync(cachePath),false);
});

test('candidate frame scan cache keys by candidateHash and signature and rejects tampering',t=>{
  const entry={...fixture(t),candidateHash:'e'.repeat(64)};
  const frameScan=evidence().frameScan;
  const sig1='7'.repeat(64), sig2='8'.repeat(64);
  assert.equal(loadCandidateFramesCache(entry,sig1).hit,false);
  assert.equal(loadCandidateFramesCache(entry,sig1).reason,'missing');
  assert.equal(saveCandidateFramesCache(entry,sig1,frameScan),true);
  assert.equal(fs.existsSync(candidateFramesPathFor(entry)),true);
  const hit=loadCandidateFramesCache(entry,sig1);
  assert.equal(hit.hit,true);
  assert.equal(hit.reason,'matched');
  assert.deepEqual(hit.frameScan,frameScan);
  assert.deepEqual(loadCandidateFramesCache(entry,sig2),{hit:false,frameScan:null,reason:'signature_changed'});
  assert.deepEqual(loadCandidateFramesCache({...entry,candidateHash:'9'.repeat(64)},sig1),{hit:false,frameScan:null,reason:'candidate_hash_changed'});
  fs.writeFileSync(candidateFramesPathFor(entry),'corrupt');
  assert.deepEqual(loadCandidateFramesCache(entry,sig1),{hit:false,frameScan:null,reason:'corrupt'});
  removeCandidateFramesCache(entry);
  assert.equal(fs.existsSync(candidateFramesPathFor(entry)),false);
});

test('source precheck cache optionally stores and independently validates Dolby hdrPreflight metadata',t=>{
  const entry=fixture(t);
  const data=evidence();
  const hdrPreflight={
    route:'dovi5_hdr10',
    frames:24,
    level6:{max_content:1000,max_average:200,max_luminance:1000,min_luminance:0.0001},
    level9:{source_primary_index:0,frames:24}
  };
  const v1='1'.repeat(64), a1='2'.repeat(64), h1='3'.repeat(64), h2='4'.repeat(64);
  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1,hdrSignature:h1},{...data,hdrPreflight}),true);
  const hit=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1,hdrSignature:h1});
  assert.equal(hit.hit,'full');
  assert.equal(hit.hdrReason,'matched');
  assert.deepEqual(hit.hdr,hdrPreflight);

  // Changing hdrSignature misses hdrPreflight without invalidating video/audio
  const hdrMiss=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1,hdrSignature:h2});
  assert.equal(hdrMiss.hit,'full');
  assert.equal(hdrMiss.hdrReason,'hdr_signature_changed');
  assert.equal(hdrMiss.hdr,null);
  assert.deepEqual(hdrMiss.frameScan,data.frameScan);

  // Legacy caller omitting hdrSignature still gets full video/audio hit cleanly
  const legacyCaller=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1});
  assert.equal(legacyCaller.hit,'full');
});

test('source precheck cache tolerates an isolated trailing NaN/null timestamp while candidate cache remains strict',t=>{
  const entry={...fixture(t),sourceKey:'a'.repeat(64),candidateHash:'e'.repeat(64)};
  const sig='d'.repeat(64);
  const v1='1'.repeat(64), a1='2'.repeat(64);
  const base=evidence();
  const trailingMissing={...base,frameScan:{...base.frameScan,frames:4,timestamps:[0.04,0.08,0.12,NaN]}};

  assert.equal(savePrecheckCache(entry,sig,trailingMissing),true);
  const loadedLegacy=loadPrecheckCache(entry,sig);
  assert.deepEqual(loadedLegacy.frameScan.timestamps,[0.04,0.08,0.12,null]);

  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1},trailingMissing),true);
  const loadedSource=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1});
  assert.equal(loadedSource.hit,'full');
  assert.deepEqual(loadedSource.frameScan.timestamps,[0.04,0.08,0.12,null]);

  for (const badTimestamps of [
    [0.04,NaN,0.12,0.16],
    [0.04,0.08,NaN,NaN],
    [NaN],
    [0.04,0.08,0.12,'bad'],
    [0.04,0.08,null,'bad']
  ]) {
    assert.equal(savePrecheckCache(entry,sig,{...base,frameScan:{...base.frameScan,frames:badTimestamps.length,timestamps:badTimestamps}}),false);
    assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1},{...base,frameScan:{...base.frameScan,frames:badTimestamps.length,timestamps:badTimestamps}}),false);
  }

  assert.equal(saveCandidateFramesCache(entry,sig,trailingMissing.frameScan),false);
  assert.equal(saveCandidateFramesCache(entry,sig,{...trailingMissing.frameScan,timestamps:[0.04,0.08,0.12,null]}),false);
});

test('precheck_cache covers path validation, envelope corruption/cleanup, legacy migration, and HDR preflight error branches',t=>{
  const zlib=require('node:zlib');
  const entry={...fixture(t),sourceKey:'a'.repeat(64),candidateHash:'e'.repeat(64)};
  const data=evidence();
  const v1='1'.repeat(64),a1='2'.repeat(64),h1='3'.repeat(64),sig='d'.repeat(64);

  // Path and identity validation guards
  assert.throws(()=>removePrecheckCache({...entry,quarantineRoot:path.join(entry.root,'other')}),/Invalid precheck cache path/);
  assert.throws(()=>removePrecheckCache({...entry,candidatePath:path.join(entry.quarantineRoot,'wrong.mkv')}),/Invalid precheck cache path/);
  assert.throws(()=>sourcePrecheckPathFor({...entry,sourceKey:'bad'}),/Invalid precheck source identity/);
  assert.throws(()=>sourcePrecheckPathFor({...entry,sourceKey:'c'.repeat(64)}),/Invalid precheck source identity/);
  assert.throws(()=>candidateFramesPathFor({...entry,candidateHash:'bad'}),/Invalid candidate frames identity/);
  assert.throws(()=>candidateFramesPathFor({...entry,candidatePath:path.join(entry.quarantineRoot,'wrong.mkv')}),/Invalid candidate frames cache path/);

  // Invalid signatures and data in save/load wrappers (both boolean false/miss and catch blocks)
  assert.equal(savePrecheckCache({...entry,root:'/nonexistent-tdarr-precheck-dir'},sig,data),false);
  assert.equal(loadPrecheckCache({...entry,root:'/nonexistent-tdarr-precheck-dir'},sig),null);
  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:'bad'},data),false);
  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1,hdrSignature:'bad'},{...data,hdrPreflight:{route:'dovi5_hdr10',frames:10}}),false);
  assert.equal(saveSourcePrecheck({...entry,root:'/nonexistent-tdarr-precheck-dir'},{videoSignature:v1,audioSignature:a1},data),false);
  assert.equal(loadSourcePrecheck(entry,{videoSignature:'bad',audioSignature:a1}).videoReason,'invalid_signature');
  assert.equal(loadSourcePrecheck({...entry,root:'/nonexistent-tdarr-precheck-dir'},{videoSignature:v1,audioSignature:a1}).hit,'none');
  assert.equal(saveCandidateFramesCache({...entry,root:'/nonexistent-tdarr-precheck-dir'},sig,data.frameScan),false);
  assert.equal(loadCandidateFramesCache({...entry,root:'/nonexistent-tdarr-precheck-dir'},sig).reason,'corrupt');

  // writeSignedEnvelope cleanup on rename failure
  t.mock.method(fs,'renameSync',()=>{throw new Error('rename fail');});
  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1},data),false);
  t.mock.restoreAll();

  // Directory/oversized/bad-checksum envelope corruption
  const srcCachePath=sourcePrecheckPathFor(entry);
  fs.mkdirSync(srcCachePath);
  assert.equal(loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1}).videoReason,'corrupt');
  fs.rmdirSync(srcCachePath);

  fs.writeFileSync(srcCachePath,zlib.gzipSync(JSON.stringify({checksum:'0'.repeat(64),payload:'{}'})));
  assert.equal(loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1}).videoReason,'corrupt');
  fs.unlinkSync(srcCachePath);

  // Legacy candidate-coupled v2 migration via precheckPathFor
  const legacyPath=`${entry.candidatePath}.prechecks.gz`;
  const legacyPayload=JSON.stringify({version:2,sourceHash:entry.sourceHash,videoSignature:v1,audioSignature:a1,data});
  const crypto=require('node:crypto');
  const legacyChecksum=crypto.createHash('sha256').update(legacyPayload).digest('hex');
  fs.writeFileSync(legacyPath,zlib.gzipSync(JSON.stringify({checksum:legacyChecksum,payload:legacyPayload})));
  const migrated=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1});
  assert.equal(migrated.hit,'full');
  assert.equal(migrated.migratedFromLegacy,true);
  fs.unlinkSync(legacyPath);

  // HDR preflight signature branches: invalid, missing, corrupt
  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1},data),true);
  assert.equal(loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1,hdrSignature:'bad'}).hdrReason,'invalid_signature');
  assert.equal(loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1,hdrSignature:h1}).hdrReason,'missing');

  // Non-empty audio.repairs entry exercises validAudioPrecheckEvidence repairs check
  const dataWithRepairs={...data,audio:{...data.audio,repairs:[[1,{adjustedPackets:2,maxRepairSeconds:0.01}]]}};
  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1},dataWithRepairs),true);
  assert.equal(loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1}).hit,'full');

  // Write valid envelope with corrupt hdrPreflight
  const corruptHdrPayload=JSON.stringify({
    version:2,sourceHash:entry.sourceHash,videoSignature:v1,audioSignature:a1,hdrSignature:h1,
    data:{...data,hdrPreflight:{route:'dovi5_hdr10',frames:0}}
  });
  const hdrSum=crypto.createHash('sha256').update(corruptHdrPayload).digest('hex');
  fs.writeFileSync(srcCachePath,zlib.gzipSync(JSON.stringify({checksum:hdrSum,payload:corruptHdrPayload})));
  assert.equal(loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1,hdrSignature:h1}).hdrReason,'corrupt');
});

test('precheck cache covers path/identity guards, size limits, partial/corrupt records, and unlink errors',t=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto');
  const {
    sourcePrecheckPathFor,candidateFramesPathFor,validFrameScanEvidence,
    savePrecheckCache,loadPrecheckCache,removePrecheckCache,
    saveSourcePrecheck,loadSourcePrecheck,removeSourcePrecheck,
    saveCandidateFramesCache,loadCandidateFramesCache
  }=require('../src/precheck_cache');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v15-precheck-edge-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const qRoot=path.join(root,'tdarr-av1-quarantine');
  fs.mkdirSync(qRoot);

  const sourceKey='a'.repeat(64),sourceHash='b'.repeat(64),candidateHash='c'.repeat(64),v1='1'.repeat(64),a1='2'.repeat(64),h1='3'.repeat(64);
  const id=`${sourceKey}-${sourceHash}-${'d'.repeat(24)}`;
  const entry={root,quarantineRoot:qRoot,id,sourceKey,sourceHash,candidateHash,candidatePath:path.join(qRoot,`${id}.mkv`)};

  assert.throws(()=>sourcePrecheckPathFor(null),/Invalid precheck source identity/);
  assert.throws(()=>sourcePrecheckPathFor({...entry,sourceKey:undefined,id:undefined}),/Invalid precheck source identity/);
  assert.throws(()=>sourcePrecheckPathFor({...entry,sourceKey:'f'.repeat(64)}),/Invalid precheck source identity/);
  assert.equal(sourcePrecheckPathFor({...entry,sourceKey:undefined}).endsWith(`${sourceKey}-${sourceHash}.prechecks.gz`),true);
  assert.throws(()=>candidateFramesPathFor(null),/Invalid candidate frames identity/);
  assert.equal(savePrecheckCache(null,'bad',{}),false);
  assert.equal(loadPrecheckCache(entry,'bad'),null);

  // validFrameScanEvidence with requireStaticInfo=false and undefined timestamps/staticInfo
  assert.equal(validFrameScanEvidence({frames:1,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,colorInfo:{}},{requireStaticInfo:false}),true);

  const frameScan={frames:1,timestamps:[0],interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,staticInfo:{},colorInfo:{}};
  const audio={streams:[{index:1,timeBase:'1/1000'}],repairs:[]};
  const data={frameScan,audio};

  // Size limit branches in writeSignedEnvelope
  t.mock.method(Buffer,'byteLength',()=>17*1024*1024);
  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1},data),false);
  t.mock.restoreAll();
  t.mock.method(zlib,'gzipSync',()=>Buffer.alloc(5*1024*1024));
  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1},data),false);
  t.mock.restoreAll();

  // safeUnlink non-ENOENT throw via removePrecheckCache when target is a directory
  const legacyDirPath=`${entry.candidatePath}.prechecks.gz`;
  fs.mkdirSync(legacyDirPath);
  assert.throws(()=>removePrecheckCache(entry));
  fs.rmdirSync(legacyDirPath);

  assert.equal(saveSourcePrecheck(entry,null,data),false);
  assert.equal(saveSourcePrecheck(entry,{videoSignature:v1},{frameScan}),true);
  assert.equal(loadSourcePrecheck(entry,null).videoReason,'invalid_signature');
  assert.equal(loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1,hdrSignature:h1}).hdrReason,'missing');

  // Legacy fallback throwing precheckPathFor + removeSourcePrecheck catching precheckPathFor
  const badCandEntry={...entry,candidatePath:'/nonexistent/wrong.mkv'};
  removeSourcePrecheck(badCandEntry);
  assert.equal(loadSourcePrecheck(badCandEntry,{videoSignature:v1,audioSignature:a1}).videoReason,'missing');

  // Version mismatch, sourceHash mismatch, corrupt frameScan/audio, hit === 'none'
  const srcPath=sourcePrecheckPathFor(entry);
  const writeRaw=obj=>{
    const payload=JSON.stringify(obj);
    const checksum=crypto.createHash('sha256').update(payload).digest('hex');
    fs.writeFileSync(srcPath,zlib.gzipSync(JSON.stringify({checksum,payload})));
  };
  writeRaw({version:99});
  assert.equal(loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1}).videoReason,'version_changed');
  writeRaw({version:2,sourceHash:'0'.repeat(64)});
  assert.equal(loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1}).videoReason,'source_hash_changed');
  writeRaw({version:2,sourceHash,videoSignature:v1,audioSignature:a1,data:{frameScan:null,audio:{bad:true}}});
  const corruptRes=loadSourcePrecheck(entry,{videoSignature:v1,audioSignature:a1});
  assert.equal(corruptRes.hit,'none');
  assert.equal(corruptRes.videoReason,'corrupt');
  assert.equal(corruptRes.audioReason,'corrupt');

  // Candidate frames cache edge cases
  assert.equal(saveCandidateFramesCache(entry,null,frameScan),false);
  assert.equal(loadCandidateFramesCache(entry,null).reason,'invalid_signature');
  const candPath=candidateFramesPathFor(entry);
  const badCandPayload=JSON.stringify({version:99,candidateHash,signature:v1,frameScan});
  fs.writeFileSync(candPath,zlib.gzipSync(JSON.stringify({
    checksum:crypto.createHash('sha256').update(badCandPayload).digest('hex'),
    payload:badCandPayload
  })));
  assert.equal(loadCandidateFramesCache(entry,v1).reason,'corrupt');
});
