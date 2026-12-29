const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_AUDIO_TIMESTAMP_REPAIR_SECONDS,
  analyzeAudioDtsTimeline,
  createAudioDtsAnalyzer,
  parseAudioDtsLine,
  timeBaseToSeconds,
  audioTimestampRepairBsf
} = require('../src/audio_timing');

test('clean audio DTS values need no correction',()=>{
  const result=analyzeAudioDtsTimeline([0,0.010,0.021,0.032],0.001);
  assert.deepEqual(result,{packetCount:4,missingDts:0,backwardSteps:0,nonIncreasingSteps:0,adjustedPackets:0,maxBackwardStepSeconds:0,maxRepairSeconds:0,withinLimit:true,repairable:true});
});

test('repairs a short backwards DTS run while preserving packet order and a bounded shift',()=>{
  const result=analyzeAudioDtsTimeline([2.058,2.026,2.036,2.047,2.058,2.069],0.001);
  assert.equal(result.backwardSteps,1);
  assert.equal(result.nonIncreasingSteps,1);
  assert.equal(result.adjustedPackets,4);
  assert.ok(Math.abs(result.maxBackwardStepSeconds-0.032)<1e-9);
  assert.ok(Math.abs(result.maxRepairSeconds-0.033)<1e-9);
  assert.equal(result.withinLimit,true);
  assert.equal(result.repairable,true);
});

test('rejects an audio timestamp run that would need more than the 100 ms limit',()=>{
  const result=analyzeAudioDtsTimeline([0,0.100,-0.050],0.001);
  assert.ok(Math.abs(result.maxRepairSeconds-0.151)<1e-9);
  assert.equal(result.withinLimit,false);
  assert.equal(MAX_AUDIO_TIMESTAMP_REPAIR_SECONDS,0.1);
});

test('allows a repair exactly at the 100 ms limit',()=>{
  const result=analyzeAudioDtsTimeline([0,0.100,0.001],0.001);
  assert.equal(result.maxRepairSeconds,0.1);
  assert.equal(result.withinLimit,true);
});

test('preserves equal DTS values when they are valid packet-time-base quantization',()=>{
  const result=analyzeAudioDtsTimeline([0,0.010,0.010,0.020],0.001);
  assert.equal(result.backwardSteps,0);
  assert.equal(result.nonIncreasingSteps,1);
  assert.equal(result.adjustedPackets,0);
  assert.equal(result.maxRepairSeconds,0);
  assert.equal(result.withinLimit,true);
});

test('dense TrueHD-like timestamps on a millisecond time base do not accumulate artificial drift',()=>{
  const tick=0.001;
  const packetInterval=40/48000;
  const values=Array.from({length:12000},(_,packet)=>Math.round(packet*packetInterval/tick)*tick);
  const result=analyzeAudioDtsTimeline(values,tick);
  assert.ok(result.nonIncreasingSteps>1000,'the quantized sample should contain repeated DTS values');
  assert.equal(result.backwardSteps,0);
  assert.equal(result.adjustedPackets,0);
  assert.equal(result.maxRepairSeconds,0);
  assert.equal(result.withinLimit,true);
});

test('missing DTS packets prevent a bounded repair decision',()=>{
  const result=analyzeAudioDtsTimeline([0,0.010,null,0.009],0.001);
  assert.equal(result.missingDts,1);
  assert.equal(result.backwardSteps,0);
  assert.equal(result.repairable,false);
});

test('parses stream time bases and builds a timestamp-only bitstream filter',()=>{
  assert.equal(timeBaseToSeconds('1/1000'),0.001);
  assert.equal(timeBaseToSeconds('1/48000'),1/48000);
  assert.equal(timeBaseToSeconds('0/0'),null);
  assert.equal(parseAudioDtsLine('pts_time=2.000|dts_time=1.999'),'1.999');
  assert.equal(parseAudioDtsLine('pts_time=N/A|dts_time=N/A'),null);
  assert.equal(parseAudioDtsLine('frame|pts_time=2.0'),null);
  const filter=audioTimestampRepairBsf();
  assert.match(filter,/setts=pts=/);
  assert.match(filter,/PREV_OUTDTS/);
  assert.match(filter,/PREV_OUTDTS\+1/);
  assert.match(filter,/PTS\+if/);
  assert.equal(filter,'setts=pts=if(eq(PTS\\,NOPTS)\\,NOPTS\\,PTS+if(eq(PREV_OUTDTS\\,NOPTS)\\,0\\,max(0\\,PREV_OUTDTS+1-DTS))):dts=if(eq(DTS\\,NOPTS)\\,NOPTS\\,if(eq(PREV_OUTDTS\\,NOPTS)\\,DTS\\,max(DTS\\,PREV_OUTDTS+1)))');
});

test('packet scanner streams DTS values through ffprobe without buffering the packet list',async()=>{
  const {scanAudioDtsPackets}=require('../src/audio_timing');
  let argvSeen;const progress=[];
  const result=await scanAudioDtsPackets('ffprobe','source.mkv',1,'1/1000',async(bin,argv,onLine)=>{
    assert.equal(bin,'ffprobe');
    argvSeen=argv;
    for(const line of ['pts_time=2.058|dts_time=2.058|pos=10','pts_time=2.026|dts_time=2.026|pos=50','pts_time=2.036|dts_time=2.036|pos=100']) onLine(line);
  },ratio=>progress.push(ratio),100);
  assert.ok(argvSeen.includes('-show_packets'));
  assert.ok(argvSeen.includes('packet=pts_time,dts_time,pos'));
  assert.equal(result.packetCount,3);
  assert.equal(result.backwardSteps,1);
  assert.equal(result.nonIncreasingSteps,1);
  assert.equal(result.adjustedPackets,2);
  assert.ok(Math.abs(result.maxRepairSeconds-0.033)<1e-9);
  assert.equal(result.timeBaseKnown,true);
  assert.deepEqual(progress,[0.1,0.5,1]);
});

test('a non-increasing source without a known stream time base cannot be repaired',async()=>{
  const {scanAudioDtsPackets}=require('../src/audio_timing');
  const result=await scanAudioDtsPackets('ffprobe','source.mkv',1,'0/0',async(bin,argv,onLine)=>{
    onLine('pts_time=2.000|dts_time=2.000');
    onLine('pts_time=1.900|dts_time=1.900');
  });
  assert.equal(result.nonIncreasingSteps,1);
  assert.equal(result.timeBaseKnown,false);
  assert.equal(result.repairable,false);
});


test('batched audio DTS packet scanner checks multiple retained streams in one pass and skips unretained streams',async()=>{
  const {scanAudioDtsPacketsBatch}=require('../src/audio_timing');
  const calls=[];const progress=[];
  const result=await scanAudioDtsPacketsBatch(
    'ffprobe',
    'source.mkv',
    [
      {index:1,timeBase:'1/1000'},
      {index:2,timeBase:'1/1000'},
      {index:7,timeBase:'0/0'}
    ],
    async(bin,argv,onLine)=>{
      calls.push({bin,argv});
      const lines=[
        'stream_index=1|dts_time=0.000|pos=100',
        'stream_index=1|dts_time=0.000|pos=200',
        'stream_index=2|dts_time=2.058|pos=300',
        'stream_index=5|dts_time=99.000|pos=400',
        'stream_index=2|dts_time=2.026|pos=500',
        'stream_index=7|dts_time=2.000|pos=700',
        'stream_index=7|dts_time=1.900|pos=800',
        'stream_index=2|dts_time=N/A|pos=900'
      ];
      for(const line of lines) onLine(line);
    },
    ratio=>progress.push(ratio),
    1000
  );
  assert.equal(calls.length,1);
  assert.equal(calls[0].bin,'ffprobe');
  assert.equal(calls[0].argv[calls[0].argv.indexOf('-select_streams')+1],'a');
  assert.ok(calls[0].argv.includes('packet=stream_index,dts_time,pos'));
  assert.equal(result.size,3);

  const s1=result.get(1);
  assert.equal(s1.packetCount,2);
  assert.equal(s1.backwardSteps,0);
  assert.equal(s1.nonIncreasingSteps,1);
  assert.equal(s1.timeBaseKnown,true);

  const s2=result.get(2);
  assert.equal(s2.packetCount,3);
  assert.equal(s2.backwardSteps,1);
  assert.equal(s2.missingDts,1);
  assert.equal(s2.repairable,false);

  const s7=result.get(7);
  assert.equal(s7.nonIncreasingSteps,1);
  assert.equal(s7.timeBaseKnown,false);
  assert.equal(s7.repairable,false);
  assert.equal(result.has(5),false);

  assert.equal(progress.at(-1),1);
  for(let i=1;i<progress.length;i++) assert.ok(progress[i]>=progress[i-1]);
});

test('batched audio DTS packet scanner preserves single-stream args and handles empty streams',async()=>{
  const {scanAudioDtsPacketsBatch}=require('../src/audio_timing');
  let singleCalls=0;let emptyCalls=0;
  const emptyResult=await scanAudioDtsPacketsBatch('ffprobe','source.mkv',[],async()=>{emptyCalls++;});
  assert.equal(emptyCalls,0);
  assert.equal(emptyResult.size,0);

  let seenArgv;
  const singleResult=await scanAudioDtsPacketsBatch('ffprobe','source.mkv',[{index:3,timeBase:'1/1000'}],async(bin,argv,onLine)=>{
    singleCalls++;seenArgv=argv;
    onLine('pts_time=0.000|dts_time=0.000|pos=50');
    onLine('pts_time=0.010|dts_time=0.010|pos=100');
  },undefined,100);
  assert.equal(singleCalls,1);
  assert.equal(seenArgv[seenArgv.indexOf('-select_streams')+1],'3');
  assert.ok(seenArgv.includes('packet=pts_time,dts_time,pos'));
  assert.equal(singleResult.get(3).packetCount,2);
  assert.equal(singleResult.get(3).timeBaseKnown,true);
});

test('batched audio DTS scanner skips suffix-matching keys, handles invalid stream indices, and ignores progress callback errors',async()=>{
  const {scanAudioDtsPacketsBatch}=require('../src/audio_timing');
  await assert.rejects(
    scanAudioDtsPacketsBatch('ffprobe','source.mkv',[{index:-1,timeBase:'1/1000'}],async()=>{}),
    /stream index is invalid/
  );
  const res=await scanAudioDtsPacketsBatch(
    'ffprobe',
    'source.mkv',
    [{index:1,timeBase:'1/1000'},{index:2,timeBase:'1/1000'}],
    async(_bin,_argv,onLine)=>{
      onLine('my_stream_index=99|stream_index=1|my_dts_time=999|dts_time=0.010|my_pos=1|pos=50');
      onLine('stream_index=2|dts_time=N/A|pos=100');
    },
    ()=>{throw new Error('progress failure');},
    100
  );
  assert.equal(res.get(1).packetCount,1);
  assert.equal(res.get(1).missingDts,0);
  assert.equal(res.get(2).packetCount,1);
  assert.equal(res.get(2).missingDts,1);
});

test('audio timing covers invalid time bases, null timelines, line parsing edges, and progress throttling',async()=>{
  const {timeBaseToSeconds,analyzeAudioDtsTimeline,parseAudioDtsLine,scanAudioDtsPackets,scanAudioDtsPacketsBatch}=require('../src/audio_timing');
  assert.equal(timeBaseToSeconds(null),null);
  assert.equal(timeBaseToSeconds('0/1000'),null);
  assert.equal(timeBaseToSeconds('1/0'),null);
  assert.equal(analyzeAudioDtsTimeline(null,0.001).packetCount,0);
  assert.equal(parseAudioDtsLine(null),null);
  assert.equal(parseAudioDtsLine('pts_time=1.000|pos=10'),null);

  const progress=[];
  const single=await scanAudioDtsPackets('ffprobe','s.mkv',0,'bad',async(_bin,_argv,onLine)=>{
    onLine('pts_time=0.000|dts_time=0.000|pos=N/A');
    onLine('pts_time=0.010|dts_time=0.010|pos=100');
    onLine('pts_time=0.020|dts_time=0.020|pos=100');
  },ratio=>progress.push(ratio),1000000);
  assert.equal(single.timeBaseKnown,false);
  assert.equal(single.repairable,false);
  assert.equal(progress.at(-1),1);

  await scanAudioDtsPackets('ffprobe','s.mkv',0,'1/1000',async(_bin,_argv,onLine)=>{
    onLine('dts_time=0.000|pos=10');
  },()=>{throw new Error('ui');},100);

  const batch=await scanAudioDtsPacketsBatch('ffprobe','s.mkv',[{index:0,timeBase:'1/1000'},{index:1,timeBase:'1/1000'}],async(_bin,_argv,onLine)=>{
    onLine(null);
    onLine('stream_index=0|dts_time=0.000|pos=10');
    onLine('stream_index=0|dts_time=0.010|pos=10');
    onLine('stream_index=1|dts_time=|pos=N/A');
  },()=>{throw new Error('ui');},1000000);
  assert.equal(batch.get(0).packetCount,2);
  assert.equal(batch.get(1).missingDts,1);
});

test('batched audio DTS packet scanner forwards stderr diagnostics when callback provided',async()=>{
  const {scanAudioDtsPacketsBatch}=require('../src/audio_timing');
  const seen=[];
  const res=await scanAudioDtsPacketsBatch(
    'ffprobe',
    'corrupt.mkv',
    [{index:1,timeBase:'1/1000'}],
    async(_bin,_argv,onLine,_onErr,onDiag)=>{
      assert.equal(typeof onDiag,'function');
      onDiag("Length 6 indicated by an EBML number's first byte 0x05 at pos 179195938 exceeds max length 4.",true);
      onLine('pts_time=245.856|dts_time=245.856|pos=100');
      onLine('pts_time=244.288|dts_time=244.288|pos=200');
    },
    undefined,
    200,
    (diag,streaming)=>seen.push({diag,streaming})
  );
  assert.equal(res.get(1).backwardSteps,1);
  assert.equal(seen.length,1);
  assert.match(seen[0].diag,/EBML number's first byte/i);
  assert.equal(seen[0].streaming,true);
  // Callback errors must never abort the scan
  const res2=await scanAudioDtsPacketsBatch(
    'ffprobe',
    'corrupt.mkv',
    [{index:1,timeBase:'1/1000'}],
    async(_bin,_argv,onLine,_onErr,onDiag)=>{
      onDiag('Element at 0x1 ending at 0x2 exceeds containing master element ending at 0x3',false);
      onLine('pts_time=0.000|dts_time=0.000|pos=50');
    },
    undefined,
    100,
    ()=>{throw new Error('diag handler error');}
  );
  assert.equal(res2.get(1).packetCount,1);
});
