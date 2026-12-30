// Validation records are JSON-safe and bounded so diagnostics survive cache cleanup.
const validationDetail=error=>{
  const text=String(error?.message || error || '').trim();
  return text.length>800?`${text.slice(0,350)} ... ${text.slice(-430)}`:text;
};
// FFmpeg often prefixes resource/device failures with "Error while decoding".
// Those diagnostics must take precedence over generic bitstream signatures.
const VERIFICATION_INFRASTRUCTURE_RE=/cannot allocate memory|out of memory|\benomem\b|no space left on device|permission denied|operation not permitted|resource temporarily unavailable|too many open files|input\/output error|\b(?:enospc|eacces|eperm|eagain|enodev|eio)\b|device (?:creation|setup|initiali[sz]ation) failed|failed to (?:create|initiali[sz]e) (?:a |the )?(?:hardware |qsv |vaapi )?(?:device|session)|(?:unknown|no|unsupported) decoder|decoder [^\n]*not found|(?:function|operation) not implemented/i;
const isVerificationInfrastructureDiagnostic=text=>VERIFICATION_INFRASTRUCTURE_RE.test(String(text || ''));
const newValidationReport=()=>({version:1,outcome:'running',stage:'pending',checks:[],recoveries:[]});
const validationFailure=(outcome,stage,code,message,details={})=>{
  const error=Error(message);
  error.validation={outcome,stage,code,message:String(message).slice(-1200),...details};
  return error;
};
const validationUnavailable=(message)=>validationFailure('inconclusive','', 'measurement_unavailable',message);
const validationStage=async(report,stage,operation,mismatchOutcome='inconclusive')=>{
  report.stage=stage;
  const startedAt=Date.now();
  let stageOutcome='inconclusive';
  try { if(typeof report.stageLogger==='function')report.stageLogger({stage,outcome:'started',elapsedMs:0}); } catch (_) {}
  try {
    const value=await operation();
    report.checks.push({stage,outcome:'passed'});
    stageOutcome='passed';
    return value;
  } catch(error) {
    const infrastructure=error?.processFailure || error?.code || !(error instanceof Error) || error.constructor!==Error;
    const originalChanged=/^Original library file changed during processing/i.test(String(error?.message || ''));
    const data=error?.validation || {
      outcome:infrastructure || originalChanged?'inconclusive':mismatchOutcome,
      stage,code:originalChanged?'source_changed':infrastructure?'verification_tool_failed':'validation_mismatch',
      message:validationDetail(error)
    };
    if(!data.stage)data.stage=stage;
    stageOutcome=data.outcome;
    report.outcome=data.outcome;
    report.failure={...data};
    report.stage=report.failure.stage;
    const last=report.checks[report.checks.length-1];
    if(!last || last.stage!==data.stage || last.outcome!==data.outcome || last.code!==data.code)
      report.checks.push({stage:data.stage,outcome:data.outcome,code:data.code});
    if(error?.validation)throw error;
    throw validationFailure(data.outcome,stage,data.code,data.message,data);
  } finally {
    try { if(typeof report.stageLogger==='function')report.stageLogger({stage,outcome:stageOutcome,elapsedMs:Date.now()-startedAt}); } catch (_) {}
  }
};
const completeValidation=report=>{
  if(report.outcome!=='running')throw Error('Cannot approve incomplete or failed validation');
  report.outcome=report.recoveries.length?'recovered':'passed';
  report.stage='complete';
  return report;
};
const validationDecodeInfrastructure=error=>{
  const failure=error?.processFailure;
  return !!(failure?.timedOut || failure?.signal || failure?.infrastructure || error?.code || error instanceof SyntaxError || isVerificationInfrastructureDiagnostic(failure?.diagnostic || validationDetail(error)));
};
const isKnownNonFatalAudioDecodeDiagnostic=text=>{
  const lines=String(text || '').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  let sawWarning=false,previousWasWarning=false;
  for(const line of lines){
    if(/^\[truehd @ 0x[0-9a-f]+\] quant_step_size larger than huff_lsbs$/i.test(line)
        || /^\[dca @ 0x[0-9a-f]+\] Read past end of XLL band data$/i.test(line)
        || /^\[null @ 0x[0-9a-f]+\] Application provided invalid, non monotonically increasing dts to muxer\b/i.test(line)){
      sawWarning=true;previousWasWarning=true;
    } else if(previousWasWarning && /^Last message repeated [1-9]\d* times?$/i.test(line)){
      previousWasWarning=false;
    } else return false;
  }
  return sawWarning;
};
const isKnownNonFatalTrueHdDiagnostic=isKnownNonFatalAudioDecodeDiagnostic;
const isBenignQsvInitLine=line=>/^libva info:/i.test(line) || /^(?:d?river)\(\) returns 0$/i.test(line);
const isBenignQsvInitializationDiagnostic=text=>{
  const lines=String(text || '').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  return lines.length>0 && lines.every(isBenignQsvInitLine);
};
const isNullMuxDtsOnlyDiagnostic=text=>{
  const lines=String(text || '').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  let sawMuxDts=false,previousWasMuxDts=false;
  for(const line of lines){
    if(/^\[null @ 0x[0-9a-f]+\] Application provided invalid, non monotonically increasing dts to muxer\b/i.test(line)){
      sawMuxDts=true;previousWasMuxDts=true;
    } else if(previousWasMuxDts && /^Last message repeated [1-9]\d* times?$/i.test(line)){
      previousWasMuxDts=false;
    } else if(isBenignQsvInitLine(line) || /^\.\.\. diagnostics truncated \.\.\.$/i.test(line)){
      previousWasMuxDts=false;
    } else return false;
  }
  return sawMuxDts;
};
const readValidationCompactField=(text,key)=>{
  const token=`${key}=`;
  let pos=0;
  while(true){
    const found=text.indexOf(token,pos);
    if(found<0)return undefined;
    if(found===0||text.charCodeAt(found-1)===124){
      const valStart=found+token.length;
      const bar=text.indexOf('|',valStart);
      return bar<0?text.slice(valStart):text.slice(valStart,bar);
    }
    pos=found+1;
  }
};
const validateVideoPacketDts=(source,candidate,options={})=>{
  const before=source?.outputDtsNonIncreasingCount,after=candidate?.outputDtsNonIncreasingCount;
  if(!Number.isSafeInteger(before)||before<0||!Number.isSafeInteger(after)||after<0)
    throw validationUnavailable('Video packet DTS ordering could not be measured');
  const beforeBack=Number.isSafeInteger(source?.outputDtsBackwardCount)&&source.outputDtsBackwardCount>=0?source.outputDtsBackwardCount:0;
  const afterBack=Number.isSafeInteger(candidate?.outputDtsBackwardCount)&&candidate.outputDtsBackwardCount>=0?candidate.outputDtsBackwardCount:0;
  const subMsSteps=Number.isSafeInteger(source?.subMsDtsSteps)&&source.subMsDtsSteps>0?source.subMsDtsSteps:0;
  const seekHealTolerance=options?.isSeekHeal===true?4:0;
  const decodeTieSlack=options?.isSeekHeal!==true&&Number.isSafeInteger(options?.verifiedDecodeTieSlack)&&options.verifiedDecodeTieSlack>0?options.verifiedDecodeTieSlack:0;
  const beforeMissing=Number.isSafeInteger(source?.missingDtsCount)&&source.missingDtsCount>=0?source.missingDtsCount:0;
  const afterMissing=Number.isSafeInteger(candidate?.missingDtsCount)&&candidate.missingDtsCount>=0?candidate.missingDtsCount:0;
  if(afterBack>beforeBack||after>before+subMsSteps+seekHealTolerance+decodeTieSlack||(seekHealTolerance>0&&afterMissing>beforeMissing+seekHealTolerance))throw validationFailure('inconclusive','timelines','video_packet_dts_unverified',`Candidate video has ${after} non-increasing DTS transitions; source has ${before}. Review packet timing before replacement.`);
};
/** Probe narrow source windows around candidate equal-DTS ties to verify matching decoder best_effort_timestamp ties. */
const verifySourceDecodeTimestampTies=async(ffprobe,sourceFile,sourceIndex,candidateEqualDtsTimes,runProcess)=>{
  const times=Array.isArray(candidateEqualDtsTimes)?candidateEqualDtsTimes.filter(Number.isFinite):[];
  if(!times.length||times.length>4||typeof runProcess!=='function')return 0;
  const sortedTimes=times.slice().sort((x,y)=>x-y);
  const windows=[];
  for(const t of sortedTimes){
    const prev=windows[windows.length-1];
    if(prev&&t-prev.end<=3){
      prev.end=t;
      prev.targets.push(t);
    }else{
      windows.push({start:t,end:t,targets:[t]});
    }
  }
  let verified=0;
  for(const win of windows){
    const startSec=Math.max(0,win.start-5);
    const interval=startSec===0
      ?`%${(win.end+3).toFixed(3)}`
      :`${startSec.toFixed(3)}%${(win.end+3).toFixed(3)}`;
    const argv=[
      '-v','error','-select_streams',String(sourceIndex),
      '-read_intervals',interval,
      '-show_frames','-show_entries','frame=pts_time,best_effort_timestamp_time',
      '-of','compact=p=0:nk=0',sourceFile
    ];
    const frames=[];
    await runProcess(ffprobe,argv,line=>{
      const text=String(line||'');
      const beRaw=readValidationCompactField(text,'best_effort_timestamp_time');
      const ptsRaw=readValidationCompactField(text,'pts_time');
      if(beRaw===undefined&&ptsRaw===undefined)return;
      const be=beRaw!==undefined&&beRaw!=='N/A'&&beRaw!==''?Number(beRaw):NaN;
      const pts=ptsRaw!==undefined&&ptsRaw!=='N/A'&&ptsRaw!==''?Number(ptsRaw):NaN;
      if(Number.isFinite(be))frames.push({be,pts});
    });
    const matchedIndices=new Set();
    for(const target of win.targets){
      for(let i=1;i<frames.length;i++){
        if(matchedIndices.has(i))continue;
        const curr=frames[i],prev=frames[i-1];
        if(Math.abs(curr.be-target)>2.5)continue;
        if(curr.be<=prev.be||(Number.isFinite(curr.pts)&&Math.abs(curr.pts-curr.be)>0.002)){
          matchedIndices.add(i);
          verified++;
          break;
        }
      }
    }
  }
  return verified;
};
const validateRetainedAttachments=(sourceStreams,candidateStreams,sourceIndices)=>{
  if(!Array.isArray(sourceStreams)||!Array.isArray(candidateStreams)||!Array.isArray(sourceIndices))
    throw validationUnavailable('Attachment stream comparison is unavailable');
  const source=sourceIndices.map(index=>sourceStreams.find(stream=>stream.codec_type==='attachment'&&stream.index===index));
  if(source.some(stream=>!stream))throw validationUnavailable('Retained source attachment is unavailable for verification');
  const output=candidateStreams.filter(stream=>stream.codec_type==='attachment');
  if(output.length!==source.length)throw validationFailure('rejected','streams','attachment_count_mismatch',`Output attachment count ${output.length} does not match expected ${source.length}`);
  for(let index=0;index<source.length;index++){
    const from=source[index],to=output[index];
    if(!/^SHA256:[a-f0-9]{64}$/i.test(String(from.extradata_hash||''))||!/^SHA256:[a-f0-9]{64}$/i.test(String(to.extradata_hash||'')))
      throw validationUnavailable(`Attachment payload hash unavailable at index ${index}`);
    if(from.extradata_hash.toLowerCase()!==to.extradata_hash.toLowerCase())
      throw validationFailure('rejected','streams','attachment_payload_changed',`Attachment payload changed at index ${index}`);
    const tagValue=(stream,name)=>String(Object.entries(stream.tags || {}).find(([key])=>key.toLowerCase()===name)?.[1] || '');
    for(const tag of ['filename','mimetype'])if(tagValue(from,tag)!==tagValue(to,tag))
      throw validationFailure('rejected','streams','attachment_metadata_changed',`Attachment ${tag} changed at index ${index}`);
  }
};
// Synthetic PTS are confined to the null sink; the saved candidate is never changed.
const verifyTimestampIsolatedVideo=async({ffmpeg,input,index,threads,expectedFrames,runProcess,onProgress=null})=>{
  if (!Number.isSafeInteger(expectedFrames) || expectedFrames<1) throw Error('Expected decoded frame count is unavailable');
  const argv=['-v','error','-xerror','-progress','pipe:1','-nostats','-threads',String(threads),'-i',input,
    '-map',`0:${index}`,'-vf','settb=expr=1/1000000,setpts=N','-fps_mode:v','passthrough',
    '-enc_time_base:v','1:1000000','-f','null','-'];
  let frames=null,complete=false,fps=0,lastReportAt=0;
  const stderr=await runProcess(ffmpeg,argv,line=>{
    const trimmed=String(line).trim();
    const match=trimmed.match(/^frame=\s*(\d+)$/);
    if(match)frames=Number(match[1]);
    const fpsMatch=trimmed.match(/^fps=\s*([\d.]+)$/);
    if(fpsMatch)fps=Number(fpsMatch[1])||0;
    const isEnd=trimmed==='progress=end';
    if(isEnd)complete=true;
    if((isEnd||trimmed==='progress=continue')&&typeof onProgress==='function'&&Number.isSafeInteger(frames)){
      const now=Date.now();
      if(isEnd||now-lastReportAt>=1000){
        lastReportAt=now;
        try{onProgress(frames,expectedFrames,isEnd,fps);}catch(_){}
      }
    }
  });
  if(!complete)throw Error('Timestamp-isolated decode did not report complete progress');
  if(frames!==expectedFrames){
    const err=Error(`Timestamp-isolated decode frame count differs: expected ${expectedFrames}, decoded ${frames}`);
    err.code='frame_count_mismatch';
    err.expectedFrames=expectedFrames;
    err.decodedFrames=frames;
    throw err;
  }
  return stderr;
};
const verifyCandidateDecodes=async({report,canUseQsv=true,candidatePacketTimestampsVerified=false,proactiveTimestampIsolated=false,audioTracks=[],sourceVideoIndex=0,runVideo,runAudio,checkSource,isCorruption})=>{
  const clean=async(operation,allowDiagnostic)=>{
    const diagnostic=String(await operation() || '').trim();
    // All decoder commands use -v error. Exit zero with error-level output is
    // not sufficient evidence of a clean decode, except the TrueHD warning
    // already tolerated by the full source precheck when the process exits 0.
    if(diagnostic && !(typeof allowDiagnostic==='function' && allowDiagnostic(diagnostic)))throw Error(diagnostic);
  };
  const failDecode=async(type,errors)=>{
    const isDamage=isCorruption(type);
    const damaged=errors.filter(({error})=>!validationDecodeInfrastructure(error)&&isDamage(validationDetail(error)));
    const sourceDamage=[];
    for(const entry of damaged){
      try {await clean(()=>checkSource(type,entry.sourceIndex));}
      catch(sourceError){
        if(!validationDecodeInfrastructure(sourceError)&&isDamage(validationDetail(sourceError)))
          sourceDamage.push({type,index:entry.sourceIndex,diagnostic:validationDetail(sourceError)});
      }
    }
    const diagnostic=errors.map(({sourceIndex,error})=>`source mapping 0:${sourceIndex}: ${validationDetail(error)}`).join(' | ').slice(-1600);
    const sourceCorruption=sourceDamage.length>0;
    const message=sourceCorruption
      ? `[Source media corruption] ${sourceDamage.map(x=>`${x.type} source stream 0:${x.index}: ${x.diagnostic}`).join(' | ')}; candidate ${type} decode also failed: ${diagnostic}`
      : `Candidate ${type} ${damaged.length?'decode reported corruption':'verification could not complete'}: ${diagnostic}`;
    throw validationFailure(damaged.length?'rejected':'inconclusive',`${type}_decode`,damaged.length?'candidate_decode_corruption':'decode_unverified',message,
      {sourceCorruption,diagnostics:errors.map(({sourceIndex,error})=>({sourceIndex,diagnostic:validationDetail(error)})).slice(0,8),sourceDamage:sourceDamage.slice(0,8)});
  };
  await validationStage(report,'video_decode',async()=>{
    const handleNullMuxTimestamp=async error=>{
      const detail=String(error?.processFailure?.diagnostic || error?.message || error);
      if(!isNullMuxDtsOnlyDiagnostic(detail)
          || validationDecodeInfrastructure(error) || isCorruption('video')(detail)) return false;
      if(!candidatePacketTimestampsVerified) await failDecode('video',[{sourceIndex:sourceVideoIndex,error}]);
      try { await clean(()=>runVideo('timestamp-isolated')); }
      catch(retryError) { await failDecode('video',[{sourceIndex:sourceVideoIndex,error:retryError}]); }
      report.recoveries.push({code:'timestamp_isolated_decode',outcome:'passed',diagnostic:validationDetail(error)});
      return true;
    };
    if(proactiveTimestampIsolated && candidatePacketTimestampsVerified){
      try { await clean(()=>runVideo('timestamp-isolated')); }
      catch(retryError) { await failDecode('video',[{sourceIndex:sourceVideoIndex,error:retryError}]); }
      report.recoveries.push({code:'timestamp_isolated_decode',outcome:'passed',diagnostic:'Proactively routed to timestamp-isolated decode after verified matched candidate DTS ties'});
      return;
    }
    let qsvError;
    if(canUseQsv){
      try {await clean(()=>runVideo('qsv'),isBenignQsvInitializationDiagnostic);return;}
      catch(error){qsvError=error;}
      if(await handleNullMuxTimestamp(qsvError))return;
    }
    try {await clean(()=>runVideo('software'));}
    catch(error){
      if(await handleNullMuxTimestamp(error))return;
      if(qsvError)report.recoveries.push({code:'qsv_decode_fallback',outcome:'failed',diagnostic:validationDetail(qsvError)});
      return await failDecode('video',[{sourceIndex:sourceVideoIndex,error}]);
    }
    if(qsvError)report.recoveries.push({code:'qsv_decode_fallback',outcome:'passed',diagnostic:validationDetail(qsvError)});
  });
  if(!audioTracks.length)return;
  await validationStage(report,'audio_decode',async()=>{
    const outputIndices=audioTracks.map(([,index])=>index);
    try {await clean(()=>runAudio(outputIndices),isKnownNonFatalAudioDecodeDiagnostic);return;}
    catch(batchError){
      if(audioTracks.length===1)await failDecode('audio',[{sourceIndex:audioTracks[0][0],error:batchError}]);
      const errors=[];
      for(const [sourceIndex,outputIndex] of audioTracks){
        try {await clean(()=>runAudio([outputIndex]),isKnownNonFatalAudioDecodeDiagnostic);}
        catch(error){errors.push({sourceIndex,error});}
      }
      if(errors.length)await failDecode('audio',errors);
      throw validationFailure('inconclusive','audio_decode','audio_batch_unverified',`Combined candidate audio verification failed although individual tracks passed: ${validationDetail(batchError)}`);
    }
  });
};
/** Legacy source containers (e.g. AVI) may omit video packet PTS while keeping valid DTS. */
const allowsDtsFallback = (type, role) => type === 'audio' || (type === 'video' && role === 'source');
/** Measure video, audio, and subtitle packet timelines in a single container pass. */
const measureStreamTimelinesBatch = async (ffprobe, file, targets, runProcess, onProgress, durationHint, role='file') => {
  if (!Array.isArray(targets) || targets.length === 0) return new Map();
  const states = new Map();
  const orderedStates = [];
  for (const target of targets) {
    const idx = Number(target?.index);
    const type = target?.type;
    if (!Number.isSafeInteger(idx) || idx < 0 || !['video','audio','subtitle'].includes(type)) {
      throw validationUnavailable(`Invalid timeline scan target: ${JSON.stringify(target)}`);
    }
    const ignoreEmptySubtitleMaxBytes = type === 'subtitle'
      && Number.isSafeInteger(target?.ignoreEmptySubtitleMaxBytes)
      && target.ignoreEmptySubtitleMaxBytes > 0
      ? target.ignoreEmptySubtitleMaxBytes
      : 0;
    const state = {
      index: idx,
      type,
      ignoreEmptySubtitleMaxBytes,
      first: Infinity,
      last: -Infinity,
      count: 0,
      packetCount: 0,
      invalid: 0,
      missingPtsCount: 0,
      missingTimestampCount: 0,
      previousDts: null,
      outputDtsNonIncreasingCount: 0,
      outputDtsBackwardCount: 0,
      subMsDtsSteps: 0,
      equalDtsTimes: [],
      missingDtsCount: 0,
      missingPtsPackets: [],
      missingTimestampPackets: [],
      missingPtsBitmap: Buffer.alloc(0),
      missingTimestampBitmap: Buffer.alloc(0)
    };
    states.set(idx, state);
    orderedStates.push(state);
  }
  const markMissingPacket = (bitmap, ordinal) => {
    const byteIndex = Math.floor(ordinal / 8);
    if (byteIndex >= bitmap.length) {
      const grown = Buffer.alloc(Math.max(byteIndex + 1, bitmap.length ? bitmap.length * 2 : 1024));
      bitmap.copy(grown);
      bitmap = grown;
    }
    bitmap[byteIndex] |= 1 << (ordinal % 8);
    return bitmap;
  };
  const readCompactField = readValidationCompactField;
  const needSize = orderedStates.some(s => s.ignoreEmptySubtitleMaxBytes > 0);
  const singleState = orderedStates.length === 1 ? orderedStates[0] : null;
  const packetEntries = singleState
    ? (needSize ? 'packet=pts_time,dts_time,duration_time,pos,size' : 'packet=pts_time,dts_time,duration_time,pos')
    : (needSize ? 'packet=stream_index,pts_time,dts_time,duration_time,pos,size' : 'packet=stream_index,pts_time,dts_time,duration_time,pos');
  const argv = singleState
    ? ['-v','error','-select_streams',String(singleState.index),'-show_packets','-show_entries',packetEntries,'-of','compact=p=0:nk=0',file]
    : ['-v','error','-show_packets','-show_entries',packetEntries,'-of','compact=p=0:nk=0',file];
  let fileBytes = 0, lastPosition = 0, lastRatio = 0, lastReported = -1, lastReportAt = 0, hasPacketPosition = false;
  try { fileBytes = require('fs').statSync(file).size; } catch (_) {}
  const emitProgress = (ptsValue, position) => {
    if (typeof onProgress !== 'function') return;
    if (Number.isFinite(position) && position >= 0) {
      lastPosition = Math.max(lastPosition, position);
      hasPacketPosition = true;
    }
    let ratio = fileBytes > 0 && hasPacketPosition
      ? lastPosition / fileBytes
      : (Number.isFinite(ptsValue) && durationHint > 0 ? ptsValue / durationHint : 0);
    ratio = Math.max(lastRatio, Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0)));
    lastRatio = ratio;
    const now = Date.now();
    if (ratio - lastReported >= 0.002 || now - lastReportAt >= 1000 || ratio >= 1) {
      lastReported = ratio;
      lastReportAt = now;
      try { onProgress(ratio); } catch (_) {}
    }
  };
  await runProcess(ffprobe, argv, line => {
    const text = String(line || '');
    const posRaw = readCompactField(text, 'pos');
    const position = posRaw !== undefined && posRaw !== 'N/A' && posRaw !== '' ? Number(posRaw) : NaN;
    let state = singleState;
    if (!state) {
      const rawIdx = readCompactField(text, 'stream_index');
      if (rawIdx !== undefined && rawIdx.trim() !== '') {
        const idx = Number(rawIdx);
        if (Number.isSafeInteger(idx)) state = states.get(idx);
      }
    }
    if (!state) {
      if (Number.isFinite(position) && position >= 0) emitProgress(NaN, position);
      return;
    }
    const ptsRaw = readCompactField(text, 'pts_time');
    const dtsRaw = readCompactField(text, 'dts_time');
    if (ptsRaw === undefined && dtsRaw === undefined) return;
    const packetOrdinal = state.packetCount++;
    const pts = ptsRaw !== undefined && ptsRaw !== 'N/A' && ptsRaw !== '' ? Number(ptsRaw) : NaN;
    const dts = dtsRaw !== undefined && dtsRaw !== 'N/A' && dtsRaw !== '' ? Number(dtsRaw) : NaN;
    const durRaw = readCompactField(text, 'duration_time');
    const duration = durRaw !== undefined && durRaw !== 'N/A' && durRaw !== '' ? Number(durRaw) : 0;
    const sizeRaw = state.ignoreEmptySubtitleMaxBytes > 0 ? readCompactField(text, 'size') : undefined;
    const packetSize = sizeRaw !== undefined && sizeRaw !== 'N/A' && sizeRaw !== '' ? Number(sizeRaw) : NaN;
    if (Number.isFinite(dts)) {
      if (state.previousDts !== null) {
        if (dts <= state.previousDts) {
          state.outputDtsNonIncreasingCount++;
          if (dts < state.previousDts) state.outputDtsBackwardCount++;
          else if (state.type === 'video' && state.equalDtsTimes.length < 16) state.equalDtsTimes.push(dts);
        } else if (dts - state.previousDts <= 0.001 + 1e-6) {
          state.subMsDtsSteps++;
        }
      }
      state.previousDts = dts;
    } else state.missingDtsCount++;
    if (!Number.isFinite(pts)) {
      state.missingPtsCount++;
      if (state.missingPtsPackets.length < 1024) state.missingPtsPackets.push(packetOrdinal);
      if (state.type === 'audio') state.missingPtsBitmap = markMissingPacket(state.missingPtsBitmap, packetOrdinal);
    }
    if (!Number.isFinite(pts) && !Number.isFinite(dts)) {
      state.missingTimestampCount++;
      if (state.missingTimestampPackets.length < 1024) state.missingTimestampPackets.push(packetOrdinal);
      if (state.type === 'audio') state.missingTimestampBitmap = markMissingPacket(state.missingTimestampBitmap, packetOrdinal);
    }
    emitProgress(Number.isFinite(pts) ? pts : dts, position);
    if (state.ignoreEmptySubtitleMaxBytes > 0 && Number.isFinite(packetSize) && packetSize <= state.ignoreEmptySubtitleMaxBytes) return;
    const allowDtsFallback = allowsDtsFallback(state.type, role);
    const timelineTime = allowDtsFallback && !Number.isFinite(pts) ? dts : pts;
    if (!Number.isFinite(timelineTime)) { state.invalid++; return; }
    state.first = Math.min(state.first, timelineTime);
    state.last = Math.max(state.last, timelineTime + (Number.isFinite(duration) && duration > 0 ? duration : 0));
    state.count++;
  });
  if (typeof onProgress === 'function') try { onProgress(1); } catch (_) {}
  const results = new Map();
  for (const state of orderedStates) {
    if (state.invalid && state.type !== 'audio') {
      const allowDtsFallback = allowsDtsFallback(state.type, role);
      const firstMissing = (state.missingTimestampPackets[0] ?? state.missingPtsPackets[0]);
      const packetText = firstMissing === undefined ? '' : ' (first at packet ' + (firstMissing + 1) + ')';
      throw validationUnavailable(`${state.type} ${role} stream ${state.index} has ${state.invalid} packets without a usable ${allowDtsFallback ? 'PTS or DTS' : 'PTS'}${packetText}`);
    }
    if (state.count === 0 && state.type === 'subtitle') { results.set(state.index, { empty: true }); continue; }
    if (state.count === 0 && state.type === 'audio' && state.packetCount > 0) throw validationUnavailable(`audio ${role} stream ${state.index} has no packets with usable PTS or DTS`);
    if (state.count === 0 || !Number.isFinite(state.first) || !Number.isFinite(state.last) || (state.type === 'video' && (state.count < 2 || !(state.last > state.first)))) {
      throw validationUnavailable(`${state.type} ${role} stream ${state.index} timeline is unavailable or too short to verify`);
    }
    const bitmapBytes = Math.ceil(state.packetCount / 8);
    results.set(state.index, {
      first: state.first,
      last: state.last,
      duration: state.last - state.first,
      packets: state.count,
      totalPackets: state.packetCount,
      outputDtsNonIncreasingCount: state.outputDtsNonIncreasingCount,
      outputDtsBackwardCount: state.outputDtsBackwardCount,
      subMsDtsSteps: state.subMsDtsSteps,
      equalDtsTimes: state.equalDtsTimes,
      missingDtsCount: state.missingDtsCount,
      missingPtsCount: state.missingPtsCount,
      missingPtsPackets: state.missingPtsPackets,
      missingPtsTruncated: state.missingPtsCount > state.missingPtsPackets.length,
      missingPtsBitmap: state.missingPtsBitmap.subarray(0, bitmapBytes),
      missingTimestampCount: state.missingTimestampCount,
      missingTimestampPackets: state.missingTimestampPackets,
      missingTimestampsTruncated: state.missingTimestampCount > state.missingTimestampPackets.length,
      missingTimestampBitmap: state.missingTimestampBitmap.subarray(0, bitmapBytes),
      empty: false
    });
  }
  return results;
};
const detectLoopedStillFrameSource = async ({ ffmpeg, sourcePath, sourceVideoIndex = 0, durationSec, runProcess }) => {
  if (!Number.isFinite(durationSec) || durationSec < 120 || typeof runProcess !== 'function') {
    return { isLooped: false, sampledCount: 0, uniqueHashes: 0, spanSec: 0 };
  }
  const fractions = [0.1, 0.2, 0.3, 0.4, 0.5, 0.65, 0.75, 0.85];
  const samples = [];
  for (const frac of fractions) {
    const ts = Number((durationSec * frac).toFixed(2));
    let hash = null;
    try {
      await runProcess(
        ffmpeg,
        ['-v', 'error', '-ss', String(ts), '-i', sourcePath, '-map', `0:${sourceVideoIndex}`, '-frames:v', '1', '-vf', 'scale=64:36:flags=fast_bilinear,format=gray', '-f', 'framemd5', '-'],
        line => {
          const text = String(line || '').trim();
          if (!text || text.startsWith('#')) return;
          const parts = text.split(',');
          const candidate = parts[parts.length - 1]?.trim();
          if (/^[a-f0-9]{32}$/i.test(candidate)) hash = candidate.toLowerCase();
        }
      );
    } catch (_) {}
    if (hash) samples.push({ ts, hash });
  }
  if (samples.length < 6) {
    return { isLooped: false, sampledCount: samples.length, uniqueHashes: new Set(samples.map(s => s.hash)).size, spanSec: 0 };
  }
  const counts = new Map();
  for (const s of samples) counts.set(s.hash, (counts.get(s.hash) || 0) + 1);
  const uniqueHashes = counts.size;
  let dominantHash = null, dominantCount = 0;
  for (const [h, c] of counts.entries()) {
    if (c > dominantCount) { dominantHash = h; dominantCount = c; }
  }
  const dominantTimes = samples.filter(s => s.hash === dominantHash).map(s => s.ts);
  const spanSec = dominantTimes.length >= 2 ? Math.max(...dominantTimes) - Math.min(...dominantTimes) : 0;
  return {
    isLooped: dominantCount >= 2 && spanSec >= 60,
    sampledCount: samples.length,
    uniqueHashes,
    spanSec
  };
};
if(typeof module!=='undefined')module.exports={newValidationReport,validationFailure,validationUnavailable,validationStage,completeValidation,validateVideoPacketDts,verifySourceDecodeTimestampTies,validateRetainedAttachments,verifyCandidateDecodes,verifyTimestampIsolatedVideo,isVerificationInfrastructureDiagnostic,measureStreamTimelinesBatch,detectLoopedStillFrameSource};
