#!/usr/bin/env python3
import hashlib, json, os, pathlib, re, sys
scripts_dir=pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(scripts_dir))
from stage_signatures import STAGES, compute_stage_hashes
root=scripts_dir.parent
src=root/'src'
flow=json.loads((src/'base/flow-template-v3.json').read_text())
plugin=next(p for p in flow['flowPlugins'] if p['id']=='arc_av1_monolithic')
e=plugin['inputsDB']['code']
def one(old,new):
 global e
 n=e.count(old)
 if n!=1: raise RuntimeError(f'Expected 1 match, got {n}: {old[:80]}')
 e=e.replace(old,new,1)
source_identity=(src/'source_identity.js').read_text().rstrip()
quarantine=(src/'quarantine.js').read_text().rstrip()
audio_timing=(src/'audio_timing.js').read_text().rstrip()
e=(src/'validation.js').read_text()+'\n'+(src/'policy.js').read_text()+'\n'+audio_timing+'\n'+source_identity+'\n'+quarantine+'\n'+e
one('''module.exports = async (args) => {
  if (!args.variables) args.variables = {};''', '''module.exports = async (args) => {
  let originalGuardFd=null;
  try {
  if (!args.variables) args.variables = {};''')
one('''  const toSrtCodecIDs = ["mov_text", "tx3g", "c608", "eia_608"];''', '''  const toSrtCodecIDs = ["mov_text", "tx3g", "c608", "eia_608"];
  const inputContainer = String(args.inputFileObj?.container || path.extname(inputPath).slice(1)).toLowerCase();
  const isMatroskaContainer = ["mkv", "mka", "mks", "matroska"].includes(inputContainer);
  const shouldConvertSubToSrt = stream => {
    const codec = String(stream.codec_name || "").toLowerCase();
    const codecId = String(stream.codec_tag_string || stream.codec_id || "").toLowerCase();
    if (isMatroskaContainer && ["ass", "ssa"].includes(codec)) return false;
    return toSrtCodecs.includes(codec) || toSrtCodecIDs.includes(codecId);
  };''')
one('if (toSrtCodecs.includes(c) || toSrtCodecIDs.includes(cid)) {', 'if (shouldConvertSubToSrt(s)) {')
one('return (toSrtCodecs.includes(c) || toSrtCodecIDs.includes(cid)) ? "subrip" : s.codec_name;', 'return shouldConvertSubToSrt(s) ? "subrip" : s.codec_name;')
one('''    // Video Mapping & Encoding / Stream-Copy Arguments
    cmdArgs.push("-map", `0:${mainVideo.index}`);
    if (doCopyVideo) {''', '''    // [STAGE:encode:start]
    // Video Mapping & Encoding / Stream-Copy Arguments
    cmdArgs.push("-map", `0:${mainVideo.index}`);
    // Preserve source millisecond timestamps without dropping or quantizing onto 1/fps ticks.
    if (!doCopyVideo) cmdArgs.push("-fps_mode:v", "passthrough", "-enc_time_base:v", "1:1000");
    if (hdrClass === "untagged") cmdArgs.push(...untaggedColorRangeArgs(hdrClass,sdrSource));
    if (doCopyVideo) {''')
one('''    if (doCopyVideo) {
      cmdArgs.push("-c:v", "copy");''', '''    if (doCopyVideo) {
      cmdArgs.push("-c:v", "copy");
      if (forceStreamCopy && remuxSyntheticDts) {
        cmdArgs.push("-bsf:v", "setts=dts=N:pts=PTS");
      }
      if (missingSourceSar && infoSquarePixels && Number.isSafeInteger(Number(mainVideo.width)) && Number(mainVideo.width) > 0 && Number.isSafeInteger(Number(mainVideo.height)) && Number(mainVideo.height) > 0) {
        cmdArgs.push("-aspect:v:0", `${mainVideo.width}:${mainVideo.height}`);
      }''')
e,n=re.subn(r'const webhookUrl\s*=\s*"https://discord\.com/api/webhooks/[^"\n]+"\s*;', 'const webhookUrl = process.env.TDARR_DISCORD_WEBHOOK;', e)
if n==0 and e.count('const webhookUrl = process.env.TDARR_DISCORD_WEBHOOK;')==1: pass
elif n!=1: raise RuntimeError('Expected one engine webhook declaration to externalize')
one('''function runTimelineProcess(bin, argv, onLine) {
  return new Promise((resolve, reject) => {
    let proc;
    try { proc = timelineSpawn(bin, argv, {stdio:['ignore','pipe','pipe']}); }
    catch (e) { reject(e); return; }
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; proc.kill('SIGKILL'); }, 4 * 60 * 60 * 1000);
    if (timer.unref) timer.unref();
    proc.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-8192); });
    const lines = timelineReadline.createInterface({input:proc.stdout, crlfDelay:Infinity});
    lines.on('line', line => { if (onLine) onLine(line); });
    proc.on('error', err => { clearTimeout(timer); reject(err); });
    proc.on('close', (status, signal) => {
      clearTimeout(timer);
      if (status !== 0) reject(new Error(`${bin} ${timedOut?'timed out':`failed (${status ?? signal})`}: ${stderr.trim().slice(-400)}`));
      else resolve();
    });
  });
}''',
'''function runTimelineProcess(bin, argv, onLine, onProgress, onDiagnostic, timeoutMs=12*60*60*1000, idleTimeoutMs=30*60*1000) {
  return new Promise((resolve, reject) => {
    let proc;
    try { proc = timelineSpawn(bin, argv, {stdio:['ignore','pipe','pipe'],detached:true}); }
    catch (e) { reject(e); return; }
    if (typeof trackReservationChild==='function') trackReservationChild(proc);
    let stderr = '',stderrHead='',stderrLength=0;
    const fullDiagnostic=()=>{
      if(stderrLength<=8192)return stderr;
      const headBreak=stderrHead.lastIndexOf('\\n');
      const safeHead=headBreak>0?stderrHead.slice(0,headBreak):stderrHead;
      const tailBreak=stderr.indexOf('\\n');
      const safeTail=tailBreak>=0&&tailBreak<stderr.length-1?stderr.slice(tailBreak+1):stderr;
      return `${safeHead}\n... diagnostics truncated ...\n${safeTail}`;
    };
    let pendingDiagnostic='',completeDiagnostics='',firstInfrastructureDiagnostic='';
    let timeoutReason = '';
    let lineError=null;
    const terminate=()=>{ if (typeof terminateReservationChild==='function') terminateReservationChild(proc,'SIGKILL'); else proc.kill('SIGKILL'); };
    const timer = setTimeout(() => { timeoutReason = `maximum runtime ${Math.round(timeoutMs/60000)} minutes`; terminate(); }, timeoutMs);
    if (timer.unref) timer.unref();
    let idleTimer=null;
    const refreshIdleTimer=()=>{
      if (!(idleTimeoutMs>0)) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer=setTimeout(()=>{ timeoutReason=`no process output for ${Math.round(idleTimeoutMs/60000)} minutes`; terminate(); },idleTimeoutMs);
      if (idleTimer.unref) idleTimer.unref();
    };
    refreshIdleTimer();
    proc.stdout.on('data',refreshIdleTimer);
    proc.stderr.on('data', chunk => {
      const diagnosticChunk=chunk.toString();
      stderrLength+=diagnosticChunk.length;
      stderrHead=(stderrHead+diagnosticChunk).slice(0,4096);
      stderr = (stderr + diagnosticChunk).slice(-8192);
      if(!firstInfrastructureDiagnostic){
        const match=stderr.match(VERIFICATION_INFRASTRUCTURE_RE);
        if(match)firstInfrastructureDiagnostic=stderr.slice(Math.max(0,match.index-60),match.index+300);
      }
      refreshIdleTimer();
      if(typeof onDiagnostic==='function'&&!lineError){
        pendingDiagnostic=(pendingDiagnostic+chunk.toString()).slice(-8192);
        const newline=pendingDiagnostic.lastIndexOf('\\n');
        if(newline>=0){
          completeDiagnostics=(completeDiagnostics+pendingDiagnostic.slice(0,newline+1)).slice(-8192);
          pendingDiagnostic=pendingDiagnostic.slice(newline+1);
          try { onDiagnostic(completeDiagnostics,true); }
          catch(err) { lineError=err; terminate(); }
        }
      }
    });
    const lines = timelineReadline.createInterface({input:proc.stdout, crlfDelay:Infinity});
    let progressRecord={};
    const sampleFps=createFpsSampler();
    lines.on('line', line => {
      if (onLine && !lineError) {
        try { onLine(line); }
        catch (err) { lineError=err; terminate(); return; }
      }
      const split=String(line).indexOf('=');
      if(split<0)return;
      const key=String(line).slice(0,split),value=String(line).slice(split+1).trim();
      if(key==='out_time_us'||key==='fps'||key==='frame')progressRecord[key]=value;
      if(key==='progress'&&typeof onProgress==='function'){
        const timeUs=Number(progressRecord.out_time_us);
        if(Number.isFinite(timeUs))try{onProgress(timeUs,sampleFps(progressRecord.frame,progressRecord.fps));}catch(_){}
        progressRecord={};
      }
    });
    proc.on('error', err => { clearTimeout(timer); if(idleTimer)clearTimeout(idleTimer); if (typeof untrackReservationChild==='function') untrackReservationChild(proc); err.processFailure={bin,status:null,signal:null,timedOut:false,diagnostic:fullDiagnostic()}; reject(err); });
    proc.on('close', (status, signal) => {
      clearTimeout(timer);
      if(idleTimer)clearTimeout(idleTimer);
      if (typeof untrackReservationChild==='function') untrackReservationChild(proc);
      const processReason = timeoutReason ? `timed out: ${timeoutReason}` : `failed (${status ?? signal})`;
      if (typeof onDiagnostic==='function') { try { onDiagnostic(fullDiagnostic()); } catch (_) {} }
      if(lineError) { reject(lineError); return; }
      if (status !== 0 || firstInfrastructureDiagnostic) {
        const text=fullDiagnostic().trim();
        const diagnostic=(text.length>800?`${text.slice(0,350)} ... ${text.slice(-430)}`:text)+(firstInfrastructureDiagnostic?`; tool/resource cause: ${firstInfrastructureDiagnostic}`:'');
        const error=new Error(`${bin} ${processReason}: ${diagnostic}`);
        error.processFailure={bin,status,signal,timedOut:!!timeoutReason,infrastructure:!!firstInfrastructureDiagnostic,diagnostic:fullDiagnostic()};
        reject(error);
      }
      else resolve(fullDiagnostic());
    });
  });
}''')
one('async function verifyVideoTimeline(ffprobe, ffmpeg, source, output, sourceIndex, outputIndex, tracks) {', 'async function verifyVideoTimeline(ffprobe, ffmpeg, source, output, sourceIndex, outputIndex, tracks, updateWorker, durationHints, assertSourceStable, audioTimestampRepairIndices=[], validationReport=newValidationReport(), canUseQsv=true) {')
one("  const a=await measureStreamTimeline(ffprobe,source,sourceIndex,'video');\n  const b=await measureStreamTimeline(ffprobe,output,outputIndex,'video');", '''  const timelineProgressPlan=durationHints?.progressPlan || createStageProgressPlan({});
  const timelineRange=timelineProgressPlan.timelines;
  const videoDecodeRange=timelineProgressPlan.videoDecode;
  const audioDecodeRange=timelineProgressPlan.audioDecode;
  const timelinePairCount=1+tracks.audio.length+tracks.subtitle.length;
  let completedTimelinePairs=0;
  const timelineEmitter=createStallSafeProgressEmitter({
    updateWorker,
    range:timelineRange,
    status:"Validation: packet timelines",
    minStep:0.01
  });
  const scanTimelinePair=async operation=>await timelineEmitter.run(async()=>{
    const pairIndex=completedTimelinePairs++;
    let p0=0,p1=0;
    const reportPart=(part,ratio)=>{
      const progress=Math.max(0,Math.min(1,Number(ratio)||0));
      if(part===0)p0=Math.max(p0,progress);
      else p1=Math.max(p1,progress);
      const fraction=(pairIndex+(p0+p1)/2)/timelinePairCount;
      timelineEmitter.update(fraction);
    };
    if(typeof assertSourceStable==='function')assertSourceStable();
    await operation(ratio=>reportPart(0,ratio),ratio=>reportPart(1,ratio));
    if(typeof assertSourceStable==='function')assertSourceStable();
    reportPart(0,1);
    reportPart(1,1);
  });
  let a,b;
  await scanTimelinePair(async(sourceProgress,outputProgress)=>{
    a=await measureStreamTimeline(ffprobe,source,sourceIndex,'video',sourceProgress,durationHints?.source,'source');
    b=await measureStreamTimeline(ffprobe,output,outputIndex,'video',outputProgress,durationHints?.output,'candidate');
  });''')
one('''  const tolerance=Math.max(0.5,a.duration*0.005);''', '''  const isSeekHeal=durationHints?.isSeekHeal===true;
  let verifiedDecodeTieSlack=0;
  const excessEqualDts=(b.outputDtsNonIncreasingCount||0)-(a.outputDtsNonIncreasingCount+(a.subMsDtsSteps||0));
  if(!isSeekHeal && durationHints?.strictCandidateFrames===true && (b.outputDtsBackwardCount||0)<=(a.outputDtsBackwardCount||0) && b.missingDtsCount<=a.missingDtsCount && excessEqualDts>0 && excessEqualDts<=4 && Array.isArray(b.equalDtsTimes) && b.equalDtsTimes.length>0){
    verifiedDecodeTieSlack=await verifySourceDecodeTimestampTies(ffprobe,source,sourceIndex,b.equalDtsTimes,runTimelineProcess);
    if(verifiedDecodeTieSlack>0 && typeof durationHints?.log==='function'){
      durationHints.log(`[Video packets] Verified ${verifiedDecodeTieSlack} candidate equal-DTS tie(s) against source decoder best_effort_timestamp_time.`);
    }
  }
  if(verifiedDecodeTieSlack>0)validateVideoPacketDts(a,b,{isSeekHeal,verifiedDecodeTieSlack});
  else validateVideoPacketDts(a,b,{isSeekHeal});
  if(typeof durationHints?.log==='function')durationHints.log(`[Video packets] Non-increasing DTS transitions: source ${a.outputDtsNonIncreasingCount}, candidate ${b.outputDtsNonIncreasingCount}; missing DTS: source ${a.missingDtsCount}, candidate ${b.missingDtsCount}.`);
  const tolerance=Math.max(0.5,a.duration*0.005);''')
one('''async function measureStreamTimeline(ffprobe, file, streamIndex, type) {
  let first=Infinity, last=-Infinity, count=0, invalid=0;
  await runTimelineProcess(ffprobe, ['-v','error','-select_streams',String(streamIndex),'-show_packets','-show_entries','packet=pts_time,duration_time','-of','compact=p=0:nk=0',file], line => {
    const ptsMatch=line.match(/(?:^|\\|)pts_time=([^|]+)/), durMatch=line.match(/(?:^|\\|)duration_time=([^|]+)/);
    if (!ptsMatch) return;
    if (ptsMatch[1] === 'N/A' || !Number.isFinite(Number(ptsMatch[1]))) { invalid++; return; }
    const pts=Number(ptsMatch[1]);
    const duration=durMatch && durMatch[1] !== 'N/A' ? Number(durMatch[1]) : 0;
    first=Math.min(first,pts);
    last=Math.max(last,pts+(Number.isFinite(duration)&&duration>0?duration:0));
    count++;
  });
  if (invalid) throw new Error(`${type} timeline has ${invalid} packets with missing timestamps`);
  if (count===0 && type==='subtitle') return {empty:true};
  if (count===0 || !Number.isFinite(first) || !Number.isFinite(last) || (type==='video' && (count<2 || !(last>first)))) throw new Error(`${type} timeline is unavailable or too short to verify`);
  return {first,last,duration:last-first,packets:count,empty:false};
}''', '''// [STAGE:decode:start]
async function measureStreamTimeline(ffprobe, file, streamIndex, type, onProgress, durationHint, role='file', options={}) {
  const results=await measureStreamTimelinesBatch(
    ffprobe,
    file,
    [{index:streamIndex,type,ignoreEmptySubtitleMaxBytes:options?.ignoreEmptySubtitleMaxBytes}],
    runTimelineProcess,
    onProgress,
    durationHint,
    role
  );
  return results.get(streamIndex);
}''')
one("  const decode=['-v','error','-xerror','-i',output,'-map',`0:${outputIndex}`];", "  const arcDevice=process.env.TDARR_ARC_DEVICE || '/dev/dri/renderD129';\n  const decode=['-v','error','-xerror','-progress','pipe:1','-nostats','-init_hw_device',`vaapi=va:${arcDevice}`,'-init_hw_device','qsv=hw@va','-hwaccel','qsv','-hwaccel_device','hw','-hwaccel_output_format','qsv','-i',output,'-map',`0:${outputIndex}`];")
one("  for (const [,dstIndex] of tracks.audio) decode.push('-map',`0:${dstIndex}`);", '')
one('  await runTimelineProcess(ffmpeg,decode);', '''  const seekHealDtsSlack=isSeekHeal?4:0;
  const candidatePacketTimestampsVerified=durationHints?.strictCandidateFrames===true && a.totalPackets>0 && b.totalPackets>0 && b.missingDtsCount<=a.missingDtsCount+seekHealDtsSlack && (b.outputDtsBackwardCount||0)<=(a.outputDtsBackwardCount||0) && b.outputDtsNonIncreasingCount<=a.outputDtsNonIncreasingCount+(a.subMsDtsSteps||0)+seekHealDtsSlack+verifiedDecodeTieSlack;
  const proactiveTimestampIsolated=candidatePacketTimestampsVerified && (b.outputDtsNonIncreasingCount>0 || (isSeekHeal && b.missingDtsCount>a.missingDtsCount));
  let videoAttemptCount=0,audioAttemptCount=0;
  if(proactiveTimestampIsolated && typeof durationHints?.log==='function'){
    durationHints.log(`[Validation decode] Candidate has ${b.outputDtsNonIncreasingCount} DTS tie(s) and ${b.missingDtsCount} missing DTS (source ${a.outputDtsNonIncreasingCount}/${a.missingDtsCount}); bypassing null-mux decode for direct timestamp-isolated software decode.`);
  }
  const initialVideoDecodeStatus=proactiveTimestampIsolated
    ?"Validation: timestamp-isolated software decode"
    :canUseQsv?"Validation: strict output video decode":"Validation: strict software video decode";
  reportWorkerProgress(updateWorker,{percentage:videoDecodeRange.start,fps:0,status:initialVideoDecodeStatus});
  await verifyCandidateDecodes({
    report:validationReport,canUseQsv,audioTracks:tracks.audio,sourceVideoIndex:sourceIndex,
    candidatePacketTimestampsVerified,
    proactiveTimestampIsolated,
    isCorruption:type=>type==='video'?isKnownVideoCorruptionDiagnostic:isKnownAudioCorruptionDiagnostic,
    runVideo:async mode=>{
      const decodeStartedAt=Date.now();
      let decodeStatus='completed (exit 0)';
      const isRetry=videoAttemptCount++>0;
      try {
      if(mode==='timestamp-isolated'){
        const status="Validation: timestamp-isolated software decode";
        const isolatedEmitter=createStallSafeProgressEmitter({updateWorker,range:videoDecodeRange,status,minStep:0.01,defaultFps:undefined,resetOnStart:isRetry});
        return await isolatedEmitter.run(async()=>{
          try{
            return await verifyTimestampIsolatedVideo({
              ffmpeg,input:output,index:outputIndex,threads:getDecodeThreadCount(),expectedFrames:durationHints?.verifiedFrames,runProcess:runTimelineProcess,
              onProgress:(frames,total,complete,fps)=>{
                const ratio=total>0?Math.min(1,Math.max(0,frames/total)):0;
                isolatedEmitter.update(complete?1:ratio,fps);
              }
            });
          }catch(err){
            if(err?.code==='frame_count_mismatch'&&durationHints?.verifiedFramesIsPacketCount===true){
              if(typeof durationHints?.log==='function')durationHints.log(`[Validation decode] Timestamp-isolated decode produced ${err.decodedFrames} frames vs ${err.expectedFrames} packet(s) in sampled scan; verifying source decoded frame count.`);
              try{
                return await verifyTimestampIsolatedVideo({
                  ffmpeg,input:source,index:sourceIndex,threads:getDecodeThreadCount(),expectedFrames:err.decodedFrames,runProcess:runTimelineProcess,
                  onProgress:()=>{isolatedEmitter.update(0.99);}
                });
              }catch(sourceErr){
                if(sourceErr?.code==='frame_count_mismatch'){
                  const mismatch=Error(`Timestamp-isolated decode frame count differs: expected ${sourceErr.decodedFrames}, decoded ${err.decodedFrames}`);
                  mismatch.code='frame_count_mismatch';
                  mismatch.expectedFrames=sourceErr.decodedFrames;
                  mismatch.decodedFrames=err.decodedFrames;
                  throw mismatch;
                }
                throw err;
              }
            }
            throw err;
          }
        });
      }
      const argv=mode==='qsv'?decode:withDecoderThreads(['-v','error','-xerror','-progress','pipe:1','-nostats','-i',output,'-map',`0:${outputIndex}`,'-f','null','-'],getDecodeThreadCount());
      const status=mode==='qsv'?"Validation: strict output video decode":"Validation: strict software video decode";
      const videoEmitter=createStallSafeProgressEmitter({updateWorker,range:videoDecodeRange,status,minStep:0.01,defaultFps:undefined,resetOnStart:isRetry});
      return await videoEmitter.run(()=>runTimelineProcess(ffmpeg,argv,null,(timeUs,fps)=>{
        const ratio=a.duration>0?Math.min(1,Math.max(0,timeUs/1000000/a.duration)):0;
        videoEmitter.update(ratio,fps);
      }));
      } catch(error) {
        decodeStatus=`failed (exit ${error?.processFailure?.status ?? error?.processFailure?.signal ?? 'unknown'})`;
        throw error;
      } finally {
        if(typeof durationHints?.log==='function')durationHints.log(`[Validation decode] ${mode} ${decodeStatus} in ${((Date.now()-decodeStartedAt)/1000).toFixed(2)}s.`);
      }
    },
    runAudio:async indices=>{
      const audioDecode=withDecoderThreads(['-v','error','-xerror','-progress','pipe:1','-nostats','-i',output],getDecodeThreadCount());
      for (const dstIndex of indices) audioDecode.push('-map',`0:${dstIndex}`);
      audioDecode.push('-f','null','-');
      const isRetry=audioAttemptCount++>0;
      const retryTrackCount=tracks.audio.length;
      const retryPos=isRetry && retryTrackCount>0 ? Math.min(retryTrackCount-1,audioAttemptCount-2) : 0;
      const audioSpan=audioDecodeRange.end-audioDecodeRange.start;
      const trackRange=isRetry && retryTrackCount>1
        ? {start:audioDecodeRange.start+(audioSpan*retryPos)/retryTrackCount,end:audioDecodeRange.start+(audioSpan*(retryPos+1))/retryTrackCount}
        : audioDecodeRange;
      const audioEmitter=createStallSafeProgressEmitter({updateWorker,range:trackRange,status:"Validation: retained audio decode",minStep:0.01,defaultFps:undefined,resetOnStart:audioAttemptCount===2});
      return await audioEmitter.run(()=>runTimelineProcess(ffmpeg,audioDecode,null,(timeUs,fps)=>{
        const duration=Number(durationHints?.output)||a.duration;
        const ratio=duration>0?Math.min(1,Math.max(0,timeUs/1000000/duration)):0;
        audioEmitter.update(ratio,fps);
      }));
    },
    checkSource:async(type,index)=>{
      const args=withDecoderThreads(['-v','error','-xerror','-i',source,'-map',`0:${index}`,'-progress','pipe:1','-nostats','-f','null','-'],getDecodeThreadCount());
      const sourceRange=type==='video'?videoDecodeRange:audioDecodeRange;
      const sourceStatus=type==='video'?"Validation: verifying source video stream":"Validation: verifying source audio stream";
      const sourceEmitter=createStallSafeProgressEmitter({updateWorker,range:sourceRange,status:sourceStatus,minStep:0.01,defaultFps:undefined,resetOnStart:true});
      const sourceDuration=Number(durationHints?.source)||a.duration;
      if(typeof assertSourceStable==='function')assertSourceStable();
      try {
        return await sourceEmitter.run(()=>runTimelineProcess(ffmpeg,args,null,(timeUs,fps)=>{
          const ratio=sourceDuration>0?Math.min(1,Math.max(0,timeUs/1000000/sourceDuration)):0;
          sourceEmitter.update(ratio,fps);
        }));
      } finally {if(typeof assertSourceStable==='function')assertSourceStable();}
    }
  });''')
one('  return await verifyVideoTimeline(ffprobeBin, expected.ffmpegBin || "ffmpeg", sourcePath, outputPath, sourceVideo.index, video[0].index, tracks);', '  return await validationStage(validationReport,"timelines",()=>verifyVideoTimeline(ffprobeBin, expected.ffmpegBin || "ffmpeg", sourcePath, outputPath, sourceVideo.index, video[0].index, tracks, expected.updateWorker, {source:resolveProbeDuration(src),output:resolveProbeDuration(dst),log:expected.log,verifiedFrames:outputFrameScan?.frames,verifiedFramesIsPacketCount:outputFrameScan?.scanMode===\'sampled\',strictCandidateFrames:candidateFrameTimestampsVerified || hasVerifiedCandidateFrameTimestamps(expected.sourceFrameScan, outputFrameScan),isSeekHeal:isStreamCopyFallback,progressPlan:expected.progressPlan || createStageProgressPlan({})}, expected.assertOriginalUnchanged, expected.audioTimestampRepairIndices || [],validationReport,useQsvDecode(video[0])),"rejected");')
one('    const specific = lines.filter(l => /error|failed|unsupported|invalid|cannot|only one of them|ratecontrol|qsv|vaapi/i.test(l));\n    const chosen = specific.length > 0 ? specific.slice(-3) : lines.slice(-3);\n    return chosen.join(" | ").substring(0, 240);',
r'''    const specific = lines.filter(l => /\b(?:error|failed|unsupported|invalid|cannot|could not|only one of them|ratecontrol)\b/i.test(l)
      && !/discarding stream metadata .* because the stream is being re-encoded/i.test(l));
    const causal = specific.filter(l => !/task finished with error|terminating thread with error|conversion failed/i.test(l));
    const chosen = causal.length ? causal.slice(-6) : lines.slice(-12);
    return chosen.join(" | ").substring(0, 1200);''')
one('''    log(`[Safety check failed] ${err.message || err}. Original will not be replaced.`);''',
r'''    const detail=String(err?.message || err);
    const quarantineReport=args.variables?.user?.validation_report || {outcome:"inconclusive",stage:"candidate_validation",failure:{message:detail}};
    const quarantineStartedAt=Date.now();
    if (quarantinedCandidate) {
      try {
        quarantinedCandidate=await updateQuarantineFailure(quarantinedCandidate,quarantineReport,currentStageSignatures);
        args.variables.user.quarantine_entry=quarantinedCandidate;
        log(`[Quarantine] Candidate remains stored after failed current validation (${quarantinedCandidate.candidatePath}).`);
      } catch (quarantineError) {
        log(`[Quarantine] Could not update the stored candidate's validation report: ${quarantineError.message || quarantineError}; the candidate remains untouched.`);
      }
    } else {
      try {
        assertOriginalUnchanged();
        const storedCandidate=await storeQuarantineCandidate({
          root:quarantineRootForJob,
          sourcePath:originalPath,
          libraryRoots:quarantineLibraryRoots,
          candidatePath:outputPath,
          marker:isBloat?"ArcAV1_SeekHeal_V15":softwareHdrFallback?"ArcAV1_SVTAV1_HDRFallback_V15":"ArcAV1_QSV_V15",
          kind:isBloat?"seek_heal_remux":softwareHdrFallback?"svt_av1_encode":"qsv_av1_encode",
          validationReport:quarantineReport,
          stageSignatures:currentStageSignatures,
          assertSourceUnchanged:assertOriginalUnchanged,
          minIntervalMs:1500,
          onProgress:info=>reportWorkerProgress(args.updateWorker,{percentage:99.9,fps:0,status:"Quarantine: saving verified candidate"},initialWorkerProgressDetails)
        });
        args.variables.user.quarantine_entry=storedCandidate;
        persistPrechecks(storedCandidate, true);
        if (quarantineReport?.outputFrameScan && effectiveCandidateFramesSignature) {
          saveCandidateFramesCache(storedCandidate, effectiveCandidateFramesSignature, quarantineReport.outputFrameScan);
        }
        log(`[Quarantine] Stored complete candidate after final validation failed: ${storedCandidate.candidatePath}. Original remains unchanged.`);
      } catch (quarantineError) {
        log(`[Quarantine] Candidate was not retained: ${quarantineError.message || quarantineError}; normal scratch cleanup will continue.`);
      }
    }
    log(`[Quarantine] Processing completed in ${((Date.now()-quarantineStartedAt)/1000).toFixed(2)}s.`);
    const alreadyClassified=/^\[(?:safety check failed|source media corruption)\]/i.test(detail);
    const originalGuard=/^Original library file changed during processing/i.test(detail);
    const reason=alreadyClassified?detail:originalGuard?`[Original guard] ${detail}`:`[Safety check failed] ${detail}`;
    log(`${reason}${/[.!?]$/.test(reason)?'':'.'} Original will not be replaced.`);''')
# Always re-probe; Tdarr's cached stream/format metadata may be stale after replacement.
a=e.index('  let streams = args.inputFileObj?.ffProbeData?.streams;')
b=e.index('\n  const badImageCodecs',a)
e=e[:a]+'''  let streams;
  try {
    const probed = JSON.parse(execFileSync(ffprobeBin, ["-v", "error", "-show_streams", "-show_format", "-of", "json", inputPath], {encoding:"utf8", timeout:120000, maxBuffer:16*1024*1024}));
    streams = probed.streams || [];
    args.inputFileObj.ffProbeData = probed;
  } catch (err) {
    log(`[Probe] Fresh stream and marker probe failed: ${err.message || err}`);
    return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
  }
'''+e[b:]
one('  const mainVideo = videoStreams[0];', '''  const mainVideo = videoStreams[0];
  if (videoStreams.length > 1) {
    for (const extraVideo of videoStreams.slice(1)) {
      const extraIndex=Number(extraVideo.index);
      let decodedFrames=null,progressEnded=false,probeStderr='';
      try {
        if(!Number.isSafeInteger(extraIndex)||extraIndex<0)throw Error("stream index is invalid");
        probeStderr=await runTimelineProcess(ffmpegBin,withDecoderThreads([
          "-v","error","-xerror","-progress","pipe:1","-nostats","-i",inputPath,
          "-map",`0:${extraIndex}`,"-an","-sn","-dn","-frames:v","1","-f","null","-"
        ],getDecodeThreadCount()),line=>{
          const text=String(line).trim();
          const frame=text.match(/^frame=(\\d+)$/);
          if(frame)decodedFrames=Number(frame[1]);
          if(text==="progress=end")progressEnded=true;
        });
        if(!progressEnded||decodedFrames===null)throw Error("FFmpeg did not report a decoded-frame result");
        if(String(probeStderr||"").trim())throw Error(`FFmpeg emitted diagnostics: ${String(probeStderr).trim().slice(-500)}`);
      } catch(err) {
        const detail=String(err?.message||err).replace(/\\s+/g," ").trim().slice(-700);
        const reason=`[Video guard] Additional video stream ${Number.isSafeInteger(extraIndex)?extraIndex:"unknown"} could not be safely classified: ${detail}; keeping original.`;
        if(!args.variables)args.variables={};if(!args.variables.user)args.variables.user={};
        args.variables.user.failure_reason=reason;log(reason);
        return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
      }
      if(decodedFrames>0) {
        const reason=`[Video guard] Additional video stream ${extraIndex} decoded at least one frame; multiple-video policy is unsupported; keeping original.`;
        if(!args.variables)args.variables={};if(!args.variables.user)args.variables.user={};
        args.variables.user.failure_reason=reason;log(reason);
        return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
      }
      log(`[Video guard] Video stream ${extraIndex} produced zero decoded frames; ignoring this empty stream.`);
    }
  }''')
one('    originalSnapshot = { realPath: fs.realpathSync(originalPath),', '    if (fs.realpathSync(inputPath) !== fs.realpathSync(originalPath)) throw new Error("Working file differs from original library file");\n    originalGuardFd=fs.openSync(originalPath,"r");\n    originalSnapshot = { realPath: fs.realpathSync(originalPath),')
one('  // 2. Stream Probing', '''  const saveOriginalSnapshot = (stat, realPath, contentHash) => {
    const previousHash=args.variables.user.original_snapshot?.contentHash;
    originalSnapshot={realPath,dev:stat.dev,ino:stat.ino,size:stat.size,mtimeNs:stat.mtimeNs,ctimeNs:stat.ctimeNs};
    const saved={path:originalPath,realPath,dev:String(stat.dev),ino:String(stat.ino),size:String(stat.size),mtimeNs:String(stat.mtimeNs),ctimeNs:String(stat.ctimeNs)};
    const verifiedHash=contentHash||previousHash;
    if(verifiedHash)saved.contentHash=verifiedHash;
    args.variables.user.original_snapshot=saved;
  };
  const originalSourceSizeInBytes=Number(originalSnapshot.size);
  const initialWorkerProgressDetails={
    sourceFileSizeInBytes:originalSourceSizeInBytes,
    initialOutputSizeBytes:originalSourceSizeInBytes,
    initialEstimateBytes:originalSourceSizeInBytes,
    status:"Preparing: source probe and preflight",
    workerLog:"Preparing source metadata and safety checks.",
    lastPluginDetails:{source:"Community",id:"arc_av1_monolithic",number:"1/1"}
  };
  reportWorkerProgress(args.updateWorker,{percentage:0.1,fps:0,status:initialWorkerProgressDetails.status,resetProgress:true},initialWorkerProgressDetails);
  const assertOriginalUnchanged = () => {
    const current=fs.statSync(originalPath,{bigint:true});
    const realPath=fs.realpathSync(originalPath);
    const {changed,sameStableMetadata,identityMoved,ctimeOnly}=diffOriginalSnapshot(originalSnapshot,current,realPath);
    if(!changed.length)return;
    if(ctimeOnly){
      if(originalGuardFd!==null){
        const fdStat=fs.fstatSync(originalGuardFd,{bigint:true});
        if(fdStat.dev!==current.dev||fdStat.ino!==current.ino||fdStat.size!==current.size||fdStat.mtimeNs!==current.mtimeNs){
          throw new Error('Original library file descriptor diverged during ctime-only metadata change');
        }
      }
      saveOriginalSnapshot(current,realPath);
      log('[Original guard] Source inode metadata changed (ctime only; same dev/ino/size/mtime); continuing with the unchanged source.');
      return;
    }
    let verificationError='';
    if(sameStableMetadata&&identityMoved&&originalGuardFd!==null){
      try{
        const comparison=compareOpenFileToPath(originalGuardFd,originalPath);
        if(comparison.identical){
          const previousHash=args.variables.user.original_snapshot?.contentHash;
          if(previousHash&&previousHash!==comparison.hash)throw new Error('previously verified content hash changed');
          const after=fs.statSync(originalPath,{bigint:true});
          if(diffOriginalSnapshot({realPath,...current},after,fs.realpathSync(originalPath)).changed.length)throw new Error('path changed during byte comparison');
          saveOriginalSnapshot(current,realPath,comparison.hash);
          log(`[Original guard] File identity changed (${changed.join(', ')}) but the current file is byte-for-byte identical; treating it as a Mover relocation.`);
          return;
        }
        verificationError='byte comparison found different contents';
      }catch(err){verificationError=String(err?.message||err);}
    }
    throw new Error(`Original library file changed during processing (changed fields: ${changed.join(', ')}${verificationError?`; relocation verification failed: ${verificationError}`:''})`);
  };

  const quarantineRootForJob = process.env.TDARR_RESERVATION_ROOT || "/transcode_cache";
  const quarantineLibraryRoots = [args.librarySettings?.folder,args.variables?.library?.folder,...(Array.isArray(args.librarySettings?.folders)?args.librarySettings.folders:[])].filter(folder=>typeof folder==="string"&&path.isAbsolute(folder));
  const forceFreshSetting = args.userVariables?.library?.arc_force_fresh_path;
  const forceFreshRequested = typeof forceFreshSetting === "string" && forceFreshSetting.trim().length > 0
    && path.resolve(forceFreshSetting.trim()) === path.resolve(originalPath);
  const hashJson = value => require('crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
  let quarantinedCandidate = null, retiredCandidatePrecheckRef = null;
  let currentEncodeSignature = null, effectiveCandidateFramesSignature = null, currentDecodeSignature = null, currentStageSignatures = undefined;
  let buildCandidateFramesSignature = () => null;
  const retireQuarantinedCandidate = async (reason, { keepSourcePrecheck = true } = {}) => {
    if (!quarantinedCandidate) return;
    const stale = quarantinedCandidate;
    if (keepSourcePrecheck) {
      retiredCandidatePrecheckRef = {
        root: stale.root,
        quarantineRoot: stale.quarantineRoot,
        sourceKey: stale.sourceKey,
        sourceHash: stale.sourceHash,
        id: stale.id,
        candidatePath: stale.candidatePath
      };
      args.variables.user.source_precheck_entry = retiredCandidatePrecheckRef;
    }
    await removeQuarantineCandidate(stale, { keepSourcePrecheck });
    log(reason);
    quarantinedCandidate = null;
    delete args.variables.user.quarantine_entry;
  };
  const ensureGpuDeviceAccessible = () => {
    try {
      fs.accessSync(gpuDevice, fs.constants.R_OK | fs.constants.W_OK);
      return true;
    } catch (err) {
      args.variables.user.failure_reason = `[Arc GPU] Device not accessible: ${gpuDevice}: ${err.message || err}; original retained.`;
      log(args.variables.user.failure_reason);
      return false;
    }
  };
  const existingSvtRequeue = args.variables.user.svt_require_cpu;
  const svtRequireCpuState = (
    existingSvtRequeue &&
    existingSvtRequeue.active === true &&
    existingSvtRequeue.sourcePath === originalPath &&
    ['proactive_green_y_clamp', 'non_monotonic_dts', 'reactive_green_y_clamp'].includes(existingSvtRequeue.reason)
  ) ? existingSvtRequeue : null;
  if (existingSvtRequeue && !svtRequireCpuState) delete args.variables.user.svt_require_cpu;
  const currentWorkerType = args.workerType === 'transcodecpu' || args.workerType === 'transcodegpu' ? args.workerType : null;
  let svtRequeueLoopWarned = false;
  const shouldRequeueSvtToCpu = () => {
    if (currentWorkerType !== 'transcodegpu') return false;
    if (svtRequireCpuState?.active) {
      if (!svtRequeueLoopWarned) {
        svtRequeueLoopWarned = true;
        log('[Worker routing] Job requested requireCPU but landed on a GPU worker slot (check "Allow GPU workers to do CPU tasks" = OFF); running SVT-AV1 inline to avoid a requeue loop.');
      }
      return false;
    }
    return true;
  };
  const getSvtLpCount = () => {
    const raw = process.env.TDARR_SVT_LP;
    if (raw === undefined || String(raw).trim() === '') return 6;
    const value = String(raw).trim();
    const lp = Number(value);
    if (!Number.isSafeInteger(lp) || lp < 1 || lp > 16) throw Error('TDARR_SVT_LP must be an integer from 1 to 16');
    return lp;
  };
  delete args.variables.user.quarantine_entry;
  delete args.variables.user.source_precheck_entry;
  if (forceFreshRequested) {
    try {
      const removedCount = await removeQuarantineCandidatesForSource({root:quarantineRootForJob,sourcePath:originalPath,libraryRoots:quarantineLibraryRoots});
      log(`[Quarantine] Force-fresh requested for this exact path; removed ${removedCount} stored candidate(s).`);
    } catch (err) {
      const reason=`[Quarantine] Force-fresh cleanup failed: ${err.message || err}; original retained and fresh processing was not started.`;
      args.variables.user.failure_reason=reason;
      log(reason);
      return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
    }
  } else {
    try {
      quarantinedCandidate = await findQuarantineCandidate({
        root:quarantineRootForJob,
        sourcePath:originalPath,
        libraryRoots:quarantineLibraryRoots,
        minIntervalMs:1500,
        onProgress:info=>{
          const pct=Number((0.1+0.35*(info.overallRatio||0)).toFixed(2));
          const status=info.phase==="candidate"?"Preparing: verifying cached candidate":"Preparing: verifying source hash";
          reportWorkerProgress(args.updateWorker,{percentage:pct,fps:0,status},initialWorkerProgressDetails);
        }
      });
      if (quarantinedCandidate) {
        let retireInterlaced = quarantinedCandidate.validationReport?.failure?.message === 'Output has interlaced field order';
        if (!retireInterlaced && quarantinedCandidate.candidatePath) {
          try {
            const candProbe = JSON.parse(execFileSync(ffprobeBin, ["-v","error","-select_streams","v","-show_entries","stream=field_order,disposition","-of","json",quarantinedCandidate.candidatePath], {encoding:"utf8",timeout:60000,maxBuffer:16*1024*1024}));
            const candVideo = (candProbe.streams || []).find(s => !s.disposition?.attached_pic && !s.disposition?.timed_thumbnails);
            if (candVideo && isInterlacedFieldOrderTag(candVideo)) retireInterlaced = true;
          } catch (_) {}
        }
        if (retireInterlaced) {
          await retireQuarantinedCandidate(`[Quarantine] Retired stored candidate with interlaced field order; proceeding with fresh encode.`, { keepSourcePrecheck: true });
        } else {
          args.variables.user.quarantine_entry = quarantinedCandidate;
          assertOriginalUnchanged();
          log(`[Quarantine] Found a complete candidate for this exact source hash; checking current policy and reusable source evidence.`);
        }
      }
    } catch (err) {
      quarantinedCandidate = null;
      delete args.variables.user.quarantine_entry;
      log(`[Quarantine] Stored candidate could not be safely reused: ${err.message || err}; processing the original from scratch.`);
    }
  }

  // 2. Stream Probing''')
one('''  const src = probe(sourcePath);
  const dst = probe(outputPath);''', '''  if(typeof expected.assertOriginalUnchanged==='function')expected.assertOriginalUnchanged();
  const src = probe(sourcePath);
  const dst = probe(outputPath);
  if(typeof expected.assertOriginalUnchanged==='function')expected.assertOriginalUnchanged();''')
one('''    const current = fs.statSync(originalPath, { bigint: true });
    if (fs.realpathSync(originalPath) !== originalSnapshot.realPath || current.dev !== originalSnapshot.dev || current.ino !== originalSnapshot.ino || current.size !== originalSnapshot.size || current.mtimeNs !== originalSnapshot.mtimeNs || current.ctimeNs !== originalSnapshot.ctimeNs) {
      throw new Error("Original library file changed during processing");
    }''', '    assertOriginalUnchanged();')
one('const validateOutput = async (ffprobeBin, sourcePath, outputPath, expected) => {', '''const readMediaInfoVideoTrack = (filePath, streamIndex) => {
  const mediaInfo=JSON.parse(execFileSync("mediainfo", ["--Output=JSON", filePath], {encoding:"utf8", timeout:120000, maxBuffer:16*1024*1024}));
  const infoVideos=(mediaInfo.media?.track || []).filter(t=>String(t["@type"] || "").toLowerCase()==="video");
  let infoVideo=infoVideos.find(t=>Number.isSafeInteger(Number(t.StreamOrder))&&Number(t.StreamOrder)===Number(streamIndex));
  if (!infoVideo && infoVideos.length===1) infoVideo=infoVideos[0];
  if (!infoVideo) throw Error(`MediaInfo could not match selected video stream ${streamIndex}`);
  return infoVideo;
};

const validateOutput = async (ffprobeBin, sourcePath, outputPath, expected) => {''')
one('  const tracks = {};\n  for (const type of ["audio", "subtitle"]) {', '''  if (!expected.hdr10 && !expected.hlg && !expected.untagged) validateSdrColor(expected.sdrSource || sourceVideo, video[0]);
  let aspectOutput = video[0];
  if (expected.outputMarker === "ArcAV1_SeekHeal_V15"
      && isMissingSampleAspectRatio(sourceVideo.sample_aspect_ratio)
      && isMissingSampleAspectRatio(video[0].sample_aspect_ratio)) {
    const sourceSquare = typeof expected.sourceSquarePixels === "boolean"
      ? expected.sourceSquarePixels
      : isSquareMediaInfoPixelAspectRatio(readMediaInfoVideoTrack(sourcePath, sourceVideo.index));
    const outputSquare = isSquareMediaInfoPixelAspectRatio(readMediaInfoVideoTrack(outputPath, video[0].index));
    if (sourceSquare && outputSquare) {
      aspectOutput = {...video[0], sample_aspect_ratio: "1:1"};
    }
  }
  validateAspect(sourceVideo, aspectOutput);
  if (sourceVideo.width !== video[0].width || sourceVideo.height !== video[0].height) throw new Error("Output video dimensions differ from source");
  if (!expected.sourceFrameScan) {
    const countFrames = (file, index) => {
      const raw = execFileSync(ffprobeBin, ["-v","error","-threads",String(getDecodeThreadCount()),"-select_streams",String(index),"-count_frames","-show_entries","stream=nb_read_frames","-of","json",file], {encoding:"utf8",timeout:12*60*60*1000,maxBuffer:1024*1024});
      const count = Number(JSON.parse(raw).streams?.[0]?.nb_read_frames);
      if (!Number.isSafeInteger(count) || count < 1) throw new Error("Video frame count unavailable");
      return count;
    };
    const sourceFrames=countFrames(sourcePath,sourceVideo.index), outputFrames=countFrames(outputPath,video[0].index);
    if (sourceFrames !== outputFrames) throw new Error(`Video frame count differs: ${sourceFrames} -> ${outputFrames}`);
  }
  const tracks = {};
  for (const type of ["audio", "subtitle"]) {''')
one('  const vCodec = (mainVideo.codec_name || "").toLowerCase();', '''  const markerKey = Object.keys(args.inputFileObj?.ffProbeData?.format?.tags || {}).find(k => k.toLowerCase() === "encoded_by");
  if (!quarantinedCandidate && !forceFreshRequested && isCompletedEncode(String(mainVideo.codec_name || "").toLowerCase(), markerKey ? {[markerKey]:args.inputFileObj.ffProbeData.format.tags[markerKey]} : {})) {
    log("[Arc AV1] Previously processed output; no additional generation.");
    return {outputFileObj:args.inputFileObj,outputNumber:4,variables:args.variables};
  }
  const frameEstimate=estimateVideoFrames(mainVideo,Number(args.inputFileObj?.ffProbeData?.format?.duration || 0));
  const is12Bit = String(mainVideo.pix_fmt || "").toLowerCase().includes("12") || Number(mainVideo.bits_per_raw_sample || 0) === 12;
  let preflightInfoVideo, preflightBasic;
  try {
    preflightInfoVideo=readMediaInfoVideoTrack(inputPath, mainVideo.index);
    preflightBasic=classifyVideo(mainVideo,preflightInfoVideo);
  } catch (err) {
    args.variables.user.failure_reason=`[Video guard] ${err.message || err}; original retained.`;
    log(args.variables.user.failure_reason);
    return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
  }
  let selectedQuality, svtLp=6, missingSourceSar=false, infoSquarePixels=false, frameScanMode='full';
  try {
    selectedQuality=selectQualityValue();
    svtLp=getSvtLpCount();
    frameScanMode=getFrameScanMode();
    frameScanMode=resolveSourceFrameScanMode(inputPath,args.inputFileObj?.ffProbeData?.format?.format_name,mainVideo,frameScanMode);
    shouldPreferRamCache();
    // These checks depend only on the probed stream header. Ignore field_order
    // here because the full decoded-frame scan remains authoritative for it.
    guardSourceVideo({...mainVideo,field_order:"progressive"});
    // FFprobe can omit SAR even when MediaInfo identifies square pixels.
    missingSourceSar=isMissingSampleAspectRatio(mainVideo.sample_aspect_ratio);
    infoSquarePixels=isSquareMediaInfoPixelAspectRatio(preflightInfoVideo);
    const preflightAspectVideo=missingSourceSar && infoSquarePixels ? {...mainVideo,sample_aspect_ratio:"1:1"} : mainVideo;
    validateAspect(mainVideo,preflightAspectVideo,false);
    if (is12Bit && preflightBasic !== "sdr") throw new Error("12-bit conversion is only verified for tagged SDR sources; HDR, Dolby Vision, and untagged 12-bit video remain held");
    if (preflightBasic !== "sdr" || isBt2020Color(mainVideo)) validateMediaInfoHdrColors(mainVideo,preflightInfoVideo);
  } catch (err) {
    args.variables.user.failure_reason=`[Video guard] ${err.message || err}; original retained.`;
    log(args.variables.user.failure_reason);
    return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
  }
  if (!quarantinedCandidate && !svtRequireCpuState && !ensureGpuDeviceAccessible()) {
    return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
  }
  let hybridPreflight='not_hybrid';
  try {
    hybridPreflight=preflightHybridHdr(mainVideo,preflightInfoVideo);
    if(hybridPreflight==='dovi81_hdr10plus_candidate') log("[HDR preflight] DV 8.1/HDR10+ hybrid has a verified HDR10 base candidate; continuing full source scan and strict output validation.");
    if(hybridPreflight==='dovi7_hdr10plus_candidate') log("[HDR preflight] DV Profile 7/HDR10+ hybrid has a verified HDR10-compatible base layer; continuing full source scan and strict output validation.");
  } catch(err) {
    const reason=`[HDR guard] ${err.message || err}; original retained.`;
    args.variables.user.failure_reason=reason;log(reason);
    return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
  }
  let toolVersions=null,sourceVideoSignature=null,sourceAudioSignature=null,sourceHdrSignature=null,precheckResult=null,cachedFrameScan=null,cachedAudioPrecheck=null,cachedHdrPreflight=null,sourcePrecheckRef=null;
  let didRunVideoPrecheck=false,didRunAudioPrecheck=false,didRunHdrPrecheck=false,hdrPreflightToSave=null;
  const resolveSourcePrecheckRef=async({allowCreate=false}={})=>{
    if(quarantinedCandidate)return quarantinedCandidate;
    if(retiredCandidatePrecheckRef)return retiredCandidatePrecheckRef;
    try {
      const qRoot=quarantineRootPath(quarantineRootForJob);
      quarantineAssertOutsideLibraries(qRoot,quarantineLibraryRoots);
      const qDir=allowCreate?quarantineEnsureDirectory(qRoot):path.join(qRoot,'tdarr-av1-quarantine');
      const sKey=require('crypto').createHash('sha256').update(originalSnapshot.realPath).digest('hex');
      if(!allowCreate){
        const matches=fs.readdirSync(qDir).filter(name=>name.startsWith(`${sKey}-`) && /^[a-f0-9]{64}-[a-f0-9]{64}\\.prechecks\\.gz$/.test(name));
        if(!matches.length)return null;
      }
      const sourceHash=await hashFileAsync(originalSnapshot.realPath,{
        minIntervalMs:1500,
        onProgress:info=>reportWorkerProgress(args.updateWorker,{percentage:Number((0.1+0.38*(info.ratio||0)).toFixed(2)),fps:0,status:"Preparing: verifying source precheck cache"},initialWorkerProgressDetails)
      });
      return {root:qRoot,quarantineRoot:qDir,sourceKey:sKey,sourceHash};
    } catch(_) { return null; }
  };
  let persistPrechecksFn=null;
  const handoffToCpuWorker=async(reason)=>{
    if(typeof persistPrechecksFn==='function'){
      try {
        const ref=sourcePrecheckRef || await resolveSourcePrecheckRef({allowCreate:true});
        if(ref){
          sourcePrecheckRef=ref;
          persistPrechecksFn(ref,true);
        }
      } catch(err) {
        log(`[Precheck cache] Could not persist source prechecks before CPU handoff: ${err.message || err}`);
      }
    }
    const tempDir=args.variables?.user?.safety_temp_dir, tempOutput=args.variables?.user?.safety_temp_output;
    try {
      if(typeof tempDir==='string' && path.isAbsolute(tempDir) && /^tdarr-av1-[a-zA-Z0-9_-]+$/.test(path.basename(tempDir))){
        if(typeof tempOutput==='string' && path.dirname(tempOutput)===tempDir && fs.existsSync(tempOutput)) fs.unlinkSync(tempOutput);
        fs.rmSync(tempDir,{recursive:true,force:true});
      }
    } catch(err) {
      log(`[Cache cleanup] Could not clean job cache before CPU handoff: ${err.message || err}`);
    }
    if(args.variables?.user?.cache_reservation){
      try { await releaseCapacity(args.variables.user.cache_reservation); }
      catch(err) { log(`[Cache reservation] Release failed during CPU handoff: ${err.message || err}`); }
      delete args.variables.user.cache_reservation;
    }
    delete args.variables.user.safety_temp_dir;
    delete args.variables.user.safety_temp_output;
    delete args.variables.user.failure_reason;
    delete args.variables.user.validation_report;
    args.variables.user.svt_require_cpu={active:true,reason,sourcePath:originalPath};
    log(`[Worker routing] Requeuing SVT-AV1 (${reason}) to CPU worker slot.`);
    return {outputFileObj:args.inputFileObj,outputNumber:5,variables:args.variables};
  };
  try {
    const versionOf=bin=>{
      const result=require('child_process').spawnSync(bin,['-version'],{encoding:'utf8',timeout:15000,maxBuffer:1024*1024});
      if(result.status!==0 || !result.stdout)throw Error('Unable to identify media tool');
      return result.stdout;
    };
    const optionalVersionOf=bin=>{
      try {
        const result=require('child_process').spawnSync(bin,['--version'],{encoding:'utf8',timeout:5000,maxBuffer:256*1024});
        return result.status===0?String(result.stdout || '').trim():'';
      } catch(_) { return ''; }
    };
    toolVersions={node:process.version,ffprobe:versionOf(ffprobeBin),ffmpeg:versionOf(ffmpegBin),doviTool:optionalVersionOf('dovi_tool')};
    sourceVideoSignature=hashJson({codeHash:STAGE_CODE_HASHES.precheck_video,node:toolVersions.node,ffprobe:toolVersions.ffprobe,scanMode:frameScanMode,video:mainVideo,mediaInfo:preflightInfoVideo});
    sourceAudioSignature=hashJson({codeHash:STAGE_CODE_HASHES.precheck_audio,node:toolVersions.node,ffprobe:toolVersions.ffprobe,ffmpeg:toolVersions.ffmpeg,audioStreams:(streams || []).filter(s=>s.codec_type==='audio').map(s=>({index:s.index,codec:s.codec_name,timeBase:s.time_base,channels:s.channels,tags:s.tags,disposition:s.disposition}))});
    sourceHdrSignature=hashJson({codeHash:STAGE_CODE_HASHES.precheck_video,node:toolVersions.node,ffprobe:toolVersions.ffprobe,ffmpeg:toolVersions.ffmpeg,doviTool:toolVersions.doviTool,video:mainVideo,mediaInfo:preflightInfoVideo});
    sourcePrecheckRef=await resolveSourcePrecheckRef();
    if(sourcePrecheckRef){
      assertOriginalUnchanged();
      precheckResult=loadSourcePrecheck(sourcePrecheckRef,{videoSignature:sourceVideoSignature,audioSignature:sourceAudioSignature,hdrSignature:sourceHdrSignature});
      assertOriginalUnchanged();
      cachedFrameScan=precheckResult.frameScan;
      cachedAudioPrecheck=precheckResult.audio;
      cachedHdrPreflight=precheckResult.hdr || null;
      hdrPreflightToSave=cachedHdrPreflight;
      args.variables.user.source_precheck_entry={root:sourcePrecheckRef.root,quarantineRoot:sourcePrecheckRef.quarantineRoot,sourceKey:sourcePrecheckRef.sourceKey,sourceHash:sourcePrecheckRef.sourceHash};
      if(precheckResult.hit!=='none'){
        log(`[Precheck cache] Source lookup (${precheckResult.hit}): video=${precheckResult.videoReason}, audio=${precheckResult.audioReason}.`);
      } else if(precheckResult.videoReason!=='missing' || precheckResult.audioReason!=='missing'){
        log(`[Precheck cache] Invalidated: video=${precheckResult.videoReason}, audio=${precheckResult.audioReason}; running required source prechecks.`);
      }
    }
  } catch(error) { log(`[Precheck cache] Reuse unavailable: ${error.message || error}`); }
  let preflightDoviRoute=null,preflightHdrSource=null,preflightHdrLightOverride=null,preflightHdrMasterOverride=null,preflightHdrWarning=null,preflightLevel6=null;
  const INTEL_VULKAN_ICD="/usr/share/vulkan/icd.d/intel_icd.json";
  try {
    const hasDoviConfig = (mainVideo.side_data_list || []).some(item => /dovi configuration/i.test(String(item.side_data_type || "")));
    const preflightRpuPresent = (hasDoviConfig && isExplicitSdrColorTriplet(mainVideo, preflightInfoVideo))
      ? hasFrameDolbyRpu(readHdrFrames(ffprobeBin, inputPath, mainVideo.index))
      : false;
    preflightDoviRoute=preflightDolbyHdrRoute(mainVideo,preflightInfoVideo,hybridPreflight,preflightRpuPresent);
    if(preflightDoviRoute) {
      initialWorkerProgressDetails.status="Precheck: Dolby Vision metadata";
      const doviExpectedDuration=Number(mainVideo.duration || args.inputFileObj?.ffProbeData?.format?.duration || 0);
      const doviProgress=createStallSafeProgressEmitter({
        updateWorker:args.updateWorker,
        range:{start:0.5,end:0.98},
        status:initialWorkerProgressDetails.status,
        workerDetails:initialWorkerProgressDetails,
        minStep:0.01,
        heartbeatIntervalMs:60000
      });
      const onDoviProgress=info=>doviProgress.update(info?.ratio,info?.fps);
      if(preflightDoviRoute==="dovi5_hdr10") {
        try {
          fs.accessSync(INTEL_VULKAN_ICD,fs.constants.R_OK);
        } catch(_) {
          throw Error(`Dolby Vision Profile 5 requires libplacebo and Intel Vulkan ICD (${INTEL_VULKAN_ICD})`);
        }
        const filtersOut=execFileSync(ffmpegBin,["-hide_banner","-filters"],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
        if(!/\\blibplacebo\\b/.test(filtersOut)) {
          throw Error(`Dolby Vision Profile 5 requires libplacebo and Intel Vulkan ICD (${INTEL_VULKAN_ICD})`);
        }
        if(cachedHdrPreflight && cachedHdrPreflight.route==="dovi5_hdr10" && cachedHdrPreflight.level6) {
          preflightLevel6={value:cachedHdrPreflight.level6,level6:cachedHdrPreflight.level6,level9:cachedHdrPreflight.level9 ?? null,frames:cachedHdrPreflight.frames};
          log(`[HDR preflight] Reused cached Dolby Vision Profile 5 Level 6/9 metadata (${preflightLevel6.frames} frames).`);
        } else {
          initialWorkerProgressDetails.workerLog="Checking Dolby Vision Profile 5 RPU Level 6 and Level 9 metadata before the full source scan.";
          reportWorkerProgress(args.updateWorker,{percentage:0.5,fps:0,status:initialWorkerProgressDetails.status},initialWorkerProgressDetails);
          verifyDolbyProfile5RpuFullRange(readHdrFrames(ffprobeBin,inputPath,mainVideo.index));
          didRunHdrPrecheck=true;
          preflightLevel6=await doviProgress.run(()=>extractDolbyProfile5HdrMetadata(ffmpegBin,inputPath,mainVideo.index,null,{expectedDuration:doviExpectedDuration,onProgress:onDoviProgress}));
          hdrPreflightToSave={route:"dovi5_hdr10",frames:preflightLevel6.frames,level6:preflightLevel6.level6,level9:preflightLevel6.level9 ?? null};
        }
        const dovi5Target=buildDovi5HdrTarget(preflightLevel6.level6,preflightLevel6.level9);
        preflightHdrSource=dovi5Target.targetVideo;
        preflightHdrMasterOverride=dovi5Target.masteringDisplayArg;
        preflightHdrLightOverride=dovi5Target.contentLightArg;
        log(`[HDR preflight] Dolby Vision Profile 5 route dovi5_hdr10 verified Level 6/9 metadata before the full source scan.`);
      } else if(preflightDoviRoute==="orphan_dovi_sdr") {
        log("[HDR preflight] Explicit BT.709 SDR stream carries a stale DOVI configuration record with no sampled frame RPUs; verifying full stream before SDR encode.");
      } else {
        initialWorkerProgressDetails.workerLog="Checking Dolby Vision base-layer metadata before the full source scan.";
        reportWorkerProgress(args.updateWorker,{percentage:0.5,fps:0,status:initialWorkerProgressDetails.status},initialWorkerProgressDetails);
        const preflightHdrFrames=readHdrFrames(ffprobeBin,inputPath,mainVideo.index);
        preflightHdrSource=mergeHdrMetadata(mainVideo,preflightHdrFrames,{allowMissingAll:true});
        const hasBaseMastering=(preflightHdrSource.side_data_list || []).some(s=>s.side_data_type==="Mastering display metadata");
        if(!hasBaseMastering) {
          if(cachedHdrPreflight && cachedHdrPreflight.route===preflightDoviRoute && cachedHdrPreflight.level6 && cachedHdrPreflight.level9Checked) {
            preflightLevel6={value:cachedHdrPreflight.level6,level6:cachedHdrPreflight.level6,level9:cachedHdrPreflight.level9 ?? null,frames:cachedHdrPreflight.frames};
            log(`[HDR preflight] Reused cached Dolby Level 6${preflightLevel6.level9 ? "/9" : ""} metadata (${preflightLevel6.frames} frames).`);
          } else {
            didRunHdrPrecheck=true;
            preflightLevel6=await doviProgress.run(()=>extractDolbyLevel6(ffmpegBin,inputPath,mainVideo.index,null,true,true,{expectedDuration:doviExpectedDuration,onProgress:onDoviProgress}));
            hdrPreflightToSave={route:preflightDoviRoute,frames:preflightLevel6.frames,level6:preflightLevel6.level6,level9:preflightLevel6.level9 ?? null,level9Checked:true};
          }
          const doviTarget=buildDovi5HdrTarget(preflightLevel6.level6,preflightLevel6.level9);
          preflightHdrSource={...preflightHdrSource,side_data_list:doviTarget.targetVideo.side_data_list};
          preflightHdrMasterOverride=doviTarget.masteringDisplayArg;
          preflightHdrLightOverride=doviTarget.contentLightArg;
          log(`[HDR preflight] Dolby Vision route ${preflightDoviRoute} has no base-layer mastering display metadata; synthesized HDR10 metadata from RPU Level 6${preflightLevel6.level9 ? "/9" : ""} (${preflightLevel6.frames} frames).`);
        } else {
          const resolved=await resolveHdrLight(preflightHdrSource,preflightDoviRoute,async()=>{
            if(cachedHdrPreflight && cachedHdrPreflight.route===preflightDoviRoute && cachedHdrPreflight.level6) {
              preflightLevel6={value:cachedHdrPreflight.level6,frames:cachedHdrPreflight.frames};
              log(`[HDR preflight] Reused cached Dolby Level 6 metadata (${preflightLevel6.frames} frames).`);
              return preflightLevel6.value;
            }
            didRunHdrPrecheck=true;
            preflightLevel6=await doviProgress.run(()=>extractDolbyLevel6(ffmpegBin,inputPath,mainVideo.index,null,true,false,{expectedDuration:doviExpectedDuration,onProgress:onDoviProgress}));
            hdrPreflightToSave={route:preflightDoviRoute,frames:preflightLevel6.frames,level6:preflightLevel6.value,level9:null};
            return preflightLevel6.value;
          });
          preflightHdrSource=resolved.metadata;
          preflightHdrLightOverride=resolved.override;
          preflightHdrWarning=resolved.warning || null;
          if(preflightHdrWarning) log(`[HDR warning] ${preflightHdrWarning}`);
          const level6Status=preflightLevel6?" and Dolby Level 6 checks":"";
          log(`[HDR preflight] Dolby Vision route ${preflightDoviRoute} passed metadata${level6Status} before the full source scan.`);
        }
      }
    }
  } catch(err) {
    args.variables.user.failure_reason=`[HDR guard] ${err.message || err}; original retained.`;
    log(args.variables.user.failure_reason);
    return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
  }
  const scanOptions={scanMode:frameScanMode,staticMetadata:true,timestamps:true,failFast:true,scanRole:"source",allowIntroMasteringSplice:true,sourceBasic:preflightBasic,threads:getDecodeThreadCount(),expectedColor:mainVideo,expectedFrames:frameEstimate,expectedDuration:Number(mainVideo.duration || args.inputFileObj?.ffProbeData?.format?.duration || 0),assertUnchanged:assertOriginalUnchanged,onFallback:(err)=>log(`[Source precheck] Sampled seek hit decoder diagnostic (${String(err?.message || err).replace(/\\s+/g," ").slice(0,200)}); retrying full sequential frame scan.`),onProgress:(frames,total,complete,fps,ratio)=>{const r=complete?1:Number.isFinite(ratio)?Math.min(0.99,Math.max(0,ratio)):total>0?Math.min(0.99,frames/total):0;reportWorkerProgress(args.updateWorker,{percentage:stageProgressValue(progressPlan.sourceScan,r),fps,status:frameScanMode==="sampled"?"Precheck: packet + sampled source scan":"Precheck: full source video scan"},initialWorkerProgressDetails);}};
  let frameScan;
  const sourceScanStartedAt=Date.now();
  try {
    initialWorkerProgressDetails.status=frameScanMode==="sampled"?"Precheck: packet + sampled source scan":"Precheck: full source video scan";
    initialWorkerProgressDetails.workerLog=frameScanMode==="sampled"?"Full packet timeline plus sampled CPU source frame, color, and HDR scan.":"Full CPU source frame, color, HDR, and timestamp scan.";
    reportWorkerProgress(args.updateWorker,{percentage:progressPlan.sourceScan.start,fps:0,status:initialWorkerProgressDetails.status},initialWorkerProgressDetails);
    log("[Source precheck] Running the full CPU source frame, color, HDR, and timestamp scan before encoding.");
    frameScan=await inspectVideoFrames(ffprobeBin,inputPath,mainVideo.index,scanOptions);
    assertOriginalUnchanged();
    if(preflightLevel6) {
      const l6Check=reconcileDolbyLevel6FrameCount(preflightDoviRoute,preflightLevel6.frames,frameScan.frames);
      if(l6Check.warning) log(l6Check.warning);
    }
    if (frameScan.interlaced) throw Error("Interlaced video frames are unsupported");
    if (frameScan.colorInfo.conflict) throw Error("Source frame color signaling conflicts with the stream");
    validateSdrFrameSignaling(preflightBasic,frameScan,mainVideo);
    const frozenTimestamps=detectFrozenVideoTimestamps(frameScan);
    if (frozenTimestamps.frozen) {
      throw Error(`[Source media corruption] Frozen video timestamps: ${frozenTimestamps.maxRun} consecutive frames (indexes ${frozenTimestamps.startIndex}..${frozenTimestamps.endIndex}) stuck at ${frozenTimestamps.timestamp.toFixed(3)}s; source timestamps are corrupt`);
    }
    log(`[Source precheck] Scanned ${frameScan.frames} frames${frameScan.scanMode==="sampled"?` (sampled ${frameScan.sampledFrames} decoded frames)`:""} in ${((Date.now()-sourceScanStartedAt)/1000).toFixed(2)}s.`);
  } catch (err) {
    const detail=String(err?.message || err);
    const sourceCorruption=isKnownVideoCorruptionDiagnostic(detail) || detail.toLowerCase().includes('[source media corruption]');
    const sourceDetail=detail.replace(/^(?:\\[Source media corruption\\]\\s*)+/i,'');
    if (!args.variables) args.variables={}; if (!args.variables.user) args.variables.user={};
    const originalGuard=/^Original library file changed during processing/i.test(detail);
    args.variables.user.failure_reason=sourceCorruption ? `[Source media corruption] ${sourceDetail}` : originalGuard ? `[Original guard] ${detail}; original retained.` : `[Video guard] ${detail}; original retained.`;
    log(args.variables.user.failure_reason);
    return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
  }
  reportWorkerProgress(args.updateWorker,{percentage:progressPlan.sourceScan.end,fps:0,status:"Precheck: classify source color and HDR"},initialWorkerProgressDetails);
  let sourceScanFailureDetail="";
  const vCodec = (mainVideo.codec_name || "").toLowerCase();''')
one('  // 2. Audio & Subtitle stream count & codec checks', '''  // [STAGE:decode:start]
  if (expected.requireMarker && !Object.entries(dst.format?.tags || {}).some(([k,v]) => k.toLowerCase() === "encoded_by" && String(v) === (expected.outputMarker || "ArcAV1_QSV_V15"))) throw new Error("Output completion marker missing");
  // [STAGE:decode:end]
  let outputFrameScan;
  let candidateFrameTimestampsVerified = false;
  const isStreamCopyFallback = expected.outputMarker === "ArcAV1_SeekHeal_V15";
  const candidateFrameRange = (expected.progressPlan || createStageProgressPlan({})).candidateFrames;
  if (expected.sourceFrameScan || expected.hdr10) {
    // [STAGE:candidate_frames:start]
    reportWorkerProgress(expected.updateWorker,{percentage:candidateFrameRange.start,fps:0,status:"Validation: output frame, color, and HDR scan"});
    const expectedFrames=expected.sourceFrameScan?.frames || estimateVideoFrames(video[0],Number(dst.format?.duration || 0));
    if(typeof expected.assertOriginalUnchanged==='function')expected.assertOriginalUnchanged();
    const allowSourceDovi = isStreamCopyFallback && (expected.sourceFrameScan?.dovi || 0) > 0;
    const allowSourceHdr10Plus = isStreamCopyFallback && (expected.sourceFrameScan?.hdr10plus || 0) > 0;
    const allowSourceHdrVivid = isStreamCopyFallback && (expected.sourceFrameScan?.hdrVivid || 0) > 0;
    const candFramesRef = expected.quarantineEntry;
    const candFramesSig = expected.candidateFramesSignature;
    const cachedCandidateFrames = (candFramesRef && candFramesSig)
      ? loadCandidateFramesCache(candFramesRef, candFramesSig)
      : { hit: false, frameScan: null, reason: candFramesRef ? 'missing_signature' : 'no_quarantine_entry' };
    if (cachedCandidateFrames.hit) {
      outputFrameScan = cachedCandidateFrames.frameScan;
      if (typeof expected.log === 'function') expected.log(`[Validation frames] Reused ${outputFrameScan.frames} verified candidate frames.`);
    } else {
      outputFrameScan = await inspectVideoFrames(ffprobeBin,outputPath,video[0].index,{scanMode:expected.scanMode ?? getFrameScanMode(),staticMetadata:!!expected.hdr10 || !!expected.hlg || !!expected.untagged || !!expected.stripOrphanStaticHdr,timestamps:!!expected.sourceFrameScan,failFast:true,scanRole:"candidate",rejectDolbyVision:(!!expected.hdr10 || !!expected.hlg || !!expected.untagged || !!expected.stripOrphanDovi) && !allowSourceDovi,rejectHdr10Plus:(!!expected.hdr10 || !!expected.hlg || !!expected.untagged || !!expected.stripOrphanDovi || !!expected.stripOrphanStaticHdr) && !allowSourceHdr10Plus,rejectHdrVivid:(!!expected.hdr10 || !!expected.hlg || !!expected.untagged || !!expected.stripOrphanDovi || !!expected.stripOrphanStaticHdr) && !allowSourceHdrVivid,threads:getDecodeThreadCount(),expectedColor:video[0],expectedFrames,expectedDuration:Number(dst.format?.duration || 0),assertUnchanged:expected.assertOriginalUnchanged,onFallback:(err)=>{if(typeof expected.log==="function")expected.log(`[Validation frames] Sampled seek hit decoder diagnostic (${String(err?.message || err).replace(/\\s+/g," ").slice(0,200)}); retrying full sequential frame scan.`);},onProgress:(frames,total,complete,fps,ratio)=>{const r=complete?1:Number.isFinite(ratio)?Math.min(0.99,Math.max(0,ratio)):total>0?Math.min(0.99,frames/total):0;reportWorkerProgress(expected.updateWorker,{percentage:stageProgressValue(candidateFrameRange,r),fps,status:expected.scanMode==="sampled"?"Validation: packet + sampled output scan":"Validation: output frame, color, and HDR scan"});}});
      if (typeof expected.log === 'function') expected.log(`[Validation frames] Scanned ${outputFrameScan.frames} candidate frames${outputFrameScan.scanMode==="sampled"?` (sampled ${outputFrameScan.sampledFrames} decoded frames)`:""}.`);
      if (candFramesRef && candFramesSig) {
        saveCandidateFramesCache(candFramesRef, candFramesSig, outputFrameScan);
      }
    }
    if (expected.validationReport) {
      try { Object.defineProperty(expected.validationReport, "outputFrameScan", { value: outputFrameScan, configurable: true }); } catch (_) {}
    }
    // [STAGE:candidate_frames:end]
    if(typeof expected.assertOriginalUnchanged==='function')expected.assertOriginalUnchanged();
    reportWorkerProgress(expected.updateWorker,{percentage:candidateFrameRange.end,fps:0,status:"Validation: output frame scan complete"});
    if (outputFrameScan.colorInfo.conflict) throw Error("Output frame color signaling conflicts with the stream");
    if (expected.sourceFrameScan) {
      try {
        compareVideoTimestamps(expected.sourceFrameScan,outputFrameScan);
        candidateFrameTimestampsVerified = true;
      } catch (tsErr) {
        const tsMatch = String(tsErr?.message || tsErr).match(/^Video presentation timestamp differs at frame (\\d+)/i);
        const mismatchIdx = tsMatch ? Number(tsMatch[1]) : -1;
        let recoveredPrefix = false;
        if (expected.sourceFrameScan.scanMode === "sampled" && Number.isSafeInteger(mismatchIdx) && mismatchIdx >= 0 && mismatchIdx < 120) {
          recoveredPrefix = await verifySampledPrefixTimestampsWithBestEffort(ffprobeBin, sourcePath, expected.sourceVideoIndex ?? 0, expected.sourceFrameScan, outputFrameScan, mismatchIdx);
        }
        if (!recoveredPrefix) throw tsErr;
        candidateFrameTimestampsVerified = true;
        if (typeof expected.log === "function") expected.log(`[Validation frames] Verified source prefix timestamps via decoded best_effort_timestamp_time (MP4 ctts offset at frame ${mismatchIdx}).`);
      }
    }
  }
  if (expected.hdr10) {
    if (!expected.sourceHdr) throw new Error("HDR10 source metadata missing");
    if (isStreamCopyFallback && expected.sourceClass === "dovi5_hdr10") {
      const expectedDovi = expected.sourceFrameScan?.dovi || 0;
      const isSampledDynamic = outputFrameScan.scanMode === "sampled" || expected.sourceFrameScan?.scanMode === "sampled";
      const doviMismatch = isSampledDynamic ? outputFrameScan.dovi < 1 : outputFrameScan.dovi !== expectedDovi;
      if (expectedDovi < 1 || outputFrameScan.interlaced || outputFrameScan.otherDynamic || outputFrameScan.hdr10plus || outputFrameScan.hdrVivid || doviMismatch) {
        throw new Error("Stream-copied HDR output changed dynamic metadata or interlacing");
      }
      const sourceVideoStream = (src.streams || []).find(s => s.codec_type === "video") || {};
      for (const field of ["color_transfer", "color_primaries", "color_space", "color_range"]) {
        if ((sourceVideoStream[field] || "") !== (video[0]?.[field] || "")) {
          throw new Error(`Stream-copied Profile 5 color ${field} changed`);
        }
      }
    } else if (isStreamCopyFallback) {
      const sourceVideoStream = (src.streams || []).find(s => s.codec_type === "video") || expected.sourceHdr;
      const sourceSide = [...(sourceVideoStream.side_data_list || [])];
      if (expected.sourceFrameScan?.staticInfo?.mastering && !sourceSide.some(s => s.side_data_type === "Mastering display metadata")) sourceSide.push(expected.sourceFrameScan.staticInfo.mastering);
      if (expected.sourceFrameScan?.staticInfo?.light && !sourceSide.some(s => s.side_data_type === "Content light level metadata")) sourceSide.push(expected.sourceFrameScan.staticInfo.light);
      const outputSide = [...(video[0].side_data_list || [])];
      if (outputFrameScan?.staticInfo?.mastering && !outputSide.some(s => s.side_data_type === "Mastering display metadata")) outputSide.push(outputFrameScan.staticInfo.mastering);
      if (outputFrameScan?.staticInfo?.light && !outputSide.some(s => s.side_data_type === "Content light level metadata")) outputSide.push(outputFrameScan.staticInfo.light);
      const sourceHdrCopy = {...expected.sourceHdr, side_data_list: sourceSide};
      const outputHdrCopy = {...video[0], side_data_list: outputSide};
      validateHdr10(sourceHdrCopy, outputHdrCopy, {allowDynamicHdr: true});
      const expectedDovi = expected.sourceFrameScan?.dovi || 0;
      const expectedHdr10Plus = expected.sourceFrameScan?.hdr10plus || 0;
      const expectedHdrVivid = expected.sourceFrameScan?.hdrVivid || 0;
      const isSampledDynamic = outputFrameScan.scanMode === "sampled" || expected.sourceFrameScan?.scanMode === "sampled";
      const doviMismatch = isSampledDynamic ? ((outputFrameScan.dovi > 0) !== (expectedDovi > 0)) : (outputFrameScan.dovi !== expectedDovi);
      const hdr10PlusMismatch = isSampledDynamic ? ((outputFrameScan.hdr10plus > 0) !== (expectedHdr10Plus > 0)) : (outputFrameScan.hdr10plus !== expectedHdr10Plus);
      const hdrVividMismatch = isSampledDynamic ? ((outputFrameScan.hdrVivid > 0) !== (expectedHdrVivid > 0)) : (outputFrameScan.hdrVivid !== expectedHdrVivid);
      if (outputFrameScan.interlaced || outputFrameScan.otherDynamic || doviMismatch || hdr10PlusMismatch || hdrVividMismatch) {
        throw new Error("Stream-copied HDR output changed dynamic metadata or interlacing");
      }
      const copyHdrRequirements = hdrFrameMetadataRequirements(sourceHdrCopy, expected.optionalHdrStatic);
      checkHdrFrameStatic(sourceHdrCopy, outputFrameScan, copyHdrRequirements.requireLight, copyHdrRequirements.requireMastering);
    } else {
      const outputSide = [...(video[0].side_data_list || [])];
      if (!outputFrameScan?.staticInfo?.conflict) {
        if (outputFrameScan?.staticInfo?.mastering && !outputSide.some(s => s.side_data_type === "Mastering display metadata")) outputSide.push(outputFrameScan.staticInfo.mastering);
        if (outputFrameScan?.staticInfo?.light && !outputSide.some(s => s.side_data_type === "Content light level metadata")) outputSide.push(outputFrameScan.staticInfo.light);
      }
      const outputHdr = outputSide.length === (video[0].side_data_list || []).length ? video[0] : {...video[0], side_data_list: outputSide};
      validateHdr10(expected.sourceHdr, outputHdr);
      if (outputFrameScan.interlaced || outputFrameScan.dovi || outputFrameScan.hdr10plus || outputFrameScan.hdrVivid || outputFrameScan.otherDynamic) throw new Error("HDR10 output contains unexpected dynamic metadata or interlacing");
      const hdrRequirements=hdrFrameMetadataRequirements(expected.sourceHdr,expected.optionalHdrStatic);
      checkHdrFrameStatic(expected.sourceHdr,outputFrameScan,hdrRequirements.requireLight,hdrRequirements.requireMastering);
    }
  }
  if (expected.hlg) {
    validateHlg(expected.sourceHdr,video[0]);
    if (outputFrameScan.interlaced || outputFrameScan.dovi || outputFrameScan.hdr10plus || outputFrameScan.hdrVivid || outputFrameScan.otherDynamic || outputFrameScan.staticInfo.mastering || outputFrameScan.staticInfo.light || outputFrameScan.staticInfo.conflict) throw Error("HLG output contains unexpected HDR metadata");
  }
  if (expected.untagged) {
    validateUntaggedOutput(expected.sdrSource,video[0],outputFrameScan);
    if (outputFrameScan.interlaced || outputFrameScan.dovi || outputFrameScan.hdr10plus || outputFrameScan.hdrVivid || outputFrameScan.otherDynamic || outputFrameScan.staticInfo.mastering || outputFrameScan.staticInfo.light || outputFrameScan.staticInfo.conflict) throw Error("Untagged output contains unexpected HDR metadata");
  }
  if (!expected.hdr10 && !expected.hlg && !expected.untagged && !isStreamCopyFallback && (expected.stripOrphanDovi || expected.stripOrphanStaticHdr)) {
    if ((video[0].side_data_list || []).some(s => isDynamicHdrSignal(s.side_data_type) || /dovi configuration/i.test(String(s.side_data_type || '')) || (expected.stripOrphanStaticHdr && /mastering display|content light/i.test(String(s.side_data_type || ''))))) {
      throw Error("SDR output retains unexpected orphan HDR metadata");
    }
    if (outputFrameScan.interlaced || outputFrameScan.dovi || outputFrameScan.hdr10plus || outputFrameScan.hdrVivid || outputFrameScan.otherDynamic || (expected.stripOrphanStaticHdr && (outputFrameScan.staticInfo?.mastering || outputFrameScan.staticInfo?.light || outputFrameScan.staticInfo?.conflict))) {
      throw Error("SDR output frame scan retains unexpected HDR metadata");
    }
  }

  // 2. Audio & Subtitle stream count & codec checks''')
one('  const isEncodedByUs = Boolean(encodedByKey && String(formatTags[encodedByKey]).includes("ArcAV1_QSV"));','''  const isEncodedByUs = false;
  let hdrClass, hdrSource, sdrSource, hdrLightOverride = null, hdrMasterOverride = null, introMasteringNormalized = null;
  let stripOrphanDovi = false, stripOrphanStaticHdr = false;
  delete args.variables.user.hdr_conversion;
  try {
    const infoVideos = [preflightInfoVideo];
    const basic = preflightBasic;
    if (isVerifiedSdr(basic,frameScan)) {
      validateEffectiveSdrTransfer(mainVideo,infoVideos[0],frameScan);
      sdrSource = effectiveSdrSource(mainVideo,infoVideos[0],frameScan);
      hdrClass = "sdr";
      const unspecifiedSdrFields=["color_transfer","color_primaries"].filter(field=>isUnknownColorValue(sdrSource[field]));
      if (unspecifiedSdrFields.length && normalizeSdrMatrix(mainVideo.color_space)) log(`[Color] Recognized SDR ${normalizeSdrMatrix(mainVideo.color_space)} matrix; ${unspecifiedSdrFields.join(" and ")} remain unspecified.`);
    } else if (isUntaggedVideo(mainVideo,infoVideos[0],frameScan)) {
      hdrClass = "untagged";
      sdrSource = {...mainVideo};
      const effectiveRange=inferUntaggedColorRange(mainVideo,infoVideos[0],frameScan);
      if (!effectiveRange) throw new Error("Untagged SDR YUV range could not be inferred safely");
      sdrSource.color_range=effectiveRange;
      log(`[Color] Input transfer, primaries, and matrix are unspecified; using ${effectiveRange==='tv'?'TV limited':'PC full'} range for the untagged SDR YUV encode.`);
    } else if (isUntaggedWithObservedSdr(mainVideo,infoVideos[0],frameScan)) {
      validateEffectiveSdrTransfer(mainVideo,infoVideos[0],frameScan);
      validateSdrFrameSignaling("sdr",frameScan,mainVideo);
      sdrSource = effectiveSdrSource(mainVideo,infoVideos[0],frameScan);
      hdrClass = "sdr";
      log("[Color] Input stream and MediaInfo lack color tags, but decoded frames carry consistent SDR signaling; encoding as SDR.");
    } else if (preflightDoviRoute === "orphan_dovi_sdr" && isExplicitSdrColorTriplet(mainVideo, infoVideos[0]) && !frameScan.dovi && !frameScan.hdr10plus && !frameScan.hdrVivid && !frameScan.otherDynamic && !frameScan.staticInfo?.conflict && !frameScan.staticInfo?.introSplice && !frameScan.staticInfo?.outroSplice && !frameScan.staticInfo?.varyingCll) {
      validateEffectiveSdrTransfer(mainVideo, infoVideos[0], frameScan);
      validateSdrFrameSignaling("sdr", frameScan, mainVideo);
      sdrSource = effectiveSdrSource(mainVideo, infoVideos[0], frameScan);
      hdrClass = "sdr";
      stripOrphanDovi = true;
      stripOrphanStaticHdr = Boolean(frameScan.staticInfo?.mastering || frameScan.staticInfo?.light || (mainVideo.side_data_list || []).some(s => /mastering display|content light/i.test(String(s.side_data_type || ""))));
      log("[Color] Verified explicit BT.709 SDR stream with stale DOVI configuration record and 0 RPU frames; encoding as SDR and stripping Dolby metadata.");
    } else if (isSdrWithOrphanStaticHdr(mainVideo, infoVideos[0], frameScan)) {
      validateEffectiveSdrTransfer(mainVideo, infoVideos[0], frameScan);
      validateSdrFrameSignaling("sdr", frameScan, mainVideo);
      sdrSource = effectiveSdrSource(mainVideo, infoVideos[0], frameScan);
      hdrClass = "sdr";
      stripOrphanStaticHdr = true;
      log("[Color] Verified explicit BT.709 SDR stream with leftover static HDR metadata and 0 dynamic HDR frames; encoding as SDR and stripping static HDR metadata.");
    } else {
      hdrClass = determineHdrRoute(mainVideo,infoVideos[0],frameScan);
      if (hdrClass === "hlg") {
        if (frameScan.staticInfo.mastering || frameScan.staticInfo.light || frameScan.staticInfo.conflict) throw Error("HLG source has additional static HDR metadata that is not verified");
        hdrSource = mainVideo;
        validateHlg(hdrSource,hdrSource);
      } else if (hdrClass === "dovi5_hdr10") {
        if (frameScan.staticInfo?.introSplice || frameScan.staticInfo?.outroSplice || frameScan.staticInfo?.varyingCll) throw Error("Conflicting or changing static HDR metadata in decoded frames");
        if (preflightDoviRoute==="dovi5_hdr10" && preflightHdrSource) {
          hdrSource=preflightHdrSource;
          hdrMasterOverride=preflightHdrMasterOverride;
          hdrLightOverride=preflightHdrLightOverride;
        } else {
          const dovi5Meta=await extractDolbyProfile5HdrMetadata(ffmpegBin,inputPath,mainVideo.index,frameScan.frames,{
            expectedDuration:Number(mainVideo.duration || args.inputFileObj?.ffProbeData?.format?.duration || 0),
            onProgress:info=>reportWorkerProgress(args.updateWorker,{percentage:progressPlan.sourceScan.end,fps:Number(info?.fps || 0),status:"Precheck: Dolby Vision metadata"},initialWorkerProgressDetails)
          });
          const dovi5Target=buildDovi5HdrTarget(dovi5Meta.level6,dovi5Meta.level9);
          hdrSource=dovi5Target.targetVideo;
          hdrMasterOverride=dovi5Target.masteringDisplayArg;
          hdrLightOverride=dovi5Target.contentLightArg;
        }
      } else {
        const canUseDolbyLevel6 = hdrClass === "dovi81_hdr10" || hdrClass === "dovi7_hdr10" || hdrClass === "dovi81_hdr10plus_hdr10" || hdrClass === "dovi7_hdr10plus_hdr10";
        const doviProfile=route=>/^dovi(7|81)_hdr10(?:plus_hdr10)?$/.exec(String(route || ''))?.[1] || '';
        if(doviProfile(preflightDoviRoute) && doviProfile(preflightDoviRoute)===doviProfile(hdrClass) && preflightHdrSource && !frameScan.staticInfo?.introSplice && !frameScan.staticInfo?.outroSplice && !frameScan.staticInfo?.varyingCll) {
          hdrSource=preflightHdrSource;
          hdrMasterOverride=preflightHdrMasterOverride;
          hdrLightOverride=preflightHdrLightOverride;
        } else {
          const mediaInfoHdrSeed=hdrClass==="hdr10"?seedHdrMetadataFromMediaInfo(mainVideo,infoVideos[0],frameScan.staticInfo):{video:mainVideo,added:[],contentLightOverride:null};
          if(mediaInfoHdrSeed.added.length)log(`[HDR metadata] Filled missing FFprobe side data from stream-sourced MediaInfo fields: ${mediaInfoHdrSeed.added.join(", ")}. Candidate metadata must still match these values.`);
          hdrSource = mergeHdrMetadata(mediaInfoHdrSeed.video,readHdrFrames(ffprobeBin,inputPath,mainVideo.index),{allowMissingLight:canUseDolbyLevel6 || hdrClass==="hdr10plus_hdr10" || hdrClass==="hdrvivid_hdr10",allowMissingAll:hdrClass==="hdr10" || canUseDolbyLevel6});
          const introNorm = normalizeIntroMasteringSplice(hdrSource, frameScan);
          if (introNorm.normalized) {
            const n = introNorm.normalized;
            hdrSource = introNorm.metadata;
            if (introNorm.masteringDisplayArg) hdrMasterOverride = introNorm.masteringDisplayArg;
            introMasteringNormalized = n;
            const durPart = n.introDurationSec !== null ? ` / ${n.introDurationSec.toFixed(3)}s` : "";
            const parts = [];
            if (n.mainMaxLuminance !== null) {
              const lumChanged = n.introMinLuminance !== n.mainMinLuminance
                ? `${n.introMinLuminance}-${n.introMaxLuminance} -> ${n.mainMinLuminance}-${n.mainMaxLuminance} cd/m^2`
                : `${n.introMaxLuminance} -> ${n.mainMaxLuminance} cd/m^2`;
              parts.push(`mastering ${lumChanged}`);
            }
            if (n.varyingCll) {
              parts.push(`peak CLL ${n.mainLight.max_content}/${n.mainLight.max_average} across ${n.varyingCll.switches} switch(es) (from ${n.introLight.max_content}/${n.introLight.max_average})`);
            } else if (n.mainLight) {
              parts.push(`CLL ${n.introLight.max_content}/${n.introLight.max_average} -> ${n.mainLight.max_content}/${n.mainLight.max_average}`);
            }
            if (n.outroSplice) {
              const outroDurPart = n.outroSplice.outroDurationSec !== null && n.outroSplice.outroDurationSec !== undefined ? `${n.outroSplice.outroDurationSec.toFixed(3)}s` : `${n.outroSplice.outroFrames} frame(s)`;
              log(`[HDR metadata] Normalized trailing outro mastering display splice (${outroDurPart} at tail; ${n.outroSplice.totalFrames} total frame(s)) to main feature mastering display.`);
            } else if (n.varyingCll && n.mainMaxLuminance === null) {
              log(`[HDR metadata] Normalized mid-movie varying content-light metadata to peak ${n.mainLight.max_content}/${n.mainLight.max_average} across ${n.varyingCll.switches} switch(es) (frame-0 ${n.introLight.max_content}/${n.introLight.max_average}; mastering display uniform).`);
            } else {
              const label = (n.mainMaxLuminance !== null && n.mainLight)
                ? "HDR10 static splice"
                : n.mainLight ? "content-light splice" : "mastering display splice";
              log(`[HDR metadata] Normalized leading intro ${label} (${n.introFrames} frame(s)${durPart}: ${parts.join(", ")}) across ${n.postSpliceFrames} main frame(s).`);
            }
          }
          const hasBaseMasteringPost = (hdrSource.side_data_list || []).some(s => s.side_data_type === "Mastering display metadata");
          if (canUseDolbyLevel6 && !hasBaseMasteringPost) {
            const doviMeta = await extractDolbyLevel6(ffmpegBin, inputPath, mainVideo.index, frameScan.frames, true, true, {
              expectedDuration: Number(mainVideo.duration || args.inputFileObj?.ffProbeData?.format?.duration || 0),
              onProgress: info => reportWorkerProgress(args.updateWorker, {percentage: progressPlan.sourceScan.end, fps: Number(info?.fps || 0), status: "Precheck: Dolby Vision metadata"}, initialWorkerProgressDetails)
            });
            const doviTarget = buildDovi5HdrTarget(doviMeta.level6, doviMeta.level9);
            hdrSource = {...hdrSource, side_data_list: doviTarget.targetVideo.side_data_list};
            hdrMasterOverride = doviTarget.masteringDisplayArg;
            hdrLightOverride = doviTarget.contentLightArg;
          } else {
            const resolved = await resolveHdrLight(hdrSource,hdrClass,() => extractDolbyLevel6(ffmpegBin,inputPath,mainVideo.index,frameScan.frames,false,false,{
              expectedDuration:Number(mainVideo.duration || args.inputFileObj?.ffProbeData?.format?.duration || 0),
              onProgress:info=>reportWorkerProgress(args.updateWorker,{percentage:progressPlan.sourceScan.end,fps:Number(info?.fps || 0),status:"Precheck: Dolby Vision metadata"},initialWorkerProgressDetails)
            }));
            if (resolved.warning) log(`[HDR warning] ${resolved.warning}`);
            hdrSource = resolved.metadata; hdrLightOverride = resolved.override || introNorm.contentLightArg || mediaInfoHdrSeed.contentLightOverride;
          }
        }
        const sourceStaticReqs = hdrFrameMetadataRequirements(hdrSource, hdrClass === "hdr10");
        checkHdrFrameStatic(hdrSource, frameScan, !canUseDolbyLevel6 && sourceStaticReqs.requireLight, !(canUseDolbyLevel6 && Boolean(hdrMasterOverride)) && sourceStaticReqs.requireMastering);
      }
      if (hdrClass === "hdr10plus_hdr10") {
        args.variables.user.hdr_conversion = "HDR10+ to HDR10 base layer; HDR10+ dynamic metadata removed";
        log(`[HDR] ${args.variables.user.hdr_conversion}`);
      }
      if (hdrClass === "hdrvivid_hdr10") {
        args.variables.user.hdr_conversion = "HDR Vivid to HDR10 static base; HDR Vivid dynamic metadata removed";
        log(`[HDR] ${args.variables.user.hdr_conversion}`);
      }
      if (hdrClass === "dovi81_hdr10plus_hdr10") {
        args.variables.user.hdr_conversion = "Hybrid Dolby Vision 8.1 and HDR10+ to verified HDR10; both dynamic metadata formats removed";
        log(`[HDR] ${args.variables.user.hdr_conversion}`);
      }
      if (hdrClass === "dovi7_hdr10plus_hdr10") {
        args.variables.user.hdr_conversion = "Hybrid Dolby Vision Profile 7 and HDR10+ to verified HDR10 base layer; Dolby Vision and HDR10+ dynamic metadata removed";
        log(`[HDR] ${args.variables.user.hdr_conversion}`);
      }
      if (hdrClass === "dovi81_hdr10") {
        args.variables.user.hdr_conversion = "Dolby Vision 8.1 to HDR10 base layer; Dolby Vision dynamic metadata removed";
        log(`[HDR] ${args.variables.user.hdr_conversion}`);
      }
      if (hdrClass === "dovi7_hdr10") {
        args.variables.user.hdr_conversion = "Dolby Vision Profile 7 to HDR10 base layer; Dolby Vision enhancement layer and dynamic metadata removed";
        log(`[HDR] ${args.variables.user.hdr_conversion}`);
      }
      if (hdrClass === "dovi5_hdr10") {
        args.variables.user.hdr_conversion = "Dolby Vision Profile 5 to verified HDR10 (libplacebo IPT-PQ->BT.2020 PQ; Dolby Vision dynamic metadata removed)";
        log(`[HDR] ${args.variables.user.hdr_conversion}`);
      }
      if (introMasteringNormalized) {
        const noteParts = [];
        if (introMasteringNormalized.mainMaxLuminance !== null) {
          noteParts.push(introMasteringNormalized.introMinLuminance !== introMasteringNormalized.mainMinLuminance
            ? `${introMasteringNormalized.introMinLuminance}-${introMasteringNormalized.introMaxLuminance} -> ${introMasteringNormalized.mainMinLuminance}-${introMasteringNormalized.mainMaxLuminance} cd/m^2`
            : `${introMasteringNormalized.introMaxLuminance} -> ${introMasteringNormalized.mainMaxLuminance} cd/m^2`);
        }
        if (introMasteringNormalized.varyingCll && introMasteringNormalized.mainMaxLuminance === null) {
          noteParts.push(`peak CLL ${introMasteringNormalized.mainLight.max_content}/${introMasteringNormalized.mainLight.max_average} across ${introMasteringNormalized.varyingCll.switches} switch(es)`);
        } else if (introMasteringNormalized.mainLight) {
          noteParts.push(`CLL ${introMasteringNormalized.introLight.max_content}/${introMasteringNormalized.introLight.max_average} -> ${introMasteringNormalized.mainLight.max_content}/${introMasteringNormalized.mainLight.max_average}`);
        }
        const spliceNote = introMasteringNormalized.outroSplice
          ? `outro HDR splice normalized (${introMasteringNormalized.outroSplice.outroDurationSec !== null && introMasteringNormalized.outroSplice.outroDurationSec !== undefined ? `${introMasteringNormalized.outroSplice.outroDurationSec.toFixed(3)}s` : `${introMasteringNormalized.outroSplice.outroFrames}f`})`
          : (introMasteringNormalized.varyingCll && introMasteringNormalized.mainMaxLuminance === null)
            ? `varying CLL normalized (${noteParts.join(", ")})`
            : `intro ${introMasteringNormalized.mainLight && introMasteringNormalized.mainMaxLuminance === null ? "CLL" : "HDR"} splice normalized (${noteParts.join(", ")})`;
        args.variables.user.hdr_conversion = args.variables.user.hdr_conversion
          ? `${args.variables.user.hdr_conversion}; ${spliceNote}`
          : `HDR10 ${spliceNote}`;
      }
    }
  } catch (err) {
    log(`[HDR guard] ${err.message || err}; original retained.`);
    return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
  }''')

a=e.index('  // Quality-based ICQ encoding is used; no bitrate clamp is applied.')
b=e.index('\n  // 10-bit & Hardware Compatibility Detection',a)
e=e[:a]+'''  // Every eligible source, including AV1 produced by older flows, is re-encoded.
  const isOversizedAV1 = false;
  const isAlreadyAV1 = false;
  quality = selectedQuality;
  if (hdrClass === "sdr" || hdrClass === "untagged") isHdr = false;
'''+e[b:]
one('  const rawSizeMB = (args.originalLibraryFile?.file_size || args.inputFileObj?.file_size || (fs.statSync(inputPath).size / (1024 * 1024)));','  const rawSizeMB = fs.statSync(inputPath).size / (1024 * 1024);')
one('  const isTargetRam = typeof targetDir === "string" && targetDir.startsWith("/dev/shm");', '  const isTargetRam = BigInt.asUintN(32,fs.statfsSync(targetDir,{bigint:true}).type) === 16914836n;')
one('Math.abs((d.first-s.first)-shift)>tolerance || Math.abs((d.last-s.last)-shift)>tolerance', 'Math.abs((d.first-s.first)-shift)>0.1 || Math.abs((d.last-s.last)-shift)>0.1')
one('        "-look_ahead", "1",\n        "-look_ahead_depth", "40",\n','')
one('  const isHdr = isHlg || isPq || isBt2020 || isDovi;', '  let isHdr = isHlg || isPq || isDovi;')
one('  const needsProactiveHybrid = isH26410bit || isVC1 || isNon420Chroma;', '  const needsProactiveHybrid = hdrClass === "dovi5_hdr10" || !useQsvDecode(mainVideo) || isInterlacedFieldOrderTag(mainVideo);\n  const qsvHdrClampRetryEligible = isHdr && isQsvHdrMasteringClampRisk(hdrSource);\n  const svtCpuRequeueActive = Boolean(svtRequireCpuState?.active && !quarantinedCandidate);\n  let softwareHdrFallback = quarantinedCandidate?.kind === "svt_av1_encode" || svtCpuRequeueActive || (!quarantinedCandidate && qsvHdrClampRetryEligible);\n  quality = softwareHdrFallback ? 28 : selectedQuality;\n  let qualityLabel = softwareHdrFallback ? "SVT-AV1 CRF" : "ICQ";')
one('''  if (!isAlreadyAV1 && isHdr) {
    pipelineMode += isHlg ? " [HLG]" : " [HDR10]";
  }''', '''  if (!isAlreadyAV1 && isHdr) {
    pipelineMode += isHlg ? " [HLG]" : " [HDR10]";
  }
  if (quarantinedCandidate?.kind === "svt_av1_encode") {
    pipelineMode = "Software SVT-AV1 HDR candidate revalidation";
    log(`[Arc AV1] Revalidating a quarantined SVT-AV1 HDR candidate against the current checks.`);
  } else if (softwareHdrFallback) {
    if (qsvHdrClampRetryEligible || ['proactive_green_y_clamp', 'reactive_green_y_clamp'].includes(svtRequireCpuState?.reason)) {
      pipelineMode = "Software SVT-AV1 HDR encode (proactive QSV green-y clamp avoidance)";
      log(`[Arc AV1] Source mastering display green-y coordinate exceeds the Intel QSV AV1 clamp limit; routing proactively to SVT-AV1 CRF 28 to preserve HDR metadata.`);
    } else if (svtCpuRequeueActive && svtRequireCpuState?.reason === "non_monotonic_dts") {
      pipelineMode = `Software SVT-AV1 ${isHdr ? "HDR " : ""}encode (QSV Non-monotonic DTS avoidance)`;
      log(`[Arc AV1] Routing to SVT-AV1 CRF 28 on CPU worker to avoid QSV Non-monotonic DTS mux error.`);
    } else {
      pipelineMode = `Software SVT-AV1 ${isHdr ? "HDR " : ""}encode`;
    }
  }''')
one('    cmdArgs.push("-i", inputPath);', '    if (hdrMasterOverride && !forceStreamCopy) cmdArgs.push("-mastering_display", hdrMasterOverride);\n    if (hdrLightOverride && !forceStreamCopy) cmdArgs.push("-content_light", hdrLightOverride);\n    if (useHybrid && !forceStreamCopy) cmdArgs.push("-threads", String(getDecodeThreadCount()));\n    cmdArgs.push("-i", inputPath);\n    if (is12Bit && !forceStreamCopy) cmdArgs.push("-sws_dither", "ed");')
one('    if (useHybrid && !forceStreamCopy) cmdArgs.push("-threads", String(getDecodeThreadCount()));', '    if ((useHybrid || useSoftwareFallback) && !forceStreamCopy) cmdArgs.push("-threads", String(getDecodeThreadCount()));')
one('pipelineMode = "Full QSV Hardware (Native 10-bit GPU Decode + Pass-Through VPP + GPU AV1 Encode)";', 'pipelineMode = "Full QSV Hardware (Native 10-bit GPU Decode + Direct QSV + GPU AV1 Encode)";')
one('const runFfmpeg = (useHybrid = false, forceStreamCopy = false, useIcqOnly = false) => {', 'const runFfmpeg = (useHybrid = false, forceStreamCopy = false, useSoftwareFallback = false, remuxSyntheticDts = false, monotonicVideoTs = false) => {')
one('''    if (!doCopyVideo) {
      // Both Full Hardware and Hybrid modes require VAAPI->QSV device context for av1_qsv encoder''', '''    if (!doCopyVideo && !useSoftwareFallback) {
      // Both Full Hardware and Hybrid modes require VAAPI->QSV device context for av1_qsv encoder''')
one('''        } else {
          cmdArgs.push(`-c:s:${idx}`, "copy");
        }
''', r'''        } else if (normalizedAssInputIndex.has(s.index)) {
          cmdArgs.push("-map", `${normalizedAssInputIndex.get(s.index)}:0`, `-c:s:${idx}`, "copy");
          for (const [tagKey, tagVal] of Object.entries(s.tags || {})) {
            if (tagKey && tagVal !== undefined && tagVal !== null && !/^(_STATISTICS_|BPS|DURATION|NUMBER_OF_)/i.test(tagKey)) {
              cmdArgs.push(`-metadata:s:s:${idx}`, `${tagKey}=${tagVal}`);
            }
          }
          const subDispositions = Object.entries(s.disposition || {}).filter(([,v]) => Number(v) === 1).map(([k]) => k);
          cmdArgs.push(`-disposition:s:${idx}`, subDispositions.length ? subDispositions.join("+") : "0");
        } else {
          cmdArgs.push(`-c:s:${idx}`, "copy");
          if (c === "hdmv_pgs_subtitle" || ['ass','ssa'].includes(c)) {
            cmdArgs.push(`-bsf:s:${idx}`, "setts=pts=if(eq(PTS\\,NOPTS)\\,NOPTS\\,max(PTS\\,PREV_OUTPTS)):dts=if(eq(DTS\\,NOPTS)\\,NOPTS\\,max(DTS\\,PREV_OUTDTS))");
          }
        }
''')
one('        cmdArgs.push("-map", `0:${s.index}`);\n        if (shouldConvertSubToSrt(s)) {', '        if (!normalizedAssInputIndex.has(s.index)) cmdArgs.push("-map", `0:${s.index}`);\n        if (shouldConvertSubToSrt(s)) {')
one('        cmdArgs.push("-vf", "format=p010le");', '        cmdArgs.push("-vf", hdrClass === "hdr10plus_hdr10" ? "sidedata=mode=delete:type=DYNAMIC_HDR_PLUS,format=p010le" : "format=p010le");')
one('''      if (useHybrid) {
        cmdArgs.push("-vf", hdrClass === "hdr10plus_hdr10" ? "sidedata=mode=delete:type=DYNAMIC_HDR_PLUS,format=p010le" : "format=p010le");
      } else if (is10Bit) {
        cmdArgs.push("-vf", "vpp_qsv");
      } else {
        cmdArgs.push("-vf", "vpp_qsv=format=p010");
      }''', '''      const sourceHasContentLight=(hdrSource?.side_data_list || []).some(x=>x.side_data_type==="Content light level metadata");
      const videoFilter=buildVideoEncodeFilterChain({
        hdrClass,
        is10Bit,
        useHybrid,
        useSoftwareFallback,
        normalizeProgressiveFieldOrder:(useHybrid || useSoftwareFallback) && isInterlacedFieldOrderTag(mainVideo),
        removeHdr10Plus:hdrClass==="hdr10plus_hdr10" || hdrClass==="dovi81_hdr10plus_hdr10" || hdrClass==="dovi7_hdr10plus_hdr10",
        removeHdrVivid:hdrClass==="hdrvivid_hdr10",
        removeContentLight:(isHdr && !sourceHasContentLight) || stripOrphanStaticHdr,
        removeMasteringDisplay:stripOrphanStaticHdr,
        removeDoviMetadata:stripOrphanDovi
      });
      if (videoFilter) cmdArgs.push("-vf", videoFilter);''')
one('''        } else {
          cmdArgs.push("-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc");
        }
      }''', '''        } else {
          cmdArgs.push("-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc");
          if (hdrClass === "dovi5_hdr10") cmdArgs.push("-color_range", "tv");
          else if (hdrSource?.color_range === "pc") cmdArgs.push("-color_range", "pc");
        }
      } else if (!isHdr && hdrClass === "sdr" && sdrSource) {
        if (!isUnknownColorValue(sdrSource.color_primaries)) cmdArgs.push("-color_primaries", sdrSource.color_primaries);
        if (!isUnknownColorValue(sdrSource.color_transfer)) cmdArgs.push("-color_trc", sdrSource.color_transfer);
        if (!isUnknownColorValue(sdrSource.color_space)) cmdArgs.push("-colorspace", sdrSource.color_space);
        if (!isUnknownColorValue(sdrSource.color_range)) cmdArgs.push("-color_range", sdrSource.color_range);
      }
      const targetColorMeta = isHdr
        ? { color_primaries: "bt2020", color_transfer: isHlg ? "arib-std-b67" : "smpte2084", color_space: "bt2020nc", color_range: hdrClass === "dovi5_hdr10" ? "tv" : hdrSource?.color_range }
        : hdrClass === "sdr" && sdrSource
          ? sdrSource
          : hdrClass === "untagged" && sdrSource
            ? { color_range: sdrSource.color_range }
            : {};
      const av1MetaBsf = buildAv1MetadataBsfArg(targetColorMeta);
      const videoBsfs = [];
      if (av1MetaBsf) videoBsfs.push(av1MetaBsf);
      if (monotonicVideoTs) videoBsfs.push("setts=dts=if(eq(DTS\\\\,NOPTS)\\\\,NOPTS\\\\,if(gt(N\\\\,0)\\\\,max(DTS\\\\,PREV_OUTDTS+1)\\\\,DTS))");
      if (videoBsfs.length) cmdArgs.push("-bsf:v", videoBsfs.join(","));''')
one('    const cmdArgs = ["-y", "-fflags", "+genpts+igndts"];', '    const cmdArgs = ["-y", "-xerror", "-fflags", "+genpts+igndts"];')
one('''      cmdArgs.push(
        "-c:v", "av1_qsv",
        "-preset", "slow",
        "-global_quality", `${quality}`,
        "-extbrc", "1",
        "-adaptive_i", "1",
        "-adaptive_b", "1",
        "-b_strategy", "1",
        "-g", "120"
      );''', '''      if (useSoftwareFallback) {
        const svtAv1Params = isHdr ? buildSvtAv1HdrParams(hdrSource, `lp=${svtLp}`) : `lp=${svtLp}`;
        cmdArgs.push("-c:v", "libsvtav1", "-preset", "8", "-crf", "28", "-svtav1-params", svtAv1Params, "-dolbyvision", "0");
      } else {
        cmdArgs.push(
          "-c:v", "av1_qsv",
          "-preset", "slow",
          "-global_quality", `${quality}`,
          "-extbrc", "1",
          "-adaptive_i", "1",
          "-adaptive_b", "1",
          "-b_strategy", "1",
          "-g", "120"
        );
      }
      cmdArgs.push("-field_order", "progressive");''')
one('    // Stamp flow signature on all encoded and bloat-fallback files to prevent re-encode loops', '    // [STAGE:encode:end]\n    // Stamp flow signature on all encoded and bloat-fallback files to prevent re-encode loops')
one('encoded_by=ArcAV1_QSV','encoded_by=ArcAV1_QSV_V15')
one('cmdArgs.push("-metadata:g", "encoded_by=ArcAV1_QSV_V15");', 'cmdArgs.push("-metadata:g", forceStreamCopy ? "encoded_by=ArcAV1_SeekHeal_V15" : useSoftwareFallback ? "encoded_by=ArcAV1_SVTAV1_HDRFallback_V15" : "encoded_by=ArcAV1_QSV_V15");')
one('      codec: expectedVideoCodec,\n', '      codec: expectedVideoCodec,\n      requireMarker: true,\n      hdr10: hdrClass === "hdr10" || hdrClass === "dovi81_hdr10" || hdrClass === "dovi7_hdr10" || hdrClass === "hdr10plus_hdr10" || hdrClass === "hdrvivid_hdr10" || hdrClass === "dovi81_hdr10plus_hdr10" || hdrClass === "dovi7_hdr10plus_hdr10" || hdrClass === "dovi5_hdr10",\n      optionalHdrStatic: hdrClass === "hdr10",\n      hlg: hdrClass === "hlg",\n      untagged: hdrClass === "untagged",\n      stripOrphanDovi,\n      stripOrphanStaticHdr,\n      sourceClass: hdrClass,\n      sourceHdr: hdrSource,\n      sdrSource,\n      sourceFrameScan: frameScan,\n      outputMarker: isBloat ? \"ArcAV1_SeekHeal_V15\" : softwareHdrFallback ? \"ArcAV1_SVTAV1_HDRFallback_V15\" : \"ArcAV1_QSV_V15\",\n')
one('      sourceFrameScan: frameScan,\n', '      sourceFrameScan: frameScan,\n      scanMode: frameScanMode,\n      sourceSquarePixels: infoSquarePixels,\n      updateWorker: args.updateWorker,\n      log,\n      assertOriginalUnchanged: assertOriginalUnchanged,\n      audioTimestampRepairIndices: Array.from(audioTimestampRepairs.keys()),\n      quarantineEntry: quarantinedCandidate,\n      candidateFramesSignature: effectiveCandidateFramesSignature,\n      progressPlan,\n')
one('    const valResult = await validateOutput(ffprobeBin, inputPath, outputPath, {', '''    effectiveCandidateFramesSignature = buildCandidateFramesSignature(quarantinedCandidate ? quarantinedCandidate.marker === "ArcAV1_SeekHeal_V15" : isBloat);
    currentStageSignatures = (currentEncodeSignature && effectiveCandidateFramesSignature && currentDecodeSignature)
      ? { encode: currentEncodeSignature, candidateFrames: effectiveCandidateFramesSignature, decode: currentDecodeSignature }
      : undefined;
    const valResult = await validateOutput(ffprobeBin, inputPath, outputPath, {''')
one('outputMarker: isBloat ? "ArcAV1_SeekHeal_V15" : softwareHdrFallback ? "ArcAV1_SVTAV1_HDRFallback_V15" : "ArcAV1_QSV_V15",', 'outputMarker: quarantinedCandidate?.marker || (isBloat ? "ArcAV1_SeekHeal_V15" : softwareHdrFallback ? "ArcAV1_SVTAV1_HDRFallback_V15" : "ArcAV1_QSV_V15"),')
a=e.index('  log(`[Arc AV1 Single-Pass] Processing:')
b=e.index('\n  // Cleanup temporary clamped chapters file',a)
e=e[:a]+'''  log(`[Arc AV1] Processing ${inputPath} using ${qualityLabel} ${quality}; ${pipelineMode}`);
  const sourceBytes = Number(originalSnapshot.size);
  if (!Number.isSafeInteger(sourceBytes) || sourceBytes < 1) throw new Error("Original size is invalid");
  args.variables.user.original_size_mb = sourceBytes / (1024 * 1024);
  let isBloat = false;
  const attempt = await runSingleQuality(quality, sourceBytes, async (q) => {
    if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
    const initialMonotonicVideoTs = Boolean(svtCpuRequeueActive && svtRequireCpuState?.reason === "non_monotonic_dts");
    let result = await runFfmpeg(needsProactiveHybrid, false, softwareHdrFallback, false, initialMonotonicVideoTs);
    if (result.error) return {ok:false, ffmpeg:result};
    const reachedLimit = r => fs.existsSync(outputPath) && fs.statSync(outputPath).size >= sourceBytes && (r.signal === 'SIGXFSZ' || !!r.capacityError || /file too large/i.test(String(r.stderr || '')));
    if (reachedLimit(result)) { log(`[Size guard] ${qualityLabel} ${q} encode hit the source-size cap.`); return {ok:true,size:sourceBytes,ffmpeg:result}; }
    const decodeFailure = /error while decoding|decoding error|failed to decode|decoder[^\\n]*(?:error|failed)|error (?:submitting|processing) packet (?:to|in) decoder|failed to get (?:a )?frame|get_buffer\\(\\) failed|video_get_buffer:|failed to map frame|failed to created? derived device context|error while filtering/i.test(String(result.stderr || ""));
    if (result.status !== 0 && !needsProactiveHybrid && !softwareHdrFallback && decodeFailure) {
      log(`[Arc AV1] Full GPU decode failed at ICQ ${q}: ${extractFfmpegError(result.stderr)}. Trying CPU decode with Arc encode.`);
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      reportWorkerProgress(args.updateWorker,{percentage:progressPlan.encode.start,fps:0,status:`Retrying: Hybrid Arc QSV AV1 at ICQ ${q}`,resetProgress:true});
      result = await runFfmpeg(true, false);
      pipelineMode = `Hybrid (CPU Decode + Arc QSV AV1 Encode)`;
      if (reachedLimit(result)) { log(`[Size guard] ${qualityLabel} ${q} encode hit the source-size cap.`); return {ok:true,size:sourceBytes,ffmpeg:result}; }
    }
    const qsvNonMonotonicDts = /\\[vost#[^\\]]*av1_qsv[^\\]]*\\][^\\n]*Non-monotonic DTS/i.test(String(result.stderr || "")) || (/av1_qsv/i.test(String(result.stderr || "")) && /Non-monotonic DTS/i.test(String(result.stderr || "")));
    if (result.status !== 0 && !softwareHdrFallback && qsvNonMonotonicDts) {
      if (shouldRequeueSvtToCpu()) {
        const err = new Error("Requeuing SVT-AV1 fallback (Non-monotonic DTS) to CPU worker slot");
        err.code = "SVT_REQUIRE_CPU_REQUEUE";
        err.svtReason = "non_monotonic_dts";
        throw err;
      }
      log(`[Arc AV1] QSV AV1 encode hit Non-monotonic DTS mux error; falling back to Software SVT-AV1 CRF 28 with monotonic video timestamps.`);
      softwareHdrFallback = true;
      quality = 28;
      qualityLabel = "SVT-AV1 CRF";
      pipelineMode = "Software SVT-AV1 Fallback (QSV Non-monotonic DTS avoidance)";
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      reportWorkerProgress(args.updateWorker,{percentage:progressPlan.encode.start,fps:0,status:"Retrying: Software SVT-AV1 CRF 28",resetProgress:true});
      result = await runFfmpeg(false, false, true, false, true);
      if (reachedLimit(result)) { log(`[Size guard] ${qualityLabel} ${quality} encode hit the source-size cap.`); return {ok:true,size:sourceBytes,ffmpeg:result}; }
    } else if (result.status !== 0 && softwareHdrFallback && /Non-monotonic DTS/i.test(String(result.stderr || ""))) {
      log(`[Arc AV1] SVT-AV1 encode hit Non-monotonic DTS mux error; retrying Software SVT-AV1 CRF ${quality} with monotonic video timestamps.`);
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      reportWorkerProgress(args.updateWorker,{percentage:progressPlan.encode.start,fps:0,status:`Retrying: Software SVT-AV1 CRF ${quality}`,resetProgress:true});
      result = await runFfmpeg(false, false, true, false, true);
      if (reachedLimit(result)) { log(`[Size guard] ${qualityLabel} ${quality} encode hit the source-size cap.`); return {ok:true,size:sourceBytes,ffmpeg:result}; }
    }
    const effectiveQ = softwareHdrFallback ? quality : q;
    if (result.status !== 0 || !fs.existsSync(outputPath)) return {ok:false, ffmpeg:result};
    const size = fs.statSync(outputPath).size;
    log(`[Arc AV1] ${qualityLabel} ${effectiveQ} produced ${size} bytes; source ${sourceBytes} bytes.`);
    return {ok:true, size, ffmpeg:result};
  });
  const attemptQuality = softwareHdrFallback ? quality : attempt.quality;
  let res = attempt.result?.ffmpeg || {status: 1, stderr: `No smaller output at ${qualityLabel} ${attemptQuality}`};
  if (!attempt.ok && attempt.reason !== "encoder") {
    if (attempt.reason !== "quality_floor") log(`[Arc AV1] Could not verify a valid output size at ${qualityLabel} ${attemptQuality}.`);
    if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
    res = {status:1, qualityFloor:attempt.reason === "quality_floor", stderr:`No smaller output at ${qualityLabel} ${attemptQuality}: ${attempt.reason}`};
  }
'''+e[b:]
one('  log(`[Arc AV1] Processing ${inputPath} using ${qualityLabel} ${quality}; ${pipelineMode}`);', '''  if (quarantinedCandidate) {
    quality = quarantinedCandidate.kind === "seek_heal_remux" ? null : quarantinedCandidate.kind === "svt_av1_encode" ? 28 : selectedQuality;
    pipelineMode = quarantinedCandidate.kind === "seek_heal_remux" ? "Quarantined seek-heal remux revalidation" : quarantinedCandidate.kind === "svt_av1_encode" ? "Quarantined SVT-AV1 candidate revalidation" : "Quarantined Arc QSV AV1 candidate revalidation";
    args.variables.user.quarantine_entry = quarantinedCandidate;
  }
  log(`[Arc AV1] Processing ${inputPath} using ${qualityLabel} ${quality}; ${pipelineMode}`);''')
one('  let isBloat = false;', '  let isBloat = quarantinedCandidate?.kind === "seek_heal_remux";\n  if (isBloat && args.variables.user.hdr_conversion) args.variables.user.hdr_conversion = "Original dynamic HDR / Dolby Vision video stream preserved (seek-heal remux)";')
one('  const attempt = await runSingleQuality(quality, sourceBytes, async (q) => {', '''  const attempt = quarantinedCandidate
    ? {ok:true,quality,result:{ok:true,size:fs.statSync(outputPath).size,ffmpeg:{status:0,stderr:""}}}
    : await runSingleQuality(quality, sourceBytes, async (q) => {''')
a=e.index('  // Bloat Protection (> maxRatioPct for tier)')
b=e.index('\n  // 10. Persist Pipeline Metadata',a)
e=e[:a]+'  cleanupChapters();\n'+e[b:]
one('  const isBloat = !isAlreadyAV1 && (ratioPct > maxRatioPct);','  // isBloat is set only by the strictly smaller, validated seek-heal fallback.')
one('  if (!isAlreadyAV1 && !isBloat) {', '  if (!quarantinedCandidate && !isAlreadyAV1 && !isBloat) {')
exec((scripts_dir/'build_additions.py').read_text())
exec((scripts_dir/'build_validation.py').read_text())
if e.count(r'\[video guard\]|\[original guard\]') != 2: raise RuntimeError('Expected both failure-log classifiers')
e=e.replace(r'\[video guard\]|\[original guard\]',r'\[video guard\]|\[subtitle guard\]|\[original guard\]')
one('  const cleanBase =', '''  // Styled Matroska subtitles can depend on attached fonts. Keep every
  // attachment when a retained ASS/SSA track is stream-copied.
  const retainAttachments=finalSubStreams.some(s=>['ass','ssa'].includes(String(s.codec_name || '').toLowerCase()) && !shouldConvertSubToSrt(s));
  const retainedAttachmentStreams=retainAttachments?streams.filter(s=>s.codec_type==='attachment'):[];
  if(retainedAttachmentStreams.length)log(`[Subtitle attachments] Retaining ${retainedAttachmentStreams.length} source attachment(s) for styled subtitles.`);
  const normalizedAssContents=new Map();
  const normalizedAssPaths=new Map();
  const normalizedAssInputIndex=new Map();
  if(retainAttachments && quarantinedCandidate && retainedAttachmentStreams.length){
    try {
      const candProbe=JSON.parse(execFileSync(ffprobeBin,["-v","error","-show_streams","-of","json",quarantinedCandidate.candidatePath],{encoding:"utf8",timeout:60000,maxBuffer:16*1024*1024}));
      const candAttachments=(candProbe.streams || []).filter(s=>s.codec_type==="attachment");
      if(candAttachments.length!==retainedAttachmentStreams.length){
        await removeQuarantineCandidate(quarantinedCandidate);
        log(`[Quarantine] Retired stored candidate missing required subtitle attachments (${candAttachments.length} vs ${retainedAttachmentStreams.length}); proceeding with fresh encode.`);
        quarantinedCandidate=null;
        delete args.variables.user.quarantine_entry;
      }
    } catch(_){}
  }
  if(retainAttachments){
    const guards=new Map(finalSubStreams.filter(s=>['ass','ssa'].includes(String(s.codec_name || '').toLowerCase()) && !shouldConvertSubToSrt(s)).map(s=>[s.index,createSubtitleTimingPrecheck()]));
    const subtitleStartedAt=Date.now();
    try {
      assertOriginalUnchanged();
      const diagnostic=await runTimelineProcess(ffprobeBin,['-v','error','-select_streams','s','-show_packets','-show_entries','packet=stream_index,pts_time,dts_time','-of','compact=p=0:nk=0',inputPath],line=>{
        const match=String(line).match(/(?:^|\\|)stream_index=(\\d+)/);
        if(!match)return;
        const index=Number(match[1]),guard=guards.get(index),packet=parseSubtitlePacketLine(line);
        if(!guard || !packet)return;
        guard.push(packet);
      });
      assertOriginalUnchanged();
      const filteredSubDiag=filterSubtitleScanDiagnostics(diagnostic, streams);
      if(filteredSubDiag)throw Error(`Subtitle packet scan emitted diagnostics: ${filteredSubDiag.slice(-500)}`);
      for(const [index,guard] of guards){
        const result=guard.finish();
        if(result.missingPts)throw Error(`[Subtitle guard] ASS/SSA source stream 0:${index} has ${result.missingPts} packet(s) without a usable PTS`);
        if(result.firstOverLimitPacket!==null){
          let normAssText=null;
          try {
            assertOriginalUnchanged();
            const rawSubProbe=execFileSync(ffprobeBin,["-v","error","-select_streams",String(index),"-show_streams","-show_packets","-show_data","-show_data_hash","sha256","-of","json",inputPath],{encoding:"utf8",timeout:120000,maxBuffer:64*1024*1024});
            const parsedSubProbe=JSON.parse(rawSubProbe);
            if(Array.isArray(parsedSubProbe.packets) && parsedSubProbe.packets.length===result.packetCount
                && /^SHA256:[0-9a-f]{64}$/i.test(String(parsedSubProbe.streams?.[0]?.extradata_hash || ''))
                && parsedSubProbe.packets.every(packet=>/^SHA256:[0-9a-f]{64}$/i.test(String(packet.data_hash || '')))){
              normAssText=reconstructAssSubtitleFile(parsedSubProbe);
            }
          } catch(_){}
          if(!normAssText){
            throw Error(`[Subtitle guard] ASS/SSA source stream 0:${index} requires ${result.maxAdjustmentSeconds.toFixed(3)}s timestamp repair at packet ${result.firstOverLimitPacket+1} (limit 0.500s)`);
          }
          normalizedAssContents.set(index,normAssText);
          log(`[Subtitle precheck] ASS/SSA stream 0:${index} has out-of-order cues (up to ${result.maxAdjustmentSeconds.toFixed(3)}s backward step at packet ${result.firstOverLimitPacket+1}); reconstructed chronological ASS script for muxing.`);
        }
      }
      if(normalizedAssContents.size && quarantinedCandidate){
        let candidateSubNormalized=false;
        try {
          const candSubGuards=new Map();
          await runTimelineProcess(ffprobeBin,['-v','error','-select_streams','s','-show_packets','-show_entries','packet=stream_index,pts_time,dts_time','-of','compact=p=0:nk=0',quarantinedCandidate.candidatePath],line=>{
            const match=String(line).match(/(?:^|\\|)stream_index=(\\d+)/);
            if(!match)return;
            const idx=Number(match[1]),packet=parseSubtitlePacketLine(line);
            if(!packet)return;
            let g=candSubGuards.get(idx);
            if(!g){g=createSubtitleTimingPrecheck(0);candSubGuards.set(idx,g);}
            g.push(packet);
          });
          candidateSubNormalized=candSubGuards.size>0 && [...candSubGuards.values()].every(g=>g.finish().firstOverLimitPacket===null);
        } catch(_){}
        if(!candidateSubNormalized){
          try {
            await retireQuarantinedCandidate(`[Quarantine] Retired stored candidate to apply chronological ASS/SSA subtitle normalization; proceeding with fresh encode.`, { keepSourcePrecheck: true });
          } catch(_){}
        }
      }
      log(`[Subtitle precheck] Checked ${guards.size} ASS/SSA track(s) in ${((Date.now()-subtitleStartedAt)/1000).toFixed(2)}s.`);
    } catch(error) {
      const detail=String(error?.message || error);
      const reason=detail.startsWith('[Subtitle guard]')?detail:`[Subtitle guard] Could not verify source subtitle packet timing: ${detail}`;
      const sourceCorruption=!isVerificationInfrastructureDiagnostic(detail) && isKnownVideoCorruptionDiagnostic(detail);
      args.variables.user.failure_reason=sourceCorruption ? `[Source media corruption] ${reason}; original retained.` : `${reason}; original retained.`;
      log(args.variables.user.failure_reason);
      return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
    }
  }
  const cleanBase =''')
one('    appendAudioAndSubArgs(cmdArgs);', '''    appendAudioAndSubArgs(cmdArgs);
    for(const stream of retainedAttachmentStreams)cmdArgs.push("-map",`0:${stream.index}`);
    if(retainedAttachmentStreams.length)cmdArgs.push("-c:t","copy");''')
one('      "-map", "-0:t?",\n', '')
one('["-v", "error", "-show_format", "-show_streams", "-of", "json", file]', '["-v", "error", "-show_format", "-show_streams", "-show_data_hash", "sha256", "-of", "json", file]')
one('  const tracks = {};\n  for (const type of ["audio", "subtitle"]) {', '''  validateRetainedAttachments(src.streams || [],dst.streams || [],expected.attachmentIndices || []);
  const tracks = {};
  for (const type of ["audio", "subtitle"]) {''')
one('        subtitleIndices: finalSubStreams.map(s => s.index),', '        subtitleIndices: finalSubStreams.map(s => s.index),\n        attachmentIndices: retainedAttachmentStreams.map(s => s.index),')
one('      validationReport=args.variables.user.validation_report=newValidationReport();', '      validationReport=args.variables.user.validation_report=newValidationReport();\n      Object.defineProperty(validationReport,"stageLogger",{value:entry=>log(`[Validation stage] ${entry.stage}: ${entry.outcome} in ${(entry.elapsedMs/1000).toFixed(2)}s.`)});\n      reportWorkerProgress(args.updateWorker,{percentage:progressPlan.candidateFrames.start,fps:0,status:"Validation: output streams and metadata"});')
one('    return spawnSync(ffmpegBin, cmdArgs, { encoding: "utf8", maxBuffer: 50 * 1024 * 1024 });', '''    const encodeProgressRange=forceStreamCopy?progressPlan.remux:progressPlan.encode;
    const progressStart=encodeProgressRange.start,progressEnd=encodeProgressRange.end;
    // Encodes stop at source size. Remux file-size limits grow only after the shared cache ledger grants capacity.
    const processSizeLimit=forceStreamCopy?reservedOutputBytes:sourceBytes;
    const processReason=forceStreamCopy
      ? "Size guard fallback: stream-copy the source video with seek-healing mux flags; preserve audio/subtitle processing."
      : `${softwareHdrFallback ? "SVT-AV1 encode at CRF 28" : `Arc QSV AV1 encode at ICQ ${quality}`}; validate the resulting video, color metadata, audio, and subtitles.`;
    const workerDetails={
      CLIType:ffmpegBin,
      preset:cmdArgs.join(" "),
      workerLog:processReason,
      status:forceStreamCopy?"Fallback: seek-healing remux":softwareHdrFallback?"Encoding: SVT-AV1 at CRF 28":`Encoding: Arc QSV AV1 at ICQ ${quality}`,
      sourceFileSizeInBytes:sourceBytes,
      outputPath,
      lastPluginDetails:{
        source:"Community",
        id:"arc_av1_monolithic",
        number:"1/1"
      }
    };
    const remuxCapacity=forceStreamCopy?{
      outputPath,
      initialBytes:reservedOutputBytes,
      headroomBytes:512n*1024n*1024n,
      chunkBytes:1024n*1024n*1024n,
      grow:(requiredBytes,usedBytes)=>growCapacityReservation(args.variables.user.cache_reservation,requiredBytes,usedBytes,{marginBytes:64n*1024n*1024n}),
      onLimit:bytes=>{
        args.variables.user.cache_reservation_bytes=String(bytes);
        log(`[Cache reservation] Expanded seek-healing remux capacity to ${bytes} bytes on ${targetDir}.`);
      }
    }:undefined;
    const useUnlimitedRlimit = hdrClass === "dovi5_hdr10" && !forceStreamCopy;
    const processCapacity = remuxCapacity || (useUnlimitedRlimit ? {
      outputPath,
      initialBytes: sourceBytes,
      stopOnLimit: true,
      pollMs: 100
    } : undefined);
    const ffmpegEnv = useUnlimitedRlimit
      ? {VK_ICD_FILENAMES:INTEL_VULKAN_ICD,VK_DRIVER_FILES:INTEL_VULKAN_ICD}
      : undefined;
    return runLimitedFfmpeg({command:"prlimit",argv:[`--fsize=${useUnlimitedRlimit ? "unlimited" : `${processSizeLimit}:unlimited`}`, "--", ffmpegBin, ...cmdArgs],durationSec,updateWorker:args.updateWorker,workerDetails,progressStart,progressEnd,capacity:processCapacity,env:ffmpegEnv});''')
one('    const cmdArgs = ["-y", "-xerror", "-fflags", "+genpts+igndts"];', '    const cmdArgs = ["-y", "-xerror", "-progress", "pipe:1", "-nostats", ...(inputContainer === "avi" && !forceStreamCopy ? [] : ["-fflags", (forceStreamCopy && !remuxSyntheticDts) ? "+genpts+igndts" : "+genpts"])];')
one('      "-avoid_negative_ts", "make_zero",', '      "-avoid_negative_ts", "make_non_negative",')
one('''    if (hasClampedChapters && clampedMetaPath) {
      cmdArgs.push("-i", clampedMetaPath, "-map_metadata", "0", "-map_chapters", "1");
    }''', '''    if (hasClampedChapters && clampedMetaPath) {
      cmdArgs.push("-i", clampedMetaPath);
    }
    normalizedAssInputIndex.clear();
    if (normalizedAssPaths.size > 0) {
      let nextAssInputIdx = (hasClampedChapters && clampedMetaPath) ? 2 : 1;
      const sourceFormatStartTime = Number(args.inputFileObj?.ffProbeData?.format?.start_time || 0);
      for (const [streamIndex, normPath] of normalizedAssPaths) {
        if (Number.isFinite(sourceFormatStartTime) && sourceFormatStartTime !== 0) {
          cmdArgs.push("-itsoffset", String(-sourceFormatStartTime));
        }
        cmdArgs.push("-i", normPath);
        normalizedAssInputIndex.set(streamIndex, nextAssInputIdx++);
      }
    }
    if (hasClampedChapters && clampedMetaPath) {
      cmdArgs.push("-map_metadata", "0", "-map_chapters", "1");
    }''')
one('    const errReason = errTail\n      ? `FFmpeg exit ${res.status}: ${errTail}`', '    const errReason = res.error\n      ? `Unable to start the size-limited encoder: ${res.error.message || res.error}`\n      : errTail\n      ? `FFmpeg exit ${res.status}: ${errTail}`')
one('  if (res.status !== 0 || !fs.existsSync(outputPath)) {', '''  if (res.qualityFloor) {
    if(mustRetainOriginalAtQualityFloor(hdrClass)){
      try { if(fs.existsSync(outputPath))fs.unlinkSync(outputPath); } catch(_) {}
      cleanupChapters();
      log(`[Size guard] No smaller output at ${qualityLabel} ${attempt.quality}; skipping source-video remux because this HDR conversion must remove dynamic metadata. Original retained.`);
      return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
    }
    if(introMasteringNormalized){
      try { if(fs.existsSync(outputPath))fs.unlinkSync(outputPath); } catch(_) {}
      cleanupChapters();
      log(`[Size guard] No smaller output at ${qualityLabel} ${attempt.quality}; skipping source-video remux because the ${introMasteringNormalized.outroSplice ? "trailing outro" : "leading intro"} mastering-display splice must not be stream-copied. Original retained.`);
      return {outputFileObj:args.inputFileObj,outputNumber:2,variables:args.variables};
    }
    log(`[Size guard] No smaller output at ${qualityLabel} ${attempt.quality}; trying a source-video stream-copy remux with seek healing.`);
    try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch (_) {}
    let remuxRes = await runFfmpeg(false, true);
    if (remuxRes.status !== 0 && /Non-monotonic DTS/i.test(String(remuxRes.stderr || ""))) {
      log(`[Size guard] Seek-healing remux hit Non-monotonic DTS; retrying with monotonic synthetic DTS (PTS preserved).`);
      try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch (_) {}
      remuxRes = await runFfmpeg(false, true, false, true);
    }
    cleanupChapters();
    if (remuxRes.status !== 0 || !fs.existsSync(outputPath)) {
      try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch (_) {}
      const remuxError = extractFfmpegError(remuxRes.stderr);
      const remuxExit = remuxRes.capacityError ? `Cache reservation growth stopped the remux: ${remuxRes.capacityError.message || remuxRes.capacityError}` : remuxRes.error ? `FFmpeg could not start: ${remuxRes.error.message || remuxRes.error}` : `FFmpeg exit ${remuxRes.status ?? "unknown"}${remuxRes.signal ? ` (${remuxRes.signal})` : ""}`;
      const remuxOutput = fs.existsSync(outputPath) ? `output ${fs.statSync(outputPath).size} bytes` : "output missing";
      const reason = `${remuxExit}; ${remuxOutput}${remuxError ? `; stderr: ${remuxError}` : ""}`;
      log(`[Size guard] Seek-healing remux failed (${reason}); original retained.`);
      return { outputFileObj: args.inputFileObj, outputNumber: 2, variables: args.variables };
    }
    const remuxBytes = fs.statSync(outputPath).size;
    const remuxLimit=remuxRes.fileSizeLimit ?? reservedOutputBytes;
    if (BigInt(remuxBytes) > remuxLimit) {
      try { fs.unlinkSync(outputPath); } catch (_) {}
      log(`[Cache reservation] Seek-healing remux exceeded its granted output capacity (${remuxBytes} bytes vs ${remuxLimit}); original retained.`);
      return { outputFileObj: args.inputFileObj, outputNumber: 2, variables: args.variables };
    }
    isBloat = true;
    if (args.variables.user.hdr_conversion) args.variables.user.hdr_conversion = "Original dynamic HDR / Dolby Vision video stream preserved (seek-heal remux)";
    quality = null;
    pipelineMode = "Size Bloat Fallback (Original Video Stream-Copy + Seek Healed)";
    res = {status:0,stderr:remuxRes.stderr || ""};
    log(`[Size guard] Seek-healing remux completed at ${remuxBytes} bytes (source ${sourceBytes}); ${remuxBytes>sourceBytes?"the repaired output is larger than source and will be preserved":"the repaired output is smaller than source"}. Validating before replacement.`);
  }
  if (res.status !== 0 || !fs.existsSync(outputPath)) {''')
one('''  } catch (e) {
    log(`[Arc AV1] Job failed: ${e.message || e}`);
    return { outputFileObj: args.inputFileObj, outputNumber: 2, variables: args.variables };
  }
};''', '''  } catch (e) {
    if (e && e.code === 'SVT_REQUIRE_CPU_REQUEUE') {
      return await handoffToCpuWorker(e.svtReason || 'reactive_green_y_clamp');
    }
    log(`[Arc AV1] Job failed: ${e.message || e}`);
    return { outputFileObj: args.inputFileObj, outputNumber: 2, variables: args.variables };
  }
  } finally {
    if(originalGuardFd!==null){try{require('fs').closeSync(originalGuardFd);}catch(_){}}
  }
};''')
e=(src/'progress.js').read_text()+'\n'+e
e=(src/'precheck_cache.js').read_text()+'\n'+e
e='const STAGE_CODE_HASHES=__STAGE_CODE_HASHES_JSON__;\n'+e
one('  const needsProactiveHybrid = hdrClass === "dovi5_hdr10"', '  // [STAGE:encode:start]\n  const needsProactiveHybrid = hdrClass === "dovi5_hdr10"')
one('    pipelineMode = "Size Bloat Fallback (Original Video Stream-Copy + Seek Healed)";', '    // [STAGE:encode:end]\n    pipelineMode = "Size Bloat Fallback (Original Video Stream-Copy + Seek Healed)";')
one('  const scanOptions={scanMode:frameScanMode,staticMetadata:true,timestamps:true,failFast:true,scanRole:"source",allowIntroMasteringSplice:true,', '''  // [STAGE:precheck_video:start]
  // Stage-scoped signatures isolate source precheck, encode, candidate frame scan, and decode checks.
  let progressPlan=createStageProgressPlan({
    route:(quarantinedCandidate?.kind==="svt_av1_encode"||preflightDoviRoute==="dovi5_hdr10")?"sw_hdr":(!useQsvDecode(mainVideo)||isInterlacedFieldOrderTag(mainVideo))?"hybrid":"qsv",
    hasSourceScan:!cachedFrameScan,
    hasAudioPrecheck:!cachedAudioPrecheck,
    hasEncode:!quarantinedCandidate,
    hasRemux:!quarantinedCandidate,
    hasCandidateFrames:true,
    hasAudioDecode:true
  });
  const scanOptions={scanMode:frameScanMode,staticMetadata:true,timestamps:true,failFast:true,scanRole:"source",allowIntroMasteringSplice:true,''')
one('    frameScan=await inspectVideoFrames(ffprobeBin,inputPath,mainVideo.index,scanOptions);', '''    if(cachedFrameScan){
      frameScan=cachedFrameScan;
      log(`[Source precheck] Reused ${frameScan.frames} verified source frames from quarantine.`);
    } else {
      didRunVideoPrecheck=true;
      frameScan=await inspectVideoFrames(ffprobeBin,inputPath,mainVideo.index,scanOptions);
    }
    // [STAGE:precheck_video:end]''')
one('    log("[Source precheck] Running the full CPU source frame, color, HDR, and timestamp scan before encoding.");', '    if(!cachedFrameScan)log(frameScanMode==="sampled"?"[Source precheck] Running sampled frame scan + full packet timeline before encoding.":"[Source precheck] Running the full CPU source frame, color, HDR, and timestamp scan before encoding.");')
one('  const audioTimestampRepairs = new Map();', '''  const audioTimestampRepairs = new Map();
  const currentAudioPrecheckStreams=finalAudioStreams.map(s=>({index:s.index,timeBase:String(s.time_base || '')}));
  const persistPrechecks=(entry,force=false)=>{
    if(!sourceVideoSignature || !entry)return;
    if(!force && !didRunVideoPrecheck && !didRunAudioPrecheck && !didRunHdrPrecheck && !precheckResult?.migratedFromLegacy)return;
    assertOriginalUnchanged();
    const sigs={videoSignature:sourceVideoSignature,audioSignature:sourceAudioSignature};
    const payload={frameScan,audio:{streams:currentAudioPrecheckStreams,repairs:Array.from(audioTimestampRepairs.entries())}};
    if(sourceHdrSignature && hdrPreflightToSave){
      sigs.hdrSignature=sourceHdrSignature;
      payload.hdrPreflight=hdrPreflightToSave;
    }
    const saved=saveSourcePrecheck(entry,sigs,payload);
    assertOriginalUnchanged();
    if(saved && entry.sourceKey && entry.sourceHash){
      args.variables.user.source_precheck_entry={root:entry.root,quarantineRoot:entry.quarantineRoot,sourceKey:entry.sourceKey,sourceHash:entry.sourceHash};
    }
    log(saved?'[Precheck cache] Saved full source video and retained-audio evidence.':'[Precheck cache] Evidence could not be cached; future retries will run source prechecks.');
  };
  persistPrechecksFn=persistPrechecks;''')
one('  const precheckRetainedSourceAudio = async () => {', '''  const precheckRetainedSourceAudio = async () => {
    if(cachedAudioPrecheck && JSON.stringify(cachedAudioPrecheck.streams)===JSON.stringify(currentAudioPrecheckStreams)){
      for(const [index,timing] of cachedAudioPrecheck.repairs) audioTimestampRepairs.set(index,timing);
      log(`[Audio precheck] Reused verified timing and decode results for ${currentAudioPrecheckStreams.length} retained source track(s).`);
      return;
    }
    didRunAudioPrecheck=true;''')
one('await precheckRetainedSourceAudio();', '''await precheckRetainedSourceAudio();
  if(quarantinedCandidate || retiredCandidatePrecheckRef)persistPrechecks(quarantinedCandidate || retiredCandidatePrecheckRef);
  if(!quarantinedCandidate && qsvHdrClampRetryEligible && shouldRequeueSvtToCpu()){
    return await handoffToCpuWorker('proactive_green_y_clamp');
  }
  currentEncodeSignature = toolVersions ? hashJson({
    codeHash: STAGE_CODE_HASHES.encode,
    ffmpeg: toolVersions.ffmpeg,
    selectedQuality,
    svtLp,
    hdrClass,
    stripOrphanDovi,
    stripOrphanStaticHdr,
    hdrMasterOverride,
    hdrLightOverride,
    svtHdrParams: isHdr ? buildSvtAv1HdrParams(hdrSource, `lp=${svtLp}`) : null,
    av1MetaBsf: buildAv1MetadataBsfArg(isHdr ? { color_primaries: "bt2020", color_transfer: isHlg ? "arib-std-b67" : "smpte2084", color_space: "bt2020nc", color_range: hdrClass === "dovi5_hdr10" ? "tv" : hdrSource?.color_range } : hdrClass === "sdr" ? sdrSource : hdrClass === "untagged" ? { color_range: sdrSource?.color_range } : {}),
    color: {p: mainVideo.color_primaries, t: mainVideo.color_transfer, s: mainVideo.color_space, r: mainVideo.color_range},
    finalAudioIndices: finalAudioStreams.map(s => s.index),
    audioRepairs: Array.from(audioTimestampRepairs.entries()),
    finalSubIndices: finalSubStreams.map(s => ({i: s.index, c: s.codec_name})),
    normalizedAss: Array.from(normalizedAssContents.keys()),
    attachments: retainedAttachmentStreams.map(s => s.index)
  }) : null;
  buildCandidateFramesSignature = isSeekHeal => toolVersions ? hashJson({
    codeHash: STAGE_CODE_HASHES.candidate_frames,
    ffprobe: toolVersions.ffprobe,
    scanMode: frameScanMode,
    hdr10: hdrClass === "hdr10" || hdrClass === "dovi81_hdr10" || hdrClass === "dovi7_hdr10" || hdrClass === "hdr10plus_hdr10" || hdrClass === "hdrvivid_hdr10" || hdrClass === "dovi81_hdr10plus_hdr10" || hdrClass === "dovi7_hdr10plus_hdr10" || hdrClass === "dovi5_hdr10",
    hlg: hdrClass === "hlg",
    untagged: hdrClass === "untagged",
    stripOrphanDovi,
    stripOrphanStaticHdr,
    isSeekHeal: Boolean(isSeekHeal),
    sourceFrames: frameScan?.frames || null,
    sourceDovi: frameScan?.dovi || 0,
    sourceHdr10Plus: frameScan?.hdr10plus || 0,
    sourceHdrVivid: frameScan?.hdrVivid || 0
  }) : null;
  currentDecodeSignature = toolVersions ? hashJson({
    codeHash: STAGE_CODE_HASHES.decode,
    ffprobe: toolVersions.ffprobe,
    ffmpeg: toolVersions.ffmpeg
  }) : null;
  if (quarantinedCandidate) {
    const candSigs = quarantinedCandidate.stageSignatures;
    if (candSigs?.encode && currentEncodeSignature && candSigs.encode !== currentEncodeSignature) {
      await retireQuarantinedCandidate(`[Quarantine] Retiring stale candidate (encode signature changed); preserving valid source prechecks and running fresh encode.`, { keepSourcePrecheck: true });
    } else {
      log(`[Quarantine] Reusing stored candidate (${candSigs ? 'encode signature matched' : 'legacy manifest compatibility'}).`);
    }
  }
  progressPlan=createStageProgressPlan({
    startPercent:progressPlan.audioPrecheck.end,
    route:(softwareHdrFallback||hdrClass==="dovi5_hdr10")?"sw_hdr":needsProactiveHybrid?"hybrid":"qsv",
    hasSourceScan:false,
    hasAudioPrecheck:false,
    hasEncode:!quarantinedCandidate,
    hasRemux:!quarantinedCandidate,
    hasCandidateFrames:Boolean(frameScan||isHdr||hdrClass==="untagged"||stripOrphanDovi||stripOrphanStaticHdr),
    hasAudioDecode:finalAudioStreams.length>0
  });
  if (!quarantinedCandidate && !svtRequireCpuState && !ensureGpuDeviceAccessible()) {
    return { outputFileObj: args.inputFileObj, outputNumber: 2, variables: args.variables };
  }''')
one('args.variables.user.quarantine_entry=storedCandidate;', 'args.variables.user.quarantine_entry=storedCandidate;')
inline_sections={stage:[] for stage in STAGES}
for m in re.finditer(r'// \[STAGE:([a-z_]+):start\](.*?)// \[STAGE:\1:end\]', e, flags=re.DOTALL):
 if m.group(1) not in inline_sections: raise RuntimeError(f'Unknown inline stage marker {m.group(1)!r}')
 inline_sections[m.group(1)].append(m.group(2))
for stage in STAGES:
 if not inline_sections[stage]: raise RuntimeError(f'Missing inline stage marker for {stage!r}')
stage_hashes=compute_stage_hashes(src,inline_sections=inline_sections)
if e.count('__STAGE_CODE_HASHES_JSON__')!=1: raise RuntimeError('Unexpected stage hashes placeholder')
e=e.replace('__STAGE_CODE_HASHES_JSON__',json.dumps(stage_hashes,sort_keys=True,separators=(',',':')))
plugin['inputsDB']['code']=e
flow['flowPlugins'].append({'name':'Discord: Already Processed (Info)','sourceRepo':'Community','pluginName':'customFunction','version':'1.0.0','inputsDB':{'code':'module.exports = async args => ({outputFileObj:args.inputFileObj,outputNumber:1,variables:args.variables});'},'fpEnabled':True,'id':'already_completed','position':{'x':1380,'y':850}})
flow['flowEdges'].append({'source':'arc_av1_monolithic','sourceHandle':'4','target':'already_completed','targetHandle':None,'id':'edge_already_completed'})
flow['flowPlugins'].append({'name':'End handled notice','sourceRepo':'Community','pluginName':'customFunction','version':'1.0.0','inputsDB':{'code':'module.exports = async args => ({outputFileObj:args.inputFileObj,outputNumber:1,variables:args.variables});'},'fpEnabled':True,'id':'handled_end','position':{'x':1740,'y':850}})
flow['flowEdges'].append({'source':'already_completed','sourceHandle':'1','target':'handled_end','targetHandle':None,'id':'edge_already_processed_end'})
flow['flowPlugins'].append({'name':'Requeue to CPU Worker (SVT-AV1)','sourceRepo':'Community','pluginName':'tagsRequeue','version':'1.0.0','inputsDB':{'useBasicQueueTags':'true','basicQueueTags':'requireCPU','customQueueTags':''},'fpEnabled':True,'id':'requeue_cpu','position':{'x':1020,'y':120}})
flow['flowEdges'].extend([
 {'source':'arc_av1_monolithic','sourceHandle':'5','target':'requeue_cpu','targetHandle':None,'id':'edge_engine_requeue_cpu'},
 {'source':'requeue_cpu','sourceHandle':'1','target':'arc_av1_monolithic','targetHandle':None,'id':'edge_requeue_cpu_to_engine'},
])

# Keep Arr endpoints and credentials in the node environment; never bake them into a flow export.
arr_config=(src/'arr_config.js').read_text().rstrip()
if arr_config.count('const ARR_CONFIG = {')!=1: raise RuntimeError('Arr configuration template must define exactly one target map')
arr_iso=next(p for p in flow['flowPlugins'] if p['id']=='notify_arr_iso')
arr_action=(src/'arr_action.js').read_text()
if arr_action.count('__ARR_CONFIG_DECLARATION__')!=1: raise RuntimeError('Arr action must contain one configuration placeholder')
arr_iso['name']='Arr: ISO rescan or confirmed source-corruption blocklist/replace'
arr_iso['inputsDB']['code']=arr_action.replace('__ARR_CONFIG_DECLARATION__',arr_config)
success_arr=next(p for p in flow['flowPlugins'] if p['id']=='notify_arr')
success_code=success_arr['inputsDB']['code']
if success_code.count('__ARR_CONFIG_DECLARATION__')!=1: raise RuntimeError('Success Arr node must contain one configuration placeholder')
success_code=success_code.replace('__ARR_CONFIG_DECLARATION__',arr_config)
old_arr_req='''      const req = lib.request({
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: url.pathname + url.search,
        method: method,
        headers: headers
      }, (res) => {
        let raw = "";
        res.on("data", chunk => { raw += chunk; });
        res.on("end", () => {
          let parsed = null;
          try { if (raw) parsed = JSON.parse(raw); } catch (_) {}
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            statusCode: res.statusCode,
            data: parsed
          });
        });
      });

      req.on("error", (err) => {
        resolve({ ok: false, statusCode: 0, error: err });
      });

      req.setTimeout(10000, () => {
        req.destroy();
        resolve({ ok: false, statusCode: 0, timeout: true });
      });

      if (postData) req.write(postData);
      req.end();'''
new_arr_req='''      let settled = false;
      let timer;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (typeof clearTimeout === "function" && timer !== undefined) clearTimeout(timer);
        resolve(result);
      };
      try {
        const req = lib.request({
          hostname: url.hostname,
          port: url.port || (url.protocol === "https:" ? 443 : 80),
          path: url.pathname + url.search,
          method: method,
          headers: headers
        }, (res) => {
          let raw = "";
          res.on("data", chunk => { raw += chunk; });
          res.on("error", (err) => {
            finish({ ok: false, statusCode: 0, error: err });
          });
          res.on("end", () => {
            let parsed = null;
            try { if (raw) parsed = JSON.parse(raw); } catch (_) {}
            finish({
              ok: res.statusCode >= 200 && res.statusCode < 300,
              statusCode: res.statusCode,
              data: parsed
            });
          });
        });

        req.on("error", (err) => {
          finish({ ok: false, statusCode: 0, error: err });
        });

        if (typeof setTimeout === "function") {
          timer = setTimeout(() => {
            try { req.destroy(); } catch (_) {}
            finish({ ok: false, statusCode: 0, timeout: true });
          }, 10000);
        }

        if (typeof req.setTimeout === "function") {
          req.setTimeout(10000, () => {
            try { req.destroy(); } catch (_) {}
            finish({ ok: false, statusCode: 0, timeout: true });
          });
        }

        if (postData) req.write(postData);
        req.end();
      } catch (err) {
        finish({ ok: false, statusCode: 0, error: err });
      }'''
if success_code.count(old_arr_req)!=1: raise RuntimeError('Unexpected success Arr request block')
success_arr['inputsDB']['code']=success_code.replace(old_arr_req,new_arr_req,1)

notify=next(p for p in flow['flowPlugins'] if p['id']=='discord_success')
notify_code=notify['inputsDB']['code']
old_sizes='  const origMB = args.originalLibraryFile?.file_size || 0;\n  const newMB = args.inputFileObj?.file_size || args.variables?.user?.final_size_mb || 0;'
new_sizes='  const origMB = args.variables?.user?.original_size_mb || args.originalLibraryFile?.file_size || 0;\n  const newMB = args.variables?.user?.final_size_mb || args.inputFileObj?.file_size || 0;'
if notify_code.count(old_sizes)!=1: raise RuntimeError('Unexpected success notifier size calculation')
notify_code=notify_code.replace(old_sizes,new_sizes,1)
notify_code,n=re.subn(r'const webhookUrl\s*=\s*(?:process\.env\.TDARR_DISCORD_WEBHOOK\s*\|\|\s*)?"https://discord\.com/api/webhooks/[^"\n]+"\s*;', 'const webhookUrl = process.env.TDARR_DISCORD_WEBHOOK;',notify_code)
if n==0 and notify_code.count('const webhookUrl = process.env.TDARR_DISCORD_WEBHOOK;')==1: pass
elif n!=1: raise RuntimeError('Unexpected success notifier webhook declaration')
old_payload='  const payload = JSON.stringify({\n    embeds: [{'
if notify_code.count(old_payload)!=1: raise RuntimeError('Unexpected success notifier payload')
notify_code=notify_code.replace(old_payload,'  const payload = JSON.stringify({\n    allowed_mentions: {parse: []},\n    embeds: [{',1)
notify_anchor='  const payload = JSON.stringify({'
assert notify_code.count(notify_anchor)==1
notify_code=notify_code.replace(notify_anchor, '  if (args.variables?.user?.hdr_conversion) descLines.push(`🌈 **HDR:** ${args.variables.user.hdr_conversion}`);\n\n'+notify_anchor)
old_notify_https='module.exports = async (args) => {\n  const https = require("https");\n  const webhookUrl = process.env.TDARR_DISCORD_WEBHOOK;'
new_notify_https='module.exports = async (args) => {\n  const webhookUrl = process.env.TDARR_DISCORD_WEBHOOK;\n  const log = (message) => {\n    try { console.log(message); } catch (_) {}\n    try { if (typeof args.jobLog === "function") args.jobLog(message); } catch (_) {}\n  };'
if notify_code.count(old_notify_https)!=1: raise RuntimeError('Unexpected success notifier header')
notify_code=notify_code.replace(old_notify_https,new_notify_https,1)
retry_start=notify_code.index('  const sendWebhookWithRetry = async')
retry_end=notify_code.index('\n  return {',retry_start)
new_retry_block='''  try {
    await sendDiscordWebhook(webhookUrl, payload, {
      tag: "Discord Success Notifier",
      maxRetries: 3,
      timeoutMs: 15000,
      maxRetryDelayMs: 10000,
      maxTotalWaitMs: 30000,
      log
    });
  } catch (e) {
    log("[Discord Success Notifier] Delivery failed (unexpected error); check TDARR_DISCORD_WEBHOOK and node connectivity.");
  }
'''
notify_code=notify_code[:retry_start]+new_retry_block+notify_code[retry_end:]
discord_helper=(src/'discord_webhook.js').read_text().rstrip()+'\n\n'
notify['inputsDB']['code']=discord_helper+notify_code
# Keep Discord credentials out of Tdarr plugin code and its input logs.
already=next(p for p in flow['flowPlugins'] if p['id']=='already_completed')
already_template=(src/'already_notify.js').read_text()
if '__TDARR_DISCORD_WEBHOOK__' in already_template: raise RuntimeError('Already-processed notifier must not embed a webhook')
already['inputsDB']['code']=discord_helper+already_template
template=(src/'failure_notify.js').read_text()
if '__TDARR_DISCORD_WEBHOOK__' in template: raise RuntimeError('Failure notifier must not embed a webhook')
notifier=discord_helper+template
for plugin_id,name,y in [('notify_failure','Notify Failure or ISO Warning',600),('notify_failure_on_error','Notify unexpected error',780)]:
 flow['flowPlugins'].append({'name':name,'sourceRepo':'Community','pluginName':'customFunction','version':'1.0.0','inputsDB':{'code':notifier},'fpEnabled':True,'id':plugin_id,'position':{'x':1800,'y':y}})
for edge in flow['flowEdges']:
 if edge['source'] in ('cleanup_failure','notify_arr_iso') and edge['target']=='fail_flow': edge['target']='notify_failure'
 if edge['source']=='cleanup_failure' and edge['target']=='notify_failure': edge['target']='notify_arr_iso'
flow['flowEdges'].extend([
 {'source':'notify_failure','sourceHandle':'1','target':'fail_flow','targetHandle':None,'id':'edge_failure_notify_fail'},
 {'source':'notify_failure','sourceHandle':'2','target':'handled_end','targetHandle':None,'id':'edge_iso_warning_handled'},
 {'source':'cleanup_on_error','sourceHandle':'1','target':'notify_failure_on_error','targetHandle':None,'id':'edge_error_cleanup_notify'},
])
if any('https://discord.com/api/webhooks/' in p.get('inputsDB',{}).get('code','') for p in flow['flowPlugins']):
 raise RuntimeError('Refusing to export plugin code with an embedded Discord webhook')
guard=next(p for p in flow['flowPlugins'] if p['id']=='original_recheck')
guard['inputsDB']['code']=source_identity+'\n'+guard['inputsDB']['code']
old_snapshot_check="    if (!s.isFile() || fs.realpathSync(original)!==saved.realPath || String(s.dev)!==saved.dev || String(s.ino)!==saved.ino || String(s.size)!==saved.size || String(s.mtimeNs)!==saved.mtimeNs || String(s.ctimeNs)!==saved.ctimeNs) throw new Error('Original changed since job began');"
new_snapshot_check="""    if (!s.isFile()) throw new Error('Original is not a regular file');
    const realPath=fs.realpathSync(original);
    const {changed,sameStableMetadata,ctimeOnly}=diffOriginalSnapshot(saved,s,realPath);
    if(changed.length){
      if(ctimeOnly){
        saved.ctimeNs=String(s.ctimeNs);
        log('[Original guard] Source inode metadata changed (ctime only; same dev/ino/size/mtime) before replacement; continuing.');
      }else{
        if(!sameStableMetadata||!/^([a-f0-9]{64})$/.test(String(saved.contentHash||'')))throw new Error(`Original changed since job began; changed fields: ${changed.join(', ')}`);
        const beforeHash=fs.statSync(original,{bigint:true});
        const beforeRealPath=fs.realpathSync(original);
        if(diffOriginalSnapshot({realPath,...s},beforeHash,beforeRealPath).changed.length)throw new Error('Original changed while preparing relocation verification');
        const currentHash=hashFilePath(original);
        const afterHash=fs.statSync(original,{bigint:true});
        if(diffOriginalSnapshot({realPath:beforeRealPath,...beforeHash},afterHash,fs.realpathSync(original)).changed.length)throw new Error('Original changed during relocation verification');
        if(currentHash!==saved.contentHash)throw new Error(`Original changed since job began; changed fields: ${changed.join(', ')}; byte comparison failed`);
        Object.assign(saved,{realPath,dev:String(s.dev),ino:String(s.ino),size:String(s.size),mtimeNs:String(s.mtimeNs),ctimeNs:String(s.ctimeNs)});
        log(`[Original guard] File identity changed (${changed.join(', ')}) after processing, but byte-for-byte verification passed; treating it as a Mover relocation.`);
      }
    }"""
if guard['inputsDB']['code'].count(old_snapshot_check)!=1: raise RuntimeError('Unexpected original snapshot check')
guard['inputsDB']['code']=guard['inputsDB']['code'].replace(old_snapshot_check,new_snapshot_check,1)
old_guard='    log(`[Original guard] ${e.message || e}. Original will not be replaced.`);'
new_guard='    if (!args.variables) args.variables={}; if (!args.variables.user) args.variables.user={};\n    args.variables.user.failure_reason=`[Original guard] ${e.message || e}. Original will not be replaced.`;\n    log(args.variables.user.failure_reason);'
if guard['inputsDB']['code'].count(old_guard)!=1: raise RuntimeError('Unexpected original guard')
guard['inputsDB']['code']=guard['inputsDB']['code'].replace(old_guard,new_guard)
fail=next(p for p in flow['flowPlugins'] if p['id']=='fail_flow')
fail.setdefault('inputsDB',{}).update({'customErrorMessage':'{{{args.variables.user.failure_reason}}}', 'failureCategory':'custom', 'customCategoryName':'transcode', 'includeDiagnostics':False, 'showPerformanceMetrics':False, 'analyzeVariables':False})
flow['_id']='ArcAV1_SinglePass_UnattendedV15'
flow['name']='AV1 Intel Arc QSV [Single ICQ, Seek-Heal Fallback V15]'
flow['description']=(
    'Automates Intel Arc QSV AV1 encoding at ICQ 22 for eligible video. A full source precheck and candidate validation guard replacement; if AV1 does not reduce size, the flow tries a validated seek-healing remux using the source video. '
    'Supported HDR and Dolby Vision paths use guarded metadata handling; unsupported or ambiguous sources are held. Audio and subtitle tracks follow the flow’s retention policy. '
    'Confirmed source corruption blocklists the grabbed release, deletes the corrupt file via Arr unless TDARR_ARR_DELETE_CORRUPT=false, and requests an item-scoped replacement search; ISO deletion requests an Arr rescan. Discord reports success, failure, already-processed files, and ISO deletion/rescan status.'
)
out=root/'flow.json'
fd=os.open(out,os.O_CREAT|os.O_TRUNC|os.O_WRONLY,0o600)
with os.fdopen(fd,'w') as f: json.dump(flow,f,ensure_ascii=False,indent=2);f.write('\n')
os.chmod(out,0o600)
print(f'Built {out}, {len(flow["flowPlugins"])} plugins')
