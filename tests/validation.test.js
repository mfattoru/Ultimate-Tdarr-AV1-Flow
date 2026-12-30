const test=require('node:test');
const assert=require('node:assert/strict');
const {newValidationReport,validationUnavailable,validationStage,completeValidation,verifyCandidateDecodes}=require('../src/validation');
const corruption=text=>/invalid data found|corrupt decoded frame/i.test(text);
const failure=(message,processFailure)=>Object.assign(Error(message),processFailure?{processFailure}:{});
function options(overrides={}) {
  return {report:newValidationReport(),canUseQsv:true,audioTracks:[],sourceVideoIndex:0,
    runVideo:async()=>'',runAudio:async()=>'',checkSource:async()=>'',
    isCorruption:()=>corruption,...overrides};
}

const muxTimestampError='[null @ 0x55f8a6427a40] Application provided invalid, non monotonically increasing dts to muxer in stream 0: 146774 >= 146774';
test('ASS subtitle attachments must retain their payloads and identifying metadata',()=>{
 const {validateRetainedAttachments}=require('../src/validation');
 const source=[{index:17,codec_type:'attachment',extradata_hash:`SHA256:${'a'.repeat(64)}`,tags:{filename:'font.ttf',mimetype:'font/ttf'}}];
 const output=[{index:4,codec_type:'attachment',extradata_hash:`SHA256:${'a'.repeat(64)}`,tags:{filename:'font.ttf',mimetype:'font/ttf'}}];
 assert.doesNotThrow(()=>validateRetainedAttachments(source,output,[17]));
 assert.doesNotThrow(()=>validateRetainedAttachments([{...source[0],tags:{FILENAME:'font.ttf',MIMETYPE:'font/ttf'}}],output,[17]));
 assert.throws(()=>validateRetainedAttachments([{...source[0],tags:{FILENAME:'other.ttf',MIMETYPE:'font/ttf'}}],output,[17]),e=>e.validation?.outcome==='rejected');
 assert.throws(()=>validateRetainedAttachments(source,[],[17]),e=>e.validation?.outcome==='rejected');
 assert.throws(()=>validateRetainedAttachments(source,[{...output[0],extradata_hash:`SHA256:${'b'.repeat(64)}`}],[17]),e=>e.validation?.outcome==='rejected');
 assert.throws(()=>validateRetainedAttachments(source,[{...output[0],extradata_hash:undefined}],[17]),e=>e.validation?.outcome==='inconclusive');
 assert.throws(()=>validateRetainedAttachments(source,[{...output[0],tags:{filename:'other.ttf',mimetype:'font/ttf'}}],[17]),e=>e.validation?.outcome==='rejected');
});
test('video packet order worsening requires review even if frames were decoded',()=>{
 const {validateVideoPacketDts}=require('../src/validation');
 assert.throws(()=>validateVideoPacketDts({outputDtsNonIncreasingCount:0},{outputDtsNonIncreasingCount:2}),e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified');
 assert.doesNotThrow(()=>validateVideoPacketDts({outputDtsNonIncreasingCount:2},{outputDtsNonIncreasingCount:2}));
 assert.throws(()=>validateVideoPacketDts({},{}),e=>e.validation?.outcome==='inconclusive');
});
test('isolated decode requires an end marker and the complete decoded frame count',async()=>{
 const {verifyTimestampIsolatedVideo}=require('../src/validation');
 const run=lines=>async (_bin,_args,onLine)=>{for(const line of lines)onLine(line);return '';};
 await assert.rejects(verifyTimestampIsolatedVideo({ffmpeg:'ffmpeg',input:'candidate.mkv',index:0,threads:4,expectedFrames:4,runProcess:run(['frame=3','progress=end'])}),/frame count/i);
 await assert.rejects(verifyTimestampIsolatedVideo({ffmpeg:'ffmpeg',input:'candidate.mkv',index:0,threads:4,expectedFrames:4,runProcess:run(['frame=4'])}),/complete/i);
 await verifyTimestampIsolatedVideo({ffmpeg:'ffmpeg',input:'candidate.mkv',index:0,threads:4,expectedFrames:4,runProcess:run(['frame=4','progress=end'])});
});
test('isolated decode reads every frame with real FFmpeg',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
 if(cp.spawnSync('ffmpeg',['-version'],{stdio:'ignore'}).status!==0)return t.skip('FFmpeg is unavailable');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tdarr-isolated-decode-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const input=path.join(dir,'sample.mkv');
 const created=cp.spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=24','-frames:v','8','-c:v','ffv1',input],{encoding:'utf8'});
 assert.equal(created.status,0,created.stderr);
 const {verifyTimestampIsolatedVideo}=require('../src/validation');
 const runProcess=async (bin,argv,onLine)=>{
  const result=cp.spawnSync(bin,argv,{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  result.stdout.split(/\r?\n/).forEach(onLine);
  return result.stderr;
 };
 assert.equal(await verifyTimestampIsolatedVideo({ffmpeg:'ffmpeg',input,index:0,threads:2,expectedFrames:8,runProcess}),'');
});
test('timestamp mux failure does not retry or approve an unverified candidate',async()=>{
 const modes=[],o=options({runVideo:async mode=>{modes.push(mode);throw Error(muxTimestampError);}});
 await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive');
 assert.deepEqual(modes,['qsv']);
});
test('isolated timestamp decode can recover only after independent timing checks',async()=>{
 const modes=[],o=options({candidatePacketTimestampsVerified:true,runVideo:async mode=>{modes.push(mode);if(mode==='qsv')throw Error(muxTimestampError);return '';}});
 await verifyCandidateDecodes(o);completeValidation(o.report);
 assert.deepEqual(modes,['qsv','timestamp-isolated']);
 assert.equal(o.report.outcome,'recovered');
 assert.equal(o.report.recoveries[0].code,'timestamp_isolated_decode');
});
test('timestamp isolation cannot hide a candidate decode error',async()=>{
 const o=options({candidatePacketTimestampsVerified:true,runVideo:async mode=>{if(mode==='qsv')throw Error(muxTimestampError);throw Error('Invalid data found');}});
 await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='rejected');
});
test('timestamp isolation is not used when a mux error also reports corrupt decoded video',async()=>{
 const modes=[],o=options({candidatePacketTimestampsVerified:true,runVideo:async mode=>{modes.push(mode);if(mode==='qsv')throw Error(`${muxTimestampError}\ncorrupt decoded frame`);return '';}});
 await verifyCandidateDecodes(o);
 assert.deepEqual(modes,['qsv','software']);
});
test('timestamp isolation recovers from QSV exit-0 libva init plus null-muxer DTS diagnostics and handles truncation',async()=>{
 const modes=[],o=options({candidatePacketTimestampsVerified:true,runVideo:async mode=>{
  modes.push(mode);
  if(mode==='qsv')return `libva info: VA-API version 1.22.0\nlibva info: Trying to open /usr/lib/x86_64-linux-gnu/dri/iHD_drv_video.so\n... diagnostics truncated ...\n${muxTimestampError}\nLast message repeated 2 times`;
  return '';
 }});
 await verifyCandidateDecodes(o);completeValidation(o.report);
 assert.deepEqual(modes,['qsv','timestamp-isolated']);
 assert.equal(o.report.outcome,'recovered');
 assert.equal(o.report.recoveries[0].code,'timestamp_isolated_decode');
});
test('timestamp isolation is not used when a mux error is mixed with an unrecognized diagnostic',async()=>{
 const modes=[],o=options({candidatePacketTimestampsVerified:true,runVideo:async mode=>{
  modes.push(mode);
  if(mode==='qsv')throw Error(`libva info: VA-API version 1.22.0\n${muxTimestampError}\n[matroska @ 0x55f8a6427a40] Read error at pos. 1234`);
  return '';
 }});
 await verifyCandidateDecodes(o);completeValidation(o.report);
 assert.deepEqual(modes,['qsv','software']);
 assert.equal(o.report.outcome,'recovered');
 assert.equal(o.report.recoveries[0].code,'qsv_decode_fallback');
});

test('QSV device failure recovers through one complete software verification',async()=>{
  const modes=[],o=options({runVideo:async mode=>{modes.push(mode);if(mode==='qsv')throw failure('Device creation failed');return '';},checkSource:async()=>{throw Error('source must not be rescanned after successful recovery');}});
  await verifyCandidateDecodes(o);completeValidation(o.report);
  assert.deepEqual(modes,['qsv','software']);
  assert.equal(o.report.outcome,'recovered');
  assert.equal(o.report.recoveries[0].code,'qsv_decode_fallback');
  assert.match(o.report.recoveries[0].diagnostic,/Device creation failed/);
});

test('a QSV corruption diagnostic alone does not establish candidate damage',async()=>{
  const o=options({runVideo:async mode=>{if(mode==='qsv')throw failure('corrupt decoded frame');return '';}});
  await verifyCandidateDecodes(o);completeValidation(o.report);
  assert.equal(o.report.outcome,'recovered');
});

test('unsupported QSV codecs use software directly without a recovery warning',async()=>{
  const modes=[],o=options({canUseQsv:false,runVideo:async mode=>{modes.push(mode);return '';}});
  await verifyCandidateDecodes(o);completeValidation(o.report);
  assert.deepEqual(modes,['software']);assert.equal(o.report.outcome,'passed');
});

test('failed software verification without recognized damage is inconclusive',async()=>{
  const modes=[],o=options({runVideo:async mode=>{modes.push(mode);throw failure(mode==='qsv'?'Device failed':'Cannot allocate memory');}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive');
  assert.deepEqual(modes,['qsv','software']);assert.equal(o.report.outcome,'inconclusive');
});

test('a strict software corruption error rejects the candidate after a clean source check',async()=>{
  const sources=[],o=options({runVideo:async()=>{throw failure('Invalid data found');},checkSource:async(type,index)=>{sources.push([type,index]);return '';}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='rejected'&&!e.validation.sourceCorruption);
  assert.deepEqual(sources,[['video',0]]);assert.equal(o.report.failure.code,'candidate_decode_corruption');
});

test('source corruption requires an independently failed decode of the affected source stream',async()=>{
  const sources=[],o=options({audioTracks:[[2,1],[4,2]],runAudio:async indices=>{if(indices.includes(2))throw failure('Invalid data found');return '';},checkSource:async(type,index)=>{sources.push([type,index]);throw failure('corrupt decoded frame');}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.sourceCorruption===true);
  assert.deepEqual(sources,[['audio',4]]);
  assert.equal(o.report.failure.sourceCorruption,true);
});

test('timeout takes precedence over incidental corruption text in process diagnostics',async()=>{
  let sourceChecks=0;
  const o=options({canUseQsv:false,runVideo:async()=>{throw failure('timed out after Invalid data found',{timedOut:true,diagnostic:'Invalid data found'});},checkSource:async()=>{sourceChecks++;}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive');
  assert.equal(sourceChecks,0);
});

test('error-level diagnostics on a zero exit code still require a clean CPU result',async()=>{
  const o=options({runVideo:async()=> 'Invalid data found'});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='rejected');
});

test('QSV failure followed by software failure records failed qsv_decode_fallback recovery',async()=>{
  const o=options({
    canUseQsv:true,
    runVideo:async mode=>{
      if(mode==='qsv')throw failure('QSV device init error',{status:1,signal:null,timedOut:false});
      throw failure('Software decode failed',{status:1,signal:null,timedOut:false});
    }
  });
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive');
  assert.equal(o.report.recoveries[0].code,'qsv_decode_fallback');
  assert.equal(o.report.recoveries[0].outcome,'failed');
});

test('the known non-fatal TrueHD diagnostic does not block completed candidate audio verification',async()=>{
  const diagnostic='[truehd @ 0x55f8a6427a40] quant_step_size larger than huff_lsbs';
  const o=options({audioTracks:[[1,1]],runAudio:async()=>diagnostic});
  await verifyCandidateDecodes(o);completeValidation(o.report);
  assert.equal(o.report.outcome,'passed');
  assert.deepEqual(o.report.checks,[{stage:'video_decode',outcome:'passed'},{stage:'audio_decode',outcome:'passed'}]);
});

test('FFmpeg repeat summaries for the known TrueHD warning preserve a successful audio decode',async()=>{
  const o=options({audioTracks:[[1,1]],runAudio:async()=> '[truehd @ 0x561b6dd496c0] quant_step_size larger than huff_lsbs\n    Last message repeated 4 times'});
  await verifyCandidateDecodes(o);completeValidation(o.report);
  assert.equal(o.report.outcome,'passed');
});

test('a TrueHD repeat summary cannot hide another decoder error',async()=>{
  const diagnostic='[truehd @ 0x561b6dd496c0] quant_step_size larger than huff_lsbs\nLast message repeated 4 times\n[aac] unrecognized decoder error';
  const o=options({audioTracks:[[1,1]],runAudio:async()=>diagnostic});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive');
});
test('a nonzero TrueHD decode is not excused by the known warning',async()=>{
  const diagnostic='[truehd @ 0x561b6dd496c0] quant_step_size larger than huff_lsbs\nLast message repeated 4 times';
  const o=options({audioTracks:[[1,1]],runAudio:async()=>{throw failure(diagnostic,{status:1,signal:null,timedOut:false});}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive');
});

test('unrecognized candidate audio diagnostics remain inconclusive',async()=>{
  const o=options({audioTracks:[[1,1]],runAudio:async()=> '[aac] Unrecognized decoder diagnostic'});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive');
  assert.equal(o.report.failure.code,'decode_unverified');
});

test('a batch audio tool failure stays inconclusive when each individual track passes',async()=>{
  let sourceChecks=0;
  const o=options({audioTracks:[[1,1],[2,2]],runAudio:async indices=>{if(indices.length>1)throw failure('Cannot allocate memory');return '';},checkSource:async()=>{sourceChecks++;}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive');
  assert.equal(sourceChecks,0);
});

test('infrastructure exceptions cannot become confirmed validation mismatches',async()=>{
  const report=newValidationReport();
  await assert.rejects(validationStage(report,'stream_probe',async()=>{throw Object.assign(Error('spawn ENOENT'),{code:'ENOENT'});}),e=>e.validation?.outcome==='inconclusive');
  assert.equal(report.failure.stage,'stream_probe');
  assert.equal(report.outcome,'inconclusive');
});
test('validation stages report elapsed time and outcome on success and failure',async()=>{
 const events=[],report=newValidationReport();
 report.stageLogger=entry=>events.push(entry);
 await validationStage(report,'streams',async()=>42);
 await assert.rejects(validationStage(report,'frames',async()=>{throw Error('frame mismatch');},'rejected'));
 assert.deepEqual(events.map(x=>[x.stage,x.outcome]),[['streams','started'],['streams','passed'],['frames','started'],['frames','rejected']]);
 assert.ok(events.every(x=>Number.isFinite(x.elapsedMs)&&x.elapsedMs>=0));
});
test('validation failure preserves the beginning and end of a long diagnostic',async()=>{
 const report=newValidationReport();
 await assert.rejects(validationStage(report,'frames',async()=>{throw Error('FIRST-DIAGNOSTIC '+ 'x'.repeat(2000)+' LAST-DIAGNOSTIC');}));
 assert.match(report.failure.message,/FIRST-DIAGNOSTIC/);
 assert.match(report.failure.message,/LAST-DIAGNOSTIC/);
 assert.ok(report.failure.message.length<=800);
});

test('a proven content mismatch remains rejected and cannot be completed as passed',async()=>{
  const report=newValidationReport();
  await assert.rejects(validationStage(report,'streams',async()=>{throw Error('Output audio count 0 does not match expected 1');},'rejected'),e=>e.validation?.outcome==='rejected');
  assert.throws(()=>completeValidation(report),/incomplete|failed/i);
});

test('a successful GPU recovery cannot approve a later failed audio check',async()=>{
  const o=options({audioTracks:[[1,1]],runVideo:async mode=>{if(mode==='qsv')throw Error('Device failed');return '';},runAudio:async()=>{throw Error('Invalid data found');}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='rejected');
  assert.equal(o.report.outcome,'rejected');assert.equal(o.report.recoveries[0].outcome,'passed');
  assert.throws(()=>completeValidation(o.report),/incomplete|failed/i);
});

test('an interrupted source recheck cannot authorize a source corruption search',async()=>{
  const o=options({canUseQsv:false,runVideo:async()=>{throw Error('Invalid data found');},checkSource:async()=>{throw failure('timed out after Invalid data found',{timedOut:true});}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='rejected'&&e.validation.sourceCorruption===false);
});

test('nested checks preserve the specific inconclusive stage without duplicating the failure',async()=>{
  const report=newValidationReport();
  await assert.rejects(validationStage(report,'candidate_validation',()=>validationStage(report,'frames',async()=>{throw validationUnavailable('Decoded frame metadata unavailable');},'rejected')));
  assert.equal(report.outcome,'inconclusive');assert.equal(report.failure.stage,'frames');
  assert.deepEqual(report.checks,[{stage:'frames',outcome:'inconclusive',code:'measurement_unavailable'}]);
});

test('resource errors containing decoder-error wording cannot classify media corruption',async()=>{
  let sourceChecks=0;
  const o=options({canUseQsv:false,isCorruption:()=>text=>/error while decoding|invalid data/i.test(text),
    runVideo:async()=>{throw failure('Error while decoding stream #0:0: Cannot allocate memory',{status:1,signal:null,timedOut:false});},
    checkSource:async()=>{sourceChecks++;throw Error('Error while decoding stream #0:0: Cannot allocate memory');}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive'&&e.validation.sourceCorruption===false);
  assert.equal(sourceChecks,0);
});

test('isolated decode reports throttled frame progress and completion without changing pass behavior',async()=>{
  const {verifyTimestampIsolatedVideo}=require('../src/validation');
  const updates=[];
  const lines=[
    'frame=2',
    'fps=48.5',
    'progress=continue',
    'frame=4',
    'fps=52.0',
    'progress=continue',
    'frame=6',
    'fps=55.0',
    'progress=end'
  ];
  await verifyTimestampIsolatedVideo({
    ffmpeg:'ffmpeg',
    input:'candidate.mkv',
    index:0,
    threads:4,
    expectedFrames:6,
    runProcess:async (_bin,_args,onLine)=>{for(const line of lines)onLine(line);return '';},
    onProgress:(frames,total,complete,fps)=>updates.push({frames,total,complete,fps})
  });
  assert.ok(updates.length>=2,`expected throttled progress updates, got ${updates.length}`);
  assert.deepEqual(updates[0],{frames:2,total:6,complete:false,fps:48.5});
  assert.deepEqual(updates[updates.length-1],{frames:6,total:6,complete:true,fps:55.0});
});


test('measureStreamTimelinesBatch scans multiple stream types in one pass with exact bitsets and subtitle filtering',async()=>{
  const {measureStreamTimelinesBatch}=require('../src/validation');
  const calls=[];const progress=[];
  const result=await measureStreamTimelinesBatch(
    'ffprobe',
    'unused-source.mkv',
    [
      {index:0,type:'video'},
      {index:1,type:'audio'},
      {index:2,type:'subtitle',ignoreEmptySubtitleMaxBytes:2},
      {index:3,type:'subtitle'}
    ],
    async(bin,argv,onLine)=>{
      calls.push({bin,argv});
      for(const line of [
        'stream_index=0|pts_time=0.000|dts_time=0.000|duration_time=0.040|pos=100|size=5000',
        'stream_index=1|pts_time=N/A|dts_time=0.000|duration_time=0.020|pos=200|size=1200',
        'stream_index=99|pts_time=50.0|dts_time=50.0|duration_time=0.040|pos=300|size=900',
        'stream_index=2|pts_time=1.000|dts_time=1.000|duration_time=0.500|pos=400|size=2',
        'stream_index=2|pts_time=2.000|dts_time=2.000|duration_time=0.500|pos=500|size=25',
        'stream_index=0|pts_time=0.040|dts_time=0.040|duration_time=0.040|pos=600|size=4500',
        'stream_index=1|pts_time=0.020|dts_time=0.020|duration_time=0.020|pos=700|size=1100'
      ]) onLine(line);
    },
    ratio=>progress.push(ratio),
    10,
    'source'
  );
  assert.equal(calls.length,1);
  assert.equal(calls[0].argv.includes('-select_streams'),false);
  assert.ok(calls[0].argv.includes('packet=stream_index,pts_time,dts_time,duration_time,pos,size'));
  assert.equal(result.size,4);

  const v=result.get(0);
  assert.equal(v.packets,2);
  assert.equal(v.first,0);
  assert.ok(Math.abs(v.last-0.08)<1e-6);

  const a=result.get(1);
  assert.equal(a.totalPackets,2);
  assert.equal(a.missingPtsCount,1);
  assert.equal(a.missingPtsBitmap[0]&1,1);
  assert.equal(a.missingTimestampCount,0);

  const s2=result.get(2);
  assert.equal(s2.packets,1);
  assert.equal(s2.first,2);
  assert.equal(s2.last,2.5);

  const s3=result.get(3);
  assert.deepEqual(s3,{empty:true});
  assert.equal(result.has(99),false);
  assert.equal(progress.at(-1),1);
});

test('measureStreamTimelinesBatch preserves single-target -select_streams and missing-timestamp errors',async()=>{
  const {measureStreamTimelinesBatch}=require('../src/validation');
  let seenArgv;
  const single=await measureStreamTimelinesBatch(
    'ffprobe',
    'unused.mkv',
    [{index:0,type:'video'}],
    async(_bin,argv,onLine)=>{
      seenArgv=argv;
      onLine('pts_time=0.000|dts_time=0.000|duration_time=0.040|pos=10');
      onLine('pts_time=0.040|dts_time=0.040|duration_time=0.040|pos=20');
    },
    undefined,
    1,
    'candidate'
  );
  assert.equal(seenArgv[seenArgv.indexOf('-select_streams')+1],'0');
  assert.ok(seenArgv.includes('packet=pts_time,dts_time,duration_time,pos'));
  assert.equal(single.get(0).packets,2);

  await assert.rejects(
    measureStreamTimelinesBatch(
      'ffprobe',
      'unused.mkv',
      [{index:0,type:'video'},{index:1,type:'audio'}],
      async(_bin,_argv,onLine)=>{
        onLine('stream_index=0|pts_time=0.000|dts_time=0.000|duration_time=0.040|pos=10');
        onLine('stream_index=0|pts_time=N/A|dts_time=0.040|duration_time=0.040|pos=20');
      },
      undefined,
      1,
      'candidate'
    ),
    err=>err.validation?.outcome==='inconclusive'&&/video candidate stream 0 has 1 packets without a usable PTS \(first at packet 2\)/.test(err.message)
  );
});

test('measureStreamTimelinesBatch allows DTS fallback for source video packets while keeping candidate and default strict',async()=>{
  const {measureStreamTimelinesBatch}=require('../src/validation');
  const source=await measureStreamTimelinesBatch(
    'ffprobe',
    'legacy.avi',
    [{index:0,type:'video'}],
    async(_bin,_argv,onLine)=>{
      onLine('pts_time=N/A|dts_time=0.000|duration_time=0.040|pos=10');
      onLine('pts_time=N/A|dts_time=0.040|duration_time=0.040|pos=20');
      onLine('pts_time=0.080|dts_time=0.080|duration_time=0.040|pos=30');
    },
    undefined,
    1,
    'source'
  );
  const video=source.get(0);
  assert.equal(video.first,0);
  assert.ok(Math.abs(video.last-0.12)<1e-9);
  assert.ok(Math.abs(video.duration-0.12)<1e-9);
  assert.equal(video.packets,3);
  assert.equal(video.missingPtsCount,2);
  assert.equal(video.missingDtsCount,0);
  assert.equal(video.missingTimestampCount,0);

  await assert.rejects(
    measureStreamTimelinesBatch(
      'ffprobe',
      'broken.avi',
      [{index:0,type:'video'}],
      async(_bin,_argv,onLine)=>{
        onLine('pts_time=0.000|dts_time=0.000|duration_time=0.040|pos=10');
        onLine('pts_time=N/A|dts_time=N/A|duration_time=0.040|pos=20');
      },
      undefined,
      1,
      'source'
    ),
    err=>err.validation?.outcome==='inconclusive'&&/video source stream 0 has 1 packets without a usable PTS or DTS \(first at packet 2\)/.test(err.message)
  );

  for (const role of ['candidate','file']) {
    await assert.rejects(
      measureStreamTimelinesBatch(
        'ffprobe',
        'strict.mkv',
        [{index:0,type:'video'}],
        async(_bin,_argv,onLine)=>{
          onLine('pts_time=0.000|dts_time=0.000|duration_time=0.040|pos=10');
          onLine('pts_time=N/A|dts_time=0.040|duration_time=0.040|pos=20');
        },
        undefined,
        1,
        role
      ),
      err=>err.validation?.outcome==='inconclusive'&&new RegExp(`video ${role} stream 0 has 1 packets without a usable PTS \\(first at packet 2\\)`).test(err.message)
    );
  }
});

test('proactive timestamp-isolated decode bypasses QSV and software null-mux decodes when matched DTS ties are verified',async()=>{
  const modes=[],o=options({candidatePacketTimestampsVerified:true,proactiveTimestampIsolated:true,runVideo:async mode=>{modes.push(mode);return '';}});
  await verifyCandidateDecodes(o);completeValidation(o.report);
  assert.deepEqual(modes,['timestamp-isolated']);
  assert.equal(o.report.outcome,'recovered');
  assert.equal(o.report.recoveries[0].code,'timestamp_isolated_decode');
});

test('proactive timestamp-isolated decode is ignored when candidate packet timestamps are unverified',async()=>{
  const modes=[],o=options({candidatePacketTimestampsVerified:false,proactiveTimestampIsolated:true,runVideo:async mode=>{modes.push(mode);return '';}});
  await verifyCandidateDecodes(o);completeValidation(o.report);
  assert.deepEqual(modes,['qsv']);
  assert.equal(o.report.outcome,'passed');
});

test('proactive timestamp-isolated decode still rejects corrupt candidates',async()=>{
  const o=options({candidatePacketTimestampsVerified:true,proactiveTimestampIsolated:true,runVideo:async()=>{throw Error('Invalid data found');}});
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='rejected');
});

test('V16.20 measureStreamTimelinesBatch and validateVideoPacketDts tolerate Matroska sub-1ms source DTS quantization without allowing backward jumps',async()=>{
  const {measureStreamTimelinesBatch,validateVideoPacketDts}=require('../src/validation');
  const srcMap=await measureStreamTimelinesBatch(
    'ffprobe',
    'src.mp4',
    [{index:0,type:'video'}],
    async(_bin,_argv,onLine)=>{
      onLine('pts_time=4.938267|dts_time=4.904900|duration_time=0.033367|pos=100');
      onLine('pts_time=5.105100|dts_time=4.904908|duration_time=0.033367|pos=200');
      onLine('pts_time=5.004967|dts_time=4.904917|duration_time=0.033367|pos=300');
    },
    undefined,
    5,
    'source'
  );
  const srcStats=srcMap.get(0);
  assert.equal(srcStats.outputDtsNonIncreasingCount,0);
  assert.equal(srcStats.outputDtsBackwardCount,0);
  assert.equal(srcStats.subMsDtsSteps,2);

  const dstMap=await measureStreamTimelinesBatch(
    'ffprobe',
    'dst.mkv',
    [{index:0,type:'video'}],
    async(_bin,_argv,onLine)=>{
      onLine('pts_time=4.938000|dts_time=4.905000|duration_time=0.033000|pos=100');
      onLine('pts_time=5.105000|dts_time=4.905000|duration_time=0.033000|pos=200');
      onLine('pts_time=5.005000|dts_time=4.905000|duration_time=0.033000|pos=300');
    },
    undefined,
    5,
    'candidate'
  );
  const dstStats=dstMap.get(0);
  assert.equal(dstStats.outputDtsNonIncreasingCount,2);
  assert.equal(dstStats.outputDtsBackwardCount,0);
  assert.equal(dstStats.subMsDtsSteps,0);

  assert.doesNotThrow(()=>validateVideoPacketDts(srcStats,dstStats));
  assert.throws(
    ()=>validateVideoPacketDts(srcStats,{...dstStats,outputDtsNonIncreasingCount:3}),
    e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified'
  );
  assert.throws(
    ()=>validateVideoPacketDts(srcStats,{...dstStats,outputDtsNonIncreasingCount:1,outputDtsBackwardCount:1}),
    e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified'
  );
});

test('V16.21 validateVideoPacketDts allows bounded MP4->MKV initial DTS derivation only on seek-heal remuxes',()=>{
  const {validateVideoPacketDts}=require('../src/validation');
  const mp4Source={outputDtsNonIncreasingCount:0,outputDtsBackwardCount:0,subMsDtsSteps:0,missingDtsCount:0};
  const bluesCluesCandidate={outputDtsNonIncreasingCount:2,outputDtsBackwardCount:0,subMsDtsSteps:0,missingDtsCount:2};
  const statusUpdateCandidate={outputDtsNonIncreasingCount:0,outputDtsBackwardCount:0,subMsDtsSteps:0,missingDtsCount:2};

  // Strict non-seek-heal rejects new DTS ties
  assert.throws(
    ()=>validateVideoPacketDts(mp4Source,bluesCluesCandidate,{isSeekHeal:false}),
    e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified'
  );
  // Seek-heal allows bounded initial-packet derived missing/tied DTS (<= 4) with zero backward jumps
  assert.doesNotThrow(()=>validateVideoPacketDts(mp4Source,bluesCluesCandidate,{isSeekHeal:true}));
  assert.doesNotThrow(()=>validateVideoPacketDts(mp4Source,statusUpdateCandidate,{isSeekHeal:true}));
  // Seek-heal still rejects backward DTS or exceeding bounded threshold (> 4)
  assert.throws(
    ()=>validateVideoPacketDts(mp4Source,{...bluesCluesCandidate,outputDtsBackwardCount:1},{isSeekHeal:true}),
    e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified'
  );
  assert.throws(
    ()=>validateVideoPacketDts(mp4Source,{...bluesCluesCandidate,outputDtsNonIncreasingCount:5},{isSeekHeal:true}),
    e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified'
  );
  assert.throws(
    ()=>validateVideoPacketDts(mp4Source,{...statusUpdateCandidate,missingDtsCount:5},{isSeekHeal:true}),
    e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified'
  );
});

test('V16.22 verifyCandidateDecodes accepts exit-0 DTS-HD MA XLL diagnostic and still rejects errors or non-zero exits',async()=>{
  const dcaWarn='[dca @ 0x561b67f74580] Read past end of XLL band data';
  const passOpts=options({
    audioTracks:[[1,1]],
    runAudio:async()=>`${dcaWarn}\nLast message repeated 2 times`
  });
  await verifyCandidateDecodes(passOpts);
  completeValidation(passOpts.report);
  assert.equal(passOpts.report.outcome,'passed');

  const mixedOpts=options({
    audioTracks:[[1,1]],
    runAudio:async()=>`${dcaWarn}\n[dca @ 0x561b67f74580] Unexpected packet error`
  });
  await assert.rejects(verifyCandidateDecodes(mixedOpts),e=>e.validation?.outcome==='inconclusive');

  const nonZeroOpts=options({
    audioTracks:[[1,1]],
    runAudio:async()=>{throw failure(dcaWarn,{diagnostic:dcaWarn,exitCode:1});}
  });
  await assert.rejects(verifyCandidateDecodes(nonZeroOpts),e=>e.validation?.outcome==='inconclusive');
});

test('V16.23 measureStreamTimelinesBatch records equalDtsTimes and verifySourceDecodeTimestampTies authorizes verified MP4 best_effort ties',async()=>{
  const validation=require('../src/validation');
  assert.equal(typeof validation.verifySourceDecodeTimestampTies,'function','verifySourceDecodeTimestampTies must be exported');

  const srcMap=await validation.measureStreamTimelinesBatch(
    'ffprobe',
    'src.mp4',
    [{index:0,type:'video'}],
    async(_bin,_argv,onLine)=>{
      onLine('pts_time=9.926583|dts_time=9.843167|duration_time=0.041708|pos=100');
      onLine('pts_time=9.884875|dts_time=9.884875|duration_time=0.041708|pos=200');
      onLine('pts_time=10.010000|dts_time=9.926583|duration_time=0.041708|pos=300');
    },
    undefined,
    12,
    'source'
  );
  const dstMap=await validation.measureStreamTimelinesBatch(
    'ffprobe',
    'dst.mkv',
    [{index:0,type:'video'}],
    async(_bin,_argv,onLine)=>{
      onLine('pts_time=9.885000|dts_time=9.885000|duration_time=0.042000|pos=100');
      onLine('pts_time=9.927000|dts_time=9.927000|duration_time=0.042000|pos=200');
      onLine('pts_time=9.927000|dts_time=9.927000|duration_time=0.042000|pos=300');
      onLine('pts_time=10.010000|dts_time=10.010000|duration_time=0.042000|pos=400');
    },
    undefined,
    12,
    'candidate'
  );
  const srcStats=srcMap.get(0);
  const dstStats=dstMap.get(0);
  assert.deepEqual(dstStats.equalDtsTimes,[9.927]);

  // Without verifiedDecodeTieSlack, re-encode rejects equal-DTS tie
  assert.throws(
    ()=>validation.validateVideoPacketDts(srcStats,dstStats,{isSeekHeal:false}),
    e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified'
  );

  // Source decoder best_effort_timestamp tie confirms the 1 equal-DTS tie
  const seenArgvs=[];
  const verifiedTieCount=await validation.verifySourceDecodeTimestampTies(
    'ffprobe',
    'src.mp4',
    0,
    dstStats.equalDtsTimes,
    async(_bin,argv,onLine)=>{
      seenArgvs.push(argv);
      onLine('pts_time=9.926583|best_effort_timestamp_time=9.926583');
      onLine('pts_time=9.968292|best_effort_timestamp_time=9.926583');
      onLine('pts_time=10.010000|best_effort_timestamp_time=10.010000');
    }
  );
  assert.equal(verifiedTieCount,1);
  assert.ok(seenArgvs[0].includes('-read_intervals'));

  assert.doesNotThrow(()=>validation.validateVideoPacketDts(srcStats,dstStats,{isSeekHeal:false,verifiedDecodeTieSlack:verifiedTieCount}));
  // Unverified extra tie or backward DTS still fails closed
  assert.throws(
    ()=>validation.validateVideoPacketDts(srcStats,{...dstStats,outputDtsNonIncreasingCount:2},{isSeekHeal:false,verifiedDecodeTieSlack:verifiedTieCount}),
    e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified'
  );
  assert.throws(
    ()=>validation.validateVideoPacketDts(srcStats,{...dstStats,outputDtsBackwardCount:1},{isSeekHeal:false,verifiedDecodeTieSlack:verifiedTieCount}),
    e=>e.validation?.outcome==='inconclusive'&&e.validation.code==='video_packet_dts_unverified'
  );

  // Clean source decoder frames without ties or ctts discrepancy verify 0 ties
  const cleanTieCount=await validation.verifySourceDecodeTimestampTies(
    'ffprobe',
    'clean.mp4',
    0,
    [9.927],
    async(_bin,_argv,onLine)=>{
      onLine('pts_time=9.884875|best_effort_timestamp_time=9.884875');
      onLine('pts_time=9.926583|best_effort_timestamp_time=9.884875');
    }
  );
  // Note: cleanTieCount would be 1 if pts !== be; test truly clean monotonic frames:
  const strictCleanCount=await validation.verifySourceDecodeTimestampTies(
    'ffprobe',
    'clean.mp4',
    0,
    [9.927],
    async(_bin,_argv,onLine)=>{
      onLine('pts_time=9.884875|best_effort_timestamp_time=9.884875');
      onLine('pts_time=9.926583|best_effort_timestamp_time=9.926583');
      onLine('pts_time=9.968292|best_effort_timestamp_time=9.968292');
    }
  );
  assert.equal(cleanTieCount,1);
  assert.equal(strictCleanCount,0);

  // Two nearby ties within 3s are grouped into a single -read_intervals probe window
  const groupedArgvs=[];
  const groupedCount=await validation.verifySourceDecodeTimestampTies(
    'ffprobe',
    'grouped.mp4',
    0,
    [12.0,10.0],
    async(_bin,argv,onLine)=>{
      groupedArgvs.push(argv);
      onLine('pts_time=9.958|best_effort_timestamp_time=9.958');
      onLine('pts_time=10.000|best_effort_timestamp_time=9.958');
      onLine('pts_time=11.958|best_effort_timestamp_time=11.958');
      onLine('pts_time=12.000|best_effort_timestamp_time=11.958');
    }
  );
  assert.equal(groupedArgvs.length,1);
  assert.equal(groupedCount,2);
});

test('validation covers remaining edge branches (invalid timeline target, suffix keys, short video, and QSV+software failure)',async()=>{
  const validation=require('../src/validation');
  await assert.rejects(
    validation.measureStreamTimelinesBatch('ffprobe','a.mkv',[{index:-1,type:'video'}],async()=>{}),
    e=>e.validation?.outcome==='inconclusive'
  );
  await assert.rejects(
    validation.measureStreamTimelinesBatch(
      'ffprobe',
      'short.mkv',
      [{index:0,type:'video'}],
      async(_bin,_argv,onLine)=>{
        onLine('my_pts_time=9|pts_time=0.000|dts_time=0.000|duration_time=0.040|pos=10');
      },
      undefined,
      1,
      'candidate'
    ),
    e=>e.validation?.outcome==='inconclusive' && /unavailable or too short/.test(e.message)
  );
  // QSV fails with non-null-mux error AND software fallback fails -> records failed qsv_decode_fallback
  const o=options({
    canUseQsv:true,
    runVideo:async mode=>{throw Error(`${mode} decode error`);}
  });
  await assert.rejects(verifyCandidateDecodes(o),e=>e.validation?.outcome==='inconclusive');
  assert.equal(o.report.recoveries.some(r=>r.code==='qsv_decode_fallback'&&r.outcome==='failed'),true);

  // Software-only path (canUseQsv: false) hitting null-mux DTS warning recovers via timestamp-isolated
  const swNullMux=options({
    canUseQsv:false,
    candidatePacketTimestampsVerified:true,
    runVideo:async mode=>{
      if(mode==='software')throw Error('[null @ 0x55a1] Application provided invalid, non monotonically increasing dts to muxer in stream 0');
      return '';
    }
  });
  await verifyCandidateDecodes(swNullMux);
  completeValidation(swNullMux.report);
  assert.equal(swNullMux.report.outcome,'recovered');
  assert.equal(swNullMux.report.recoveries[0].code,'timestamp_isolated_decode');
});


test('validation covers remaining edge branches (diagnostics, stageLogger, decode-tie windows, attachments, and batch timeline edges)', async () => {
  const {
    newValidationReport, validationStage, isVerificationInfrastructureDiagnostic,
    validateRetainedAttachments, verifyTimestampIsolatedVideo, verifyCandidateDecodes,
    verifySourceDecodeTimestampTies, measureStreamTimelinesBatch
  } = require('../src/validation');

  assert.equal(isVerificationInfrastructureDiagnostic(null), false);

  // stageLogger throwing on start and finally + original file changed message
  const report = newValidationReport();
  report.stageLogger = () => { throw new Error('logger failed'); };
  await assert.rejects(
    validationStage(report, 'source_check', async () => {
      throw new Error('Original library file changed during processing');
    }),
    err => err.validation?.code === 'source_changed'
  );

  // verifySourceDecodeTimestampTies edge cases (empty, >4, startSec === 0, N/A, far frame)
  assert.equal(await verifySourceDecodeTimestampTies('ffprobe', 'a.mkv', 0, [], async () => {}), 0);
  assert.equal(await verifySourceDecodeTimestampTies('ffprobe', 'a.mkv', 0, [1, 2, 3, 4, 5], async () => {}), 0);
  const tieCount = await verifySourceDecodeTimestampTies('ffprobe', 'a.mkv', 0, [1.5], async (_bin, argv, onLine) => {
    assert.equal(argv[argv.indexOf('-read_intervals') + 1], '%4.500');
    onLine(null);
    onLine('other=1');
    onLine('best_effort_timestamp_time=N/A|pts_time=N/A');
    onLine('best_effort_timestamp_time=10.000|pts_time=10.000');
    onLine('best_effort_timestamp_time=1.500|pts_time=1.500');
    onLine('best_effort_timestamp_time=1.500|pts_time=1.500');
  });
  assert.equal(tieCount, 1);

  // validateRetainedAttachments error paths
  assert.throws(() => validateRetainedAttachments(null, [], []), /unavailable/);
  assert.throws(() => validateRetainedAttachments([], [], [0]), /unavailable for verification/);
  assert.throws(() => validateRetainedAttachments(
    [{ codec_type: 'attachment', index: 0, extradata_hash: 'bad' }],
    [{ codec_type: 'attachment', index: 0, extradata_hash: 'SHA256:' + 'a'.repeat(64) }],
    [0]
  ), /payload hash unavailable/);
  validateRetainedAttachments(
    [{ codec_type: 'attachment', index: 0, extradata_hash: 'SHA256:' + 'a'.repeat(64) }],
    [{ codec_type: 'attachment', index: 0, extradata_hash: 'SHA256:' + 'a'.repeat(64) }],
    [0]
  );

  // verifyTimestampIsolatedVideo invalid expectedFrames & throwing onProgress
  await assert.rejects(verifyTimestampIsolatedVideo({ ffmpeg: 'ffmpeg', input: 'a.mkv', index: 0, threads: 1, expectedFrames: 0, runProcess: async () => '' }), /Expected decoded frame count/);
  await assert.rejects(verifyTimestampIsolatedVideo({
    ffmpeg: 'ffmpeg',
    input: 'a.mkv',
    index: 0,
    threads: 1,
    expectedFrames: 51903,
    runProcess: async (_bin, _argv, onLine) => {
      onLine('frame=51900');
      onLine('progress=end');
      return '';
    }
  }), err => err.code === 'frame_count_mismatch' && err.expectedFrames === 51903 && err.decodedFrames === 51900 && /expected 51903, decoded 51900/.test(err.message));
  await verifyTimestampIsolatedVideo({
    ffmpeg: 'ffmpeg',
    input: 'a.mkv',
    index: 0,
    threads: 1,
    expectedFrames: 1,
    onProgress: () => { throw new Error('ui'); },
    runProcess: async (_bin, _argv, onLine) => {
      onLine('frame=1');
      onLine('fps=24.5');
      onLine('progress=end');
      return '';
    }
  });

  // verifyCandidateDecodes: proactive timestamp-isolated failure + handleNullMuxTimestamp retry failure
  await assert.rejects(verifyCandidateDecodes({
    report: newValidationReport(),
    candidatePacketTimestampsVerified: true,
    proactiveTimestampIsolated: true,
    runVideo: async () => { throw new Error('isolated failed'); },
    runAudio: async () => '',
    checkSource: async () => '',
    isCorruption: () => () => false
  }), err => err.validation?.code === 'decode_unverified');

  await assert.rejects(verifyCandidateDecodes({
    report: newValidationReport(),
    canUseQsv: true,
    candidatePacketTimestampsVerified: true,
    runVideo: async mode => {
      if (mode === 'qsv') throw new Error('[null @ 0x1] Application provided invalid, non monotonically increasing dts to muxer');
      throw new Error('retry failed');
    },
    runAudio: async () => '',
    checkSource: async () => '',
    isCorruption: () => () => false
  }), err => err.validation?.code === 'decode_unverified');

  // measureStreamTimelinesBatch: empty targets, single subtitle with ignoreEmptySubtitleMaxBytes,
  // bitmap growth (>8192 packets), backward DTS, nonexistent file durationHint progress, and audio all-missing
  assert.equal((await measureStreamTimelinesBatch('ffprobe', 'a.mkv', [], async () => {})).size, 0);

  const subRes = await measureStreamTimelinesBatch(
    'ffprobe',
    '/nonexistent/a.mkv',
    [{ index: 2, type: 'subtitle', ignoreEmptySubtitleMaxBytes: 2 }],
    async (_bin, _argv, onLine) => {
      onLine(null);
      onLine('pos=N/A');
      onLine('pts_time=0.5|dts_time=0.5|duration_time=N/A|pos=10|size=2');
      onLine('pts_time=1.0|dts_time=1.0|duration_time=0.5|pos=20|size=10');
    },
    () => { throw new Error('ui'); },
    10
  );
  assert.equal(subRes.get(2).packets, 1);

  await assert.rejects(measureStreamTimelinesBatch(
    'ffprobe',
    '/nonexistent/a.mkv',
    [{ index: 1, type: 'audio' }],
    async (_bin, _argv, onLine) => {
      for (let i = 0; i < 8200; i++) {
        onLine('pts_time=N/A|dts_time=N/A|pos=10');
      }
    }
  ), /no packets with usable PTS or DTS/);

  const vidRes = await measureStreamTimelinesBatch(
    'ffprobe',
    '/nonexistent/a.mkv',
    [{ index: 0, type: 'video' }],
    async (_bin, _argv, onLine) => {
      onLine('pts_time=0.0|dts_time=0.2');
      onLine('pts_time=0.5|dts_time=0.1');
    }
  );
  assert.equal(vidRes.get(0).outputDtsBackwardCount, 1);
});

test('V16.24 detectLoopedStillFrameSource identifies looped still-frame fakes and rejects real/short videos', async () => {
  const { detectLoopedStillFrameSource } = require('../src/validation');
  assert.equal(typeof detectLoopedStillFrameSource, 'function');

  // Short video (< 120s) is never flagged
  const shortRes = await detectLoopedStillFrameSource({
    ffmpeg: 'ffmpeg',
    sourcePath: 'short.mkv',
    sourceVideoIndex: 0,
    durationSec: 60,
    runProcess: async () => { throw new Error('must not sample short video'); }
  });
  assert.equal(shortRes.isLooped, false);

  // Looped 2-card fake over 1452s -> <= 2 unique hashes across 8 samples -> isLooped: true
  const loopedRes = await detectLoopedStillFrameSource({
    ffmpeg: 'ffmpeg',
    sourcePath: 'dune-fake.mkv',
    sourceVideoIndex: 0,
    durationSec: 1452,
    runProcess: async (_bin, argv, onLine) => {
      const ss = Number(argv[argv.indexOf('-ss') + 1]);
      const hash = ss < 700 ? 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      onLine('#format: frame checksums');
      onLine(`0, 0, 0, 1, 2304, ${hash}`);
      return '';
    }
  });
  assert.equal(loopedRes.isLooped, true);
  assert.equal(loopedRes.uniqueHashes, 2);
  assert.equal(loopedRes.sampledCount, 8);
  assert.ok(loopedRes.spanSec >= 60);

  // Repeating short-clip loop (e.g. 7 unique hashes across 8 samples, 2 matching >= 60s apart) -> isLooped: true
  const clipHashes = ['11'.repeat(16), '22'.repeat(16), '33'.repeat(16), '44'.repeat(16), '55'.repeat(16), '44'.repeat(16), '66'.repeat(16), '77'.repeat(16)];
  let clipIdx = 0;
  const clipLoopRes = await detectLoopedStillFrameSource({
    ffmpeg: 'ffmpeg',
    sourcePath: 'dune-clip-loop.mkv',
    sourceVideoIndex: 0,
    durationSec: 1452.962,
    runProcess: async (_bin, _argv, onLine) => {
      onLine(`0, 0, 0, 1, 2304, ${clipHashes[clipIdx++]}`);
      return '';
    }
  });
  assert.equal(clipLoopRes.isLooped, true);
  assert.equal(clipLoopRes.uniqueHashes, 7);
  assert.ok(clipLoopRes.spanSec >= 60);

  // Real movie with distinct frames at every sample -> isLooped: false
  let idx = 0;
  const realRes = await detectLoopedStillFrameSource({
    ffmpeg: 'ffmpeg',
    sourcePath: 'real.mkv',
    sourceVideoIndex: 0,
    durationSec: 5400,
    runProcess: async (_bin, _argv, onLine) => {
      idx += 1;
      onLine(`0, 0, 0, 1, 2304, ${String(idx).padStart(32, '0')}`);
      return '';
    }
  });
  assert.equal(realRes.isLooped, false);
  assert.equal(realRes.uniqueHashes, 8);

  // Too few valid samples (< 6) -> isLooped: false
  let sparseCalls = 0;
  const sparseRes = await detectLoopedStillFrameSource({
    ffmpeg: 'ffmpeg',
    sourcePath: 'sparse.mkv',
    sourceVideoIndex: 0,
    durationSec: 1200,
    runProcess: async (_bin, _argv, onLine) => {
      sparseCalls += 1;
      if (sparseCalls === 1) {
        onLine('0, 0, 0, 1, 2304, cccccccccccccccccccccccccccccccc');
        return '';
      }
      throw new Error('seek failed');
    }
  });
  assert.equal(sparseRes.isLooped, false);
  assert.equal(sparseRes.sampledCount, 1);
});

test('audio_decode accepts exit-0 null-muxer non-monotonic DTS-only warnings and keeps failures strict', async () => {
  const nullMuxDtsWarning = [
    '[null @ 0x5616f441ed00] Application provided invalid, non monotonically increasing dts to muxer in stream 0: 39071760 >= 39071760',
    '    Last message repeated 37 times',
    '[null @ 0x5616f441ed00] Application provided invalid, non monotonically increasing dts to muxer in stream 0: 39071808 >= 39071808',
    '    Last message repeated 46 times',
    '[null @ 0x5616f441ed00] Application provided invalid, non monotonically increasing dts to muxer in stream 0: 39071856 >= 39071856',
    '    Last message repeated 4 times'
  ].join('\n');

  // Exit-0 null-muxer DTS-only warning passes
  const passReport = newValidationReport();
  await verifyCandidateDecodes({
    report: passReport,
    audioTracks: [[1, 1]],
    runVideo: async () => '',
    runAudio: async () => nullMuxDtsWarning,
    checkSource: async () => '',
    isCorruption: () => () => false
  });
  assert.deepEqual(passReport.checks, [
    { stage: 'video_decode', outcome: 'passed' },
    { stage: 'audio_decode', outcome: 'passed' }
  ]);

  // Mixed TrueHD warning + null-muxer DTS warning on exit 0 passes
  const mixedReport = newValidationReport();
  await verifyCandidateDecodes({
    report: mixedReport,
    audioTracks: [[1, 1]],
    runVideo: async () => '',
    runAudio: async () => `[truehd @ 0x55a1] quant_step_size larger than huff_lsbs\n    Last message repeated 2 times\n${nullMuxDtsWarning}`,
    checkSource: async () => '',
    isCorruption: () => () => false
  });
  assert.deepEqual(mixedReport.checks, [
    { stage: 'video_decode', outcome: 'passed' },
    { stage: 'audio_decode', outcome: 'passed' }
  ]);

  // Orphan "Last message repeated" without preceding warning still fails
  await assert.rejects(verifyCandidateDecodes({
    report: newValidationReport(),
    audioTracks: [[1, 1]],
    runVideo: async () => '',
    runAudio: async () => 'Last message repeated 3 times',
    checkSource: async () => '',
    isCorruption: () => () => false
  }), err => err.validation?.code === 'decode_unverified');

  // Null-muxer DTS warning mixed with unrelated error still fails
  await assert.rejects(verifyCandidateDecodes({
    report: newValidationReport(),
    audioTracks: [[1, 1]],
    runVideo: async () => '',
    runAudio: async () => `${nullMuxDtsWarning}\n[aac @ 0x55a1] Invalid data found when processing input`,
    checkSource: async () => '',
    isCorruption: () => text => /Invalid data/i.test(text)
  }), err => err.validation?.code === 'candidate_decode_corruption');

  // Nonzero process exit (rejected promise) with null-muxer DTS warning still fails
  await assert.rejects(verifyCandidateDecodes({
    report: newValidationReport(),
    audioTracks: [[1, 1]],
    runVideo: async () => '',
    runAudio: async () => {
      const err = new Error(nullMuxDtsWarning);
      err.processFailure = { status: 183, diagnostic: nullMuxDtsWarning };
      throw err;
    },
    checkSource: async () => '',
    isCorruption: () => () => false
  }), err => err.validation?.code === 'decode_unverified');
});
