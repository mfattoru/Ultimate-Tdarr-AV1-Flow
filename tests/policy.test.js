const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {runFlowCode} = require('./flow_test_runtime');
const flow = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'flow.json')));
const engine = flow.flowPlugins.find(p => p.id === 'arc_av1_monolithic').inputsDB.code;
const mod = {exports:{}};
runFlowCode(['require','module','exports'],engine,[require,mod,mod.exports]);
const p=mod.exports;
const knownQsvHdrClamp=p.testKnownQsvHdrClamp;
const knownQsvHdrClampRisk=p.testKnownQsvHdrClampRisk;
const knownQsvHdrClampRetry=p.testKnownQsvHdrClampRetry;
const qsvHdrFallbackRunner=p.testQsvHdrFallbackRunner;
const mustRetainOriginalAtQualityFloor=p.testMustRetainOriginalAtQualityFloor;
test('failed verification retains first and last diagnostic lines',async()=>{
 const script="process.stderr.write('FIRST-DIAGNOSTIC\\n'+'x'.repeat(12000)+'\\nLAST-DIAGNOSTIC\\n');process.exitCode=1";
 await assert.rejects(p.testProcess(process.execPath,['-e',script]),error=>{
  assert.match(error.processFailure.diagnostic,/FIRST-DIAGNOSTIC/);
  assert.match(error.processFailure.diagnostic,/LAST-DIAGNOSTIC/);
  assert.ok(error.processFailure.diagnostic.length<14000);
  return true;
 });
});
test('truncated multi-line process diagnostics preserve complete lines around truncation marker',async()=>{
 const script="process.stderr.write('libva info: VA-API version 1.24.0\\n');for(let i=1;i<=180;i++)process.stderr.write(`[null @ 0x55a55b5d9200] Application provided invalid, non monotonically increasing dts to muxer in stream 0: ${i*100} >= ${i*100}\\n`);";
 const diag=await p.testProcess(process.execPath,['-e',script]);
 const lines=diag.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
 assert.ok(lines.includes('... diagnostics truncated ...'),'expected truncation marker for >8KB stderr');
 assert.ok(lines.every(l=>/^libva info:/i.test(l) || /^\[null @ 0x[0-9a-f]+\] Application provided invalid, non monotonically increasing dts to muxer\b/i.test(l) || l==='... diagnostics truncated ...'),`unexpected partial line in truncated output: ${lines.filter(l=>!/^libva info:/i.test(l)&&!/^\[null @ 0x[0-9a-f]+\]/i.test(l)&&l!=='... diagnostics truncated ...').join(' | ')}`);
});
test('candidate frame timestamps may not introduce a repeated or backward frame',()=>{
 const source={frames:4,timestamps:[0,0.041,0.083,0.125]};
 for(const timestamps of [[1,1.041,1.041,1.125],[1,1.041,1.040,1.125]]) {
  assert.throws(()=>p.testCompareTimes(source,{frames:4,timestamps}),/timestamp.*source.*output/i);
 }
 assert.doesNotThrow(()=>p.testCompareTimes({frames:4,timestamps:[0,0.041,0.041,0.125]},{frames:4,timestamps:[1,1.041,1.041,1.125]}));
});

test('candidate frame timestamps tolerate a 1 ms Matroska quantization tie or single isolated B-frame tie in long streams while staying within 50 ms sync',()=>{
 const subFrameSource={frames:4,timestamps:[0,0.041,0.042,0.083]};
 const subFrameOutput={frames:4,timestamps:[0,0.042,0.042,0.083]};
 assert.doesNotThrow(()=>p.testCompareTimes(subFrameSource,subFrameOutput));
 const n=1200;
 const longSource=Array.from({length:n},(_,i)=>Math.round(i*1000/24)/1000);
 const longOutput=longSource.slice();
 longOutput[800]=longOutput[799]; // single isolated tie at frame 800
 assert.doesNotThrow(()=>p.testCompareTimes({frames:n,timestamps:longSource},{frames:n,timestamps:longOutput}));
 // Two consecutive frozen frames in a long stream must still reject
 const twoFrozen=longSource.slice();
 twoFrozen[800]=twoFrozen[799];
 twoFrozen[801]=twoFrozen[799];
 assert.throws(()=>p.testCompareTimes({frames:n,timestamps:longSource},{frames:n,timestamps:twoFrozen}),/timestamp/i);
});

test('missing candidate video timestamps reject a proven timing regression while missing source timing is inconclusive',()=>{
  const clean={frames:3,timestamps:[0,0.04,0.08]},missing={frames:3,timestamps:[0,NaN,0.08]};
  assert.throws(()=>p.testCompareTimes(clean,missing),e=>e.validation?.outcome==='rejected');
  assert.throws(()=>p.testCompareTimes(missing,clean),e=>e.validation?.outcome==='inconclusive');
});

test('decoder thread setting defaults to four, prefers the shared setting, and accepts the legacy alias',()=>{
  assert.equal(typeof p.testDecodeThreads,'function','decoder thread policy is missing');
  const previousDecode=process.env.TDARR_DECODE_THREADS,previousPrecheck=process.env.TDARR_PRECHECK_THREADS;
  try {
    delete process.env.TDARR_DECODE_THREADS;delete process.env.TDARR_PRECHECK_THREADS;
    assert.equal(p.testDecodeThreads(),4);
    process.env.TDARR_PRECHECK_THREADS='2';assert.equal(p.testDecodeThreads(),2);
    process.env.TDARR_DECODE_THREADS='4';assert.equal(p.testDecodeThreads(),4);
    process.env.TDARR_DECODE_THREADS='16';assert.equal(p.testDecodeThreads(),16);
    for(const invalid of ['0','17','2.5','auto','']) {
      process.env.TDARR_DECODE_THREADS=invalid;
      assert.throws(()=>p.testDecodeThreads(),/integer from 1 to 16/);
    }
  } finally {
    if(previousDecode===undefined)delete process.env.TDARR_DECODE_THREADS;else process.env.TDARR_DECODE_THREADS=previousDecode;
    if(previousPrecheck===undefined)delete process.env.TDARR_PRECHECK_THREADS;else process.env.TDARR_PRECHECK_THREADS=previousPrecheck;
  }
});

test('every frame scan defaults to the configured decoder thread count',()=>{
  assert.equal(typeof p.testFrameScanArgs,'function','frame scan argument builder is missing');
  const previous=process.env.TDARR_DECODE_THREADS,previousLegacy=process.env.TDARR_PRECHECK_THREADS;
  try {
    delete process.env.TDARR_DECODE_THREADS;delete process.env.TDARR_PRECHECK_THREADS;
    const argv=p.testFrameScanArgs('/media/example.mkv',0);
    assert.deepEqual(argv.slice(0,7),['-v','error','-threads','4','-select_streams','0','-show_frames']);
    const explicit=p.testFrameScanArgs('/media/example.mkv',0,2);
    assert.deepEqual(explicit.slice(0,7),['-v','error','-threads','2','-select_streams','0','-show_frames']);
    assert.equal(argv.at(-1),'/media/example.mkv');
  } finally {
    if(previous===undefined)delete process.env.TDARR_DECODE_THREADS;else process.env.TDARR_DECODE_THREADS=previous;
    if(previousLegacy===undefined)delete process.env.TDARR_PRECHECK_THREADS;else process.env.TDARR_PRECHECK_THREADS=previousLegacy;
  }
});

test('FFmpeg decoder threads are inserted before the input and preserve other options',()=>{
  assert.equal(typeof p.testWithDecoderThreads,'function','FFmpeg decoder argument helper is missing');
  const args=['-v','error','-progress','pipe:1','-i','/media/example.mkv','-map','0:1','-f','null','-'];
  assert.deepEqual(p.testWithDecoderThreads(args,4),['-v','error','-progress','pipe:1','-threads','4','-i','/media/example.mkv','-map','0:1','-f','null','-']);
  assert.throws(()=>p.testWithDecoderThreads(['-v','error'],4),/input argument/);
  assert.throws(()=>p.testWithDecoderThreads(['-v','error','-threads','-i','/media/example.mkv'],4),/missing its value/);
  assert.throws(()=>p.testWithDecoderThreads(args,0),/integer from 1 to 16/);
});

test('default FFmpeg decode arguments use four threads before the input',()=>{
  const previous=process.env.TDARR_DECODE_THREADS,previousLegacy=process.env.TDARR_PRECHECK_THREADS;
  try {
    delete process.env.TDARR_DECODE_THREADS;delete process.env.TDARR_PRECHECK_THREADS;
    const args=p.testWithDecoderThreads(['-v','error','-i','/media/example.mkv']);
    assert.deepEqual(args,['-v','error','-threads','4','-i','/media/example.mkv']);
  } finally {
    if(previous===undefined)delete process.env.TDARR_DECODE_THREADS;else process.env.TDARR_DECODE_THREADS=previous;
    if(previousLegacy===undefined)delete process.env.TDARR_PRECHECK_THREADS;else process.env.TDARR_PRECHECK_THREADS=previousLegacy;
  }
});

test('uses one global ICQ for every resolution and color class',()=>{
  assert.equal(typeof p.testPolicy,'function','quality policy is missing');
  assert.equal(p.testPolicy(),22);
  assert.equal(p.testPolicy({width:720,height:480,isHdr:false}),22);
  assert.equal(p.testPolicy({width:3840,height:2160,isHdr:true}),22);
});

test('runs one encode at the selected quality and accepts a smaller result',async()=>{
  assert.equal(typeof p.testRun,'function','bounded retry policy is missing');
  const called=[];
  const result=await p.testRun(22,100,q=>{called.push(q);return {ok:true,size:99};});
  assert.deepEqual(called,[22]);assert.equal(result.quality,22);assert.equal(result.ok,true);
});

test('a non-shrinking output returns to the caller after one encode',async()=>{
  assert.equal(typeof p.testRun,'function','bounded retry policy is missing');
  const calls=[];
  const tooLarge=await p.testRun(22,100,q=>{calls.push(q);return {ok:true,size:101};});
  assert.equal(tooLarge.ok,false);assert.equal(tooLarge.reason,'quality_floor');assert.deepEqual(calls,[22]);
  const error=await p.testRun(22,100,q=>{calls.push(q);return {ok:false};});
  assert.equal(error.ok,false);assert.deepEqual(calls,[22,22]);
});

test('dynamic-HDR routes allow source-video stream-copy remux at the quality floor and validate preserved dynamic HDR on stream copy',()=>{
  assert.equal(typeof mustRetainOriginalAtQualityFloor,'function','quality-floor HDR fallback policy is missing');
  for (const route of ['hdr10plus_hdr10','dovi81_hdr10plus_hdr10','dovi7_hdr10plus_hdr10','dovi81_hdr10','dovi7_hdr10','hdr10','hlg','sdr','untagged',null,undefined]) {
    assert.equal(mustRetainOriginalAtQualityFloor(route),false,`${route} should allow the validated source-video stream-copy remux fallback`);
  }
  const doviStream={
    color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv',
    side_data_list:[
      {side_data_type:'DOVI configuration record',dv_profile:8},
      {side_data_type:'Mastering display metadata',red_x:'34000/50000',red_y:'16000/50000',green_x:'13250/50000',green_y:'34500/50000',blue_x:'7500/50000',blue_y:'3000/50000',white_point_x:'15635/50000',white_point_y:'16450/50000',min_luminance:'50/10000',max_luminance:'1000/1'}
    ]
  };
  assert.throws(()=>p.testHdr(doviStream,doviStream),/retains Dolby Vision/i);
  assert.doesNotThrow(()=>p.testHdr(doviStream,doviStream,{allowDynamicHdr:true}));
});

test('quality may be configured for the whole worker, never per resolution',()=>{
  const previous=process.env.TDARR_QSV_ICQ;
  try {
    process.env.TDARR_QSV_ICQ='24';assert.equal(p.testPolicy(),24);
    process.env.TDARR_QSV_ICQ='24x';assert.throws(()=>p.testPolicy(),/integer from 1 to 51/);
  } finally { if(previous===undefined)delete process.env.TDARR_QSV_ICQ;else process.env.TDARR_QSV_ICQ=previous; }
});

test('only current-version AV1 output bypasses a new encode',()=>{
  assert.equal(typeof p.testDone,'function','completion marker policy is missing');
  assert.equal(p.testDone('av1',{'ENCODED_BY':'ArcAV1_QSV_V9'}),true);
  assert.equal(p.testDone('av1',{'ENCODED_BY':'ArcAV1_QSV_V8'}),true);
  assert.equal(p.testDone('av1',{'ENCODED_BY':'ArcAV1_QSV_V7'}),true);
  assert.equal(p.testDone('av1',{'ENCODED_BY':'ArcAV1_QSV_V4'}),true);
  assert.equal(p.testDone('av1',{'ENCODED_BY':'ArcAV1_QSV'}),false);
  assert.equal(p.testDone('av1',{'ENCODED_BY':'ArcAV1_QSV_V4_extra'}),false);
  assert.equal(p.testDone('hevc',{'ENCODED_BY':'ArcAV1_QSV_V4'}),false);
});



test('HDR classification blocks Dolby Vision and ambiguous color tags',()=>{
  assert.equal(typeof p.testClassify,'function','HDR classifier missing');
  const pq={color_primaries:'bt2020',color_transfer:'smpte2084',color_space:'bt2020nc'};
  assert.equal(p.testClassify(pq,{HDR_Format:'Dolby Vision / SMPTE ST 2086',HDR_Format_Compatibility:'HDR10'}),'unsupported');
  assert.equal(p.testClassify(pq,{}),'unsupported');
  assert.equal(p.testClassify(pq,{HDR_Format:'SMPTE ST 2086',HDR_Format_Compatibility:'HDR10'}),'hdr10');
  assert.equal(p.testClassify({color_transfer:'bt709'},{}),'sdr');
});

test('verified Dolby Vision 8.1 plus HDR10+ uses its compatible HDR10 base layer',()=>{
  assert.equal(typeof p.testHdrRoute,'function');
  const dovi={side_data_type:'DOVI configuration record',dv_profile:8,dv_level:6,
    rpu_present_flag:1,el_present_flag:0,bl_present_flag:1,dv_bl_signal_compatibility_id:1};
  const video={codec_name:'hevc',color_range:'tv',color_primaries:'bt2020',
    color_transfer:'smpte2084',color_space:'bt2020nc',side_data_list:[dovi]};
  const info={HDR_Format:'Dolby Vision / SMPTE ST 2094 App 4',
    HDR_Format_Compatibility:'HDR10 / HDR10+ Profile B',colour_range:'Limited'};
  const scan={frames:1,interlaced:0,dovi:1,hdr10plus:1,otherDynamic:0};
  assert.equal(p.testHybridPreflight(video,info),'dovi81_hdr10plus_candidate');
  assert.equal(p.testHybridPreflight(video,{HDR_Format:'Dolby Vision',HDR_Format_Compatibility:'HDR10'}),'not_hybrid');
  assert.throws(()=>p.testHybridPreflight({...video,side_data_list:[{...dovi,dv_profile:5}]},info),/not verified/);
  assert.throws(()=>p.testHybridPreflight({...video,color_range:'pc'},info),/not verified/);
  assert.equal(p.testHdrRoute(video,info,scan),'dovi81_hdr10plus_hdr10');
  assert.throws(()=>p.testHdrRoute(video,info,{...scan,hdr10plus:0}),/HDR10\+ signaling is not verified/);
  assert.throws(()=>p.testHdrRoute({...video,side_data_list:[{...dovi,dv_profile:5}]},info,scan),/not verified|incomplete/i);
  assert.throws(()=>p.testHdrRoute({...video,color_transfer:'bt709'},info,scan),/color|not verified/i);
});

test('free-text title does not turn a verified Dolby Vision 8.1 and HDR10+ hybrid into unsupported dynamic HDR',()=>{
 const dovi={side_data_type:'DOVI configuration record',dv_profile:8,dv_level:6,
  rpu_present_flag:1,el_present_flag:0,bl_present_flag:1,dv_bl_signal_compatibility_id:1};
 const video={codec_name:'hevc',color_range:'tv',color_primaries:'bt2020',
  color_transfer:'smpte2084',color_space:'bt2020nc',side_data_list:[dovi]};
 const info={HDR_Format:'Dolby Vision / SMPTE ST 2094 App 4',
  HDR_Format_Compatibility:'HDR10 / HDR10+ Profile B',
  Title:'HEVC video / Dolby Vision BL+RPU / HDR10 compatible / SMPTE ST 2094 HDR10+ Profile B'};
 const scan={frames:1,interlaced:0,dovi:1,hdr10plus:1,otherDynamic:0};
 assert.equal(p.testHdrRoute(video,info,scan),'dovi81_hdr10plus_hdr10');
});

test('verified Dolby Vision Profile 7 and HDR10+ can use the HDR10-compatible base layer',()=>{
 const dovi={side_data_type:'DOVI configuration record',dv_profile:7,dv_level:6,
  rpu_present_flag:1,el_present_flag:1,bl_present_flag:1,dv_bl_signal_compatibility_id:6};
 const video={codec_name:'hevc',color_range:'tv',color_primaries:'bt2020',
  color_transfer:'smpte2084',color_space:'bt2020nc',side_data_list:[dovi]};
 const info={HDR_Format:'Dolby Vision / SMPTE ST 2094 App 4',
  HDR_Format_Compatibility:'Blu-ray / HDR10+ Profile B'};
 const scan={frames:1,interlaced:0,dovi:1,hdr10plus:1,otherDynamic:0};
 assert.equal(p.testHybridPreflight(video,info),'dovi7_hdr10plus_candidate');
 assert.equal(p.testHdrRoute(video,info,scan),'dovi7_hdr10plus_hdr10');
 assert.throws(()=>p.testHdrRoute({...video,side_data_list:[{...dovi,dv_bl_signal_compatibility_id:1}]},info,scan),/verified HDR10-compatible base layer/i);
});

test('HDR10 validation requires unchanged PQ colors and static metadata',()=>{
  assert.equal(typeof p.testHdr,'function','HDR10 output validation missing');
  const mastering={side_data_type:'Mastering display metadata',red_x:'17/25',red_y:'8/25',green_x:'53/200',green_y:'69/100',blue_x:'3/20',blue_y:'3/50',white_point_x:'3127/10000',white_point_y:'329/1000',min_luminance:'1/200',max_luminance:'1000/1'};
  const light={side_data_type:'Content light level metadata',max_content:1000,max_average:250};
  const v={color_primaries:'bt2020',color_transfer:'smpte2084',color_space:'bt2020nc',color_range:'tv',side_data_list:[mastering,light]};
  assert.doesNotThrow(()=>p.testHdr(v,v));
  assert.throws(()=>p.testHdr(v,{...v,color_transfer:'bt709'}),/color/i);
  assert.throws(()=>p.testHdr(v,{...v,side_data_list:[mastering]}),/metadata/i);
  assert.throws(()=>p.testHdr(v,{...v,side_data_list:[mastering,{...light,max_content:400}]}),/metadata/i);
});

test('verified HDR10 may omit source static metadata without fabricating output values',()=>{
 const color={color_primaries:'bt2020',color_transfer:'smpte2084',color_space:'bt2020nc',color_range:'tv'};
 const mastering={side_data_type:'Mastering display metadata',red_x:'17/25',red_y:'8/25',green_x:'53/200',green_y:'69/100',blue_x:'3/20',blue_y:'3/50',white_point_x:'3127/10000',white_point_y:'329/1000',min_luminance:'1/200',max_luminance:'1000/1'};
 const light={side_data_type:'Content light level metadata',max_content:1000,max_average:250};
 assert.doesNotThrow(()=>p.testHdr({...color,side_data_list:[]},{...color,side_data_list:[]}));
 assert.doesNotThrow(()=>p.testHdr({...color,side_data_list:[mastering]},{...color,side_data_list:[mastering]}));
 assert.doesNotThrow(()=>p.testHdr({...color,side_data_list:[light]},{...color,side_data_list:[light]}));
 assert.throws(()=>p.testHdr({...color,side_data_list:[mastering]},{...color,side_data_list:[]}),/metadata missing/i);
 assert.throws(()=>p.testHdr({...color,side_data_list:[]},{...color,side_data_list:[light]}),/metadata added/i);
});

test('already-processed output notifies then reaches a non-replacement terminal',()=>{
  const edge=flow.flowEdges.find(e=>e.source==='arc_av1_monolithic' && e.sourceHandle==='4');
  assert.ok(edge,'completion output is unconnected');
  assert.equal(edge.target,'already_completed');
  assert.ok(flow.flowEdges.some(e=>e.source==='already_completed'&&e.target==='handled_end'),'already-processed notice must reach a handled terminal');
  assert.equal(flow.flowEdges.some(e=>e.source==='handled_end'),false,'handled terminal must not continue to replacement');
});

test('successful output validation rejects a missing V6 completion marker',async()=>{
  const child=require('node:child_process'),os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v4-marker-')), file=path.join(dir,'test.mkv');
  try {
    child.execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=12:duration=2','-c:v','libsvtav1','-preset','12','-svtav1-params','lp=1:log-level=0','-y',file],{stdio:'ignore'});
    await assert.rejects(()=>p.testValidate('ffprobe',file,file,{codec:'av1',audio:0,subtitle:0,sourceVideoIndex:0,audioIndices:[],subtitleIndices:[],requireMarker:true}),/marker/i);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('unknown color signaling is not assumed to be SDR',()=>{
  assert.equal(p.testClassify({},{}),'unsupported');
  assert.equal(p.testClassify({color_transfer:'bt709',color_primaries:'bt709',color_space:'bt709'},{}),'sdr');
});

test('validation detects a missing interior video frame',async()=>{
  const child=require('node:child_process'),os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v4-frames-')), source=path.join(dir,'source.mkv'),out=path.join(dir,'out.mkv');
  try {
    child.execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=12:duration=2','-c:v','libx264','-y',source],{stdio:'ignore'});
    child.execFileSync('ffmpeg',['-v','error','-i',source,'-vf','select=not(eq(n\\,10))','-fps_mode','vfr','-c:v','libx264','-y',out],{stdio:'ignore'});
    await assert.rejects(()=>p.testValidate('ffprobe',source,out,{codec:'h264',audio:0,subtitle:0,sourceVideoIndex:0,audioIndices:[],subtitleIndices:[]}),/frame count/i);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});


test('validation rejects a change to an explicitly signaled SDR transfer',()=>{
  assert.equal(typeof p.testColor,'function');
  const source={color_transfer:'bt709',color_primaries:'bt709',color_space:'bt709',color_range:'tv'};
  assert.doesNotThrow(()=>p.testColor(source,{...source}));
  assert.throws(()=>p.testColor(source,{...source,color_transfer:'smpte2084'}),/color/i);
  assert.throws(()=>p.testColor(source,{...source,color_primaries:undefined}),/color/i);
});

test('source video guard prevents unsupported chroma, depth and interlace loss',()=>{
 assert.equal(typeof p.testVideoGuard,'function');
 assert.doesNotThrow(()=>p.testVideoGuard({pix_fmt:'yuv420p10le',field_order:'progressive'}));
 assert.throws(()=>p.testVideoGuard({pix_fmt:'rgb24',field_order:'progressive'}),/pixel/i);
 assert.doesNotThrow(()=>p.testVideoGuard({pix_fmt:'yuv420p12le',field_order:'progressive'}));
 assert.throws(()=>p.testVideoGuard({pix_fmt:'yuv420p16le',field_order:'progressive'}),/pixel/i);
 assert.throws(()=>p.testVideoGuard({pix_fmt:'yuv420p',field_order:'tt'}),/interlac/i);
});

test('source guard admits supported 8-10-bit 422 and 444 formats for explicit 420 downsampling',()=>{
 const formats=['yuv422p','yuv422p9le','yuv422p10le','yuv444p','yuv444p9le','yuv444p10le','yuvj422p','yuvj444p'];
 for(const pix_fmt of formats) assert.doesNotThrow(()=>p.testVideoGuard({pix_fmt,field_order:'progressive'}),pix_fmt);
 for(const pix_fmt of ['yuv422p16le','yuv444p16le','yuv420p16le','rgb24','gbrp','yuva444p10le']) {
  assert.throws(()=>p.testVideoGuard({pix_fmt,field_order:'progressive'}),/pixel|depth/i,pix_fmt);
 }
});

test('source guard accepts only explicit 12-bit planar YUV inputs for SDR conversion',()=>{
 for(const pix_fmt of ['yuv420p12le','yuv422p12le','yuv444p12le']) assert.doesNotThrow(()=>p.testVideoGuard({pix_fmt,field_order:'progressive'}),pix_fmt);
 for(const pix_fmt of ['yuv420p12be','yuv422p12be','yuv444p12be']) assert.throws(()=>p.testVideoGuard({pix_fmt,field_order:'progressive'}),/pixel/i,pix_fmt);
 assert.throws(()=>p.testVideoGuard({pix_fmt:'yuv420p12le',bits_per_raw_sample:16,field_order:'progressive'}),/depth/i);
});

test('only known Arc QSV decode profiles use hardware decode; other codecs retain Arc encode via CPU decode',()=>{
 assert.equal(typeof p.testQsvDecode,'function');
 for(const video of [
  {codec_name:'h264',pix_fmt:'yuv420p'},
  {codec_name:'hevc',pix_fmt:'yuv420p10le'},
  {codec_name:'av1',pix_fmt:'p010le'}
 ]) assert.equal(p.testQsvDecode(video),true,`${video.codec_name}/${video.pix_fmt}`);
 for(const video of [
  {codec_name:'h264',pix_fmt:'yuv420p10le'},
  {codec_name:'vp9',pix_fmt:'yuv420p'},
  {codec_name:'mpeg2video',pix_fmt:'yuv420p'},
  {codec_name:'prores',pix_fmt:'yuv422p10le'},
  {codec_name:'hevc',pix_fmt:'yuv420p9le'}
 ]) assert.equal(p.testQsvDecode(video),false,`${video.codec_name}/${video.pix_fmt}`);
});

test('output keeps an explicitly signaled sample aspect ratio',()=>{
 assert.equal(typeof p.testAspect,'function');
 assert.doesNotThrow(()=>p.testAspect({sample_aspect_ratio:'4:3'},{sample_aspect_ratio:'8:6'}));
 assert.doesNotThrow(()=>p.testAspect({sample_aspect_ratio:'42721:42720'},{sample_aspect_ratio:'1:1'}));
 assert.throws(()=>p.testAspect({sample_aspect_ratio:'1005:1000'},{sample_aspect_ratio:'1:1'}),/aspect/i);
 assert.throws(()=>p.testAspect({sample_aspect_ratio:'4:3'},{sample_aspect_ratio:'1:1'}),/aspect/i);
});

test('missing source SAR uses the FFmpeg 1:1 default only when output geometry is unchanged',()=>{
 assert.doesNotThrow(()=>p.testAspect({width:1920,height:1040},{width:1920,height:1040,sample_aspect_ratio:'1:1'}));
 assert.doesNotThrow(()=>p.testAspect({width:1280,height:952},{width:1280,height:952,sample_aspect_ratio:'42721:42720'}));
 assert.throws(()=>p.testAspect({width:1920,height:1040},{width:1920,height:1040,sample_aspect_ratio:'1005:1000'}),/aspect/i);
 assert.throws(()=>p.testAspect({width:1920,height:1040},{width:1920,height:1040,sample_aspect_ratio:'4:3'}),/aspect/i);
 assert.throws(()=>p.testAspect({width:1920,height:1040},{width:1280,height:720,sample_aspect_ratio:'1:1'}),/aspect/i);
});

test('source field-order tags are not reused as output metadata after the full source scan',()=>{
 const taggedInterlaced={sample_aspect_ratio:'1:1',field_order:'tb'};
 assert.doesNotThrow(()=>p.testAspect(taggedInterlaced,taggedInterlaced,false));
 assert.throws(()=>p.testAspect(taggedInterlaced,{sample_aspect_ratio:'1:1',field_order:'tb'}),/interlaced/i);
});

test('ambiguous field order and unknown source aspect ratio are held',()=>{
  assert.throws(()=>p.testVideoGuard({codec_name:'h264',pix_fmt:'yuv420p',field_order:'unknown'}),/field order/i);
  assert.doesNotThrow(()=>p.testVideoGuard({codec_name:'av1',pix_fmt:'yuv420p',field_order:'unknown'}));
  assert.throws(()=>p.testAspect({sample_aspect_ratio:'N/A'},{sample_aspect_ratio:'1:1'}),/aspect/i);
});
test('missing SAR and MediaInfo square-pixel helpers classify aspect metadata consistently',()=>{
  assert.equal(typeof p.testMissingSar,'function');
  assert.equal(typeof p.testSquareMediaInfoPar,'function');
  for(const missing of [undefined,null,'','N/A','unknown','unspecified','0:0','0:1']) assert.equal(p.testMissingSar(missing),true);
  for(const present of ['1:1','4:3','16:9']) assert.equal(p.testMissingSar(present),false);
  for(const square of ['1','1.0','1.000']) assert.equal(p.testSquareMediaInfoPar({PixelAspectRatio:square}),true);
  for(const nonsquare of [undefined,'','1.333','0.999']) assert.equal(p.testSquareMediaInfoPar({PixelAspectRatio:nonsquare}),false);
});


const pqVideo={codec_name:'hevc',color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv'};
const plainInfo={HDR_Format:'SMPTE ST 2086',HDR_Format_Compatibility:'HDR10'};
const pqScan={frames:100,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0};
const dvConfig={side_data_type:'DOVI configuration record',dv_profile:8,dv_bl_signal_compatibility_id:1,bl_present_flag:1,rpu_present_flag:1,el_present_flag:0};

test('identifies static HDR10 and a compatible Dolby Vision base layer',()=>{
 assert.equal(typeof p.testHdrRoute,'function','HDR and Dolby routing missing');
 assert.equal(p.testHdrRoute(pqVideo,plainInfo,pqScan),'hdr10');
 assert.equal(p.testHdrRoute({...pqVideo,side_data_list:[dvConfig]}, {HDR_Format:'Dolby Vision / SMPTE ST 2086',HDR_Format_Compatibility:'HDR10 / HDR10'}, {...pqScan,dovi:100}),'dovi81_hdr10');
});

test('rejects Dolby profiles or signal conflicts without an HDR10-compatible base',()=>{
 assert.equal(typeof p.testHdrRoute,'function');
 const route=side=>p.testHdrRoute({...pqVideo,side_data_list:[side]}, {HDR_Format:'Dolby Vision'}, {...pqScan,dovi:100});
 assert.throws(()=>route({...dvConfig,dv_profile:5,dv_bl_signal_compatibility_id:0}),/Dolby/i);
 assert.throws(()=>route({...dvConfig,dv_bl_signal_compatibility_id:4}),/Dolby/i);
 assert.throws(()=>route({...dvConfig,el_present_flag:1}),/Dolby/i);
 assert.throws(()=>p.testHdrRoute({...pqVideo,color_transfer:'bt709',side_data_list:[dvConfig]}, {HDR_Format:'Dolby Vision'}, {...pqScan,dovi:100}),/color/i);
});

test('rejects hidden Dolby Vision and interlaced HDR',()=>{
 assert.equal(typeof p.testHdrRoute,'function');
 assert.throws(()=>p.testHdrRoute(pqVideo,plainInfo,{...pqScan,dovi:3}),/Dolby/i);
 assert.equal(p.testHdrRoute(pqVideo,{HDR_Format:'HDR10+ / SMPTE ST 2086'},{...pqScan,hdr10plus:2}),'hdr10plus_hdr10');
 assert.throws(()=>p.testHdrRoute(pqVideo,plainInfo,{...pqScan,interlaced:1}),/interlac/i);
});

test('uses frame-level HDR10 mastering and light metadata when stream metadata is absent',()=>{
 assert.equal(typeof p.testMergeHdr,'function');
 const mastering={side_data_type:'Mastering display metadata',red_x:'17/25'};
 const light={side_data_type:'Content light level metadata',max_content:1000,max_average:250};
 assert.deepEqual(p.testMergeHdr(pqVideo,[{side_data_list:[mastering,light]}]).side_data_list,[mastering,light]);
 assert.throws(()=>p.testMergeHdr(pqVideo,[{side_data_list:[mastering]}]),/metadata/i);
});


test('the frame scanner detects hidden HDR metadata and interlaced frames',()=>{
 assert.equal(typeof p.testRecordFrame,'function');
 const scan={frames:0,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0};
 p.testRecordFrame('interlaced_frame=0|side_data_type=Dolby Vision RPU Data',scan);
 p.testRecordFrame('interlaced_frame=1|side_data_type=HDR Dynamic Metadata SMPTE2094-40 (HDR10+)',scan);
 assert.deepEqual(scan,{frames:2,interlaced:1,dovi:1,hdr10plus:1,otherDynamic:0});
});

test('frame inspection uses real ffprobe output and counts decoded frames',async()=>{
 assert.equal(typeof p.testScanFrames,'function');
 const child=require('node:child_process'),os=require('node:os');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v5-frames-')),file=path.join(dir,'test.mkv');
 try {
   child.execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=12:duration=2','-c:v','libx264','-y',file],{stdio:'ignore'});
   assert.deepEqual(await p.testScanFrames('ffprobe',file,0,{scanMode:'full'}),{frames:24,interlaced:0,dovi:0,hdr10plus:0,hdrVivid:0,otherDynamic:0});
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('frame scanning reports progress when its expected frame count is known',async()=>{
 assert.equal(typeof p.testScanFrames,'function');
 const child=require('node:child_process'),os=require('node:os');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v12-frame-progress-')),file=path.join(dir,'test.mkv');
 try {
  child.execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=12:duration=2','-c:v','libx264','-y',file],{stdio:'ignore'});
  const updates=[];
  const scan=await p.testScanFrames('ffprobe',file,0,{expectedFrames:24,onProgress:(frames,total,complete,fps)=>updates.push({frames,total,complete,fps})});
  assert.equal(scan.frames,24);
  assert.ok(updates.length>=2,'scan should report during the scan and on completion');
  assert.ok(updates.every(x=>x.total===24&&x.frames<=24));
  assert.equal(updates.at(-1).complete,true);
  assert.equal(updates.at(-1).frames,24);
  assert.ok(Number.isFinite(updates.at(-1).fps)&&updates.at(-1).fps>0,'precheck scan should report measured frames per second');
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('full frame scan at non-integer frame rate detects a frame loss near the end',async()=>{
 assert.equal(typeof p.testScanFrames,'function');
 const child=require('node:child_process'),os=require('node:os');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v15-full-timeline-'));
 const file=path.join(dir,'long-gop-source.mkv'),damaged=path.join(dir,'one-frame-missing-near-end.mkv');
 try {
  child.execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=24000/1001:duration=60','-an','-c:v','libx264','-preset','ultrafast','-g','240','-keyint_min','240','-sc_threshold','0','-y',file],{stdio:'ignore'});
  child.execFileSync('ffmpeg',['-v','error','-i',file,'-vf','select=not(eq(n\\,1000))','-fps_mode','passthrough','-an','-c:v','libx264','-preset','ultrafast','-y',damaged],{stdio:'ignore'});
  const source=await p.testScanFrames('ffprobe',file,0,{timestamps:true,sampleWindows:[{start:0,duration:5},{start:30,duration:5},{start:55,duration:5}]});
  const output=await p.testScanFrames('ffprobe',damaged,0,{timestamps:true});
  assert.equal(source.frames,source.timestamps.length);
  assert.ok(source.frames>1400);
  assert.ok(source.timestamps.at(-1)-source.timestamps[0]>58,'scan must reach the tail beyond sampled windows');
  assert.equal(source.sampleWindows,undefined);
  assert.throws(()=>p.testCompareTimes(source,output),/frame count differs|timestamp/i);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('postcheck decode progress derives FPS from FFmpeg frame deltas when fps is zero',async()=>{
 const script=`console.log('frame=100\\nout_time_us=1000000\\nfps=0\\nprogress=continue');setTimeout(()=>{console.log('frame=140\\nout_time_us=2000000\\nfps=0\\nprogress=continue');process.exit(0)},350)`;
 const updates=[];
 await p.testProcess(process.execPath,['-e',script],null,(timeUs,fps)=>updates.push({timeUs,fps}));
 assert.ok(updates.some(update=>Number.isFinite(update.fps)&&update.fps>0),'postcheck decode should report measured frames per second');
});


test('Dolby Level 6 supplies only actual valid light metadata',()=>{
 assert.equal(typeof p.testL6,'function');
 const block={max_display_mastering_luminance:1000,min_display_mastering_luminance:1,max_content_light_level:992,max_frame_average_light_level:362};
 assert.deepEqual(p.testL6({vdr_dm_data:{cmv29_metadata:{ext_metadata_blocks:[{Level6:block}]}}}),{max_content:992,max_average:362,max_luminance:1000,min_luminance:0.0001});
 assert.deepEqual(p.testL6({vdr_dm_data:{cmv29_metadata:{ext_metadata_blocks:[{Level6:{...block,max_content_light_level:0,max_frame_average_light_level:0}}]}}}),{max_content:0,max_average:0,max_luminance:1000,min_luminance:0.0001});
 assert.throws(()=>p.testL6({vdr_dm_data:{}}),/level 6/i);
 assert.throws(()=>p.testL6({vdr_dm_data:{cmv29_metadata:{ext_metadata_blocks:[{Level6:{...block,max_content_light_level:0}}]}}}),/level 6/i);
});

test('V5 recognizes both its own and the completed V4 output markers',()=>{
 assert.equal(p.testDone('av1',{'ENCODED_BY':'ArcAV1_QSV_V4'}),true);
 assert.equal(p.testDone('av1',{'ENCODED_BY':'ArcAV1_QSV_V5'}),true);
});

test('V15 treats V14 and V15 marked AV1 files as already processed',()=>{
 assert.equal(p.testDone('av1',{ENCODED_BY:'ArcAV1_QSV_V14'}),true);
 assert.equal(p.testDone('av1',{ENCODED_BY:'ArcAV1_QSV_V15'}),true);
 assert.equal(p.testDone('av1',{ENCODED_BY:'ArcAV1_SVTAV1_HDRFallback_V15'}),true);
 assert.equal(p.testDone('h264',{ENCODED_BY:'ArcAV1_QSV_V14'}),false);
});

test('HDR10 output may not retain a Dolby Vision configuration',()=>{
 const md={side_data_type:'Mastering display metadata',red_x:'17/25',red_y:'8/25',green_x:'53/200',green_y:'69/100',blue_x:'3/20',blue_y:'3/50',white_point_x:'3127/10000',white_point_y:'329/1000',min_luminance:'1/200',max_luminance:'1000/1'};
 const cll={side_data_type:'Content light level metadata',max_content:1000,max_average:250};
 const v={...pqVideo,side_data_list:[md,cll]};
 assert.throws(()=>p.testHdr(v,{...v,side_data_list:[md,cll,dvConfig]}),/Dolby/i);
});

test('frame scanning recognizes HDR Vivid CUVA 005.1 dynamic metadata separately from unsupported formats',()=>{
 const scan={frames:0,interlaced:0,dovi:0,hdr10plus:0,hdrVivid:0,otherDynamic:0};
 p.testRecordFrame('interlaced_frame=0|side_data_type=HDR Dynamic Metadata CUVA 005.1 2021 (Vivid)',scan);
 assert.equal(scan.hdrVivid,1);
 assert.equal(scan.otherDynamic,0);
});

test('frame scanner flags changing mastering metadata across the source',()=>{
 const scan={frames:0,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,staticInfo:{mastering:null,light:null,conflict:false}};
 const md=x=>`interlaced_frame=0|side_datum/mastering_display_metadata:side_data_type=Mastering display metadata|side_datum/mastering_display_metadata:red_x=${x}|side_datum/mastering_display_metadata:red_y=8/25|side_datum/mastering_display_metadata:green_x=53/200|side_datum/mastering_display_metadata:green_y=69/100|side_datum/mastering_display_metadata:blue_x=3/20|side_datum/mastering_display_metadata:blue_y=3/50|side_datum/mastering_display_metadata:white_point_x=3127/10000|side_datum/mastering_display_metadata:white_point_y=329/1000|side_datum/mastering_display_metadata:min_luminance=1/200|side_datum/mastering_display_metadata:max_luminance=1000/1`;
 p.testRecordFrame(md('17/25'),scan);p.testRecordFrame(md('16/25'),scan);
 assert.equal(scan.staticInfo.conflict,true);
});

test('HDR10 validation must retain the limited color range',()=>{
 const md={side_data_type:'Mastering display metadata',red_x:'17/25',red_y:'8/25',green_x:'53/200',green_y:'69/100',blue_x:'3/20',blue_y:'3/50',white_point_x:'3127/10000',white_point_y:'329/1000',min_luminance:'1/200',max_luminance:'1000/1'};
 const cll={side_data_type:'Content light level metadata',max_content:1000,max_average:250};
 const source={...pqVideo,color_range:'tv',side_data_list:[md,cll]};
 assert.throws(()=>p.testHdr(source,{...source,color_range:'pc'}),/color/i);
});

test('Dolby Level 6 may supply truly absent content-light metadata',()=>{
 const mastering={side_data_type:'Mastering display metadata',red_x:'17/25'};
 const result=p.testMergeHdr(pqVideo,[{side_data_list:[mastering]}],{allowMissingLight:true});
 assert.equal(result.side_data_list[1].max_content,0);
});


test('video validation detects interior presentation timestamp changes',()=>{
 assert.equal(typeof p.testCompareTimes,'function');
 assert.doesNotThrow(()=>p.testCompareTimes({timestamps:[0,0.04,0.08]},{timestamps:[1,1.04,1.08]}));
 assert.throws(()=>p.testCompareTimes({timestamps:[0,0.04,0.08]},{timestamps:[1,1.15,1.08]}),/timestamp/i);
});

test('selected audio track cannot drift by 300 milliseconds',async()=>{
 const child=require('node:child_process'),os=require('node:os');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v5-skew-')),src=path.join(dir,'src.mkv'),out=path.join(dir,'out.mkv');
 try {
  child.execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=24:duration=3','-f','lavfi','-i','sine=duration=3','-c:v','libx264','-c:a','aac','-y',src],{stdio:'ignore'});
  child.execFileSync('ffmpeg',['-v','error','-i',src,'-itsoffset','0.3','-i',src,'-map','0:v','-map','1:a','-c','copy','-y',out],{stdio:'ignore'});
  await assert.rejects(()=>p.testValidate('ffprobe',src,out,{codec:'h264',audio:1,subtitle:0,sourceVideoIndex:0,audioIndices:[1],subtitleIndices:[]}),/audio.*timeline/i);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});


test('plain HLG HDR remains HLG after encoding',()=>{
 const hlg={...pqVideo,color_transfer:'arib-std-b67'};
 assert.equal(p.testHdrRoute(hlg,{HDR_Format:'HLG'},pqScan),'hlg');
 assert.equal(typeof p.testHlg,'function');
 assert.doesNotThrow(()=>p.testHlg(hlg,{...hlg}));
 assert.throws(()=>p.testHlg(hlg,{...hlg,color_transfer:'smpte2084'}),/color/i);
});


test('timeline process accepts zero exit with benign stderr and returns the diagnostic separately',async()=>{
 assert.equal(typeof p.testProcess,'function');
 let diagnostic='';
 await assert.doesNotReject(()=>p.testProcess(process.execPath,['-e','process.stderr.write("harmless decoder note")'],null,null,value=>diagnostic=value));
 assert.match(diagnostic,/harmless decoder note/);
});

test('timeline process still rejects nonzero exit and timeout statuses',async()=>{
 await assert.rejects(()=>p.testProcess(process.execPath,['-e','process.stderr.write("tool error");process.exit(3)']),/failed \(3\).*tool error/i);
 await assert.rejects(()=>p.testProcess(process.execPath,['-e','setInterval(()=>{},1000)'],null,null,null,30),/timed out/i);
});

test('long media scans use an idle timeout that resets on process output',async()=>{
 await assert.rejects(()=>p.testProcess(process.execPath,['-e','setTimeout(()=>{},700)'],null,null,null,1000,250),/timed out.*no process output/i);
 const script='process.stdout.write("i");let timer=setInterval(()=>process.stdout.write("s"),100);setTimeout(()=>{clearInterval(timer);process.exit(0)},700)';
 await assert.doesNotReject(()=>p.testProcess(process.execPath,['-e',script],null,null,null,1000,250));
});

test('full source scan classifies known H264 NAL corruption despite zero exit',async()=>{
 const os=require('node:os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'v15-nal-diagnostic-'));
 const ffprobe=path.join(dir,'ffprobe-stub'),media=path.join(dir,'source.mkv');
 try {
  fs.writeFileSync(media,'fixture');
  fs.writeFileSync(ffprobe,'#!/usr/bin/env node\nprocess.stdout.write("frame|best_effort_timestamp_time=0|interlaced_frame=0\\n");\nprocess.stderr.write("[h264] Invalid NAL unit size (999 > 8)\\n");\n');
  fs.chmodSync(ffprobe,0o755);
  await assert.rejects(()=>p.testScanFrames(ffprobe,media,0,{scanMode:'full',scanRole:'source'}),/Source media corruption.*Invalid NAL unit size/i);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('full source scan accepts benign stderr when frames are valid',async()=>{
 const os=require('node:os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'v15-benign-diagnostic-'));
 const ffprobe=path.join(dir,'ffprobe-stub'),media=path.join(dir,'source.mkv');
 try {
  fs.writeFileSync(media,'fixture');
  fs.writeFileSync(ffprobe,'#!/usr/bin/env node\nprocess.stdout.write("frame|best_effort_timestamp_time=0|interlaced_frame=0\\n");\nprocess.stderr.write("[matroska] non-fatal metadata note\\n");\n');
  fs.chmodSync(ffprobe,0o755);
  const scan=await p.testScanFrames(ffprobe,media,0,{scanMode:'full'});
  assert.equal(scan.frames,1);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});


test('SDR stream tags cannot hide HDR mastering data in decoded frames',()=>{
 assert.equal(typeof p.testSdrSignal,'function');
 const scan={frames:2,dovi:0,hdr10plus:0,otherDynamic:0,staticInfo:{mastering:null,light:null,conflict:false}};
 assert.equal(p.testSdrSignal('sdr',scan),true);
 assert.equal(p.testSdrSignal('sdr',{...scan,staticInfo:{...scan.staticInfo,mastering:{side_data_type:'Mastering display metadata'}}}),false);
 assert.equal(p.testSdrSignal('sdr',{...scan,staticInfo:{...scan.staticInfo,conflict:true}}),false);
});

test('HLG does not discard stream-level HDR mastering metadata',()=>{
 const hlg={...pqVideo,color_transfer:'arib-std-b67'};
 const unexpected={side_data_type:'Mastering display metadata'};
 assert.throws(()=>p.testHlg({...hlg,side_data_list:[unexpected]},hlg),/metadata/i);
 assert.throws(()=>p.testHlg(hlg,{...hlg,side_data_list:[unexpected]}),/metadata/i);
});

test('conflicting duplicate mastering blocks cannot overwrite each other',()=>{
 const scan={frames:0,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,staticInfo:{mastering:null,light:null,conflict:false}};
 const md='side_datum/mastering_display_metadata:side_data_type=Mastering display metadata|side_datum/mastering_display_metadata:red_x=17/25|side_datum/mastering_display_metadata:red_y=8/25|side_datum/mastering_display_metadata:green_x=53/200|side_datum/mastering_display_metadata:green_y=69/100|side_datum/mastering_display_metadata:blue_x=3/20|side_datum/mastering_display_metadata:blue_y=3/50|side_datum/mastering_display_metadata:white_point_x=3127/10000|side_datum/mastering_display_metadata:white_point_y=329/1000|side_datum/mastering_display_metadata:min_luminance=1/200|side_datum/mastering_display_metadata:max_luminance=1000/1';
 p.testRecordFrame('interlaced_frame=0|'+md+'|'+md.replace('17/25','16/25'),scan);
 assert.equal(scan.staticInfo.conflict,true);
});

test('duplicate static HDR metadata on one stream is rejected',()=>{
 const mastering={side_data_type:'Mastering display metadata',red_x:'17/25'};
 const light={side_data_type:'Content light level metadata',max_content:1000,max_average:250};
 assert.throws(()=>p.testMergeHdr({...pqVideo,side_data_list:[mastering,{...mastering,red_x:'16/25'},light]},[]),/duplicate/i);
});

test('per-frame color signaling cannot conflict with stream signaling',()=>{
 const scan={frames:0,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,colorInfo:{expected:pqVideo,conflict:false}};
 p.testRecordFrame('interlaced_frame=0|color_range=tv|color_transfer=smpte2084|color_primaries=bt2020|color_space=bt2020nc',scan);
 assert.equal(scan.colorInfo.conflict,false);
 p.testRecordFrame('interlaced_frame=0|color_range=pc|color_transfer=smpte2084|color_primaries=bt2020|color_space=bt2020nc',scan);
 assert.equal(scan.colorInfo.conflict,true);
});


test('Dolby light-level fallback requires consistent Level 6 values for all exported frames',()=>{
 assert.equal(typeof p.testL6Rows,'function');
 const header='frame,max_display_mastering_luminance,min_display_mastering_luminance,max_content_light_level,max_frame_average_light_level';
 assert.deepEqual(p.testL6Rows([header,'0,1000,1,992,362','1,1000,1,992,362'],2),{max_content:992,max_average:362,max_luminance:1000,min_luminance:0.0001});
 assert.throws(()=>p.testL6Rows([header,'0,1000,1,992,362','1,1000,1,1200,362'],2),/level 6/i);
 assert.throws(()=>p.testL6Rows([header,'0,1000,1,992,362'],2),/level 6/i);
});


test('Dolby Level 6 fallback agrees with the HDR10 mastering data',async()=>{
 const md={side_data_type:'Mastering display metadata',red_x:'17/25',red_y:'8/25',green_x:'53/200',green_y:'69/100',blue_x:'3/20',blue_y:'3/50',white_point_x:'3127/10000',white_point_y:'329/1000',min_luminance:'1/10000',max_luminance:'1000/1'};
 const cll={side_data_type:'Content light level metadata',max_content:0,max_average:0};
 const v={...pqVideo,side_data_list:[md,cll]};
 const l6={max_content:992,max_average:362,max_luminance:1000,min_luminance:0.0001};
 const result=await p.testResolveLight(v,'dovi81_hdr10',async()=>l6);
 assert.equal(result.override,'992,362');
 assert.deepEqual(result.metadata.side_data_list[1],{side_data_type:'Content light level metadata',max_content:992,max_average:362});
 const conflict=await p.testResolveLight(v,'dovi81_hdr10',async()=>({...l6,max_luminance:4000}));
 assert.equal(conflict.override,null);
 assert.deepEqual(conflict.metadata.side_data_list,[md]);
 assert.match(conflict.warning,/4000.*1000|1000.*4000/);
 assert.match(conflict.warning,/992,362/);
 let level6Calls=0;
 const hdr10MissingStatic=await p.testResolveLight(v,'hdr10',async()=>{level6Calls++;return l6;});
 assert.equal(level6Calls,0,'ordinary HDR10 must not borrow Dolby Level 6 metadata');
 assert.equal(hdr10MissingStatic.metadata.side_data_list.some(x=>x.side_data_type==='Content light level metadata'),false,'missing HDR10 light metadata must stay unspecified');
});

test('Dolby Level 6 zero light values stay unspecified while valid mastering metadata is preserved',async()=>{
 const md={side_data_type:'Mastering display metadata',red_x:'17/25',red_y:'8/25',green_x:'53/200',green_y:'69/100',blue_x:'3/20',blue_y:'3/50',white_point_x:'3127/10000',white_point_y:'329/1000',min_luminance:'1/10000',max_luminance:'1000/1'};
 const cll={side_data_type:'Content light level metadata',max_content:0,max_average:0};
 const source={...pqVideo,side_data_list:[md,cll]};
 const unknown={max_content:0,max_average:0,max_luminance:1000,min_luminance:0.0001};
 const resolved=await p.testResolveLight(source,'dovi7_hdr10',async()=>unknown);
 assert.equal(resolved.override,null);
 assert.deepEqual(resolved.metadata.side_data_list,[md]);
 assert.doesNotThrow(()=>p.testHdr(resolved.metadata,{...resolved.metadata,side_data_list:[md]}));
 assert.throws(()=>p.testHdr(resolved.metadata,{...resolved.metadata,side_data_list:[md,{side_data_type:'Content light level metadata',max_content:500,max_average:200}]}),/added without source data/i);
 await assert.rejects(()=>p.testResolveLight({...source,side_data_list:[md,{...cll,max_content:100}]},'dovi7_hdr10',async()=>unknown),/light metadata is invalid/i);
});

test('Skyfall QSV sample mastering data validates when unknown CLL is removed',()=>{
 const sourceMaster={side_data_type:'Mastering display metadata',red_x:'34000/50000',red_y:'16000/50000',green_x:'13250/50000',green_y:'34500/50000',blue_x:'7500/50000',blue_y:'3000/50000',white_point_x:'15635/50000',white_point_y:'16450/50000',min_luminance:'1/10000',max_luminance:'10000000/10000'};
 const outputMaster={side_data_type:'Mastering display metadata',red_x:'44564/65536',red_y:'20972/65536',green_x:'17367/65536',green_y:'45220/65536',blue_x:'9830/65536',blue_y:'3932/65536',white_point_x:'20493/65536',white_point_y:'21561/65536',min_luminance:'2/16384',max_luminance:'256000/256'};
 const source={...pqVideo,side_data_list:[sourceMaster]};
 const output={...pqVideo,side_data_list:[outputMaster]};
 assert.doesNotThrow(()=>p.testHdr(source,output));
 const requirements=p.testHdrFrameRequirements(source);
 assert.deepEqual(requirements,{requireLight:false,requireMastering:true});
 assert.doesNotThrow(()=>p.testHdrStatic(source,{staticInfo:{mastering:outputMaster,light:null,conflict:false}},requirements.requireLight,requirements.requireMastering));
});

test('Dolby output frame checks require only static metadata present in the verified source',()=>{
 assert.equal(typeof p.testHdrFrameRequirements,'function');
 const md={side_data_type:'Mastering display metadata'};
 const cll={side_data_type:'Content light level metadata'};
 assert.deepEqual(p.testHdrFrameRequirements({side_data_list:[md]}),{requireLight:false,requireMastering:true});
 assert.deepEqual(p.testHdrFrameRequirements({side_data_list:[md,cll]}),{requireLight:true,requireMastering:true});
 assert.deepEqual(p.testHdrFrameRequirements({side_data_list:[]},true),{requireLight:false,requireMastering:false});
});

test('HDR encode removes content-light side data only when the source has no verified value',()=>{
 assert.equal(typeof p.testVideoFilter,'function');
 assert.equal(p.testVideoFilter('format=p010le',{removeHdr10Plus:true,removeContentLight:true}),'sidedata=mode=delete:type=DYNAMIC_HDR_PLUS,sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL,format=p010le');
 assert.equal(p.testVideoFilter('',{removeContentLight:true}),'sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL');
 assert.equal(p.testVideoFilter('',{removeContentLight:false}),'');
 assert.equal(typeof p.testVideoEncodeFilter,'function');
 assert.equal(p.testVideoEncodeFilter({hdrClass:'sdr',is10Bit:false,useHybrid:false,useSoftwareFallback:false}),'hwmap=derive_device=vaapi:reverse=1,scale_vaapi=format=p010,hwmap=derive_device=qsv');
 assert.equal(p.testVideoEncodeFilter({hdrClass:'hdr10',is10Bit:true,useHybrid:false,useSoftwareFallback:false,removeContentLight:true}),'sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL');
 assert.equal(p.testVideoEncodeFilter({hdrClass:'hdr10',is10Bit:true,useHybrid:false,useSoftwareFallback:false,removeContentLight:false}),'');
 assert.equal(p.testVideoEncodeFilter({hdrClass:'hdr10plus_hdr10',is10Bit:true,useHybrid:true,useSoftwareFallback:false,normalizeProgressiveFieldOrder:true,removeHdr10Plus:true}),'setfield=mode=prog,sidedata=mode=delete:type=DYNAMIC_HDR_PLUS,format=p010le');
 assert.equal(p.testVideoEncodeFilter({hdrClass:'hdr10',is10Bit:true,useHybrid:false,useSoftwareFallback:true,normalizeProgressiveFieldOrder:true}),'setfield=mode=prog,sidedata=mode=delete:type=DOVI_METADATA,format=yuv420p10le');
 assert.equal(p.testVideoEncodeFilter({hdrClass:'dovi5_hdr10',is10Bit:true,useHybrid:true,useSoftwareFallback:false}),'libplacebo=apply_dolbyvision=true:colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084:range=tv:tonemapping=clip:peak_detect=false:format=p010le,sidedata=mode=delete:type=DOVI_METADATA');
 const md={side_data_type:'Mastering display metadata',red_x:'17/25',red_y:'8/25',green_x:'53/200',green_y:'69/100',blue_x:'3/20',blue_y:'3/50',white_point_x:'3127/10000',white_point_y:'329/1000',min_luminance:'1/10000',max_luminance:'1000/1'};
 const requirements=p.testHdrFrameRequirements({side_data_list:[md]});
 assert.doesNotThrow(()=>p.testHdrStatic({side_data_list:[md]},{staticInfo:{mastering:md,light:null,conflict:false}},requirements.requireLight,requirements.requireMastering));
 assert.throws(()=>p.testHdrStatic({side_data_list:[md]},{staticInfo:{mastering:md,light:{max_content:1,max_average:1},conflict:false}},requirements.requireLight,requirements.requireMastering),/light metadata conflicts/i);
});


test('HDR10 rejects duplicate output stream mastering metadata',()=>{
 const md={side_data_type:'Mastering display metadata',red_x:'17/25',red_y:'8/25',green_x:'53/200',green_y:'69/100',blue_x:'3/20',blue_y:'3/50',white_point_x:'3127/10000',white_point_y:'329/1000',min_luminance:'1/200',max_luminance:'1000/1'};
 const cll={side_data_type:'Content light level metadata',max_content:1000,max_average:250};
 const v={...pqVideo,side_data_list:[md,cll]};
 assert.throws(()=>p.testHdr(v,{...v,side_data_list:[md,{...md,red_x:'1/3'},cll]}),/duplicate/i);
});

test('SDR fallback cannot hide a frame-level PQ transfer or changing signals',()=>{
 assert.equal(typeof p.testSdrTransfer,'function');
 const scan={frames:0,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,colorInfo:{expected:{},observed:{},conflict:false}};
 p.testRecordFrame('interlaced_frame=0|color_transfer=smpte2084',scan);
 assert.throws(()=>p.testSdrTransfer({}, {transfer_characteristics:'BT.709'},scan),/transfer/i);
 p.testRecordFrame('interlaced_frame=0|color_transfer=bt709',scan);
 assert.equal(scan.colorInfo.conflict,true);
});

test('stream-only dynamic HDR metadata cannot be discarded as HDR10 or SDR',()=>{
 const dynamic={side_data_type:'HDR Dynamic Metadata CUVA 005.1 2021 (Vivid)'};
 assert.throws(()=>p.testHdrRoute({...pqVideo,side_data_list:[dynamic]},plainInfo,pqScan),/dynamic/i);
 const sdr={color_transfer:'bt709',side_data_list:[dynamic]};
 assert.equal(p.testClassify(sdr,{}),'unsupported');
});

test('HDR10 and HLG output reject stream-only HDR Vivid metadata',()=>{
 const dynamic={side_data_type:'HDR Dynamic Metadata CUVA 005.1 2021 (Vivid)'};
 const hlg={...pqVideo,color_transfer:'arib-std-b67'};
 assert.throws(()=>p.testHlg(hlg,{...hlg,side_data_list:[dynamic]}),/metadata/i);
});


test('HDR10 Plus requires detected frames and SL-HDR cannot bypass rejection',()=>{
 assert.throws(()=>p.testHdrRoute(pqVideo,{HDR_Format:'HDR10 Plus / SMPTE ST 2086'},pqScan),/dynamic|HDR10/i);
 assert.equal(p.testHdrRoute(pqVideo,{HDR_Format:'HDR10 Plus / SMPTE ST 2086'},{...pqScan,hdr10plus:2}),'hdr10plus_hdr10');
 const scan={frames:0,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0};
 p.testRecordFrame('interlaced_frame=0|side_data_type=Dynamic HDR SL-HDR metadata',scan);
 assert.equal(scan.otherDynamic,1);
});

test('the effective SDR source transfer and known frame colors must survive output',()=>{
 assert.equal(typeof p.testSdrSource,'function');
 const scan={colorInfo:{observed:{color_primaries:'bt709',color_range:'tv'}}};
 const source=p.testSdrSource({}, {transfer_characteristics:'BT.709'},scan);
 assert.equal(source.color_transfer,'bt709');assert.equal(source.color_primaries,'bt709');assert.equal(source.color_range,'tv');
 assert.throws(()=>p.testColor(source,{color_transfer:'smpte2084',color_primaries:'bt709',color_range:'tv'}),/color/i);
});

test('V6 output markers are recognized without re-encoding V5 outputs',()=>{assert.equal(p.testDone('av1',{ENCODED_BY:'ArcAV1_QSV_V5'}),true);assert.equal(p.testDone('av1',{ENCODED_BY:'ArcAV1_QSV_V6'}),true);});


test('HDR10+ fallback requires a verified base and rejects hybrid or other dynamic HDR',()=>{
 const h={HDR_Format:'SMPTE ST 2094 App 4 / SMPTE ST 2086',HDR_Format_Compatibility:'HDR10+'};
 assert.equal(p.testHdrRoute(pqVideo,h,{...pqScan,hdr10plus:2}),'hdr10plus_hdr10');
 assert.throws(()=>p.testHdrRoute({...pqVideo,color_transfer:'bt709'},h,{...pqScan,hdr10plus:2}),/color|HDR10/i);
 assert.throws(()=>p.testHdrRoute({...pqVideo,side_data_list:[dvConfig]},h,{...pqScan,hdr10plus:2,dovi:2}),/hybrid|Dolby/i);
 assert.throws(()=>p.testHdrRoute(pqVideo,{HDR_Format:'HDR10+ / HDR Vivid'}, {...pqScan,hdr10plus:2,otherDynamic:2}),/dynamic/i);
});


test('untagged video can encode without assigning missing color metadata',()=>{
 assert.equal(typeof p.testUntagged,'function');assert.equal(typeof p.testUntaggedOutput,'function');
 const v={codec_name:'hevc',color_range:'tv'},info={},scan={...pqScan,colorInfo:{observed:{color_range:'tv'}},staticInfo:{mastering:null,light:null,conflict:false}};
 assert.equal(p.testUntagged(v,info,scan),true);
 assert.doesNotThrow(()=>p.testUntaggedOutput(v,{codec_name:'av1',color_range:'tv'},scan));
 assert.doesNotThrow(()=>p.testUntaggedOutput(v,{codec_name:'av1',color_range:'tv',color_transfer:'reserved',color_primaries:'reserved'},{...scan,colorInfo:{observed:{color_range:'tv',color_transfer:'reserved',color_primaries:'reserved'}}}));
 assert.throws(()=>p.testUntaggedOutput(v,{codec_name:'av1',color_range:'tv',color_transfer:'bt709'},scan),/color/i);
 assert.throws(()=>p.testUntaggedOutput(v,{codec_name:'av1',color_range:'pc'},scan),/color/i);
});

test('untagged SDR YUV defaults to limited range while preserving known full range',()=>{
 assert.equal(typeof p.testUntaggedRange,'function');
 assert.equal(typeof p.testUntaggedRangeArgs,'function');
 const noRange={colorInfo:{observed:{}}};
 assert.equal(p.testUntaggedRange({pix_fmt:'yuv420p'},{},noRange),'tv');
 assert.equal(p.testUntaggedRange({pix_fmt:'p010le'},{},noRange),'tv');
 assert.equal(p.testUntaggedRange({pix_fmt:'yuvj444p'},{},noRange),'pc');
 assert.equal(p.testUntaggedRange({pix_fmt:'yuv420p',color_range:'pc'},{},noRange),'pc');
 assert.equal(p.testUntaggedRange({pix_fmt:'yuv420p'},{},{colorInfo:{observed:{color_range:'pc'}}}),'pc');
 assert.equal(p.testUntaggedRange({pix_fmt:'yuv420p'}, {colour_range:'Full'},noRange),'pc');
 assert.equal(p.testUntaggedRange({pix_fmt:'yuv420p',color_range:'tv'},{},{colorInfo:{observed:{color_range:'pc'}}}),null);
 assert.equal(p.testUntaggedRange({pix_fmt:'yuv420p',color_range:'mystery'},{},noRange),null);
 assert.equal(p.testUntaggedRange({pix_fmt:'rgb24'},{},noRange),null);
 assert.deepEqual(p.testUntaggedRangeArgs('untagged',{color_range:'tv'}),['-color_range','tv']);
 assert.deepEqual(p.testUntaggedRangeArgs('untagged',{color_range:'pc'}),['-color_range','pc']);
 assert.deepEqual(p.testUntaggedRangeArgs('sdr',{color_range:'tv'}),[]);
 const expected={codec_name:'hevc',pix_fmt:'yuv420p',color_range:p.testUntaggedRange({pix_fmt:'yuv420p'},{},noRange)};
 assert.doesNotThrow(()=>p.testUntaggedOutput(expected,{codec_name:'av1',color_range:'tv'},noRange));
 assert.throws(()=>p.testUntaggedOutput(expected,{codec_name:'av1',color_range:'pc'},noRange),/range/i);
});

test('untagged routing refuses hidden or contradictory HDR and known frame colors',()=>{
 assert.equal(typeof p.testUntagged,'function');
 const v={codec_name:'hevc',color_range:'tv'},scan={...pqScan,colorInfo:{observed:{color_range:'tv'}},staticInfo:{mastering:null,light:null,conflict:false}};
 assert.equal(p.testUntagged(v,{}, {...scan,dovi:1}),false);
 assert.equal(p.testUntagged(v,{}, {...scan,hdr10plus:1}),false);
 assert.equal(p.testUntagged(v,{}, {...scan,staticInfo:{...scan.staticInfo,mastering:{}}}),false);
 assert.equal(p.testUntagged(v,{}, {...scan,colorInfo:{observed:{color_transfer:'smpte2084'}}}),false);
 assert.equal(p.testUntagged(v,{HDR_Format:'Dolby Vision'},scan),false);
});


test('Dolby Vision 8.4 stays held until a genuine HLG-base input is verified',()=>{
 const hlg={...pqVideo,color_transfer:'arib-std-b67',side_data_list:[{...dvConfig,dv_bl_signal_compatibility_id:4}]};
 const info={HDR_Format:'Dolby Vision',HDR_Format_Compatibility:'HLG'};
 assert.throws(()=>p.testHdrRoute(hlg,info,{...pqScan,dovi:100}),/Profile 8\.4.*unverified/i);
});

test('free-space MB conversion uses available blocks and block size exactly once',()=>{
 assert.equal(typeof p.testFreeSpace,'function');
 const previous=fs.statfsSync;let optionsSeen;
 try {
  fs.statfsSync=(dir,options)=>{optionsSeen={dir,options};return {bavail:1024n*1024n,bsize:4096n};};
  assert.equal(p.testFreeSpace('/cache'),4096);
  assert.deepEqual(optionsSeen,{dir:'/cache',options:{bigint:true}});
  fs.statfsSync=()=>({bavail:-1n,bsize:4096n});
  assert.equal(p.testFreeSpace('/path/that/does/not/exist'),null);
 } finally {fs.statfsSync=previous;}
});

test('untagged classification rejects alternate MediaInfo HDR and Dolby fields',()=>{
 const v={codec_name:'hevc',color_range:'tv'},scan={...pqScan,colorInfo:{observed:{color_range:'tv'}},staticInfo:{mastering:null,light:null,conflict:false}};
 assert.equal(p.testUntagged(v,{HDR_Format_String:'Dolby Vision'},scan),false);
 assert.equal(p.testUntagged(v,{HDR_Format_Commercial:'HDR Vivid'},scan),false);
 assert.equal(p.testUntagged(v,{Encoded_Library_Settings:'no-hdr10 / no-dhdr10-opt'},scan),true);
});

test('HDR routing rejects MediaInfo colors that contradict the decoded stream',()=>{
 const scan={...pqScan,hdr10plus:2};
 assert.equal(p.testHdrRoute(pqVideo,{HDR_Format:'HDR10+',transfer_characteristics:'PQ',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},scan),'hdr10plus_hdr10');
 assert.throws(()=>p.testHdrRoute(pqVideo,{HDR_Format:'HDR10+',transfer_characteristics:'BT.709'},scan),/color/i);
 assert.throws(()=>p.testHdrRoute(pqVideo,{HDR_Format:'HDR10+',colour_primaries:'BT.709'},scan),/color/i);
 assert.throws(()=>p.testHdrRoute(pqVideo,{HDR_Format:'HDR10+',matrix_coefficients:'BT.709'},scan),/color/i);
 const hlg={...pqVideo,color_transfer:'arib-std-b67',side_data_list:[{...dvConfig,dv_bl_signal_compatibility_id:4}]};
 assert.throws(()=>p.testHdrRoute(hlg,{HDR_Format:'Dolby Vision',transfer_characteristics:'HLG',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'}, {...pqScan,dovi:100}),/Profile 8\.4.*unverified/i);
 assert.throws(()=>p.testHdrRoute(hlg,{HDR_Format:'Dolby Vision',transfer_characteristics:'PQ'}, {...pqScan,dovi:100}),/color/i);
});

test('untagged output cannot acquire a frame-only color range',()=>{
 const scan={colorInfo:{observed:{color_range:'tv'}}};
 assert.throws(()=>p.testUntaggedOutput({}, {}, scan),/range/i);
 assert.throws(()=>p.testUntaggedOutput({color_range:'tv'},{color_range:'tv'},{colorInfo:{observed:{color_range:'pc'}}}),/range/i);
});

test('untagged stream with consistent observed SDR frames routes to SDR without loosening isUntaggedVideo',()=>{
 assert.equal(typeof p.testUntaggedObservedSdr,'function');
 const v={codec_name:'h264',pix_fmt:'yuv420p'};
 const info={};
 const bt709Scan={...pqScan,colorInfo:{observed:{color_transfer:'bt709',color_primaries:'bt709',color_space:'bt709',color_range:'tv'}},staticInfo:{mastering:null,light:null,conflict:false}};
 assert.equal(p.testUntagged(v,info,bt709Scan),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,bt709Scan),true);
 const sdr=p.testSdrSource(v,info,bt709Scan);
 assert.equal(sdr.color_transfer,'bt709');
 assert.equal(sdr.color_primaries,'bt709');
 assert.equal(sdr.color_space,'bt709');
 assert.equal(sdr.color_range,'tv');
 // Rejects conflicts, HDR signals, BT.2020, stream/MediaInfo tags, or empty observed fields
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,colorInfo:{...bt709Scan.colorInfo,conflict:true}}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,dovi:1}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,hdr10plus:1}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,hdrVivid:1}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,otherDynamic:1}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,staticInfo:{mastering:{},light:null,conflict:false}}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,colorInfo:{observed:{color_transfer:'smpte2084',color_primaries:'bt709',color_space:'bt709',color_range:'tv'}}}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,colorInfo:{observed:{color_transfer:'arib-std-b67',color_primaries:'bt709',color_space:'bt709',color_range:'tv'}}}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,colorInfo:{observed:{color_transfer:'bt709',color_primaries:'bt2020',color_space:'bt709',color_range:'tv'}}}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,colorInfo:{observed:{color_transfer:'bt709',color_primaries:'bt709',color_space:'bt2020nc',color_range:'tv'}}}),false);
 assert.equal(p.testUntaggedObservedSdr(v,info,{...bt709Scan,colorInfo:{observed:{color_range:'tv'}}}),false);
 assert.equal(p.testUntaggedObservedSdr({...v,color_transfer:'bt709'},info,bt709Scan),false);
 assert.equal(p.testUntaggedObservedSdr(v,{HDR_Format:'SMPTE ST 2086'},bt709Scan),false);
 assert.equal(p.testUntaggedObservedSdr({...v,side_data_list:[{side_data_type:'DOVI configuration record'}]},info,bt709Scan),false);
});

test('Matroska EBML container truncation diagnostics classify as known video and audio corruption',()=>{
 const samples=[
  "[matroska,webm @ 0x5620be53b4c0] Length 6 indicated by an EBML number's first byte 0x05 at pos 179195938 (0xaae5022) exceeds max length 4.",
  "[matroska,webm @ 0x5620be53b4c0] Element at 0xace9bea ending at 0xaec6d2a exceeds containing master element ending at 0xad5a2c4"
 ];
 for (const line of samples) {
  assert.equal(p.testIsKnownVideoCorruptionDiagnostic(line),true);
  assert.equal(p.testIsKnownAudioCorruptionDiagnostic(line),true);
 }
 assert.equal(p.testIsKnownAudioCorruptionDiagnostic('Cannot allocate memory'),false);
});

test('Profile 7 Blu-ray with verified HDR10 base can fall back to static HDR10',()=>{
 const v={...pqVideo,side_data_list:[{...dvConfig,dv_profile:7,el_present_flag:1,dv_bl_signal_compatibility_id:6}]};
 const i={HDR_Format:'Dolby Vision / SMPTE ST 2086',HDR_Format_Compatibility:'Blu-ray / HDR10',transfer_characteristics:'PQ',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'};
 assert.equal(p.testHdrRoute(v,i,{...pqScan,dovi:100}),'dovi7_hdr10');
 assert.throws(()=>p.testHdrRoute(v,{...i,HDR_Format_Compatibility:'Blu-ray'}, {...pqScan,dovi:100}),/HDR10|color/i);
 assert.throws(()=>p.testHdrRoute({...v,color_transfer:'bt709'},i,{...pqScan,dovi:100}),/color/i);
 assert.throws(()=>p.testHdrRoute({...v,side_data_list:[{...v.side_data_list[0],dv_bl_signal_compatibility_id:3}]},i,{...pqScan,dovi:100}),/Dolby|HDR10/i);
 assert.throws(()=>p.testHdrRoute({...v,side_data_list:[{...v.side_data_list[0],el_present_flag:0}]},i,{...pqScan,dovi:100}),/Dolby|HDR10/i);
 assert.throws(()=>p.testHdrRoute(v,i,{...pqScan,dovi:0}),/Dolby/i);
 assert.equal(p.testHdrRoute(v,{...i,HDR_Format:'Dolby Vision / HDR10+'},{...pqScan,dovi:100,hdr10plus:1}),'dovi7_hdr10plus_hdr10');
});

test('rejects the observed QSV mastering green-coordinate clamp',()=>{
 const mastering={side_data_type:'Mastering display metadata',red_x:'35400/50000',red_y:'14600/50000',green_x:'8500/50000',green_y:'39850/50000',blue_x:'6550/50000',blue_y:'2300/50000',white_point_x:'15635/50000',white_point_y:'16450/50000',min_luminance:'20/10000',max_luminance:'10000000/10000'};
 const light={side_data_type:'Content light level metadata',max_content:992,max_average:518};
 const source={...pqVideo,side_data_list:[mastering,light]};
 const output={...source,side_data_list:[{...mastering,green_y:'50000/65536'},light]};
 assert.throws(()=>p.testHdr(source,output),/metadata changed/i);
});

test('recognizes only the documented QSV AV1 HDR green-coordinate clamp for software fallback',()=>{
 const mastering={side_data_type:'Mastering display metadata',red_x:'35400/50000',red_y:'14600/50000',green_x:'8500/50000',green_y:'39850/50000',blue_x:'6550/50000',blue_y:'2300/50000',white_point_x:'15635/50000',white_point_y:'16450/50000',min_luminance:'20/10000',max_luminance:'10000000/10000'};
 const source={side_data_list:[mastering]},output={side_data_list:[{...mastering,green_y:'50000/65536'}]};
 assert.equal(typeof knownQsvHdrClamp,'function');
 assert.equal(knownQsvHdrClamp(source,output,'HDR mastering metadata conflicts with decoded frames'),true);
 assert.equal(knownQsvHdrClamp(source,output,'HDR light metadata conflicts with decoded frames'),false);
 assert.equal(knownQsvHdrClamp(source,{side_data_list:[{...mastering,green_y:'76000/100000'}]},'HDR mastering metadata conflicts with decoded frames'),false);
 assert.equal(knownQsvHdrClamp(source,{side_data_list:[{...mastering,green_y:'50000/65536',red_x:'1/2'}]},'HDR mastering metadata conflicts with decoded frames'),false);
 assert.throws(()=>p.testHdrStatic(source,{staticInfo:{conflict:false,mastering:{...mastering,green_y:'50000/65536'},light:{side_data_type:'Content light level metadata',max_content:992,max_average:518}}}),/identified Intel QSV AV1 green-y clamp/);
});

test('identifies source mastering coordinates in the known QSV clamp range for targeted retry',()=>{
 const mastering={side_data_type:'Mastering display metadata',green_y:'39850/50000'};
 assert.equal(typeof knownQsvHdrClampRisk,'function');
 assert.equal(knownQsvHdrClampRisk({side_data_list:[mastering]}),true);
 assert.equal(knownQsvHdrClampRisk({side_data_list:[{...mastering,green_y:'34500/50000'}]}),false);
 assert.equal(knownQsvHdrClampRisk({side_data_list:[{...mastering,green_y:'85000/100000'}]}),false);
 assert.equal(knownQsvHdrClampRisk({side_data_list:[]}),false);
});

test('software retry is allowed only for the exact QSV green-y clamp rejection',()=>{
 const mastering={side_data_type:'Mastering display metadata',green_y:'39850/50000'};
 const source={side_data_list:[mastering]};
 const clamp={validation:{outcome:'rejected',stage:'hdr_color',code:'validation_mismatch',message:'HDR mastering metadata conflicts with decoded frames (identified Intel QSV AV1 green-y clamp)'}};
 assert.equal(typeof knownQsvHdrClampRetry,'function');
 assert.equal(knownQsvHdrClampRetry(source,clamp),true);
 assert.equal(knownQsvHdrClampRetry({side_data_list:[{...mastering,green_y:'34500/50000'}]},clamp),false);
 assert.equal(knownQsvHdrClampRetry(source,{validation:{...clamp.validation,stage:'streams'}}),false);
 assert.equal(knownQsvHdrClampRetry(source,{validation:{...clamp.validation,outcome:'inconclusive'}}),false);
 assert.equal(knownQsvHdrClampRetry(source,{validation:{...clamp.validation,message:'HDR light metadata conflicts with decoded frames'}}),false);
});

test('validates QSV first and encodes and validates SVT only after the exact clamp rejection',async()=>{
 const source={side_data_list:[{side_data_type:'Mastering display metadata',green_y:'39850/50000'}]};
 const clamp=Object.assign(Error('HDR mastering metadata conflicts with decoded frames (identified Intel QSV AV1 green-y clamp)'),{validation:{outcome:'rejected',stage:'hdr_color',code:'validation_mismatch',message:'HDR mastering metadata conflicts with decoded frames (identified Intel QSV AV1 green-y clamp)'}});
 const calls=[];
 assert.equal(typeof qsvHdrFallbackRunner,'function');
 const result=await qsvHdrFallbackRunner({
  source,
  validateQsvCandidate:async()=>{calls.push('validate-qsv');throw clamp;},
  encodeSvtFallback:async()=>{calls.push('encode-svt');return 'candidate';},
  validateSvtCandidate:async candidate=>{calls.push(`validate-svt:${candidate}`);return 'passed';}
 });
 assert.deepEqual(calls,['validate-qsv','encode-svt','validate-svt:candidate']);
 assert.deepEqual(result,{encoder:'svt',candidate:'candidate',validation:'passed'});
});

test('generated flow runs the QSV candidate before wiring the exact HDR clamp retry',()=>{
 const qsvAttempt=engine.indexOf('await runFfmpeg(needsProactiveHybrid, false, softwareHdrFallback, false, initialMonotonicVideoTs)');
 const retry=engine.indexOf('validateQsvWithSvtHdrClampFallback({');
 const sourceGate=engine.indexOf('source:qsvHdrClampRetryEligible && !softwareHdrFallback ? hdrSource : null');
 const svtEncode=engine.indexOf('await runFfmpeg(needsProactiveHybrid,false,true)',retry);
 assert.ok(qsvAttempt>=0,'QSV encode attempt is missing');
 assert.ok(retry>qsvAttempt,'fallback validation must run after the first QSV attempt');
 assert.ok(sourceGate>retry,'only green-y HDR sources should be eligible for the fallback');
 assert.ok(svtEncode>sourceGate,'SVT fallback encode must be inside the guarded retry');
 assert.ok(engine.includes('validateSvtCandidate:async()=>await validateCandidate()'),'SVT fallback must pass through the complete candidate validation path');
});

test('Profile 7 may recover missing HDR content-light values from verified Level 6',async()=>{
 const mastering={side_data_type:'Mastering display metadata',red_x:'34000/50000',red_y:'16000/50000',green_x:'13250/50000',green_y:'34500/50000',blue_x:'7500/50000',blue_y:'3000/50000',white_point_x:'15635/50000',white_point_y:'16450/50000',min_luminance:'50/10000',max_luminance:'40000000/10000'};
 const src={...pqVideo,side_data_list:[mastering,{side_data_type:'Content light level metadata',max_content:0,max_average:0}]};
 const l6={max_content:992,max_average:120,max_luminance:4000,min_luminance:0.005};
 const resolved=await p.testResolveLight(src,'dovi7_hdr10',async()=>l6);
 assert.equal(resolved.override,'992,120');assert.equal(resolved.metadata.side_data_list[1].max_content,992);
 const conflict=await p.testResolveLight(src,'dovi7_hdr10',async()=>({...l6,max_luminance:1000}));
 assert.equal(conflict.override,null);
 assert.deepEqual(conflict.metadata.side_data_list,[mastering]);
 assert.match(conflict.warning,/4000.*1000|1000.*4000/);
});

test('Profile 7 fallback omits unavailable content-light data without comparing unused Level 6 mastering values',async()=>{
 const mastering={side_data_type:'Mastering display metadata',red_x:'34000/50000',red_y:'16000/50000',green_x:'13250/50000',green_y:'34500/50000',blue_x:'7500/50000',blue_y:'3000/50000',white_point_x:'15635/50000',white_point_y:'16450/50000',min_luminance:'1/10000',max_luminance:'10000000/10000'};
 const src={...pqVideo,side_data_list:[mastering,{side_data_type:'Content light level metadata',max_content:0,max_average:0}]};
 const unknown={max_content:0,max_average:0,max_luminance:4000,min_luminance:0.005};
 const resolved=await p.testResolveLight(src,'dovi7_hdr10',async()=>unknown);
 assert.equal(resolved.override,null);
 assert.deepEqual(resolved.metadata.side_data_list,[mastering]);
});

test('conflicting Dolby Level 6 luminance rejects when base mastering luminance is missing or partial source CLL is invalid',async()=>{
 const incompleteMd={side_data_type:'Mastering display metadata',red_x:'34000/50000'};
 const cllZero={side_data_type:'Content light level metadata',max_content:0,max_average:0};
 const l6={max_content:992,max_average:362,max_luminance:4000,min_luminance:0.005};
 await assert.rejects(()=>p.testResolveLight({...pqVideo,side_data_list:[incompleteMd,cllZero]},'dovi81_hdr10',async()=>l6),/mastering metadata is missing or invalid/i);
 const validMd={side_data_type:'Mastering display metadata',min_luminance:'50/10000',max_luminance:'1000/1'};
 await assert.rejects(()=>p.testResolveLight({...pqVideo,side_data_list:[validMd,{side_data_type:'Content light level metadata',max_content:100,max_average:0}]},'dovi81_hdr10',async()=>l6),/content-light metadata is invalid/i);
});

test('Dolby Vision Profile 5 is verified only with full-range 10-bit HEVC IPT-PQ signaling and per-frame RPUs',()=>{
 const p5Config={side_data_type:'DOVI configuration record',dv_profile:5,dv_level:6,rpu_present_flag:1,el_present_flag:0,bl_present_flag:1,dv_bl_signal_compatibility_id:0};
 const p5Video={codec_name:'hevc',pix_fmt:'yuv420p10le',color_range:'pc',side_data_list:[p5Config]};
 const p5Info={HDR_Format:'Dolby Vision',HDR_Format_Profile:'dvhe.05.06',HDR_Format_Compatibility:'IPT-PQ-c2',colour_range:'Full'};
 const p5Scan={frames:100,interlaced:0,dovi:100,hdr10plus:0,otherDynamic:0};
 assert.equal(p.testDolbyPreflight(p5Video,p5Info,'not_hybrid'),'dovi5_hdr10');
 assert.equal(p.testHdrRoute(p5Video,p5Info,p5Scan),'dovi5_hdr10');
 assert.throws(()=>p.testDolbyPreflight({...p5Video,color_range:'tv'},p5Info,'not_hybrid'),/Dolby/i);
 assert.throws(()=>p.testDolbyPreflight({...p5Video,color_transfer:'smpte2084'},p5Info,'not_hybrid'),/Dolby/i);
 assert.throws(()=>p.testDolbyPreflight({...p5Video,color_primaries:'bt2020'},p5Info,'not_hybrid'),/Dolby/i);
 assert.throws(()=>p.testDolbyPreflight({...p5Video,codec_name:'h264'},p5Info,'not_hybrid'),/Dolby/i);
 assert.throws(()=>p.testDolbyPreflight({...p5Video,pix_fmt:'yuv420p'},p5Info,'not_hybrid'),/Dolby/i);
 assert.throws(()=>p.testDolbyPreflight({...p5Video,side_data_list:[{...p5Config,dv_bl_signal_compatibility_id:1}]},p5Info,'not_hybrid'),/Dolby/i);
 assert.throws(()=>p.testDolbyPreflight({...p5Video,side_data_list:[{...p5Config,el_present_flag:1}]},p5Info,'not_hybrid'),/Dolby/i);
 assert.throws(()=>p.testDolbyPreflight(p5Video,p5Info,'unsupported_hybrid'),/hybrid|HDR|Dolby/i);
 assert.throws(()=>p.testHdrRoute(p5Video,p5Info,{...p5Scan,dovi:0}),/Dolby/i);
 assert.throws(()=>p.testHdrRoute(p5Video,p5Info,{...p5Scan,hdr10plus:1}),/Dolby|hybrid|HDR/i);
 assert.throws(()=>p.testHdrRoute(p5Video,p5Info,{...p5Scan,interlaced:1}),/interlac/i);

 const p5NoVuiInfo={HDR_Format:'Dolby Vision',HDR_Format_Profile:'dvhe.05',HDR_Format_Level:'06',HDR_Format_Settings:'BL+RPU'};
 const p5NoVuiVideo={codec_name:'hevc',pix_fmt:'yuv420p10le',color_range:'tv',side_data_list:[p5Config]};
 assert.equal(p.testDolbyPreflight(p5NoVuiVideo,p5NoVuiInfo,'not_hybrid'),'dovi5_hdr10');
 assert.equal(p.testHdrRoute(p5NoVuiVideo,p5NoVuiInfo,p5Scan),'dovi5_hdr10');
 assert.throws(()=>p.testDolbyPreflight(p5NoVuiVideo,{...p5NoVuiInfo,colour_range:'Limited'},'not_hybrid'),/Dolby/i);
 assert.throws(()=>p.testDolbyPreflight(p5Video,{...p5NoVuiInfo,colour_range:'Limited'},'not_hybrid'),/Dolby/i);

 assert.equal(typeof p.testVerifyP5RpuRange,'function');
 const p5RpuFrame={side_data_list:[{side_data_type:'Dolby Vision Metadata',vdr_rpu_profile:0,bl_video_full_range_flag:1}]};
 assert.equal(p.testVerifyP5RpuRange([p5RpuFrame,p5RpuFrame]),true);
 assert.throws(()=>p.testVerifyP5RpuRange([]),/Dolby Vision Profile 5 RPU full-range/i);
 assert.throws(()=>p.testVerifyP5RpuRange([{side_data_list:[]}]),/Dolby Vision Profile 5 RPU full-range/i);
 assert.throws(()=>p.testVerifyP5RpuRange([{side_data_list:[{side_data_type:'Dolby Vision Metadata',vdr_rpu_profile:0,bl_video_full_range_flag:0}]}]),/Dolby Vision Profile 5 RPU full-range/i);
 assert.throws(()=>p.testVerifyP5RpuRange([{side_data_list:[{side_data_type:'Dolby Vision Metadata',vdr_rpu_profile:1,bl_video_full_range_flag:1}]}]),/Dolby Vision Profile 5 RPU full-range/i);
});

test('Dolby Vision Profile 5 Level 6 and Level 9 RPU metadata synthesize validated HDR10 output targets',()=>{
 assert.equal(typeof p.testL9,'function');
 assert.equal(typeof p.testL9Rows,'function');
 assert.equal(typeof p.testBuildDovi5Target,'function');
 assert.equal(typeof p.testMasteringDisplayArg,'function');
 assert.deepEqual(p.testL9('0,1,0'),{length:1,source_primary_index:0});
 assert.deepEqual(p.testL9Rows(['frame,length,source_primary_index','0,1,0','1,1,0'],2),{source_primary_index:0,frames:2});
 assert.equal(p.testL9Rows(['frame,length,source_primary_index'],100),null);
 assert.throws(()=>p.testL9Rows(['frame,length,source_primary_index'],0),/invalid/i);
 assert.throws(()=>p.testL9Rows(['frame,length,source_primary_index','0,1,0','1,1,2'],2),/Level 9 changes/i);

 const l6={max_content:10000,max_average:315,max_luminance:1000,min_luminance:0.0001};
 const dune=p.testBuildDovi5Target(l6,{source_primary_index:0});
 assert.equal(dune.masteringDisplayArg,'G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)');
 assert.equal(dune.contentLightArg,'10000,315');
 assert.equal(dune.targetVideo.color_transfer,'smpte2084');
 assert.equal(dune.targetVideo.color_primaries,'bt2020');
 assert.equal(dune.targetVideo.color_space,'bt2020nc');
 assert.equal(dune.targetVideo.color_range,'tv');
 assert.equal(knownQsvHdrClampRisk(dune.targetVideo),false);
 assert.deepEqual(p.testHdrFrameRequirements(dune.targetVideo),{requireLight:true,requireMastering:true});
 const duneOutputMaster={side_data_type:'Mastering display metadata',red_x:'34000/50000',red_y:'16000/50000',green_x:'13250/50000',green_y:'34500/50000',blue_x:'7500/50000',blue_y:'3000/50000',white_point_x:'15635/50000',white_point_y:'16450/50000',min_luminance:'1/10000',max_luminance:'1000/1'};
 const duneOutputLight={side_data_type:'Content light level metadata',max_content:10000,max_average:315};
 assert.doesNotThrow(()=>p.testHdr(dune.targetVideo,{...pqVideo,side_data_list:[duneOutputMaster,duneOutputLight]}));
 assert.throws(()=>p.testHdr(dune.targetVideo,{...pqVideo,side_data_list:[duneOutputMaster]}),/missing/i);

 const bt2020Target=p.testBuildDovi5Target(l6,{source_primary_index:2});
 assert.equal(bt2020Target.masteringDisplayArg,'G(8500,39850)B(6550,2300)R(35400,14600)WP(15635,16450)L(10000000,1)');
 assert.equal(knownQsvHdrClampRisk(bt2020Target.targetVideo),true);

 const cmv29Target=p.testBuildDovi5Target({max_content:800,max_average:200,max_luminance:1000,min_luminance:0.0001},null);
 assert.equal(cmv29Target.masteringDisplayArg,null);
 assert.equal(cmv29Target.contentLightArg,'800,200');
 assert.deepEqual(p.testHdrFrameRequirements(cmv29Target.targetVideo),{requireLight:true,requireMastering:false});
 assert.doesNotThrow(()=>p.testHdr(cmv29Target.targetVideo,{...pqVideo,side_data_list:[{side_data_type:'Content light level metadata',max_content:800,max_average:200}]}));

 const noCllTarget=p.testBuildDovi5Target({max_content:0,max_average:0,max_luminance:1000,min_luminance:0.0001},{source_primary_index:0});
 assert.equal(noCllTarget.contentLightArg,null);
 assert.deepEqual(p.testHdrFrameRequirements(noCllTarget.targetVideo),{requireLight:false,requireMastering:true});
 assert.throws(()=>p.testBuildDovi5Target(l6,{source_primary_index:99}),/Level 9/i);

 const p5Filter=p.testVideoFilter('libplacebo=apply_dolbyvision=true:colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084:range=tv:tonemapping=clip:peak_detect=false:format=p010le,sidedata=mode=delete:type=DOVI_METADATA',{removeContentLight:true});
 assert.equal(p5Filter,'sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL,libplacebo=apply_dolbyvision=true:colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084:range=tv:tonemapping=clip:peak_detect=false:format=p010le,sidedata=mode=delete:type=DOVI_METADATA');
});

test('extractDolbyProfile5HdrMetadata returns level6 and level9 fields wired for buildDovi5HdrTarget',async()=>{
 const nodeFs=require('node:fs'),nodeOs=require('node:os'),nodePath=require('node:path');
 const binDir=nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(),'tdarr-p5-extract-'));
 const oldPath=process.env.PATH||'';
 try{
  const writeStub=(name,body)=>{
   const pBin=nodePath.join(binDir,name);
   nodeFs.writeFileSync(pBin,`#!/bin/sh\n${body}\n`,{mode:0o755});
  };
  writeStub('ffmpeg','printf "FAKE_HEVC_ANNEXB"');
  writeStub('dovi_tool',`cmd="$1"; shift
if [ "$cmd" = "extract-rpu" ]; then
 cat >/dev/null
 out=""; while [ "$#" -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done
 printf "FAKE_RPU" > "$out"
elif [ "$cmd" = "export" ]; then
 levels=""; while [ "$#" -gt 0 ]; do [ "$1" = "--levels" ] && levels="$2"; shift; done
 l6=\${levels#*level6=}; l6=\${l6%%,*}
 l9=\${levels#*level9=}
 printf "frame,max_display_mastering_luminance,min_display_mastering_luminance,max_content_light_level,max_frame_average_light_level\\n0,1000,1,10000,315\\n1,1000,1,10000,315\\n" > "$l6"
 if [ "\${TEST_OMIT_L9:-0}" = "1" ]; then
  printf "frame,length,source_primary_index\\n" > "$l9"
 else
  printf "frame,length,source_primary_index\\n0,1,0\\n1,1,0\\n" > "$l9"
 fi
fi`);
  process.env.PATH=`${binDir}:${oldPath}`;
  const full=await p.testExtractP5('ffmpeg','/fake/dune.mkv',0,2);
  assert.deepEqual(full.level6,{max_content:10000,max_average:315,max_luminance:1000,min_luminance:0.0001});
  assert.deepEqual(full.level9,{source_primary_index:0,frames:2});
  const target=p.testBuildDovi5Target(full.level6,full.level9);
  assert.equal(target.masteringDisplayArg,'G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)');
  assert.equal(target.contentLightArg,'10000,315');

  process.env.TEST_OMIT_L9='1';
  const cmv29=await p.testExtractP5('ffmpeg','/fake/cmv29.mkv',0,2);
  assert.deepEqual(cmv29.level6,{max_content:10000,max_average:315,max_luminance:1000,min_luminance:0.0001});
  assert.equal(cmv29.level9,null);
  const noMaster=p.testBuildDovi5Target(cmv29.level6,cmv29.level9);
  assert.equal(noMaster.masteringDisplayArg,null);
  assert.equal(noMaster.contentLightArg,'10000,315');
 }finally{
  delete process.env.TEST_OMIT_L9;
  process.env.PATH=oldPath;
  nodeFs.rmSync(binDir,{recursive:true,force:true});
 }
});

test('classifies verified BT.2020 wide-gamut SDR sources without HDR cues and rejects unknown or conflicting BT.2020 transfers',()=>{
 const wcgVideo={codec_name:'hevc',pix_fmt:'yuv420p10le',color_range:'tv',color_space:'bt2020nc',color_transfer:'bt2020-10',color_primaries:'bt2020'};
 const wcgInfo={colour_range:'Limited',colour_primaries:'BT.2020',transfer_characteristics:'BT.2020 (10-bit)',matrix_coefficients:'BT.2020 non-constant'};
 const wcgScan={...pqScan,staticInfo:{mastering:null,light:null,conflict:false},colorInfo:{observed:{color_range:'tv',color_space:'bt2020nc',color_transfer:'bt2020-10',color_primaries:'bt2020'},conflict:false}};
 assert.equal(p.testClassify(wcgVideo,wcgInfo),'sdr');
 assert.doesNotThrow(()=>p.testMediaInfoColors(wcgVideo,wcgInfo));
 assert.doesNotThrow(()=>p.testSdrTransfer(wcgVideo,wcgInfo,wcgScan));
 assert.doesNotThrow(()=>p.testSdrFrameSignaling('sdr',wcgScan,wcgVideo));
 const wcgSource=p.testSdrSource(wcgVideo,wcgInfo,wcgScan);
 assert.equal(wcgSource.color_transfer,'bt2020-10');
 assert.doesNotThrow(()=>p.testColor(wcgSource,{...wcgVideo}));
 assert.throws(()=>p.testColor(wcgSource,{...wcgVideo,color_transfer:'smpte2084'}),/color/i);

 const wcg12={...wcgVideo,pix_fmt:'yuv420p12le',color_transfer:'bt2020-12'};
 const wcg12Info={...wcgInfo,transfer_characteristics:'BT.2020 (12-bit)'};
 assert.equal(p.testClassify(wcg12,wcg12Info),'sdr');
 assert.doesNotThrow(()=>p.testMediaInfoColors(wcg12,wcg12Info));

 assert.equal(p.testClassify({...wcgVideo,color_transfer:'unknown'},{}),'unsupported');
 assert.equal(p.testClassify(wcgVideo,{...wcgInfo,HDR_Format:'SMPTE ST 2086'}),'unsupported');
 assert.throws(()=>p.testMediaInfoColors(wcgVideo,{...wcgInfo,transfer_characteristics:'PQ'}),/color/i);
 const bt709WithBt2020Frames={...pqScan,colorInfo:{observed:{color_transfer:'bt709',color_primaries:'bt2020',color_space:'bt2020nc'},conflict:false}};
 assert.throws(()=>p.testSdrFrameSignaling('sdr',bt709WithBt2020Frames,{color_transfer:'bt709',color_primaries:'bt709',color_space:'bt709'}),/conflicts/i);
});

test('Dolby Vision Profile 8.6 with verified HDR10 compatibility routes cleanly while non-HDR10 8.6 stays rejected',()=>{
 const dv86={...dvConfig,dv_profile:8,dv_bl_signal_compatibility_id:6,bl_present_flag:1,el_present_flag:0,rpu_present_flag:1};
 const dv86Info={HDR_Format:'Dolby Vision / SMPTE ST 2086',HDR_Format_Compatibility:'Blu-ray / HDR10',transfer_characteristics:'PQ',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'};
 assert.equal(p.testDolbyPreflight({...pqVideo,side_data_list:[dv86]},dv86Info,'not_hybrid'),'dovi81_hdr10');
 assert.equal(p.testHdrRoute({...pqVideo,side_data_list:[dv86]},dv86Info,{...pqScan,dovi:100}),'dovi81_hdr10');
 const dv86HybridInfo={...dv86Info,HDR_Format:'Dolby Vision / HDR10+'};
 assert.equal(p.testHybridPreflight({...pqVideo,side_data_list:[dv86]},dv86HybridInfo),'dovi81_hdr10plus_candidate');
 assert.equal(p.testDolbyPreflight({...pqVideo,side_data_list:[dv86]},dv86HybridInfo,'dovi81_hdr10plus_candidate'),'dovi81_hdr10plus_hdr10');
 assert.equal(p.testHdrRoute({...pqVideo,side_data_list:[dv86]},dv86HybridInfo,{...pqScan,dovi:100,hdr10plus:10}),'dovi81_hdr10plus_hdr10');

 assert.throws(()=>p.testDolbyPreflight({...pqVideo,side_data_list:[dv86]},{...dv86Info,HDR_Format_Compatibility:'Blu-ray'},'not_hybrid'),/Dolby/i);
 assert.throws(()=>p.testHdrRoute({...pqVideo,side_data_list:[dv86]},{...dv86Info,HDR_Format_Compatibility:'Blu-ray'},{...pqScan,dovi:100}),/Dolby/i);
 assert.throws(()=>p.testHdrRoute({...pqVideo,side_data_list:[{...dv86,dv_bl_signal_compatibility_id:3}]},dv86Info,{...pqScan,dovi:100}),/Dolby/i);
});

test('hasVerifiedCandidateFrameTimestamps aligns with compareVideoTimestamps including permitted ties and glitches',()=>{
 assert.equal(typeof p.testHasVerifiedCandidateFrameTimestamps,'function');
 assert.equal(p.testHasVerifiedCandidateFrameTimestamps({frames:4,timestamps:[0,0.041,0.083,0.125]},{frames:4,timestamps:[0,0.041,0.083,0.125]}),true);
 // Source-matched PTS tie and 1 ms quantization tie permitted by compareVideoTimestamps
 assert.equal(p.testHasVerifiedCandidateFrameTimestamps({frames:4,timestamps:[0,0.041,0.041,0.125]},{frames:4,timestamps:[1,1.041,1.041,1.125]}),true);
 assert.equal(p.testHasVerifiedCandidateFrameTimestamps({frames:4,timestamps:[0,0.041,0.042,0.083]},{frames:4,timestamps:[0,0.042,0.042,0.083]}),true);
 // Single isolated recovered glitch in >=1000 frames
 const n=1000;
 const srcTs=Array.from({length:n},(_,i)=>Math.round(i*1000/24)/1000);
 const dstTs=srcTs.slice();
 dstTs[500]=dstTs[499];
 assert.equal(p.testHasVerifiedCandidateFrameTimestamps({frames:n,timestamps:srcTs},{frames:n,timestamps:dstTs}),true);
 // Newly introduced tie outside tolerances or missing timestamps still return false
 assert.equal(p.testHasVerifiedCandidateFrameTimestamps({frames:4,timestamps:[0,0.041,0.083,0.125]},{frames:4,timestamps:[0,0.041,0.041,0.125]}),false);
 assert.equal(p.testHasVerifiedCandidateFrameTimestamps(null,{frames:4,timestamps:[0,0.041,0.083,0.125]}),false);
 assert.equal(p.testHasVerifiedCandidateFrameTimestamps({frames:4,timestamps:[0,0.041,0.083,0.125]},{frames:4,timestamps:[0,0.041,0.083]}),false);
});

test('compareVideoTimestamps tolerates an isolated trailing flushed source frame timestamp when output is valid and monotonic',()=>{
 assert.doesNotThrow(()=>p.testCompareTimes({frames:4,timestamps:[0.04,0.08,0.12,NaN]},{frames:4,timestamps:[0.04,0.08,0.12,0.16]}));
 assert.doesNotThrow(()=>p.testCompareTimes({frames:4,timestamps:[0.04,0.08,0.12,null]},{frames:4,timestamps:[0,0.04,0.08,0.12]}));
 assert.equal(p.testHasVerifiedCandidateFrameTimestamps({frames:4,timestamps:[0.04,0.08,0.12,NaN]},{frames:4,timestamps:[0.04,0.08,0.12,0.16]}),true);
 assert.equal(p.testHasVerifiedCandidateFrameTimestamps({frames:4,timestamps:[0.04,0.08,0.12,null]},{frames:4,timestamps:[0,0.04,0.08,0.12]}),true);

 assert.throws(
  ()=>p.testCompareTimes({frames:4,timestamps:[0.04,0.08,0.12,NaN]},{frames:4,timestamps:[0.04,0.08,0.12,0.12]}),
  e=>e?.validation?.code==='video_timestamp_order_changed'
 );
 assert.throws(
  ()=>p.testCompareTimes({frames:4,timestamps:[0.04,0.08,0.12,NaN]},{frames:4,timestamps:[0.04,0.08,0.12,0.10]}),
  e=>e?.validation?.code==='video_timestamp_order_changed'
 );
 assert.throws(
  ()=>p.testCompareTimes({frames:4,timestamps:[0.04,0.08,0.12,NaN]},{frames:4,timestamps:[0.04,0.08,0.12,0.25]}),
  /tolerance 0\.050s/
 );

 for (const badSource of [[0.04,NaN,0.12,0.16],[0.04,0.08,NaN,NaN],[NaN]]) {
  assert.throws(
   ()=>p.testCompareTimes({frames:badSource.length,timestamps:badSource},{frames:badSource.length,timestamps:badSource.map((_,i)=>0.04*(i+1))}),
   e=>e?.validation?.code==='measurement_unavailable'
  );
 }

 assert.throws(
  ()=>p.testCompareTimes({frames:4,timestamps:[0.04,0.08,0.12,0.16]},{frames:4,timestamps:[0.04,0.08,0.12,NaN]}),
  e=>e?.validation?.code==='video_timestamps_lost'
 );
});

test('interlaced field-order classification and progressive CPU filter normalization',async t=>{
 assert.equal(typeof p.testIsInterlacedFieldOrderTag,'function');
 for(const tag of ['tt','tb','bt','bb','TT']) assert.equal(p.testIsInterlacedFieldOrderTag({field_order:tag}),true,tag);
 for(const tag of ['progressive','unknown','',undefined,null]) assert.equal(p.testIsInterlacedFieldOrderTag({field_order:tag}),false,String(tag));
 assert.equal(p.testVideoFilter('format=p010le',{normalizeProgressiveFieldOrder:true}),'setfield=mode=prog,format=p010le');
 assert.equal(p.testVideoFilter('format=p010le',{normalizeProgressiveFieldOrder:true,removeHdr10Plus:true}),'setfield=mode=prog,sidedata=mode=delete:type=DYNAMIC_HDR_PLUS,format=p010le');

 const cp=require('node:child_process'),os=require('node:os');
 if(cp.spawnSync('ffmpeg',['-version'],{stdio:'ignore'}).status!==0) return t.skip('FFmpeg is unavailable');
 const tmpDir=fs.mkdtempSync(path.join(os.tmpdir(),'tdarr-field-order-'));
 t.after(()=>fs.rmSync(tmpDir,{recursive:true,force:true}));
 const interlacedTagged=path.join(tmpDir,'src-tff.mkv');
 const encoded=path.join(tmpDir,'out-prog.mkv');
 const mk=cp.spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=25','-frames:v','12','-c:v','libx264','-flags','+ildct','-x264-params','tff=1','-y',interlacedTagged],{encoding:'utf8'});
 assert.equal(mk.status,0,mk.stderr);
 const enc=cp.spawnSync('ffmpeg',['-v','error','-i',interlacedTagged,'-vf',p.testVideoFilter('format=p010le',{normalizeProgressiveFieldOrder:true}),'-field_order','progressive','-c:v','libsvtav1','-preset','12','-svtav1-params','lp=1:log-level=0','-y',encoded],{encoding:'utf8'});
 assert.equal(enc.status,0,enc.stderr);
 const probed=JSON.parse(cp.execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=field_order','-of','json',encoded],{encoding:'utf8'}));
 assert.equal(probed.streams[0].field_order,'progressive');
});

test('Category A: MediaInfo BT.470 System B/G and System M labels normalize cleanly without slash splitting',()=>{
 const palVideo={codec_name:'h264',pix_fmt:'yuv420p10le',color_space:'bt470bg',color_range:'tv',side_data_list:[]};
 assert.equal(p.testClassify(palVideo,{matrix_coefficients:'BT.470 System B/G',colour_range:'Limited'}),'sdr');
 assert.equal(p.testClassify(palVideo,{matrix_coefficients:'BT.470 System B, G',colour_range:'Limited'}),'sdr');
 assert.equal(p.testClassify({codec_name:'mpeg2video',color_space:'smpte170m',color_range:'tv',side_data_list:[]},{matrix_coefficients:'BT.470 System M',colour_range:'Limited'}),'sdr');
 assert.doesNotThrow(()=>p.testMediaInfoColors(
  {color_primaries:'bt470bg',color_transfer:'bt470bg',color_space:'bt470bg',color_range:'tv'},
  {colour_primaries:'BT.470 System B/G',transfer_characteristics:'BT.470 System B/G',matrix_coefficients:'BT.470 System B/G / BT.470 System B/G',colour_range:'Limited'}
 ));
 assert.doesNotThrow(()=>p.testMediaInfoColors(
  {color_primaries:'bt470m',color_transfer:'bt470m',color_space:'smpte170m',color_range:'tv'},
  {colour_primaries:'BT.470 System M',transfer_characteristics:'BT.470 System M',matrix_coefficients:'BT.470 System M',colour_range:'Limited'}
 ));
});

test('Category B: native HLG routes cleanly via MediaInfo transfer_characteristics without HDR_Format while rejecting conflicting HDR_Format',()=>{
 const hlgVideo={codec_name:'av1',color_transfer:'arib-std-b67',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv',side_data_list:[]};
 const hlgScan={frames:24,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,staticInfo:{mastering:null,light:null,conflict:false},colorInfo:{conflict:false,observed:{color_transfer:'arib-std-b67',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv'}}};
 assert.equal(p.testHdrRoute(hlgVideo,{transfer_characteristics:'HLG',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},hlgScan),'hlg');
 assert.equal(p.testHdrRoute(hlgVideo,{HDR_Format:'',HDR_Format_Compatibility:'None',transfer_characteristics:'HLG',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},hlgScan),'hlg');
 assert.equal(p.testHdrRoute(hlgVideo,{transfer_characteristics_Original:'arib-std-b67',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},hlgScan),'hlg');
 assert.throws(()=>p.testHdrRoute(hlgVideo,{HDR_Format:'SMPTE ST 2086',transfer_characteristics:'HLG',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},hlgScan),/unsupported or ambiguous/i);
});

test('PQ/BT.2020 without HDR_Format routes to hdr10 via MediaInfo transfer_characteristics while rejecting conflicting or missing transfer',()=>{
 const pqVideo={codec_name:'av1',color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv',side_data_list:[]};
 const pqScan={frames:24,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,staticInfo:{mastering:null,light:null,conflict:false},colorInfo:{conflict:false,observed:{color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv'}}};
 assert.equal(p.testHdrRoute(pqVideo,{transfer_characteristics:'PQ',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},pqScan),'hdr10');
 assert.equal(p.testHdrRoute(pqVideo,{HDR_Format:'',HDR_Format_Compatibility:'None',transfer_characteristics:'PQ',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},pqScan),'hdr10');
 assert.equal(p.testHdrRoute(pqVideo,{transfer_characteristics_Original:'smpte2084',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},pqScan),'hdr10');
 assert.throws(()=>p.testHdrRoute(pqVideo,{HDR_Format:'HLG',transfer_characteristics:'PQ',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},pqScan),/unsupported or ambiguous/i);
 assert.throws(()=>p.testHdrRoute(pqVideo,{colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'},pqScan),/unsupported or ambiguous/i);
});

test('Category C: verified full-range pc HDR10 and HDR10+ routes succeed and hdr10plus_hdr10 strips absent or 0,0 CLL cleanly',async()=>{
 assert.equal(typeof p.testIsVerifiedHdrColorRange,'function');
 assert.equal(p.testIsVerifiedHdrColorRange({color_range:'tv'},{},false),true);
 assert.equal(p.testIsVerifiedHdrColorRange({color_range:'pc'},{colour_range:'Full'},false),false);
 assert.equal(p.testIsVerifiedHdrColorRange({color_range:'pc'},{},true),false);
 assert.equal(p.testIsVerifiedHdrColorRange({color_range:'pc'},{colour_range:'Limited'},true),false);
 assert.equal(p.testIsVerifiedHdrColorRange({color_range:'pc'},{colour_range:'Full'},true),true);

 const mastering={side_data_type:'Mastering display metadata',red_x:'0.6800',red_y:'0.3200',green_x:'0.2650',green_y:'0.6900',blue_x:'0.1500',blue_y:'0.0600',white_point_x:'0.3127',white_point_y:'0.3290',min_luminance:'0.0001',max_luminance:'1000'};
 const pcPlusVideo={codec_name:'hevc',color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'pc',side_data_list:[mastering,{side_data_type:'Content light level metadata',max_content:0,max_average:0}]};
 const pcPlusInfo={HDR_Format:'SMPTE ST 2094 App 4',transfer_characteristics:'PQ',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Full'};
 const pcPlusScan={frames:24,interlaced:0,dovi:0,hdr10plus:24,otherDynamic:0,staticInfo:{mastering,light:null,conflict:false},colorInfo:{conflict:false}};
 assert.equal(p.testHdrRoute(pcPlusVideo,pcPlusInfo,pcPlusScan),'hdr10plus_hdr10');
 assert.equal(p.testHdrRoute({...pcPlusVideo,side_data_list:[mastering]},{HDR_Format:'SMPTE ST 2086',HDR_Format_Compatibility:'HDR10',transfer_characteristics:'PQ',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Full'},{...pcPlusScan,hdr10plus:0}),'hdr10');

 // Reject pc when MediaInfo disagrees or on HLG / Dolby Vision
 assert.throws(()=>p.testHdrRoute(pcPlusVideo,{...pcPlusInfo,colour_range:'Limited'},pcPlusScan),/range|conflicts/i);
 assert.throws(()=>p.testHdrRoute(pcPlusVideo,{HDR_Format:'SMPTE ST 2094 App 4',transfer_characteristics:'PQ',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant'},pcPlusScan),/color range/i);
 assert.throws(()=>p.testHdrRoute({codec_name:'av1',color_transfer:'arib-std-b67',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'pc',side_data_list:[]},{transfer_characteristics:'HLG',colour_primaries:'BT.2020',matrix_coefficients:'BT.2020 non-constant',colour_range:'Full'},{...pcPlusScan,hdr10plus:0}),/color range/i);
 const dv86={side_data_type:'DOVI configuration record',dv_version_major:1,dv_version_minor:0,dv_profile:8,dv_level:6,rpu_present_flag:1,el_present_flag:0,bl_present_flag:1,dv_bl_signal_compatibility_id:1};
 assert.throws(()=>p.testDolbyPreflight({...pcPlusVideo,side_data_list:[dv86,mastering]},{HDR_Format:'Dolby Vision',HDR_Format_Compatibility:'HDR10',colour_range:'Full'},'not_hybrid'),/limited|not verified/i);

 // resolveHdrLight must drop 0,0 / absent CLL on hdr10plus_hdr10 without calling getLevel6
 let level6Calls=0;
 const droppedZero=await p.testResolveLight(pcPlusVideo,'hdr10plus_hdr10',()=>{level6Calls++;throw Error('should not call getLevel6');});
 assert.equal(level6Calls,0);
 assert.equal(droppedZero.override,null);
 assert.deepEqual(droppedZero.metadata.side_data_list,[mastering]);
 const droppedAbsent=await p.testResolveLight({...pcPlusVideo,side_data_list:[mastering]},'hdr10plus_hdr10',()=>{level6Calls++;throw Error('should not call getLevel6');});
 assert.equal(level6Calls,0);
 assert.equal(droppedAbsent.override,null);
 assert.deepEqual(droppedAbsent.metadata.side_data_list,[mastering]);
});

test('Category D: explicit BT.709 SDR with orphan DOVI config (0 RPUs) or orphan ST 2086 static metadata classifies safely and builds cleanup filters',()=>{
 assert.equal(typeof p.testIsExplicitSdrColorTriplet,'function');
 assert.equal(typeof p.testIsSdrWithOrphanStaticHdr,'function');
 assert.equal(typeof p.testHasFrameDolbyRpu,'function');

 const sdrBt709Info={transfer_characteristics:'BT.709',colour_primaries:'BT.709',matrix_coefficients:'BT.709',colour_range:'Limited'};
 const dvConf={side_data_type:'DOVI configuration record',dv_version_major:1,dv_version_minor:0,dv_profile:8,dv_level:6,rpu_present_flag:1,el_present_flag:0,bl_present_flag:1,dv_bl_signal_compatibility_id:1};
 const d1Video={codec_name:'hevc',color_transfer:'bt709',color_primaries:'bt709',color_space:'bt709',color_range:'tv',side_data_list:[dvConf]};
 assert.equal(p.testIsExplicitSdrColorTriplet(d1Video,sdrBt709Info),true);
 assert.equal(p.testIsExplicitSdrColorTriplet({...d1Video,color_transfer:'smpte2084'},sdrBt709Info),false);
 assert.equal(p.testIsExplicitSdrColorTriplet(d1Video,{...sdrBt709Info,colour_range:'Full'}),false);

 assert.equal(p.testHasFrameDolbyRpu([{side_data_list:[]}]),false);
 assert.equal(p.testHasFrameDolbyRpu([{side_data_list:[{side_data_type:'Dolby Vision RPU Data'}]}]),true);
 assert.equal(p.testHasFrameDolbyRpu([{side_data_list:[{side_data_type:'Dolby Vision Metadata'}]}]),true);

 assert.equal(p.testDolbyPreflight(d1Video,{...sdrBt709Info,HDR_Format:'Dolby Vision'},'not_hybrid',false),'orphan_dovi_sdr');
 assert.throws(()=>p.testDolbyPreflight(d1Video,{...sdrBt709Info,HDR_Format:'Dolby Vision'},'not_hybrid',true),/RPU/i);
 // Hybrid signaling or PQ base must NOT take orphan_dovi_sdr
 assert.throws(()=>p.testDolbyPreflight(d1Video,{...sdrBt709Info,HDR_Format:'Dolby Vision / HDR10+'},'dovi81_hdr10plus_candidate',false),/base-layer|conflicts/i);

 const mastering={side_data_type:'Mastering display metadata',red_x:'0.6800',red_y:'0.3200',green_x:'0.2650',green_y:'0.6900',blue_x:'0.1500',blue_y:'0.0600',white_point_x:'0.3127',white_point_y:'0.3290',min_luminance:'0.0050',max_luminance:'1000'};
 const light={side_data_type:'Content light level metadata',max_content:992,max_average:523};
 const d2Video={codec_name:'av1',color_transfer:'bt709',color_primaries:'bt709',color_space:'bt709',color_range:'tv',side_data_list:[mastering,light]};
 const d2Info={...sdrBt709Info,HDR_Format:'SMPTE ST 2086',HDR_Format_Compatibility:'HDR10'};
 const d2Scan={frames:24,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,staticInfo:{mastering,light,conflict:false},colorInfo:{conflict:false}};
 assert.equal(p.testIsSdrWithOrphanStaticHdr(d2Video,d2Info,d2Scan),true);
 assert.equal(p.testIsSdrWithOrphanStaticHdr(d2Video,d2Info,{...d2Scan,dovi:1}),false);
 assert.equal(p.testIsSdrWithOrphanStaticHdr(d2Video,d2Info,{...d2Scan,hdr10plus:1}),false);
 assert.equal(p.testIsSdrWithOrphanStaticHdr({...d2Video,color_transfer:'smpte2084'},d2Info,d2Scan),false);
 assert.equal(p.testIsSdrWithOrphanStaticHdr({...d2Video,side_data_list:[]},{...sdrBt709Info}, {frames:24,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,staticInfo:{mastering:null,light:null,conflict:false}}),false);

 assert.equal(
  p.testVideoEncodeFilter({hdrClass:'sdr',is10Bit:false,useHybrid:false,useSoftwareFallback:false,removeDoviMetadata:true,removeMasteringDisplay:true,removeContentLight:true}),
  'sidedata=mode=delete:type=DOVI_METADATA,sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA,sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL,hwmap=derive_device=vaapi:reverse=1,scale_vaapi=format=p010,hwmap=derive_device=qsv'
 );
});

test('extractDolbyProfile5HdrMetadata emits monotonic progress via pipe:3 and async dovi_tool export',async()=>{
 const nodeFs=require('node:fs'),nodeOs=require('node:os'),nodePath=require('node:path');
 const binDir=nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(),'tdarr-p5-progress-'));
 const oldPath=process.env.PATH||'';
 try{
  const writeStub=(name,body)=>{
   const pBin=nodePath.join(binDir,name);
   nodeFs.writeFileSync(pBin,`#!/bin/sh\n${body}\n`,{mode:0o755});
  };
  writeStub('ffmpeg',`prog=""
for arg in "$@"; do
 case "$arg" in pipe:3) prog=3 ;; esac
done
if [ "$prog" = "3" ]; then
 printf "frame=1\\nout_time_us=1000000\\nfps=120.0\\nprogress=continue\\n" >&3
fi
printf "FAKE_HEVC_ANNEXB"`);
  writeStub('dovi_tool',`cmd="$1"; shift
if [ "$cmd" = "extract-rpu" ]; then
 cat >/dev/null
 out=""; while [ "$#" -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done
 printf "FAKE_RPU" > "$out"
elif [ "$cmd" = "export" ]; then
 levels=""; while [ "$#" -gt 0 ]; do [ "$1" = "--levels" ] && levels="$2"; shift; done
 l6=\${levels#*level6=}; l6=\${l6%%,*}
 l9=\${levels#*level9=}
 printf "frame,max_display_mastering_luminance,min_display_mastering_luminance,max_content_light_level,max_frame_average_light_level\\n0,1000,1,10000,315\\n1,1000,1,10000,315\\n" > "$l6"
 printf "frame,length,source_primary_index\\n0,1,0\\n1,1,0\\n" > "$l9"
fi`);
  process.env.PATH=`${binDir}:${oldPath}`;
  const updates=[];
  const full=await p.testExtractP5('ffmpeg','/fake/dune.mkv',0,2,{
   expectedDuration:2,
   onProgress:info=>updates.push(info)
  });
  assert.deepEqual(full.level6,{max_content:10000,max_average:315,max_luminance:1000,min_luminance:0.0001});
  assert.deepEqual(full.level9,{source_primary_index:0,frames:2});
  assert.ok(updates.length>=2,`expected pipe:3 + completion progress updates, got ${JSON.stringify(updates)}`);
  for(let i=1;i<updates.length;i++) assert.ok(updates[i].ratio>=updates[i-1].ratio);
  assert.equal(updates.at(-1).ratio,1);
 }finally{
  process.env.PATH=oldPath;
  nodeFs.rmSync(binDir,{recursive:true,force:true});
 }
});


test('fast frame parser preserves bare FRAME markers, first-match color semantics, 0/0 CLL skip, and timestamps=false behavior',async()=>{
 assert.equal(typeof p.testRecordFrame,'function');
 const scan={
  frames:0,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,
  timestamps:[],
  staticInfo:{mastering:null,light:null,conflict:false},
  colorInfo:{expected:{color_transfer:'bt709',color_primaries:'bt709',color_space:'bt709',color_range:'tv'},conflict:false}
 };
 p.testRecordFrame('side_data_type=Dolby Vision RPU Data',scan);
 assert.equal(scan.frames,0,'lines without frame/interlaced/timestamp token must be ignored');

 const md='side_datum/mastering_display_metadata:side_data_type=Mastering display metadata|side_datum/mastering_display_metadata:red_x=17/25|side_datum/mastering_display_metadata:red_y=8/25|side_datum/mastering_display_metadata:green_x=53/200|side_datum/mastering_display_metadata:green_y=69/100|side_datum/mastering_display_metadata:blue_x=3/20|side_datum/mastering_display_metadata:blue_y=3/50|side_datum/mastering_display_metadata:white_point_x=3127/10000|side_datum/mastering_display_metadata:white_point_y=329/1000|side_datum/mastering_display_metadata:min_luminance=1/200|side_datum/mastering_display_metadata:max_luminance=1000/1';
 const zeroCll='side_datum/content_light_level_metadata:side_data_type=Content light level metadata|side_datum/content_light_level_metadata:max_content=0|side_datum/content_light_level_metadata:max_average=0';
 p.testRecordFrame(`FRAME|best_effort_timestamp_time=0.500|interlaced_frame=0|color_range=unknown|color_transfer=bt709|color_primaries=bt709|color_space=bt709|${zeroCll}|${md}|side_datum/hdr_dynamic_metadata:side_data_type=Dolby Vision RPU Data`,scan);
 assert.equal(scan.frames,1);
 assert.deepEqual(scan.timestamps,[0.5]);
 assert.equal(scan.dovi,1);
 assert.equal(scan.staticInfo.light,null,'0/0 CLL placeholder must be skipped');
 assert.ok(scan.staticInfo.mastering&&scan.staticInfo.conflict===false);
 assert.equal(scan.colorInfo.conflict,false);
 assert.equal(scan.colorInfo.observed.color_range,undefined,'unknown color field values must be ignored');

 p.testRecordFrame('frame|best_effort_timestamp_time=N/A|color_transfer=bt709|color_transfer=smpte2084',scan);
 assert.equal(scan.frames,2);
 assert.ok(Number.isNaN(scan.timestamps[1]));
 assert.equal(scan.colorInfo.conflict,false,'first-match semantics must keep first color_transfer');

 p.testRecordFrame('best_effort_timestamp_time=1.000|color_range=pc',scan);
 assert.equal(scan.colorInfo.conflict,true);

 const origSpawn=require('node:child_process').spawn;
 const tempDir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'tdarr-fast-frame-'));
 const fakeProbe=path.join(tempDir,'sample.mkv');
 const fakeFfprobe=path.join(tempDir,'ffprobe');
 fs.writeFileSync(fakeProbe,'stub-bytes-for-stat-size-1234567890');
 fs.writeFileSync(fakeFfprobe,"#!/bin/sh\nprintf 'frame|best_effort_timestamp_time=0.000|pkt_pos=10|interlaced_frame=0\\nframe|best_effort_timestamp_time=0.500|pkt_pos=30|interlaced_frame=0\\n'\n");
 fs.chmodSync(fakeFfprobe,0o755);
 const updates=[];
 try{
  const s=await p.testScanFrames(fakeFfprobe,fakeProbe,0,{scanMode:'full',expectedDuration:1,timestamps:false,onProgress:(frames,_t,complete,_fps,ratio)=>updates.push({frames,complete,ratio})});
  assert.equal(s.frames,2);
  assert.equal(s.timestamps,undefined);
  assert.equal(updates.at(-1).complete,true);
  assert.equal(updates.at(-1).ratio,1);
 }finally{
  fs.rmSync(tempDir,{recursive:true,force:true});
  void origSpawn;
 }
});

test('bounded intro-splice HDR10 mastering normalizer accepts uniform main feature and rejects all out-of-bounds conflicts',async()=>{
 const nodeOs=require('node:os');
 const makeMastering=(maxLum,overrides={})=>({
  side_data_type:'Mastering display metadata',
  red_x:'34000/50000',red_y:'16000/50000',
  green_x:'13250/50000',green_y:'34500/50000',
  blue_x:'7500/50000',blue_y:'3000/50000',
  white_point_x:'15635/50000',white_point_y:'16450/50000',
  min_luminance:'50/10000',max_luminance:maxLum,
  ...overrides
 });
 const makeLine=(ts,maxLum,cllMax=992,cllAvg=226,overrides={})=>{
  const md=makeMastering(maxLum,overrides);
  return `frame|best_effort_timestamp_time=${ts.toFixed(6)}|pkt_pos=1024|interlaced_frame=0`
   +`|side_datum/mastering_display_metadata:side_data_type=Mastering display metadata`
   +`|side_datum/mastering_display_metadata:red_x=${md.red_x}|side_datum/mastering_display_metadata:red_y=${md.red_y}`
   +`|side_datum/mastering_display_metadata:green_x=${md.green_x}|side_datum/mastering_display_metadata:green_y=${md.green_y}`
   +`|side_datum/mastering_display_metadata:blue_x=${md.blue_x}|side_datum/mastering_display_metadata:blue_y=${md.blue_y}`
   +`|side_datum/mastering_display_metadata:white_point_x=${md.white_point_x}|side_datum/mastering_display_metadata:white_point_y=${md.white_point_y}`
   +`|side_datum/mastering_display_metadata:min_luminance=${md.min_luminance}|side_datum/mastering_display_metadata:max_luminance=${md.max_luminance}`
   +`|side_datum/content_light_level_metadata:side_data_type=Content light level metadata`
   +`|side_datum/content_light_level_metadata:max_content=${cllMax}|side_datum/content_light_level_metadata:max_average=${cllAvg}`;
 };
 const newScan=allowIntro=>({
  frames:0,interlaced:0,dovi:0,hdr10plus:0,otherDynamic:0,
  timestamps:[],
  staticInfo:{mastering:null,light:null,conflict:false,...(allowIntro?{allowIntroSplice:true}:{})},
  colorInfo:{expected:{color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv'},conflict:false}
 });

 // 1. Valid bounded intro splice: 48 frames at 4000 cd/m^2 followed by 192 frames at 1000 cd/m^2
 const tempDir=fs.mkdtempSync(path.join(nodeOs.tmpdir(),'tdarr-intro-splice-'));
 try {
  const dummyMedia=path.join(tempDir,'sample.mkv');
  fs.writeFileSync(dummyMedia,'dummy');
  const scriptPath=path.join(tempDir,'ffprobe-splice');
  const runFakeScan=async(lines,allowIntro=true)=>{
   const outFile=path.join(tempDir,'lines.txt');
   fs.writeFileSync(outFile,lines.join('\n')+'\n');
   fs.writeFileSync(scriptPath,`#!/bin/sh\nexec cat '${outFile.replace(/'/g,"'\\''")}'\n`);
   fs.chmodSync(scriptPath,0o755);
   return await p.testScanFrames(scriptPath,dummyMedia,0,{scanMode:'full',staticMetadata:true,timestamps:true,failFast:true,scanRole:allowIntro?'source':'candidate',allowIntroMasteringSplice:allowIntro});
  };

  const validLines=[];
  for(let i=0;i<48;i++) validLines.push(makeLine(i*1001/24000,'40000000/10000'));
  for(let i=48;i<240;i++) validLines.push(makeLine(i*1001/24000,'10000000/10000'));
  const validScan=await runFakeScan(validLines,true);
  assert.equal(validScan.staticInfo.conflict,false);
  assert.equal(validScan.staticInfo.mastering.max_luminance,'10000000/10000');
  assert.equal(validScan.staticInfo.introSplice.introFrames,48);
  assert.equal(validScan.staticInfo.introSplice.postSpliceFrames,192);
  assert.equal(validScan.staticInfo.introSplice.introDurationSec,2.002);

  assert.equal(typeof p.testNormalizeIntroMasteringSplice,'function');
  const sourceHdr={
   codec_name:'hevc',color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv',
   side_data_list:[makeMastering('40000000/10000'),{side_data_type:'Content light level metadata',max_content:992,max_average:226}]
  };
  const norm=p.testNormalizeIntroMasteringSplice(sourceHdr,validScan);
  assert.equal(norm.masteringDisplayArg,'G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50)');
  assert.equal(norm.normalized.introFrames,48);
  assert.equal(norm.normalized.postSpliceFrames,192);
  assert.equal(norm.normalized.introDurationSec,2.002);
  assert.equal(norm.normalized.introMaxLuminance,4000);
  assert.equal(norm.normalized.mainMaxLuminance,1000);
  const outMd=norm.metadata.side_data_list.find(s=>s.side_data_type==='Mastering display metadata');
  assert.equal(outMd.max_luminance,'10000000/10000');

  // SDR orphan-static guard must reject a spliced stream
  assert.equal(p.testIsSdrWithOrphanStaticHdr(
   {color_transfer:'bt709',color_primaries:'bt709',color_space:'bt709',color_range:'tv',side_data_list:[makeMastering('40000000/10000')]},
   {transfer_characteristics:'BT.709',colour_primaries:'BT.709',matrix_coefficients:'BT.709',colour_range:'Limited'},
   validScan
  ),false);

  // Reject unrelated 3rd stream mastering metadata value
  assert.throws(()=>p.testNormalizeIntroMasteringSplice({
   ...sourceHdr,
   side_data_list:[makeMastering('20000000/10000'),sourceHdr.side_data_list[1]]
  },validScan),/HDR mastering metadata conflicts/i);

  // Default strict mode (candidate / allowIntroMasteringSplice=false) still fails fast
  await assert.rejects(()=>runFakeScan(validLines,false),/Conflicting or changing static HDR metadata/);

  // Second transition later in the file must reject
  const secondFlipLines=[...validLines,makeLine(240*1001/24000,'40000000/10000')];
  await assert.rejects(()=>runFakeScan(secondFlipLines,true),/Conflicting or changing static HDR metadata/);

  // Primary chromaticity change must reject even in intro window
  const redShiftLines=[makeLine(0,'40000000/10000'),makeLine(0.042,'10000000/10000',992,226,{red_x:'32000/50000'}),...Array.from({length:10},(_,k)=>makeLine((k+2)*0.042,'10000000/10000',992,226,{red_x:'32000/50000'}))];
  await assert.rejects(()=>runFakeScan(redShiftLines,true),/Conflicting or changing static HDR metadata/);

  // 2. Valid bounded CLL-only intro splice (The Mummy pattern): 48 frames 1033/345 -> 192 frames 982/312
  const cllOnlyLines=[];
  for(let i=0;i<48;i++) cllOnlyLines.push(makeLine(i*1001/24000,'10000000/10000',1033,345,{min_luminance:'0/10000'}));
  for(let i=48;i<240;i++) cllOnlyLines.push(makeLine(i*1001/24000,'10000000/10000',982,312,{min_luminance:'0/10000'}));
  const cllOnlyScan=await runFakeScan(cllOnlyLines,true);
  assert.equal(cllOnlyScan.staticInfo.conflict,false);
  assert.equal(Number(cllOnlyScan.staticInfo.light.max_content),982);
  assert.equal(Number(cllOnlyScan.staticInfo.light.max_average),312);
  const cllOnlySource={
   codec_name:'hevc',color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv',
   side_data_list:[makeMastering('10000000/10000',{min_luminance:'0/10000'}),{side_data_type:'Content light level metadata',max_content:1033,max_average:345}]
  };
  const cllOnlyNorm=p.testNormalizeIntroMasteringSplice(cllOnlySource,cllOnlyScan);
  assert.equal(cllOnlyNorm.masteringDisplayArg,null);
  assert.equal(cllOnlyNorm.contentLightArg,'982,312');
  assert.deepEqual(cllOnlyNorm.normalized.introLight,{max_content:1033,max_average:345});
  assert.deepEqual(cllOnlyNorm.normalized.mainLight,{max_content:982,max_average:312});
  const outCllOnly=cllOnlyNorm.metadata.side_data_list.find(s=>s.side_data_type==='Content light level metadata');
  assert.equal(outCllOnly.max_content,982);
  assert.equal(outCllOnly.max_average,312);

  // 3. Combined min_luminance + max_luminance + CLL switch at the exact same intro boundary (frame 49)
  const comboLines=[];
  for(let i=0;i<48;i++) comboLines.push(makeLine(i*1001/24000,'40000000/10000',1033,345,{min_luminance:'50/10000'}));
  for(let i=48;i<240;i++) comboLines.push(makeLine(i*1001/24000,'10000000/10000',982,312,{min_luminance:'1/10000'}));
  const comboScan=await runFakeScan(comboLines,true);
  const comboNorm=p.testNormalizeIntroMasteringSplice({
   ...sourceHdr,
   side_data_list:[makeMastering('40000000/10000',{min_luminance:'50/10000'}),{side_data_type:'Content light level metadata',max_content:1033,max_average:345}]
  },comboScan);
  assert.equal(comboNorm.masteringDisplayArg,'G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)');
  assert.equal(comboNorm.contentLightArg,'982,312');
  assert.equal(comboNorm.normalized.introMinLuminance,0.005);
  assert.equal(comboNorm.normalized.mainMinLuminance,0.0001);

  // Reject split transitions occurring on two different frames
  const splitLines=[];
  for(let i=0;i<20;i++) splitLines.push(makeLine(i*1001/24000,'40000000/10000',1033,345));
  for(let i=20;i<48;i++) splitLines.push(makeLine(i*1001/24000,'10000000/10000',1033,345));
  for(let i=48;i<240;i++) splitLines.push(makeLine(i*1001/24000,'10000000/10000',982,312));
  await assert.rejects(()=>runFakeScan(splitLines,true),/Conflicting or changing static HDR metadata/);

  // 2nd CLL flip and >5s CLL switch now promote cleanly to varyingCll peak normalization; invalid CLL (avg > max), insufficient intro dominance, candidate strict mode, and 3rd stream CLL still reject
  const secondCllFlip=[...cllOnlyLines,makeLine(240*1001/24000,'10000000/10000',1033,345,{min_luminance:'0/10000'})];
  const secondCllScan=await runFakeScan(secondCllFlip,true);
  assert.equal(secondCllScan.staticInfo.introSplice,undefined);
  assert.equal(secondCllScan.staticInfo.varyingCll.switches,2);
  assert.equal(Number(secondCllScan.staticInfo.light.max_content),1033);
  assert.equal(Number(secondCllScan.staticInfo.light.max_average),345);

  const invalidCllSplice=[makeLine(0,'10000000/10000',1033,345),...Array.from({length:10},(_,k)=>makeLine((k+1)*0.042,'10000000/10000',200,500))];
  await assert.rejects(()=>runFakeScan(invalidCllSplice,true),/Conflicting or changing static HDR metadata/);

  const lateCllSwitch=[];
  for(let i=0;i<130;i++) lateCllSwitch.push(makeLine(i*1001/24000,'10000000/10000',1033,345));
  for(let i=130;i<600;i++) lateCllSwitch.push(makeLine(i*1001/24000,'10000000/10000',982,312));
  const lateCllScan=await runFakeScan(lateCllSwitch,true);
  assert.equal(lateCllScan.staticInfo.introSplice,undefined);
  assert.equal(lateCllScan.staticInfo.varyingCll.switches,1);
  assert.equal(Number(lateCllScan.staticInfo.light.max_content),1033);
  assert.equal(Number(lateCllScan.staticInfo.light.max_average),345);

  const shortCllMain=[];
  for(let i=0;i<48;i++) shortCllMain.push(makeLine(i*1001/24000,'10000000/10000',1033,345));
  for(let i=48;i<96;i++) shortCllMain.push(makeLine(i*1001/24000,'10000000/10000',982,312));
  await assert.rejects(()=>runFakeScan(shortCllMain,true),/Conflicting or changing static HDR metadata/);

  await assert.rejects(()=>runFakeScan(cllOnlyLines,false),/Conflicting or changing static HDR metadata/);

  assert.throws(()=>p.testNormalizeIntroMasteringSplice({
   ...cllOnlySource,
   side_data_list:[cllOnlySource.side_data_list[0],{side_data_type:'Content light level metadata',max_content:1500,max_average:400}]
  },cllOnlyScan),/HDR light metadata conflicts/i);

  // Late switch (>5.0s) must reject
  const lateSwitchLines=[];
  for(let i=0;i<130;i++) lateSwitchLines.push(makeLine(i*1001/24000,'40000000/10000'));
  for(let i=130;i<600;i++) lateSwitchLines.push(makeLine(i*1001/24000,'10000000/10000'));
  await assert.rejects(()=>runFakeScan(lateSwitchLines,true),/Conflicting or changing static HDR metadata/);

  // Insufficient post-splice dominance (48 intro vs 48 main) must reject post-scan
  const shortMainLines=[];
  for(let i=0;i<48;i++) shortMainLines.push(makeLine(i*1001/24000,'40000000/10000'));
  for(let i=48;i<96;i++) shortMainLines.push(makeLine(i*1001/24000,'10000000/10000'));
  await assert.rejects(()=>runFakeScan(shortMainLines,true),/Conflicting or changing static HDR metadata/);

  // Keep recordHdrFrame backwards-compatible when called directly without allowIntroSplice
  const strictScan=newScan(false);
  p.testRecordFrame(makeLine(0,'40000000/10000'),strictScan);
  p.testRecordFrame(makeLine(0.042,'10000000/10000'),strictScan);
  assert.equal(strictScan.staticInfo.conflict,true);
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('mid-movie varying CLL normalizes to presentation-wide peak when mastering display is uniform',async()=>{
 const nodeOs=require('node:os');
 const makeMastering=(maxLum,overrides={})=>({
  side_data_type:'Mastering display metadata',
  red_x:'34000/50000',red_y:'16000/50000',
  green_x:'13250/50000',green_y:'34500/50000',
  blue_x:'7500/50000',blue_y:'3000/50000',
  white_point_x:'15635/50000',white_point_y:'16450/50000',
  min_luminance:'50/10000',max_luminance:maxLum,
  ...overrides
 });
 const makeLine=(ts,maxLum,cllMax,cllAvg,overrides={})=>{
  const md=makeMastering(maxLum,overrides);
  return `frame|best_effort_timestamp_time=${ts.toFixed(6)}|pkt_pos=1024|interlaced_frame=0`
   +`|side_datum/mastering_display_metadata:side_data_type=Mastering display metadata`
   +`|side_datum/mastering_display_metadata:red_x=${md.red_x}|side_datum/mastering_display_metadata:red_y=${md.red_y}`
   +`|side_datum/mastering_display_metadata:green_x=${md.green_x}|side_datum/mastering_display_metadata:green_y=${md.green_y}`
   +`|side_datum/mastering_display_metadata:blue_x=${md.blue_x}|side_datum/mastering_display_metadata:blue_y=${md.blue_y}`
   +`|side_datum/mastering_display_metadata:white_point_x=${md.white_point_x}|side_datum/mastering_display_metadata:white_point_y=${md.white_point_y}`
   +`|side_datum/mastering_display_metadata:min_luminance=${md.min_luminance}|side_datum/mastering_display_metadata:max_luminance=${md.max_luminance}`
   +`|side_datum/content_light_level_metadata:side_data_type=Content light level metadata`
   +`|side_datum/content_light_level_metadata:max_content=${cllMax}|side_datum/content_light_level_metadata:max_average=${cllAvg}`;
 };
 const tempDir=fs.mkdtempSync(path.join(nodeOs.tmpdir(),'tdarr-varying-cll-'));
 try {
  const dummyMedia=path.join(tempDir,'sample.mkv');
  fs.writeFileSync(dummyMedia,'dummy');
  const scriptPath=path.join(tempDir,'ffprobe-cll');
  const runFakeScan=async(lines,allowIntro=true)=>{
   const outFile=path.join(tempDir,'lines.txt');
   fs.writeFileSync(outFile,lines.join('\n')+'\n');
   fs.writeFileSync(scriptPath,`#!/bin/sh\nexec cat '${outFile.replace(/'/g,"'\\''")}'\n`);
   fs.chmodSync(scriptPath,0o755);
   return await p.testScanFrames(scriptPath,dummyMedia,0,{scanMode:'full',staticMetadata:true,timestamps:true,failFast:true,scanRole:allowIntro?'source':'candidate',allowIntroMasteringSplice:allowIntro});
  };

  // 1. Hellboy (2004) pattern: uniform mastering (4000 nits), CLL dips mid-movie (9121/1265 -> 3646/166 -> 9121/1265)
  const hellboyLines=[];
  for(let i=0;i<150;i++) hellboyLines.push(makeLine(i*1001/24000,'40000000/10000',9121,1265));
  for(let i=150;i<180;i++) hellboyLines.push(makeLine(i*1001/24000,'40000000/10000',3646,166));
  for(let i=180;i<240;i++) hellboyLines.push(makeLine(i*1001/24000,'40000000/10000',9121,1265));
  const hellboyScan=await runFakeScan(hellboyLines,true);
  assert.equal(hellboyScan.staticInfo.conflict,false);
  assert.equal(hellboyScan.staticInfo.introSplice,undefined);
  assert.equal(hellboyScan.staticInfo.varyingCll.switches,2);
  assert.equal(Number(hellboyScan.staticInfo.light.max_content),9121);
  assert.equal(Number(hellboyScan.staticInfo.light.max_average),1265);
  const hellboySource={
   codec_name:'hevc',color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv',
   side_data_list:[makeMastering('40000000/10000'),{side_data_type:'Content light level metadata',max_content:9121,max_average:1265}]
  };
  const hellboyNorm=p.testNormalizeIntroMasteringSplice(hellboySource,hellboyScan);
  assert.equal(hellboyNorm.masteringDisplayArg,null);
  assert.equal(hellboyNorm.contentLightArg,'9121,1265');
  assert.equal(hellboyNorm.normalized.varyingCll.switches,2);
  assert.deepEqual(hellboyNorm.normalized.mainLight,{max_content:9121,max_average:1265});

  // 2. Toy Story 5 (2026) pattern: uniform mastering (BT.2020 1000 nits), CLL rises across scenes (130/66 -> 238/38 -> 259/35 -> 258/68)
  const bt2020={red_x:'35400/50000',red_y:'14600/50000',green_x:'8500/50000',green_y:'39850/50000',blue_x:'6550/50000',blue_y:'2300/50000',min_luminance:'1/10000'};
  const ts5Lines=[];
  for(let i=0;i<140;i++) ts5Lines.push(makeLine(i*1001/24000,'10000000/10000',130,66,bt2020));
  for(let i=140;i<180;i++) ts5Lines.push(makeLine(i*1001/24000,'10000000/10000',238,38,bt2020));
  for(let i=180;i<220;i++) ts5Lines.push(makeLine(i*1001/24000,'10000000/10000',259,35,bt2020));
  for(let i=220;i<260;i++) ts5Lines.push(makeLine(i*1001/24000,'10000000/10000',258,68,bt2020));
  const ts5Scan=await runFakeScan(ts5Lines,true);
  assert.equal(ts5Scan.staticInfo.conflict,false);
  assert.equal(ts5Scan.staticInfo.varyingCll.switches,3);
  assert.equal(Number(ts5Scan.staticInfo.light.max_content),259);
  assert.equal(Number(ts5Scan.staticInfo.light.max_average),68);
  const ts5Source={
   codec_name:'hevc',color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv',
   side_data_list:[makeMastering('10000000/10000',bt2020),{side_data_type:'Content light level metadata',max_content:130,max_average:66}]
  };
  const ts5Norm=p.testNormalizeIntroMasteringSplice(ts5Source,ts5Scan);
  assert.equal(ts5Norm.masteringDisplayArg,null);
  assert.equal(ts5Norm.contentLightArg,'259,68');
  assert.deepEqual(ts5Norm.normalized.mainLight,{max_content:259,max_average:68});
  const ts5OutCll=ts5Norm.metadata.side_data_list.find(s=>s.side_data_type==='Content light level metadata');
  assert.equal(ts5OutCll.max_content,259);
  assert.equal(ts5OutCll.max_average,68);

  // 3. Promoting a CLL-only intro splice when a 2nd CLL switch occurs later
  const promoLines=[];
  for(let i=0;i<24;i++) promoLines.push(makeLine(i*1001/24000,'10000000/10000',1033,345));
  for(let i=24;i<200;i++) promoLines.push(makeLine(i*1001/24000,'10000000/10000',982,312));
  for(let i=200;i<240;i++) promoLines.push(makeLine(i*1001/24000,'10000000/10000',1100,350));
  const promoScan=await runFakeScan(promoLines,true);
  assert.equal(promoScan.staticInfo.introSplice,undefined);
  assert.equal(promoScan.staticInfo.varyingCll.switches,2);
  assert.equal(Number(promoScan.staticInfo.light.max_content),1100);
  assert.equal(Number(promoScan.staticInfo.light.max_average),350);

  // 4. Reject mid-movie mastering display changes, invalid CLL, candidate varying CLL, and 3rd stream CLL
  const midMasterLines=[...ts5Lines.slice(0,150),makeLine(150*1001/24000,'40000000/10000',238,38,bt2020)];
  await assert.rejects(()=>runFakeScan(midMasterLines,true),/Conflicting or changing static HDR metadata/);

  const badCllLines=[...ts5Lines.slice(0,150),makeLine(150*1001/24000,'10000000/10000',200,500,bt2020)];
  await assert.rejects(()=>runFakeScan(badCllLines,true),/Conflicting or changing static HDR metadata/);

  await assert.rejects(()=>runFakeScan(ts5Lines,false),/Conflicting or changing static HDR metadata/);

  assert.throws(()=>p.testNormalizeIntroMasteringSplice({
   ...ts5Source,
   side_data_list:[ts5Source.side_data_list[0],{side_data_type:'Content light level metadata',max_content:1500,max_average:400}]
  },ts5Scan),/HDR light metadata conflicts/i);
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('V16.16 DV7/8.1 Level 6 frame count tolerates 1-2 missing RPU frames while keeping DV5 and larger mismatches strict',()=>{
 assert.equal(typeof p.testReconcileDolbyLevel6FrameCount,'function','reconcileDolbyLevel6FrameCount test hook is missing');

 // Skyfall (2012) pattern: 205959 uniform Level 6 rows vs 205960 decoded video frames
 const skyfall=p.testReconcileDolbyLevel6FrameCount('dovi7_hdr10',205959,205960);
 assert.match(skyfall.warning,/Dolby Level 6 metadata missing on 1 of 205960 frame\(s\)/);

 // Exact match produces no warning
 assert.deepEqual(p.testReconcileDolbyLevel6FrameCount('dovi7_hdr10',205960,205960),{warning:null});
 assert.deepEqual(p.testReconcileDolbyLevel6FrameCount('dovi5_hdr10',205960,205960),{warning:null});

 // 2 missing frames on >=100-frame DV8.1 stream is also tolerated
 const twoMissing=p.testReconcileDolbyLevel6FrameCount('dovi81_hdr10',998,1000);
 assert.match(twoMissing.warning,/Dolby Level 6 metadata missing on 2 of 1000 frame\(s\)/);

 // Strict rejections: DV5, >2 missing, excess L6 frames, or <100-frame stream
 assert.throws(()=>p.testReconcileDolbyLevel6FrameCount('dovi5_hdr10',205959,205960),/Dolby Level 6 frame count mismatch \(205959 \/ 205960\)/);
 assert.throws(()=>p.testReconcileDolbyLevel6FrameCount('dovi7_hdr10',205957,205960),/Dolby Level 6 frame count mismatch \(205957 \/ 205960\)/);
 assert.throws(()=>p.testReconcileDolbyLevel6FrameCount('dovi7_hdr10',205961,205960),/Dolby Level 6 frame count mismatch \(205961 \/ 205960\)/);
 assert.throws(()=>p.testReconcileDolbyLevel6FrameCount('dovi7_hdr10',49,50),/Dolby Level 6 frame count mismatch \(49 \/ 50\)/);
});

test('V16.19 frame scan mode and RAM cache env flags default safely and validate inputs',()=>{
 assert.equal(typeof p.testFrameScanMode,'function','getFrameScanMode hook is missing');
 assert.equal(typeof p.testPreferRamCache,'function','shouldPreferRamCache hook is missing');
 assert.equal(typeof p.testSampledReadIntervals,'function','buildSampledReadIntervals hook is missing');
 assert.equal(typeof p.testVideoPacketScanArgs,'function','buildVideoPacketScanArguments hook is missing');

 const prevMode=process.env.TDARR_FRAME_SCAN_MODE;
 const prevRam=process.env.TDARR_PREFER_RAM_CACHE;
 try {
  delete process.env.TDARR_FRAME_SCAN_MODE;
  assert.equal(p.testFrameScanMode(),'sampled');
  process.env.TDARR_FRAME_SCAN_MODE='full';
  assert.equal(p.testFrameScanMode(),'full');
  process.env.TDARR_FRAME_SCAN_MODE=' SAMPLED ';
  assert.equal(p.testFrameScanMode(),'sampled');
  for(const bad of ['fast','','1','true']) {
   process.env.TDARR_FRAME_SCAN_MODE=bad;
   assert.throws(()=>p.testFrameScanMode(),/TDARR_FRAME_SCAN_MODE/);
  }

  delete process.env.TDARR_PREFER_RAM_CACHE;
  assert.equal(p.testPreferRamCache(),false);
  for(const truthy of ['1','true','YES',' on ']) {
   process.env.TDARR_PREFER_RAM_CACHE=truthy;
   assert.equal(p.testPreferRamCache(),true);
  }
  for(const falsy of ['0','false','NO',' off ']) {
   process.env.TDARR_PREFER_RAM_CACHE=falsy;
   assert.equal(p.testPreferRamCache(),false);
  }
  for(const bad of ['maybe','','2']) {
   process.env.TDARR_PREFER_RAM_CACHE=bad;
   assert.throws(()=>p.testPreferRamCache(),/TDARR_PREFER_RAM_CACHE/);
  }
 } finally {
  if(prevMode===undefined)delete process.env.TDARR_FRAME_SCAN_MODE;else process.env.TDARR_FRAME_SCAN_MODE=prevMode;
  if(prevRam===undefined)delete process.env.TDARR_PREFER_RAM_CACHE;else process.env.TDARR_PREFER_RAM_CACHE=prevRam;
 }

 assert.equal(p.testSampledReadIntervals(0),'0%+30');
 assert.equal(p.testSampledReadIntervals(NaN),'0%+30');
 assert.equal(p.testSampledReadIntervals(25),'0%+30');
 assert.equal(p.testSampledReadIntervals(3600),'0%+2,900%+2,1800%+2,2700%+2,3597%+3');

 const fullArgs=p.testFrameScanArgs('/media/example.mkv',0,4);
 assert.equal(fullArgs.includes('-read_intervals'),false);
 const sampledArgs=p.testFrameScanArgs('/media/example.mkv',0,4,'0%+2,900%+2');
 const riIndex=sampledArgs.indexOf('-read_intervals');
 assert.ok(riIndex>=0&&sampledArgs[riIndex+1]==='0%+2,900%+2');
 assert.equal(sampledArgs[riIndex+2],'-show_frames');
 assert.deepEqual(p.testVideoPacketScanArgs('/media/example.mkv',0),['-v','error','-select_streams','0','-show_packets','-show_entries','packet=pts_time,pos,dts_time','-of','compact=p=0:nk=0','/media/example.mkv']);
});

test('V16.19 sampled frame scan combines full packet timeline with multi-point frame inspection',async()=>{
 assert.equal(typeof p.testScanFrames,'function');
 assert.equal(typeof p.testScanPackets,'function');
 const os=require('node:os');
 const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'v1619-sampled-scan-'));
 try {
  const dummy=path.join(tempDir,'movie.mkv');
  fs.writeFileSync(dummy,'x'.repeat(4096));
  const invocationsLog=path.join(tempDir,'invocations.log');
  const scriptPath=path.join(tempDir,'fake-ffprobe.js');
  const script=`const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(invocationsLog)},JSON.stringify(args)+'\\n');
if(args.includes('-show_packets')){
  // Emit 120 out-of-decode-order B-frame packets covering 5 seconds
  const order=[0,2,1,3,4,6,5,7];
  const lines=[];
  for(let b=0;b<15;b++){
    for(const offset of order){
      const idx=b*8+offset;
      lines.push('pts_time='+(idx/24).toFixed(6)+'|dts_time='+(idx/24).toFixed(6)+'|pos='+(100+idx*32));
    }
  }
  process.stdout.write(lines.join('\\n')+'\\n');
} else if(args.includes('-show_frames')){
  if(!args.includes('-read_intervals')) process.exit(2);
  const lines=[];
  for(let i=0;i<24;i++){
    lines.push('frame|best_effort_timestamp_time='+(i/24).toFixed(6)+'|pkt_pos='+(100+i*32)+'|interlaced_frame=0|color_range=tv|color_space=bt2020nc|color_primaries=bt2020|color_transfer=smpte2084|side_datum/mastering_display_metadata:side_data_type=Mastering display metadata|side_datum/mastering_display_metadata:red_x=34000/50000|side_datum/mastering_display_metadata:red_y=16000/50000|side_datum/mastering_display_metadata:green_x=13250/50000|side_datum/mastering_display_metadata:green_y=34500/50000|side_datum/mastering_display_metadata:blue_x=7500/50000|side_datum/mastering_display_metadata:blue_y=3000/50000|side_datum/mastering_display_metadata:white_point_x=15635/50000|side_datum/mastering_display_metadata:white_point_y=16450/50000|side_datum/mastering_display_metadata:min_luminance=50/10000|side_datum/mastering_display_metadata:max_luminance=40000000/10000|side_datum/content_light_level_metadata:side_data_type=Content light level metadata|side_datum/content_light_level_metadata:max_content=1000|side_datum/content_light_level_metadata:max_average=400');
  }
  process.stdout.write(lines.join('\\n')+'\\n');
}`;
  fs.writeFileSync(scriptPath,`#!${process.execPath}\n${script}`,{mode:0o755});

  const scan=await p.testScanFrames(scriptPath,dummy,0,{
   scanMode:'sampled',
   staticMetadata:true,
   timestamps:true,
   failFast:true,
   expectedDuration:120,
   expectedFrames:120,
   expectedColor:{color_range:'tv',color_space:'bt2020nc',color_primaries:'bt2020',color_transfer:'smpte2084'}
  });
  assert.equal(scan.scanMode,'sampled');
  assert.equal(scan.frames,120,'frames count must reflect full packet timeline');
  assert.equal(scan.sampledFrames,24,'sampledFrames must record decoded window frame count');
  assert.equal(scan.timestamps.length,120);
  for(let i=1;i<scan.timestamps.length;i++) assert.ok(scan.timestamps[i]>=scan.timestamps[i-1],'packet timestamps must be sorted in presentation order');
  assert.equal(scan.staticInfo.mastering.max_luminance,'40000000/10000');
  assert.equal(Number(scan.staticInfo.light.max_content),1000);
  const recorded=fs.readFileSync(invocationsLog,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(recorded.length,2,'sampled scan must invoke packet scan then sampled frame scan');
  assert.ok(recorded[0].includes('-show_packets'));
  assert.ok(recorded[1].includes('-read_intervals'));
  assert.equal(recorded[1][recorded[1].indexOf('-read_intervals')+1],'0%+2,30%+2,60%+2,90%+2,117%+3');

  // Drift or frame count mismatch in packet timeline still fails compareVideoTimestamps
  p.testCompareTimes(scan,{...scan,timestamps:[...scan.timestamps]});
  assert.throws(()=>p.testCompareTimes(scan,{...scan,frames:119,timestamps:scan.timestamps.slice(0,119)}),/frame count differs/);
  const drifted=[...scan.timestamps];drifted[50]+=0.2;
  assert.throws(()=>p.testCompareTimes(scan,{...scan,timestamps:drifted}),/timestamp differs/);

  // Interlaced frame in sampled window still fails fast
  const badInterlace=path.join(tempDir,'fake-interlaced.js');
  fs.writeFileSync(badInterlace,`#!${process.execPath}\nconst args=process.argv.slice(2);\nif(args.includes('-show_packets')){console.log('pts_time=0.000000|dts_time=0.000000|pos=100');} else {console.log('frame|best_effort_timestamp_time=0.000000|pkt_pos=100|interlaced_frame=1');}`,{mode:0o755});
  await assert.rejects(()=>p.testScanFrames(badInterlace,dummy,0,{scanMode:'sampled',failFast:true,expectedDuration:10}),/Interlaced video frames are unsupported/);

  // Corruption diagnostic in packet scan still fails as source media corruption
  const badPacket=path.join(tempDir,'fake-corrupt-pkt.js');
  fs.writeFileSync(badPacket,`#!${process.execPath}\nconsole.error('[h264] Invalid NAL unit size (999 > 8)');console.log('pts_time=0.000000|dts_time=0.000000|pos=100');`,{mode:0o755});
  await assert.rejects(()=>p.testScanFrames(badPacket,dummy,0,{scanMode:'sampled',failFast:true,scanRole:'source',expectedDuration:10}),/\[Source media corruption\]/);

  // Real ffprobe verification on >30s B-frame Matroska stream confirms comma-separated -read_intervals + packet parity
  const child=require('node:child_process');
  const realSrc=path.join(tempDir,'real-40s.mkv');
  child.execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=24:duration=40','-an','-c:v','libx264','-preset','ultrafast','-bf','2','-y',realSrc],{stdio:'ignore'});
  const fullReal=await p.testScanFrames('ffprobe',realSrc,0,{scanMode:'full',timestamps:true,expectedDuration:40});
  const sampledReal=await p.testScanFrames('ffprobe',realSrc,0,{scanMode:'sampled',timestamps:true,expectedDuration:40});
  assert.equal(sampledReal.frames,fullReal.frames);
  assert.ok(sampledReal.sampledFrames<sampledReal.frames,'sampled mode must decode fewer frames than full mode on 40s video');
  assert.doesNotThrow(()=>p.testCompareTimes(fullReal,sampledReal),'sampled packet timestamps must match full decoded frame timestamps');
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('V16.21 buildSvtAv1HdrParams serializes mastering display and content-light metadata for SVT-AV1',()=>{
 assert.equal(typeof p.testBuildSvtAv1HdrParams,'function');
 const mastering={
  side_data_type:'Mastering display metadata',
  red_x:'35400/50000',red_y:'14600/50000',
  green_x:'8500/50000',green_y:'39850/50000',
  blue_x:'6550/50000',blue_y:'2300/50000',
  white_point_x:'15635/50000',white_point_y:'16450/50000',
  min_luminance:'50/10000',max_luminance:'40000000/10000'
 };
 const cll={side_data_type:'Content light level metadata',max_content:820,max_average:807};
 assert.equal(
  p.testBuildSvtAv1HdrParams({side_data_list:[mastering,cll]},'lp=4'),
  'lp=4:enable-hdr=1:mastering-display=G(0.1700,0.7970)B(0.1310,0.0460)R(0.7080,0.2920)WP(0.3127,0.3290)L(4000.0000,0.0050):content-light=820,807'
 );
 // Zero or missing CLL omits content-light while keeping mastering display
 assert.equal(
  p.testBuildSvtAv1HdrParams({side_data_list:[mastering,{side_data_type:'Content light level metadata',max_content:0,max_average:0}]},'lp=4'),
  'lp=4:enable-hdr=1:mastering-display=G(0.1700,0.7970)B(0.1310,0.0460)R(0.7080,0.2920)WP(0.3127,0.3290)L(4000.0000,0.0050)'
 );
 // Missing mastering display returns baseParams unchanged (or with valid CLL)
 assert.equal(p.testBuildSvtAv1HdrParams({side_data_list:[]},'lp=4'),'lp=4');
 assert.equal(p.testBuildSvtAv1HdrParams({side_data_list:[{...mastering,max_luminance:'0/0'}]},'lp=4'),'lp=4');
});

test('V16.21 buildAv1MetadataBsfArg maps SDR and HDR FFmpeg color tags to ITU-T H.273 codes',()=>{
 assert.equal(typeof p.testBuildAv1MetadataBsfArg,'function');
 assert.equal(
  p.testBuildAv1MetadataBsfArg({color_primaries:'bt709',color_transfer:'bt709',color_space:'bt709',color_range:'tv'}),
  'av1_metadata=color_primaries=1:transfer_characteristics=1:matrix_coefficients=1:color_range=tv'
 );
 assert.equal(
  p.testBuildAv1MetadataBsfArg({color_primaries:'bt2020',color_transfer:'smpte2084',color_space:'bt2020nc',color_range:'tv'}),
  'av1_metadata=color_primaries=9:transfer_characteristics=16:matrix_coefficients=9:color_range=tv'
 );
 assert.equal(
  p.testBuildAv1MetadataBsfArg({color_primaries:'bt2020',color_transfer:'arib-std-b67',color_space:'bt2020nc',color_range:'tv'}),
  'av1_metadata=color_primaries=9:transfer_characteristics=18:matrix_coefficients=9:color_range=tv'
 );
 assert.equal(
  p.testBuildAv1MetadataBsfArg({color_primaries:'bt470bg',color_transfer:'smpte170m',color_space:'bt470bg',color_range:'pc'}),
  'av1_metadata=color_primaries=5:transfer_characteristics=6:matrix_coefficients=5:color_range=pc'
 );
 assert.equal(
  p.testBuildAv1MetadataBsfArg({color_primaries:'unknown',color_transfer:'unspecified',color_space:'bt709',color_range:'unknown'}),
  'av1_metadata=matrix_coefficients=1'
 );
 assert.equal(p.testBuildAv1MetadataBsfArg({color_primaries:'unknown',color_transfer:'unknown',color_space:'unknown',color_range:'unknown'}),null);
});

test('V16.21 HDR Vivid CUVA 005.1 routes to static HDR10 conversion and strips DYNAMIC_HDR_VIVID',()=>{
 assert.equal(typeof p.testIsHdrVividSignal,'function');
 assert.equal(p.testIsHdrVividSignal('HDR Dynamic Metadata CUVA 005.1 2021 (Vivid)'),true);
 assert.equal(p.testIsHdrVividSignal('HDR Vivid, Version 1'),true);
 assert.equal(p.testIsHdrVividSignal('HDR10+'),false);
 assert.equal(p.testIsHdrVividSignal('Dolby Vision'),false);

 const vividInfo={HDR_Format:'HDR Vivid, Version 1',colour_primaries:'BT.2020',transfer_characteristics:'PQ',matrix_coefficients:'BT.2020 non-constant',colour_range:'Limited'};
 assert.equal(p.testHdrRoute(pqVideo,vividInfo,{...pqScan,hdrVivid:2}),'hdrvivid_hdr10');
 assert.throws(()=>p.testHdrRoute(pqVideo,vividInfo,pqScan),/dynamic/i);
 assert.throws(()=>p.testHdrRoute({...pqVideo,color_transfer:'bt709'},vividInfo,{...pqScan,hdrVivid:2}),/color|HDR/i);
 assert.throws(()=>p.testHdrRoute({...pqVideo,side_data_list:[dvConfig]},vividInfo,{...pqScan,hdrVivid:2,dovi:2}),/hybrid|HDR Vivid|dynamic/i);
 assert.throws(()=>p.testHdrRoute(pqVideo,{HDR_Format:'HDR10+ / HDR Vivid'},{...pqScan,hdrVivid:2,hdr10plus:2}),/hybrid|HDR Vivid|dynamic/i);
 assert.ok(p.testVideoEncodeFilter({hdrClass:'hdrvivid_hdr10',is10Bit:true,useSoftwareFallback:true,removeHdrVivid:true}).includes('sidedata=mode=delete:type=DYNAMIC_HDR_VIVID'));
});

test('V16.21 isKnownVideoCorruptionDiagnostic detects H.264 macroblock decode errors',()=>{
 assert.equal(typeof p.testIsKnownVideoCorruptionDiagnostic,'function');
 assert.equal(p.testIsKnownVideoCorruptionDiagnostic('[h264 @ 0x55] top block unavailable for requested intra mode -1'),true);
 assert.equal(p.testIsKnownVideoCorruptionDiagnostic('[h264 @ 0x55] error while decoding MB 49 0, bytestream 412181'),true);
 assert.equal(p.testIsKnownVideoCorruptionDiagnostic('Cannot allocate memory'),false);
});

test('V16.22 resolveSourceFrameScanMode forces full scan for legacy containers and codecs',()=>{
 assert.equal(typeof p.testResolveSourceFrameScanMode,'function','resolveSourceFrameScanMode hook is missing');
 assert.equal(p.testResolveSourceFrameScanMode('/media/tv/Show.mkv','matroska,webm',{codec_name:'h264'},'full'),'full');
 assert.equal(p.testResolveSourceFrameScanMode('/media/tv/Show.avi','avi',{codec_name:'h264'},'sampled'),'full');
 assert.equal(p.testResolveSourceFrameScanMode('/media/tv/Show.AVI','matroska,webm',{codec_name:'h264'},'sampled'),'full');
 for(const ext of ['.avi','.asf','.wmv','.flv','.mpg','.mpeg','.m2ts','.ts','.vob','.rm','.rmvb']) {
  assert.equal(p.testResolveSourceFrameScanMode(`/media/tv/Show${ext}`,'mov,mp4',{codec_name:'h264'},'sampled'),'full',ext);
 }
 for(const fmt of ['avi','asf','flv','mpeg','mpegts','mpegvideo','rm','svcd','vob','matroska,avi']) {
  assert.equal(p.testResolveSourceFrameScanMode('/media/tv/Show.bin',fmt,{codec_name:'h264'},'sampled'),'full',fmt);
 }
 for(const codec of ['mpeg4','msmpeg4v1','msmpeg4v2','msmpeg4v3','wmv1','wmv2','wmv3','mpeg1video','mpeg2video']) {
  assert.equal(p.testResolveSourceFrameScanMode('/media/tv/Show.mkv','matroska,webm',{codec_name:codec},'sampled'),'full',codec);
 }
 for(const [file,fmt,codec] of [
  ['/media/tv/Show.mkv','matroska,webm','h264'],
  ['/media/tv/Show.mkv','matroska,webm','hevc'],
  ['/media/tv/Show.mp4','mov,mp4,m4a,3gp,3g2,mj2','av1'],
  ['/media/tv/Show.webm','matroska,webm','vp9']
 ]) {
  assert.equal(p.testResolveSourceFrameScanMode(file,fmt,{codec_name:codec},'sampled'),'sampled',`${file}:${codec}`);
 }
});

test('V16.22 inspectVideoFrames falls back from sampled to full scan when packet timeline has missing PTS',async()=>{
 const os=require('node:os');
 const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'v1622-pts-fallback-'));
 try {
  const dummy=path.join(tempDir,'legacy.avi');
  fs.writeFileSync(dummy,'x'.repeat(2048));
  const invocationsLog=path.join(tempDir,'invocations.log');
  const scriptPath=path.join(tempDir,'fake-ffprobe.js');
  // Emit 6 packets (with N/A pts_time on I/P packets like AVI XviD) vs 5 decoded frames
  const script=`const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(invocationsLog)},JSON.stringify(args)+'\\n');
if(args.includes('-show_packets')){
  process.stdout.write([
    'pts_time=N/A|dts_time=0.000000|pos=100',
    'pts_time=N/A|dts_time=0.040000|pos=200',
    'pts_time=0.080000|dts_time=0.080000|pos=300',
    'pts_time=0.120000|dts_time=0.120000|pos=400',
    'pts_time=N/A|dts_time=0.160000|pos=500',
    'pts_time=0.200000|dts_time=0.200000|pos=600'
  ].join('\\n')+'\\n');
} else if(args.includes('-show_frames')){
  if(args.includes('-read_intervals')) process.exit(2);
  const lines=[];
  for(let i=0;i<5;i++){
    lines.push('frame|best_effort_timestamp_time='+(i*0.04).toFixed(6)+'|pkt_pos='+(100+i*100)+'|interlaced_frame=0|color_range=tv|color_space=bt470bg|color_primaries=bt470bg|color_transfer=bt470bg');
  }
  process.stdout.write(lines.join('\\n')+'\\n');
}`;
  fs.writeFileSync(scriptPath,`#!${process.execPath}\n${script}`,{mode:0o755});

  const scan=await p.testScanFrames(scriptPath,dummy,0,{
   scanMode:'sampled',
   staticMetadata:true,
   timestamps:true,
   failFast:true,
   expectedDuration:1,
   expectedFrames:5,
   expectedColor:{color_range:'tv',color_space:'bt470bg',color_primaries:'bt470bg',color_transfer:'bt470bg'}
  });
  assert.notEqual(scan.scanMode,'sampled','missing packet PTS must switch scanMode away from sampled');
  assert.equal(scan.frames,5,'frames count must reflect decoded frames (5) rather than raw packets (6)');
  assert.deepEqual(scan.timestamps,[0,0.04,0.08,0.12,0.16]);
  const recorded=fs.readFileSync(invocationsLog,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(recorded.length,2,'must run packet probe then full frame scan');
  assert.ok(recorded[0].includes('-show_packets'));
  assert.ok(recorded[1].includes('-show_frames'));
  assert.equal(recorded[1].includes('-read_intervals'),false,'fallback frame scan must not use -read_intervals');
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('V16.24 inspectVideoFrames retries full sequential scan when sampled seek hits open-GOP POC error, while still rejecting genuine corruption and infrastructure errors',async()=>{
 const os=require('node:os');
 const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'v1624-opengop-fallback-'));
 try {
  const dummy=path.join(tempDir,'open-gop.mkv');
  fs.writeFileSync(dummy,'x'.repeat(2048));
  const pktLines=[
   'pts_time=0.000000|dts_time=0.000000|pos=100',
   'pts_time=0.041708|dts_time=0.041708|pos=200',
   'pts_time=0.083417|dts_time=0.083417|pos=300',
   'pts_time=0.125125|dts_time=0.125125|pos=400',
   'pts_time=0.166833|dts_time=0.166833|pos=500'
  ].join('\n')+'\n';
  const frameLines=Array.from({length:5},(_,i)=>'frame|best_effort_timestamp_time='+(i*(1001/24000)).toFixed(6)+'|pkt_pos='+(100+i*100)+'|interlaced_frame=0|color_range=tv|color_space=bt709|color_primaries=bt709|color_transfer=bt709').join('\n')+'\n';

  const wrapProbe=(body)=> {
   const jsPath=path.join(tempDir,`probe-${Math.random().toString(16).slice(2)}.js`);
   fs.writeFileSync(jsPath,body);
   return `#!/bin/sh\nexec env -u NODE_V8_COVERAGE ${JSON.stringify(process.execPath)} ${JSON.stringify(jsPath)} "$@"\n`;
  };

  // 1. Open-GOP seek error on sampled -read_intervals recovers on full sequential scan
  const recoverInvocations=path.join(tempDir,'recover.log');
  const recoverProbe=path.join(tempDir,'recover-ffprobe.sh');
  fs.writeFileSync(recoverProbe,wrapProbe(`
const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(recoverInvocations)},JSON.stringify(args)+'\\n');
if(args.includes('-show_packets')){
  process.stdout.write(${JSON.stringify(pktLines)});
} else if(args.includes('-show_frames')&&args.includes('-read_intervals')){
  process.stderr.write('[hevc @ 0x558042fe6bc0] Could not find ref with POC 281\\n[hevc @ 0x558042fe6bc0] Error constructing the frame RPS.\\n');
  process.stdout.write('frame|best_effort_timestamp_time=0.000000|pkt_pos=100|interlaced_frame=0|color_range=tv|color_space=bt709|color_primaries=bt709|color_transfer=bt709\\n');
} else if(args.includes('-show_frames')){
  process.stdout.write(${JSON.stringify(frameLines)});
}`),{mode:0o755});
  const fallbackEvents=[];
  const scan=await p.testScanFrames(recoverProbe,dummy,0,{
   scanMode:'sampled',
   staticMetadata:true,
   timestamps:true,
   failFast:true,
   scanRole:'source',
   expectedDuration:40,
   expectedFrames:5,
   expectedColor:{color_range:'tv',color_space:'bt709',color_primaries:'bt709',color_transfer:'bt709'},
   onFallback:err=>fallbackEvents.push(String(err?.message||err))
  });
  assert.equal(fallbackEvents.length,1,'onFallback must fire once on sampled seek recovery');
  assert.notEqual(scan.scanMode,'sampled','recovered scan must report non-sampled mode');
  assert.equal(scan.frames,5);
  assert.deepEqual(scan.timestamps,[0,0.041708,0.083417,0.125125,0.166833]);
  const recoverCalls=fs.readFileSync(recoverInvocations,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(recoverCalls.length,3,'must invoke packet scan, sampled frame scan, then full sequential frame scan');
  assert.ok(recoverCalls[0].includes('-show_packets'));
  assert.ok(recoverCalls[1].includes('-show_frames')&&recoverCalls[1].includes('-read_intervals'));
  assert.ok(recoverCalls[2].includes('-show_frames')&&!recoverCalls[2].includes('-read_intervals'));

  // 2. Genuine corruption present in full sequential scan still fails after 3 invocations (no infinite recursion)
  const corruptInvocations=path.join(tempDir,'corrupt.log');
  const corruptProbe=path.join(tempDir,'corrupt-ffprobe.sh');
  fs.writeFileSync(corruptProbe,wrapProbe(`
const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(corruptInvocations)},JSON.stringify(args)+'\\n');
if(args.includes('-show_packets')){
  process.stdout.write(${JSON.stringify(pktLines)});
} else if(args.includes('-show_frames')){
  process.stderr.write('[hevc @ 0x558042fe6bc0] Could not find ref with POC 281\\n');
  process.stdout.write('frame|best_effort_timestamp_time=0.000000|pkt_pos=100|interlaced_frame=0|color_range=tv|color_space=bt709|color_primaries=bt709|color_transfer=bt709\\n');
}`),{mode:0o755});
  await assert.rejects(()=>p.testScanFrames(corruptProbe,dummy,0,{
   scanMode:'sampled',
   staticMetadata:true,
   timestamps:true,
   failFast:true,
   scanRole:'source',
   expectedDuration:40,
   expectedFrames:5,
   expectedColor:{color_range:'tv',color_space:'bt709',color_primaries:'bt709',color_transfer:'bt709'}
  }),/\[Source media corruption\]/);
  const corruptCalls=fs.readFileSync(corruptInvocations,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(corruptCalls.length,3,'genuine corruption must retry once in full mode and then reject');

  // 3. Infrastructure error in sampled frame scan must NOT retry full scan
  const infraInvocations=path.join(tempDir,'infra.log');
  const infraProbe=path.join(tempDir,'infra-ffprobe.sh');
  fs.writeFileSync(infraProbe,wrapProbe(`
const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(infraInvocations)},JSON.stringify(args)+'\\n');
if(args.includes('-show_packets')){
  process.stdout.write(${JSON.stringify(pktLines)});
} else if(args.includes('-show_frames')){
  process.stderr.write('Error while decoding stream #0:0: Cannot allocate memory\\n');
  process.exit(1);
}`),{mode:0o755});
  await assert.rejects(()=>p.testScanFrames(infraProbe,dummy,0,{
   scanMode:'sampled',
   staticMetadata:true,
   timestamps:true,
   failFast:true,
   scanRole:'source',
   expectedDuration:40,
   expectedFrames:5
  }),/Frame scanner could not complete/);
  const infraCalls=fs.readFileSync(infraInvocations,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(infraCalls.length,2,'infrastructure failure must not trigger full-scan retry');
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('V16.22 validateOutput backfills HDR10 metadata from non-conflicting frame staticInfo when stream header omits it',async()=>{
 const os=require('node:os');
 const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'v1622-hdr10-backfill-'));
 try {
  const srcPath=path.join(tempDir,'source.mkv');
  const outPath=path.join(tempDir,'candidate.mkv');
  fs.writeFileSync(srcPath,'src');
  fs.writeFileSync(outPath,'out');
  const sourceMastering={
   side_data_type:'Mastering display metadata',
   red_x:'35400/50000',red_y:'14600/50000',
   green_x:'8500/50000',green_y:'39850/50000',
   blue_x:'6550/50000',blue_y:'2300/50000',
   white_point_x:'15635/50000',white_point_y:'16450/50000',
   min_luminance:'50/10000',max_luminance:'40000000/10000'
  };
  const sourceLight={side_data_type:'Content light level metadata',max_content:820,max_average:807};
  const sourceHdr={
   codec_name:'hevc',codec_type:'video',index:0,width:3840,height:2160,
   sample_aspect_ratio:'1:1',field_order:'progressive',
   color_primaries:'bt2020',color_transfer:'smpte2084',color_space:'bt2020nc',color_range:'tv',
   side_data_list:[sourceMastering,sourceLight]
  };
  const frameMastering={
   side_data_type:'Mastering display metadata',
   red_x:'46399/65536',red_y:'19137/65536',
   green_x:'11141/65536',green_y:'52232/65536',
   blue_x:'8585/65536',blue_y:'3015/65536',
   white_point_x:'20493/65536',white_point_y:'21561/65536',
   min_luminance:'82/16384',max_luminance:'1024000/256'
  };
  const frameLight={side_data_type:'Content light level metadata',max_content:820,max_average:807};
  const statePath=path.join(tempDir,'state.json');
  const fakeFfprobe=path.join(tempDir,'fake-ffprobe.js');
  const fakeFfmpeg=path.join(tempDir,'fake-ffmpeg.js');
  const ffprobeScript=`const fs=require('node:fs');
const args=process.argv.slice(2);
const file=args[args.length-1];
const state=JSON.parse(fs.readFileSync(${JSON.stringify(statePath)},'utf8'));
if(args.includes('-show_format')&&args.includes('-show_streams')){
  if(file===state.srcPath){
    process.stdout.write(JSON.stringify({format:{duration:'1.0'},streams:[state.sourceStream]}));
  } else {
    process.stdout.write(JSON.stringify({format:{duration:'1.0',tags:{encoded_by:'ArcAV1_SVTAV1_HDRFallback_V15'}},streams:[state.candidateStream]}));
  }
} else if(args.includes('-show_packets')){
  process.stdout.write([
    'pts_time=0.000000|dts_time=0.000000|duration_time=0.041708|pos=100',
    'pts_time=0.041708|dts_time=0.041708|duration_time=0.041708|pos=200'
  ].join('\\n')+'\\n');
} else if(args.includes('-show_frames')){
  if(state.frameLines){
    process.stdout.write(state.frameLines.join('\\n')+'\\n');
  }
}`;
  const ffmpegScript=`process.stdout.write('frame=2\\nprogress=end\\n');`;
  fs.writeFileSync(fakeFfprobe,`#!${process.execPath}\n${ffprobeScript}`,{mode:0o755});
  fs.writeFileSync(fakeFfmpeg,`#!${process.execPath}\n${ffmpegScript}`,{mode:0o755});

  const makeFrameLine=(mastering,light,pts='0.000000',extra='')=>{
   const parts=['frame',`best_effort_timestamp_time=${pts}`,'pkt_pos=100','interlaced_frame=0','color_range=tv','color_space=bt2020nc','color_primaries=bt2020','color_transfer=smpte2084'];
   if(mastering){
    parts.push('side_datum/mastering_display_metadata:side_data_type=Mastering display metadata');
    for(const k of ['red_x','red_y','green_x','green_y','blue_x','blue_y','white_point_x','white_point_y','min_luminance','max_luminance']) {
     parts.push(`side_datum/mastering_display_metadata:${k}=${mastering[k]}`);
    }
   }
   if(light){
    parts.push('side_datum/content_light_level_metadata:side_data_type=Content light level metadata');
    parts.push(`side_datum/content_light_level_metadata:max_content=${light.max_content}`);
    parts.push(`side_datum/content_light_level_metadata:max_average=${light.max_average}`);
   }
   if(extra) parts.push(extra);
   return parts.join('|');
  };

  const baseCandidate={
   codec_name:'av1',codec_type:'video',index:0,width:3840,height:2160,
   sample_aspect_ratio:'1:1',field_order:'progressive',
   color_primaries:'bt2020',color_transfer:'smpte2084',color_space:'bt2020nc',color_range:'tv',
   side_data_list:[]
  };
  const sourceFrameScan={frames:2,timestamps:[0,0.041708],interlaced:0,dovi:0,hdr10plus:0,hdrVivid:0,otherDynamic:0,colorInfo:{conflict:false},staticInfo:{mastering:sourceMastering,light:sourceLight,conflict:false}};
  const expectedBase={
   codec:'av1',audio:0,subtitle:0,sourceVideoIndex:0,audioIndices:[],subtitleIndices:[],
   ffmpegBin:fakeFfmpeg,scanMode:'full',hdr10:true,sourceHdr:sourceHdr,sourceFrameScan
  };

  // Pass case: candidate MKV stream header omits HDR10 side_data_list, but decoded AV1 OBU frames have matching HDR10 metadata
  fs.writeFileSync(statePath,JSON.stringify({srcPath,sourceStream:sourceHdr,candidateStream:baseCandidate,frameLines:[makeFrameLine(frameMastering,frameLight,'0.000000'),makeFrameLine(frameMastering,frameLight,'0.041708')]}));
  await assert.doesNotReject(()=>p.testValidate(fakeFfprobe,srcPath,outPath,expectedBase));

  // Reject case 1: both stream header and decoded frame staticInfo omit Mastering display metadata
  fs.writeFileSync(statePath,JSON.stringify({srcPath,sourceStream:sourceHdr,candidateStream:baseCandidate,frameLines:[makeFrameLine(null,frameLight,'0.000000'),makeFrameLine(null,frameLight,'0.041708')]}));
  await assert.rejects(()=>p.testValidate(fakeFfprobe,srcPath,outPath,expectedBase),/HDR10 metadata missing: Mastering display metadata/);

  // Reject case 2: conflicting staticInfo in decoded frames must NOT backfill stream metadata
  const conflictingFrame2=makeFrameLine({...frameMastering,max_luminance:'1000/1'},frameLight,'0.041708');
  fs.writeFileSync(statePath,JSON.stringify({srcPath,sourceStream:sourceHdr,candidateStream:baseCandidate,frameLines:[makeFrameLine(frameMastering,frameLight,'0.000000'),conflictingFrame2]}));
  await assert.rejects(()=>p.testValidate(fakeFfprobe,srcPath,outPath,expectedBase),/HDR10 metadata missing|Conflicting or changing static HDR metadata/);

  // Reject case 3: stream header already has wrong/clamped Mastering display metadata — must NOT be overwritten by frame staticInfo
  const wrongStreamMastering={...frameMastering,green_y:'10000/65536'};
  fs.writeFileSync(statePath,JSON.stringify({srcPath,sourceStream:sourceHdr,candidateStream:{...baseCandidate,side_data_list:[wrongStreamMastering,frameLight]},frameLines:[makeFrameLine(frameMastering,frameLight,'0.000000'),makeFrameLine(frameMastering,frameLight,'0.041708')]}));
  await assert.rejects(()=>p.testValidate(fakeFfprobe,srcPath,outPath,expectedBase),/HDR10 metadata changed: Mastering display metadata/);
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('V16.23 bounded trailing outro-card mastering-display normalization allows tail switch and rejects mid-movie or oversized switches',async()=>{
 const os=require('node:os');
 const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'v1623-outro-splice-'));
 try {
  const dummy=path.join(tempDir,'dora.mkv');
  fs.writeFileSync(dummy,'x'.repeat(2048));
  const p3Mastering={
   side_data_type:'Mastering display metadata',
   red_x:'34000/50000',red_y:'16000/50000',
   green_x:'13250/50000',green_y:'34500/50000',
   blue_x:'7500/50000',blue_y:'3000/50000',
   white_point_x:'15635/50000',white_point_y:'16450/50000',
   min_luminance:'1/10000',max_luminance:'10000000/10000'
  };
  const bt2020Mastering={
   side_data_type:'Mastering display metadata',
   red_x:'35400/50000',red_y:'14600/50000',
   green_x:'8500/50000',green_y:'39850/50000',
   blue_x:'6550/50000',blue_y:'2300/50000',
   white_point_x:'15635/50000',white_point_y:'16450/50000',
   min_luminance:'1/10000',max_luminance:'10000000/10000'
  };
  const makeFrameLine=(mastering,pts)=>{
   const parts=['frame',`best_effort_timestamp_time=${pts.toFixed(6)}`,'pkt_pos=100','interlaced_frame=0','color_range=tv','color_space=bt2020nc','color_primaries=bt2020','color_transfer=smpte2084'];
   parts.push('side_datum/mastering_display_metadata:side_data_type=Mastering display metadata');
   for(const k of ['red_x','red_y','green_x','green_y','blue_x','blue_y','white_point_x','white_point_y','min_luminance','max_luminance']) {
    parts.push(`side_datum/mastering_display_metadata:${k}=${mastering[k]}`);
   }
   parts.push('side_datum/content_light_level_metadata:side_data_type=Content light level metadata','side_datum/content_light_level_metadata:max_content=0','side_datum/content_light_level_metadata:max_average=0');
   return parts.join('|');
  };

  const statePath=path.join(tempDir,'state.json');
  const invocationsLog=path.join(tempDir,'invocations.log');
  const scriptPath=path.join(tempDir,'fake-ffprobe.js');
  const script=`const fs=require('node:fs');
const args=process.argv.slice(2);
const state=JSON.parse(fs.readFileSync(${JSON.stringify(statePath)},'utf8'));
fs.appendFileSync(${JSON.stringify(invocationsLog)},JSON.stringify(args)+'\\n');
if(args.includes('-show_packets')){
  process.stdout.write(state.packets.join('\\n')+'\\n');
} else if(args.includes('-show_frames')){
  const riIdx=args.indexOf('-read_intervals');
  const ri=riIdx>=0?args[riIdx+1]:'full';
  const out=state.framesByInterval[ri] || [];
  process.stdout.write(out.join('\\n')+'\\n');
}`;
  fs.writeFileSync(scriptPath,`#!${process.execPath}\n${script}`,{mode:0o755});

  const expectedColor={color_range:'tv',color_space:'bt2020nc',color_primaries:'bt2020',color_transfer:'smpte2084'};

  // 1. Pass case (full mode): 996 frames P3 + 4 trailing frames BT.2020 over 6000s (last ~19s)
  const fullPassFrames=[];
  for(let i=0;i<996;i++) fullPassFrames.push(makeFrameLine(p3Mastering,i*6));
  for(let i=0;i<4;i++) fullPassFrames.push(makeFrameLine(bt2020Mastering,5981+i*5));
  fs.writeFileSync(statePath,JSON.stringify({packets:[],framesByInterval:{full:fullPassFrames}}));
  const fullScan=await p.testScanFrames(scriptPath,dummy,0,{
   scanMode:'full',staticMetadata:true,timestamps:true,failFast:true,
   allowIntroMasteringSplice:true,expectedDuration:6000,expectedFrames:1000,expectedColor
  });
  assert.equal(fullScan.staticInfo.conflict,false);
  assert.equal(fullScan.staticInfo.mastering.red_x,'34000/50000','main mastering display must remain Display P3');
  assert.ok(fullScan.staticInfo.outroSplice,'outroSplice must be recorded');
  assert.equal(fullScan.staticInfo.outroSplice.outroFrames,4);
  assert.equal(fullScan.staticInfo.outroSplice.outroMastering.red_x,'35400/50000');

  const normFull=p.testNormalizeIntroMasteringSplice({...expectedColor,side_data_list:[p3Mastering]},fullScan);
  assert.equal(normFull.masteringDisplayArg,'G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)');
  assert.equal(normFull.metadata.side_data_list.find(x=>x.side_data_type==='Mastering display metadata').red_x,'34000/50000');
  assert.ok(normFull.normalized.outroSplice);
  assert.equal(normFull.normalized.outroSplice.outroFrames,4);

  // 2. Pass case (sampled mode): 6164s movie, tail at 6161s switches to BT.2020, boundary check at 6134%+#3 confirms P3
  const packets=[];
  for(let i=0;i<100;i++) packets.push(`pts_time=${(i*61.64).toFixed(6)}|dts_time=${(i*61.64).toFixed(6)}|pos=${100+i*32}`);
  const sampledRi='0%+2,1541%+2,3082%+2,4623%+2,6161%+3';
  const sampledFrames=[
   makeFrameLine(p3Mastering,0),makeFrameLine(p3Mastering,1541),
   makeFrameLine(p3Mastering,3082),makeFrameLine(p3Mastering,4623),
   makeFrameLine(bt2020Mastering,6161),makeFrameLine(bt2020Mastering,6162)
  ];
  fs.writeFileSync(invocationsLog,'');
  fs.writeFileSync(statePath,JSON.stringify({
   packets,
   framesByInterval:{
    [sampledRi]:sampledFrames,
    '6134%+#3':[makeFrameLine(p3Mastering,6134),makeFrameLine(p3Mastering,6134.042)]
   }
  }));
  const sampledScan=await p.testScanFrames(scriptPath,dummy,0,{
   scanMode:'sampled',staticMetadata:true,timestamps:true,failFast:true,
   allowIntroMasteringSplice:true,expectedDuration:6164,expectedFrames:100,expectedColor
  });
  assert.equal(sampledScan.staticInfo.conflict,false);
  assert.equal(sampledScan.staticInfo.mastering.red_x,'34000/50000');
  assert.equal(sampledScan.staticInfo.outroSplice.verifiedBoundaryTs,6134);
  const invocations=fs.readFileSync(invocationsLog,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(invocations.length,3,'sampled outro verification must run packet scan, sampled scan, and boundary check');
  assert.equal(invocations[2][invocations[2].indexOf('-read_intervals')+1],'6134%+#3');
  const normSampled=p.testNormalizeIntroMasteringSplice({...expectedColor,side_data_list:[bt2020Mastering]},sampledScan);
  assert.equal(normSampled.masteringDisplayArg,'G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)');
  assert.equal(normSampled.metadata.side_data_list.find(x=>x.side_data_type==='Mastering display metadata').red_x,'34000/50000');
  assert.equal(normSampled.normalized.outroSplice.verifiedBoundaryTs,6134);

  // 3. Reject case 1 (sampled mode): mid-movie switch (boundary at 6134s is already BT.2020)
  fs.writeFileSync(statePath,JSON.stringify({
   packets,
   framesByInterval:{
    [sampledRi]:sampledFrames,
    '6134%+#3':[makeFrameLine(bt2020Mastering,6134),makeFrameLine(bt2020Mastering,6134.042)]
   }
  }));
  await assert.rejects(()=>p.testScanFrames(scriptPath,dummy,0,{
   scanMode:'sampled',staticMetadata:true,timestamps:true,failFast:true,
   allowIntroMasteringSplice:true,expectedDuration:6164,expectedFrames:100,expectedColor
  }),/Conflicting or changing static HDR metadata/);

  // 4. Reject case 2 (full mode): switch reverts back to main Display P3 in the tail
  const revertFrames=[...fullPassFrames,makeFrameLine(p3Mastering,5999)];
  fs.writeFileSync(statePath,JSON.stringify({packets:[],framesByInterval:{full:revertFrames}}));
  await assert.rejects(()=>p.testScanFrames(scriptPath,dummy,0,{
   scanMode:'full',staticMetadata:true,timestamps:true,failFast:true,
   allowIntroMasteringSplice:true,expectedDuration:6000,expectedFrames:1001,expectedColor
  }),/Conflicting or changing static HDR metadata/);

  // 5. Reject case 3 (full mode): outro exceeds 0.5% / 30s bound (10 frames out of 1000 = 1.0%)
  const oversizedOutro=[];
  for(let i=0;i<990;i++) oversizedOutro.push(makeFrameLine(p3Mastering,i*6));
  for(let i=0;i<10;i++) oversizedOutro.push(makeFrameLine(bt2020Mastering,5940+i*6));
  fs.writeFileSync(statePath,JSON.stringify({packets:[],framesByInterval:{full:oversizedOutro}}));
  await assert.rejects(()=>p.testScanFrames(scriptPath,dummy,0,{
   scanMode:'full',staticMetadata:true,timestamps:true,failFast:true,
   allowIntroMasteringSplice:true,expectedDuration:6000,expectedFrames:1000,expectedColor
  }),/Conflicting or changing static HDR metadata/);

  // 6. Reject case 4: isSdrWithOrphanStaticHdr must return false when outroSplice is present
  assert.equal(p.testIsSdrWithOrphanStaticHdr(
   {color_primaries:'bt709',color_transfer:'bt709',color_space:'bt709',side_data_list:[p3Mastering]},
   {colour_primaries:'BT.709',transfer_characteristics:'BT.709',matrix_coefficients:'BT.709'},
   {frames:1000,dovi:0,hdr10plus:0,hdrVivid:0,otherDynamic:0,staticInfo:{mastering:p3Mastering,light:null,conflict:false,outroSplice:fullScan.staticInfo.outroSplice}}
  ),false);
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('V16.22 isKnownVideoCorruptionDiagnostic classifies Matroska EBML header/number corruption',()=>{
 assert.equal(
  p.testIsKnownVideoCorruptionDiagnostic('[matroska,webm @ 0x5559f2c114c0] 0x00 at pos 2866228784 (0xaad72e30) invalid as first byte of an EBML number'),
  true
 );
 assert.equal(
  p.testIsKnownVideoCorruptionDiagnostic('[matroska,webm @ 0x5559f2c114c0] EBML header parsing failed'),
  true
 );
 assert.equal(
  p.testIsKnownVideoCorruptionDiagnostic('[matroska,webm @ 0x5559f2c114c0] Read error at pos. 1234: Input/output error'),
  false
 );
});

test('V16.22 verifySampledPrefixTimestampsWithBestEffort recovers MP4 ctts prefix ordering via best_effort_timestamp_time',async()=>{
 assert.equal(typeof p.testVerifySampledPrefixTimestampsWithBestEffort,'function');
 const os=require('node:os');
 const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'tdarr-ctts-prefix-'));
 try {
  const statePath=path.join(tempDir,'state.json');
  const scriptPath=path.join(tempDir,'fake-ffprobe.sh');
  const dummy=path.join(tempDir,'source.mp4');
  fs.writeFileSync(dummy,'dummy');
  fs.writeFileSync(scriptPath,`#!/usr/bin/env node
const fs=require('node:fs');
const state=JSON.parse(fs.readFileSync(${JSON.stringify(statePath)},'utf8'));
for(const line of state.frames) process.stdout.write(line+'\\n');
`,{mode:0o755});
  // Exact London Has Fallen frame 0..11 pattern: raw pts_time steps backward on frames 3 & 5, best_effort_timestamp_time is monotonic
  const londonFrames=[
   'frame|pts_time=0.000000|best_effort_timestamp_time=0.000000',
   'frame|pts_time=0.041708|best_effort_timestamp_time=0.041708',
   'frame|pts_time=0.083417|best_effort_timestamp_time=0.083417',
   'frame|pts_time=0.062542|best_effort_timestamp_time=0.125125',
   'frame|pts_time=0.166833|best_effort_timestamp_time=0.166833',
   'frame|pts_time=0.104250|best_effort_timestamp_time=0.208542',
   'frame|pts_time=0.250250|best_effort_timestamp_time=0.250250',
   'frame|pts_time=0.291958|best_effort_timestamp_time=0.291958',
   'frame|pts_time=0.333667|best_effort_timestamp_time=0.333667',
   'frame|pts_time=0.375375|best_effort_timestamp_time=0.375375',
   'frame|pts_time=0.417083|best_effort_timestamp_time=0.417083',
   'frame|pts_time=0.583917|best_effort_timestamp_time=0.583917'
  ];
  fs.writeFileSync(statePath,JSON.stringify({frames:londonFrames}));
  const sampledSource={
   frames:12,
   scanMode:'sampled',
   timestamps:[0.000000,0.041708,0.062542,0.083417,0.104250,0.166833,0.250250,0.291958,0.333667,0.375375,0.417083,0.583917]
  };
  const cleanOutput={
   frames:12,
   scanMode:'sampled',
   timestamps:[0.000,0.042,0.083,0.125,0.167,0.209,0.250,0.292,0.334,0.375,0.417,0.584]
  };
  const recovered=await p.testVerifySampledPrefixTimestampsWithBestEffort(scriptPath,dummy,0,sampledSource,cleanOutput,4);
  assert.equal(recovered,true);

  // Genuine timing drift in candidate must still reject
  const driftedOutput={...cleanOutput,timestamps:[0.000,0.042,0.083,0.125,0.280,0.209,0.250,0.292,0.334,0.375,0.417,0.584]};
  await assert.rejects(()=>p.testVerifySampledPrefixTimestampsWithBestEffort(scriptPath,dummy,0,sampledSource,driftedOutput,4),/timestamp/i);

  // Without an actual pts_time vs best_effort_timestamp_time ctts discrepancy, recovery must NOT suppress a mismatch
  const cleanSourceFrames=londonFrames.map((_,i)=>{
   const t=sampledSource.timestamps[i].toFixed(6);
   return `frame|pts_time=${t}|best_effort_timestamp_time=${t}`;
  });
  fs.writeFileSync(statePath,JSON.stringify({frames:cleanSourceFrames}));
  assert.equal(await p.testVerifySampledPrefixTimestampsWithBestEffort(scriptPath,dummy,0,sampledSource,cleanOutput,4),false);
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('V16.25 verifySampledPrefixTimestampsWithBestEffort requests +16 lookahead frames to avoid HEVC B-frame tail truncation',async()=>{
 const os=require('node:os');
 const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'tdarr-ctts-lookahead-'));
 try {
  const scriptPath=path.join(tempDir,'fake-ffprobe-lookahead.sh');
  const dummy=path.join(tempDir,'source.mp4');
  fs.writeFileSync(dummy,'dummy');
  // Simulates ffprobe -read_intervals %+#N: the last 2 frames of the interval are flushed early (timestamps jump ahead)
  fs.writeFileSync(scriptPath,`#!/usr/bin/env node
const argv=process.argv;
const spec=argv[argv.indexOf('-read_intervals')+1]||'';
const m=spec.match(/^%\\+#(\\d+)$/);
const count=m?Number(m[1]):32;
const step=1001/24000;
for(let i=0;i<count;i++){
  const pts=(i===3?0.062542:i===5?0.104250:i*step).toFixed(6);
  const be=((i>=count-2?i+2:i)*step).toFixed(6);
  process.stdout.write('frame|pts_time='+pts+'|best_effort_timestamp_time='+be+'\\n');
}
`,{mode:0o755});
  const total=60,step=1001/24000;
  const srcTs=Array.from({length:total},(_,i)=>i===3?0.062542:i===5?0.104250:i*step);
  const outTs=Array.from({length:total},(_,i)=>Number((i*step).toFixed(3)));
  const recovered=await p.testVerifySampledPrefixTimestampsWithBestEffort(scriptPath,dummy,0,{frames:total,scanMode:'sampled',timestamps:srcTs},{frames:total,scanMode:'sampled',timestamps:outTs},4);
  assert.equal(recovered,true);
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('V16.26 luminance-only mastering display metadata reports incomplete static HDR metadata instead of conflict',async()=>{
 const nodeOs=require('node:os');
 const tempDir=fs.mkdtempSync(path.join(nodeOs.tmpdir(),'tdarr-hdr-incomplete-'));
 try {
  const dummyMedia=path.join(tempDir,'got-hdr.mkv');
  fs.writeFileSync(dummyMedia,'dummy');
  const scriptPath=path.join(tempDir,'ffprobe-incomplete');
  const line='frame|best_effort_timestamp_time=0.000000|color_range=tv|color_space=bt2020nc|color_primaries=bt2020|color_transfer=smpte2084|side_datum/mastering_display_metadata:side_data_type=Mastering display metadata|side_datum/mastering_display_metadata:min_luminance=2568559/1284279439|side_datum/mastering_display_metadata:max_luminance=1000/1';
  const outFile=path.join(tempDir,'lines.txt');
  fs.writeFileSync(outFile,`${line}\n`);
  fs.writeFileSync(scriptPath,`#!/bin/sh\nexec cat '${outFile.replace(/'/g,"'\\''")}'\n`);
  fs.chmodSync(scriptPath,0o755);
  await assert.rejects(
   ()=>p.testScanFrames(scriptPath,dummyMedia,0,{scanMode:'full',staticMetadata:true,timestamps:true,failFast:true,scanRole:'source',allowIntroMasteringSplice:true}),
   /Static HDR metadata is incomplete in decoded frames/
  );
  const scan=await p.testScanFrames(scriptPath,dummyMedia,0,{scanMode:'full',staticMetadata:true,timestamps:true,failFast:false,scanRole:'source',allowIntroMasteringSplice:true});
  assert.equal(scan.staticInfo.conflict,true);
  assert.equal(scan.staticInfo.incomplete,true);
 } finally {
  fs.rmSync(tempDir,{recursive:true,force:true});
 }
});

test('detectFrozenVideoTimestamps flags sustained identical PTS runs as corrupt while ignoring short ties and advancing PTS',()=>{
 const detect=p.testDetectFrozenVideoTimestamps;
 assert.equal(typeof detect,'function');
 // Normal advancing 24fps stream -> not frozen
 const advancing=Array.from({length:250},(_,i)=>Number((i*1001/24000).toFixed(6)));
 assert.equal(detect({frames:advancing.length,timestamps:advancing}).frozen,false);
 // Short duplicate tie run (e.g. 5 frames) -> not frozen
 const shortTie=advancing.slice();
 for(let i=100;i<105;i++)shortTie[i]=shortTie[99];
 const shortRes=detect({frames:shortTie.length,timestamps:shortTie});
 assert.equal(shortRes.frozen,false);
 assert.equal(shortRes.maxRun,6);
 assert.equal(shortRes.totalDuplicateTies,5);
 // Yellow Mirror-style frozen tail (1537 consecutive frames stuck at 1513.554s) -> frozen
 const frozenTail=Array.from({length:300},(_,i)=>i<50?Number((1511.5+i*0.0417).toFixed(3)):1513.554);
 const tailRes=detect({frames:frozenTail.length,timestamps:frozenTail});
 assert.equal(tailRes.frozen,true);
 assert.equal(tailRes.maxRun,250);
 assert.equal(tailRes.startIndex,50);
 assert.equal(tailRes.endIndex,299);
 assert.equal(tailRes.timestamp,1513.554);
 // Missing or NaN timestamps -> safe non-frozen result (handled by compareVideoTimestamps)
 assert.equal(detect({frames:0,timestamps:[]}).frozen,false);
 assert.equal(detect(null).frozen,false);
 const nanRun=Array.from({length:120},()=>NaN);
 assert.equal(detect({frames:nanRun.length,timestamps:nanRun}).frozen,false);
});
