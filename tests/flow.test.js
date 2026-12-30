const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const flow=JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'flow.json')));
const engine=flow.flowPlugins.find(p=>p.id==='arc_av1_monolithic').inputsDB.code;
const originalRecheck=flow.flowPlugins.find(p=>p.id==='original_recheck').inputsDB.code;

test('V15 export has its own identity and contains no embedded webhook credential',()=>{
 assert.equal(flow._id,'ArcAV1_SinglePass_UnattendedV15');
 assert.match(flow.name,/V15/);
 assert.ok(engine.includes('encoded_by=ArcAV1_QSV_V15'));
 assert.ok(engine.includes('process.env.TDARR_DISCORD_WEBHOOK'));
 assert.equal(engine.includes('https://discord.com/api/webhooks/'),false);
});

test('HDR size-floor retention guard runs before the source-video copy fallback',()=>{
 const qualityFloor=engine.indexOf('if (res.qualityFloor) {');
 const retainMatch=engine.slice(qualityFloor).match(/if\s*\(mustRetainOriginalAtQualityFloor\(hdrClass\)\)/);
 const retainGuard=retainMatch ? qualityFloor+retainMatch.index : -1;
 const remux=engine.indexOf('let remuxRes = await runFfmpeg(false, true);',qualityFloor);
 assert.ok(qualityFloor>=0&&retainGuard>qualityFloor&&remux>retainGuard,'HDR retention policy must run inside the quality-floor path before remux');
 const guard=engine.slice(retainGuard,remux);
 assert.ok(guard.includes('cleanupChapters();'),'the early return must clean temporary chapter data');
 assert.match(guard,/outputNumber\s*:\s*2/,'the early return must keep the original');
 assert.match(guard,/skipping source-video remux/,'the early return must explain why remux was skipped');
});

test('exported failure notifier explains an oversized audio DTS repair without claiming corruption',()=>{
 const notifier=flow.flowPlugins.find(p=>p.id==='notify_failure').inputsDB.code;
 assert.ok(notifier.includes('audio_timestamp_limit'));
 assert.ok(notifier.includes('does not confirm audio corruption'));
 assert.ok(notifier.includes('AV1 encoding did not start'));
});

test('V15 Arr plugin has no embedded production URLs or API keys',()=>{
 const action=flow.flowPlugins.find(p=>p.id==='notify_arr_iso').inputsDB.code;
 for(const name of ['TDARR_ARR_RADARR_URL','TDARR_ARR_RADARR_API_KEY','TDARR_ARR_SONARR_TV_URL','TDARR_ARR_SONARR_TV_API_KEY','TDARR_ARR_SONARR_ANIME_URL','TDARR_ARR_SONARR_ANIME_API_KEY']) {
  assert.ok(action.includes(name),`Arr target must be configurable through ${name}`);
 }
 assert.equal(action.includes('192.168.50.217'),false,'production Arr host must not be embedded');
 assert.equal(/apiKey\s*:\s*['"][^'"]{8,}['"]/.test(action),false,'Arr API keys must not be embedded');
});

test('all Arr flow nodes use environment configuration and retain the intended success rescan route',()=>{
 const codes=flow.flowPlugins.map(p=>String(p.inputsDB?.code||''));
 assert.equal(codes.some(code=>code.includes('192.168.50.217')),false,'no production Arr host may be embedded in any node');
 assert.equal(codes.some(code=>/apiKey\s*:\s*['"][^'"]{8,}['"]/.test(code)),false,'no Arr API key may be embedded in any node');
 const successArr=flow.flowPlugins.find(p=>p.id==='notify_arr').inputsDB.code;
 for(const name of ['TDARR_ARR_RADARR_URL','TDARR_ARR_RADARR_API_KEY','TDARR_ARR_SONARR_TV_URL','TDARR_ARR_SONARR_TV_API_KEY','TDARR_ARR_SONARR_ANIME_URL','TDARR_ARR_SONARR_ANIME_API_KEY']) {
  assert.ok(successArr.includes(name),`success rescan must use ${name}`);
 }
 assert.ok(flow.flowEdges.some(e=>e.source==='cleanup_success'&&e.target==='notify_arr'));
 assert.ok(flow.flowEdges.some(e=>e.source==='notify_arr'&&e.target==='discord_success'));
});

test('V15 engine performs full source and output scans without sampling branches',()=>{
 assert.equal(engine.includes('canUseSamplePrecheck'),false);
 assert.equal(engine.includes('sampleWindows'),false);
 assert.match(engine,/compareVideoTimestamps\(expected\.sourceFrameScan,\s*outputFrameScan\)/);
});

test('known Intel QSV HDR mastering clamp routes proactively to SVT-AV1 while retaining strict reactive fallback',()=>{
 assert.ok(engine.includes('const qsvHdrClampRetryEligible = isHdr && isQsvHdrMasteringClampRisk(hdrSource)'), 'the known source mastering range must be detected from source metadata');
 assert.ok(engine.includes('let softwareHdrFallback = quarantinedCandidate?.kind === "svt_av1_encode" || svtCpuRequeueActive || (!quarantinedCandidate && qsvHdrClampRetryEligible)'), 'clamp-risk sources should route proactively to SVT-AV1');
 assert.ok(engine.includes('validateQsvWithSvtHdrClampFallback({'), 'the candidate validation wrapper must remain in place');
 assert.ok(engine.includes('source:qsvHdrClampRetryEligible && !softwareHdrFallback ? hdrSource : null'), 'reactive retry stays armed as defense-in-depth when QSV ran');
 assert.ok(engine.includes('identified Intel QSV AV1 green-y clamp'), 'the reactive retry must require the exact validator diagnosis');
 assert.ok(engine.includes('"libsvtav1"'), 'the fallback must use the verified software AV1 encoder');
 assert.ok(engine.includes('"-preset", "8", "-crf", "28"'), 'the fallback quality settings must match the test-container sample');
 assert.ok(engine.includes('ArcAV1_SVTAV1_HDRFallback_V15'), 'software output needs a distinct idempotence marker');
 assert.ok(engine.includes('isKnownQsvHdrMasteringClamp'), 'strict validation should retain a narrow diagnostic for the known QSV clamp');
});

test('WCG-SDR is not treated as HDR or forced to PQ transfer in FFmpeg args',()=>{
 assert.match(engine,/(?:const|let) isHdr = isHlg \|\| isPq \|\| isDovi;/, 'isHdr must not include raw isBt2020 without HDR transfer or Dolby signaling');
 assert.ok(engine.includes('validateMediaInfoHdrColors(mainVideo,preflightInfoVideo)'), 'MediaInfo color checks must remain active');
 assert.ok(engine.includes('if (!isHdr && hdrClass === "sdr" && sdrSource)'), 'SDR output color signaling must be emitted explicitly from sdrSource');
});

test('sparse subtitle streams cannot hold the mux queue without a time bound',()=>{
 assert.ok(engine.includes('"-max_interleave_delta", "10000000"'), 'use FFmpeg’s documented ten-second interleave bound');
 assert.ok(!engine.includes('"-max_interleave_delta", "0"'), 'zero would wait indefinitely for packets from every selected subtitle stream');
});

test('the shared decoder thread setting covers CPU decode work across the flow',()=>{
 assert.match(engine,/getDecodeThreadCount/);
 assert.ok((engine.match(/threads:getDecodeThreadCount\(\)/g)||[]).length>=2,'source and candidate frame scans must share the setting');
 for(const fragment of [
  'const audioDecode=withDecoderThreads(',
  'const args=withDecoderThreads([\'-v\',\'error\',\'-xerror\',\'-i\',source',
  'const decodeArgs=withDecoderThreads(',
  'withDecoderThreads([\n          "-v","error","-xerror"',
  'if ((useHybrid || useSoftwareFallback) && !forceStreamCopy) cmdArgs.push("-threads", String(getDecodeThreadCount()))',
  "'-threads',String(getDecodeThreadCount()),'-select_streams'",
  '"-threads",String(getDecodeThreadCount()),"-select_streams"'
 ]) assert.ok(engine.includes(fragment),`CPU decode path must use the shared decoder setting: ${fragment}`);
 const strictStart=engine.indexOf('async function verifyVideoTimeline');
 const strictEnd=engine.indexOf('const validateOutput',strictStart);
 const strictDecode=engine.slice(strictStart,strictEnd);
 assert.ok(strictDecode.includes("'-hwaccel','qsv'"),'strict candidate video decode must stay on Arc QSV');
 assert.ok(strictDecode.includes('withDecoderThreads('),'candidate audio and source fallback decodes must use CPU decoder threads');
 const packetTimeline=engine.slice(engine.indexOf('async function measureStreamTimeline'),engine.indexOf('const compareVideoTimestamps'));
 assert.equal(packetTimeline.includes('withDecoderThreads('),false,'packet-only timeline scans are demux work, not decoder work');
});

test('Mover identity changes require exact source-content verification before replacement',()=>{
 assert.ok(engine.includes('originalGuardFd=fs.openSync(originalPath,"r")'),'engine must retain a read-only original handle during processing');
 assert.ok(engine.includes('compareOpenFileToPath(originalGuardFd,originalPath)'),'engine must compare the retained source with the current path after identity drift');
 assert.ok(engine.includes('byte-for-byte identical'),'engine should classify only an exact content match as a Mover relocation');
 assert.ok(engine.includes('changed fields: ${changed.join'), 'changed source identity must remain explicit in diagnostics');
 assert.ok(engine.includes('finally {')&&engine.includes('closeSync(originalGuardFd)'),'the retained handle must close on every engine exit');
 assert.ok(originalRecheck.includes('hashFilePath(original)'),'pre-replacement recheck must verify a later relocation against the exact verified hash');
 assert.ok(originalRecheck.includes('byte comparison failed'),'a changed file at the same size and mtime must remain rejected');
});

test('strict candidate video decode uses configurable Arc QSV while audio stays on CPU',()=>{
 const begin=engine.indexOf('async function verifyVideoTimeline');
 const end=engine.indexOf('const validateOutput',begin);
 assert.ok(begin>=0&&end>begin,'strict timeline verifier is missing');
 const verifier=engine.slice(begin,end);
 for(const value of ['process.env.TDARR_ARC_DEVICE','/dev/dri/renderD129','-init_hw_device','qsv=hw@va','-hwaccel','qsv','-hwaccel_output_format','qsv']) {
  assert.ok(verifier.includes(value),`Arc strict video decode missing ${value}`);
 }
 assert.match(verifier,/const audioDecode\s*=\s*withDecoderThreads\(\['-v','error','-xerror'(?:,\s*'[^']*')*,\s*'-i',output/);
 assert.equal(verifier.includes('decode.push(\'-map\',`0:${dstIndex}`)'),false,'audio must not be merged into the QSV video decode');
});

test('PGS validation compares segments rather than container packet counts',()=>{
 assert.ok(engine.includes('verifyPgsSegments'),'missing PGS validation');
 assert.ok(engine.includes('hdmv_pgs_subtitle'),'missing PGS codec routing');
});

test('copied ASS/SSA packets use timestamp repair and bounded payload validation',()=>{
 const subtitleStart=engine.indexOf('if (c === "hdmv_pgs_subtitle"');
 const subtitleEnd=engine.indexOf('        }\n      }',subtitleStart);
 const subtitleCode=engine.slice(subtitleStart,subtitleEnd);
 assert.ok(engine.includes("['ass','ssa'].includes(c)"),'copied ASS/SSA streams must use monotonic timestamp repair');
 assert.equal(subtitleCode.includes('PREV_OUTPTS+1'),false,'timestamp normalization must preserve legal equal subtitle PTS instead of adding cumulative 1 ms drift');
 assert.equal(subtitleCode.includes('PREV_OUTDTS+1'),false,'timestamp normalization must preserve legal equal subtitle DTS instead of adding cumulative 1 ms drift');
 assert.ok(subtitleCode.includes('PREV_OUTPTS)'),'PTS clamp should only raise timestamps that go backward');
 assert.ok(subtitleCode.includes('PREV_OUTDTS)'),'DTS clamp should only raise timestamps that go backward');
 assert.ok(engine.includes('readSubtitlePackets'),'copied ASS/SSA output must be checked packet by packet');
 assert.ok(engine.includes('validateCopiedSubtitlePackets'),'missing bounded ASS/SSA timeline validation');
 assert.ok(engine.includes('maxRepairSeconds = 0.5'),'ASS/SSA timestamp repair limit must be 0.5 seconds');
 assert.ok(engine.includes('verifyPgsSegments'),'the existing PGS-specific validator must remain');
});

test('source audio DTS regressions get bounded strict repair while tie-only streams are passed through',()=>{
 assert.ok(engine.includes('MAX_AUDIO_TIMESTAMP_REPAIR_SECONDS'));
 assert.ok(engine.includes('analyzeAudioDtsTimeline'));
 assert.ok(engine.includes('audioTimestampRepairBsf'));
 assert.ok(engine.includes('Source audio timestamp repair'));
 assert.ok(engine.includes('timing.backwardSteps===0'));
 assert.ok(engine.includes('equal DTS transition(s) at time base'));
 assert.ok(engine.includes('these are preserved without repair'));
 assert.ok(engine.includes('outputDtsNonIncreasingCount'));
 assert.ok(engine.includes('candidate DTS is strictly increasing'));
 assert.ok(engine.includes('audio packet count differs'));
});

test('hybrid DV 8.1 and HDR10+ route strips both dynamic formats and validates HDR10',()=>{
 assert.ok(engine.includes('dovi81_hdr10plus_hdr10'));
 assert.ok(engine.includes('removeHdr10Plus:hdrClass==="hdr10plus_hdr10" || hdrClass==="dovi81_hdr10plus_hdr10"'));
 assert.ok(engine.includes('hdr10: hdrClass === "hdr10"') && engine.includes('hdrClass === "dovi81_hdr10plus_hdr10"'));
 assert.ok(engine.includes('Hybrid Dolby Vision 8.1 and HDR10+ to verified HDR10'));
});

test('whole-job lock is replaced by owned concurrent capacity reservations',()=>{
 assert.equal(engine.includes('await acquireCapacityLock('),false,'global job lock still present');
 assert.ok(engine.includes('await reserveCapacity('),'missing capacity reservation');
 for(const id of ['cleanup_success','cleanup_failure','cleanup_on_error']) {
  const code=flow.flowPlugins.find(p=>p.id===id).inputsDB.code;
  assert.ok(code.includes('await releaseCapacity('),`missing reservation release: ${id}`);
 }
});

test('source and output timelines are fully scanned with source and output interlace guards',()=>{
 assert.equal(engine.includes('canUseSamplePrecheck'),false,'sampled precheck must be removed');
 assert.equal(engine.includes('sampleWindows'),false,'sample window branches must be removed');
 const sourceScan=engine.indexOf('frameScan=await inspectVideoFrames(ffprobeBin,inputPath,mainVideo.index');
 const encode=engine.indexOf('runSingleQuality(');
 assert.ok(sourceScan>=0&&encode>sourceScan,'every eligible source must be fully scanned before encoding');
 const sourceAspectValidation=engine.search(/validateAspect\(mainVideo,\s*preflightAspectVideo,\s*false\)/);
 assert.ok(sourceAspectValidation>=0&&sourceAspectValidation<sourceScan,'source aspect metadata must be validated before the full frame scan');
 assert.ok(engine.includes('if (frameScan.interlaced) throw Error("Interlaced video frames are unsupported")'),'decoded interlaced source frames must remain held');
 assert.ok(engine.includes("if (checkOutputFieldOrder && isInterlacedFieldOrderTag(output)) throw Error('Output has interlaced field order')")&&engine.includes("!['progressive','unknown'].includes(order)"),'encoded output field-order guard must remain');
});

test('canceled workers leave reclaimable reservations with job-owned scratch paths',()=>{
 assert.ok(engine.includes('heartbeatCapacityReservation'),'active reservations need a lease heartbeat');
 assert.ok(engine.includes('registerReservationWorkspace'),'the lease must identify only its own scratch directory');
 assert.ok(engine.includes('const staleHeartbeat=expired || missingLease;'),'a dead plugin PID alone must not reclaim a candidate used by downstream nodes');
 assert.ok(engine.includes('if (!staleHeartbeat || (sameHost && workerAlive)) continue;'),'same-host reclamation must require both an expired heartbeat and an exited worker');
 assert.ok(engine.includes('reservationStaleAfterMs'),'orphan cleanup needs a bounded lease');
 assert.ok(engine.includes('trackReservationChild'),'nested FFmpeg/FFprobe processes must be tracked');
 assert.ok(engine.includes('detached:true'),'process groups must be killable when Tdarr cancels the worker');
 for(const id of ['cleanup_success','cleanup_failure','cleanup_on_error']) assert.ok(flow.flowPlugins.find(p=>p.id===id).inputsDB.code.includes('await releaseCapacity('));
});

test('controlled and unexpected failures both pass through deduplicated alerts',()=>{
 const has=(a,b)=>flow.flowEdges.some(e=>e.source===a&&e.target===b);
 assert.ok(has('cleanup_failure','notify_arr_iso'));
 assert.ok(has('notify_arr_iso','notify_failure'));
 assert.ok(has('notify_failure','fail_flow'));
 assert.ok(has('cleanup_on_error','notify_failure_on_error'));
 assert.equal(flow.flowEdges.some(e=>e.source==='notify_failure_on_error'&&e.target==='fail_flow'),false);
});

test('ISO deletion uses the central notifier after the Arr scan without marking a delivery prematurely',()=>{
 assert.ok(flow.flowEdges.some(e=>e.source==='notify_arr_iso'&&e.target==='notify_failure'));
 assert.equal(engine.includes('failure_notified=true; // ISO deletion'),false);
});

test('RAM-backed caches are not admitted using only tmpfs free-space estimates',()=>{
 assert.equal(engine.includes('TDARR_USE_RAM_CACHE'),false);
 assert.ok(engine.includes('16914836n'),'missing tmpfs filesystem check');
});

test('frame timestamp comparison supplies the count check without a second full frame decode',()=>{
 const validation=engine.slice(engine.indexOf('const validateOutput'),engine.indexOf('const getFreeSpaceMB'));
 assert.ok(engine.includes('compareVideoTimestamps(expected.sourceFrameScan,outputFrameScan)'));
 assert.ok(engine.includes('a.length!==b.length'),'timestamp comparison must reject frame-count changes');
 assert.ok(validation.includes('if (!expected.sourceFrameScan) {'),'fallback count must run only when no source frame scan exists');
 assert.ok(validation.includes('const countFrames = (file, index)'),'missing fallback frame count');
});

test('failure plugin uses a processing category instead of its testing defaults',()=>{
 const node=flow.flowPlugins.find(p=>p.id==='fail_flow');
 assert.equal(node.inputsDB.failureCategory,'custom');
 assert.equal(node.inputsDB.customCategoryName,'transcode');
 assert.equal(node.inputsDB.analyzeVariables,false);
});

test('flow normalizes out-of-order ASS tracks and validates preserved dynamic HDR on seek-heal stream-copy remuxes',()=>{
 assert.ok(engine.includes('removeQuarantineCandidate(quarantinedCandidate)'),'engine must retire incompatible quarantined candidates automatically');
 assert.ok(engine.includes('reconstructAssSubtitleFile'),'engine must normalize out-of-order ASS tracks rather than failing or clamping by >0.5s');
 assert.equal(engine.includes('-map_metadata:s:'),false,'-map_metadata:s disables FFmpeg automatic stream metadata copying for font attachments');
 assert.ok(engine.includes('cmdArgs.push(`-metadata:s:s:${idx}`, `${tagKey}=${tagVal}`)'),'normalized ASS stream metadata must copy tags via -metadata:s:s without disabling attachment mimetype inheritance');
 assert.ok(engine.includes('const isStreamCopyFallback = expected.outputMarker === "ArcAV1_SeekHeal_V15"'),'engine must distinguish seek-heal stream-copy remuxes during HDR validation');
 assert.ok(engine.includes('validateHdr10(sourceHdrCopy, outputHdrCopy, {allowDynamicHdr: true})'),'stream-copy fallback must validate HDR metadata while preserving source dynamic HDR');
 assert.ok(engine.includes('(forceStreamCopy && !remuxSyntheticDts) ? "+genpts+igndts" : "+genpts"'),'normal encodes must preserve valid input DTS while stream-copy remuxes use +genpts+igndts unless remuxSyntheticDts is active');
 assert.ok(engine.includes('inputContainer === "avi" && !forceStreamCopy'),'AVI encodes must omit -fflags +genpts to avoid shifting B-frame PTS onto the next frame');
});

test('Dolby Vision Profile 5 converts via libplacebo with Intel Vulkan override and Option 1A logs Level 6 fallback warnings',()=>{
 assert.ok(engine.includes('dovi5_hdr10'),'engine must support the dovi5_hdr10 route');
 assert.ok(engine.includes('/\\\\blibplacebo\\\\b/') || engine.includes('/\\blibplacebo\\b/'),'dovi5_hdr10 preflight regex must keep word boundaries');
 assert.ok(engine.includes('/usr/share/vulkan/icd.d/intel_icd.json'),'dovi5_hdr10 must target the Intel Vulkan ICD');
 assert.ok(engine.includes('libplacebo=apply_dolbyvision=true:colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084:range=tv:tonemapping=clip:peak_detect=false'),'dovi5_hdr10 must use libplacebo Dolby Vision IPT-PQ->BT.2020 PQ conversion');
 assert.ok(engine.includes('VK_ICD_FILENAMES'),'dovi5_hdr10 must override VK_ICD_FILENAMES for FFmpeg');
 assert.ok(engine.includes('VK_DRIVER_FILES'),'dovi5_hdr10 must override VK_DRIVER_FILES for FFmpeg');
 assert.ok(engine.includes('"-mastering_display"'),'dovi5_hdr10 must support synthesized -mastering_display input metadata');
 assert.ok(engine.includes('resolved.warning'),'engine must log Option 1A Level 6 fallback warnings');
 assert.ok(engine.includes('expected.sourceClass === "dovi5_hdr10"'),'stream-copy seek-heal fallback must validate Profile 5 source preservation separately from HDR10 encodes');
 assert.ok(engine.includes('stopOnLimit: true'),'dovi5_hdr10 Vulkan encodes must enforce a fixed output cap cleanly without finite RLIMIT_FSIZE tripping Intel ANV');
 assert.ok(engine.includes('verifyDolbyProfile5RpuFullRange(readHdrFrames('),'dovi5_hdr10 preflight must verify RPU bl_video_full_range_flag=1 via opening decoded frames before scanning the full movie');
});

test('all exported Discord and Arr nodes share hardened response-error and timeout guards',()=>{
 for(const id of ['discord_success','already_completed','notify_failure','notify_failure_on_error']) {
  const code=flow.flowPlugins.find(p=>p.id===id).inputsDB.code;
  assert.ok(code.includes('function sendDiscordWebhook('),`${id} must bundle sendDiscordWebhook`);
  assert.ok(code.includes("response.on('error'"),`${id} must guard response stream errors`);
 }
 for(const id of ['notify_arr','notify_arr_iso']) {
  const code=flow.flowPlugins.find(p=>p.id===id).inputsDB.code;
  assert.match(code,/res\.on\(['"]error['"]/,`${id} must guard Arr response stream errors`);
 }
});

test('V16 engine wires full-range pc HDR10+, orphan DOVI SDR, and orphan static HDR SDR cleanup',()=>{
 assert.ok(engine.includes('preflightDoviRoute === "orphan_dovi_sdr"'),'engine must handle orphan_dovi_sdr before HDR metadata extraction');
 assert.ok(engine.includes('isSdrWithOrphanStaticHdr('),'engine must detect explicit SDR streams with leftover static HDR metadata');
 assert.ok(engine.includes('if (hdrClass === "sdr" || hdrClass === "untagged") isHdr = false;'),'Category D routes must clear isHdr before filter and color args');
 assert.ok(engine.includes('hdrSource?.color_range === "pc"'),'full-range PQ HDR routes must emit -color_range pc explicitly');
 assert.ok(engine.includes('removeMasteringDisplay:stripOrphanStaticHdr'),'orphan static HDR SDR cleanup must strip mastering display metadata');
 assert.ok(engine.includes('removeDoviMetadata:stripOrphanDovi'),'orphan DOVI SDR cleanup must strip DOVI metadata');
});

test('V16.2 non-copy encodes emit -enc_time_base:v 1:1000 without vpp_qsv and hash encode args in STAGE:encode',()=>{
 const runFfmpegBlock=engine.slice(engine.indexOf('const runFfmpeg ='),engine.indexOf('const cleanupChapters ='));
 assert.equal(runFfmpegBlock.includes('vpp_qsv'),false,'runFfmpeg must not emit vpp_qsv filters');
 assert.equal(runFfmpegBlock.includes('scale_qsv'),false,'runFfmpeg must not emit scale_qsv filters');
 assert.ok(engine.includes('cmdArgs.push("-fps_mode:v", "passthrough", "-enc_time_base:v", "1:1000")'),'non-copy video encodes must keep millisecond encoder timebase alongside passthrough');
 assert.ok(engine.includes('if (videoFilter) cmdArgs.push("-vf", videoFilter);'),'empty 10-bit QSV filter chains must omit -vf cleanly');
 const encodeSections=Array.from(engine.matchAll(/\/\/ \[STAGE:encode:start\]([\s\S]*?)\/\/ \[STAGE:encode:end\]/g),m=>m[1]);
 assert.ok(encodeSections.some(section=>section.includes('-enc_time_base:v') && section.includes('buildVideoEncodeFilterChain')),'encode stage signature must cover runFfmpeg video filter and timebase flags');
});

test('V16.3 timestamp-isolated decode reports worker progress and mov_text->subrip filters empty tx3g packets inside STAGE:decode',()=>{
 assert.ok(engine.includes('Validation: timestamp-isolated software decode'));
 assert.ok(engine.includes('onProgress:(frames,total,complete,fps)=>'),'verifyTimestampIsolatedVideo caller must wire onProgress into reportWorkerProgress');
 assert.ok(engine.includes('getSubtitleTimelineFilterOptions(sourceCodec,outputCodec)'),'verifyVideoTimeline must query getSubtitleTimelineFilterOptions');
 const decodeSections=Array.from(engine.matchAll(/\/\/ \[STAGE:decode:start\]([\s\S]*?)\/\/ \[STAGE:decode:end\]/g),m=>m[1]);
 assert.ok(decodeSections.some(section=>section.includes('getSubtitleTimelineFilterOptions') && section.includes('verifyTimestampIsolatedVideo')),'decode stage signature must cover timeline and timestamp-isolated validation');
});

test('V16.5 engine uses route-aware createStageProgressPlan budgets instead of fixed 10-80 encode bounds',()=>{
 assert.ok(engine.includes('createStageProgressPlan('),'engine must build dynamic stage progress plan');
 assert.ok(engine.includes('stageProgressValue('),'engine must map stage ratios via stageProgressValue');
 assert.equal(engine.includes('forceStreamCopy?80:10'),false,'hardcoded 10-80 encode range must be removed');
 assert.equal(engine.includes('1+7*(complete?1:'),false,'hardcoded 1-8% source scan range must be removed');
});

test('V16.16 engine uses stall-safe Dolby preflight progress and reconcileDolbyLevel6FrameCount',()=>{
 assert.ok(engine.includes('doviProgress=createStallSafeProgressEmitter(') || engine.includes('doviProgress = createStallSafeProgressEmitter('),'Dolby preflight must use createStallSafeProgressEmitter');
 assert.ok(engine.includes('doviProgress.run('),'Dolby preflight extractions must run inside doviProgress.run');
 assert.ok(engine.includes('reconcileDolbyLevel6FrameCount('),'engine must reconcile Dolby Level 6 frame counts via reconcileDolbyLevel6FrameCount');
});

test('V16.18 engine allows timestamp-isolated decode recovery when candidate preserves source missing-DTS count',()=>{
 assert.ok(engine.includes('b.missingDtsCount<=a.missingDtsCount'),'candidatePacketTimestampsVerified must allow preserved source missing-DTS packets');
 assert.equal(engine.includes('b.missingDtsCount===0'),false,'strict b.missingDtsCount===0 must not block timestamp-isolated recovery');
 const decodeSections=Array.from(engine.matchAll(/\/\/ \[STAGE:decode:start\]([\s\S]*?)\/\/ \[STAGE:decode:end\]/g),m=>m[1]);
 assert.ok(decodeSections.some(section=>section.includes('b.missingDtsCount<=a.missingDtsCount')),'decode stage signature must cover b.missingDtsCount<=a.missingDtsCount');
});

test('V16.19 engine gates sampled frame scan and RAM cache preference behind opt-in env flags',()=>{
 assert.ok(engine.includes('shouldPreferRamCache()'),'engine must query shouldPreferRamCache() when selecting scratch cache candidates');
 assert.ok(engine.includes('frameScanMode=getFrameScanMode()'),'engine must resolve TDARR_FRAME_SCAN_MODE via getFrameScanMode()');
 assert.ok(engine.includes('scanMode: frameScanMode') || engine.includes('scanMode:frameScanMode'),'engine must pass scanMode into cache signatures and inspectVideoFrames');
});

test('V16.20 engine filters attached-image diagnostics in subtitle scan and allows sub-1ms DTS quantization ties in STAGE:decode',()=>{
 assert.ok(engine.includes('filterSubtitleScanDiagnostics(diagnostic, streams)'),'subtitle packet precheck must filter benign attached-image diagnostics');
 const decodeSections=Array.from(engine.matchAll(/\/\/ \[STAGE:decode:start\]([\s\S]*?)\/\/ \[STAGE:decode:end\]/g),m=>m[1]);
 assert.ok(decodeSections.some(section=>section.includes('a.subMsDtsSteps') && section.includes('outputDtsBackwardCount')),'decode stage signature must cover subMsDtsSteps and outputDtsBackwardCount');
});

test('V16.21 engine wires SVT-AV1 HDR params, av1_metadata BSF, HDR Vivid route, and seek-heal DTS recovery',()=>{
 const runFfmpegBlock=engine.slice(engine.indexOf('const runFfmpeg ='),engine.indexOf('const cleanupChapters ='));
 assert.ok(runFfmpegBlock.includes('buildSvtAv1HdrParams(hdrSource, `lp=${svtLp}`)'),'SVT-AV1 fallback must serialize HDR mastering/CLL metadata with configurable lp');
 assert.ok(runFfmpegBlock.includes('buildAv1MetadataBsfArg('),'non-copy AV1 encodes must apply av1_metadata BSF when color tags are known');
 assert.ok(engine.includes('hdrClass === "hdrvivid_hdr10"'),'engine must handle hdrvivid_hdr10 route');
 assert.ok(engine.includes('removeHdrVivid:'),'engine must pass removeHdrVivid to buildVideoEncodeFilterChain');
 assert.ok(engine.includes('validateVideoPacketDts(a,b,{isSeekHeal})'),'verifyVideoTimeline must pass isSeekHeal to validateVideoPacketDts');
 assert.ok(engine.includes('seekHealDtsSlack'),'candidatePacketTimestampsVerified must handle bounded seek-heal derived DTS');
});

test('V16.22 engine fixes subtitle EBML classification, map_metadata input ordering, MP4 ctts prefix recovery, seek-heal synthetic DTS, and QSV Non-monotonic DTS SVT-AV1 fallback',()=>{
 // Fix 1: [Subtitle guard] tags known EBML/corruption errors with [Source media corruption]
 assert.ok(engine.includes('isKnownVideoCorruptionDiagnostic(detail)') && engine.includes('[Source media corruption]'),'subtitle guard must classify known corruption for Arr');

 // Fix 2: -map_metadata / -map_chapters must be emitted after all -i inputs (including normalizedAssPaths)
 const runFfmpegBlock=engine.slice(engine.indexOf('const runFfmpeg ='),engine.indexOf('const cleanupChapters ='));
 const assInputIdx=runFfmpegBlock.indexOf('normalizedAssInputIndex.set(');
 const mapMetaIdx=runFfmpegBlock.indexOf('"-map_metadata"');
 assert.ok(assInputIdx>=0 && mapMetaIdx>assInputIdx,'-map_metadata / -map_chapters must appear after normalized ASS -i inputs');

 // Fix 5: validateOutput calls verifySampledPrefixTimestampsWithBestEffort on sampled prefix timestamp mismatch
 assert.ok(engine.includes('verifySampledPrefixTimestampsWithBestEffort('),'validateOutput must handle MP4 ctts sampled prefix timestamp recovery');

 // Fix 6: Seek-heal retries with synthetic monotonic DTS (without +igndts) on Non-monotonic DTS
 assert.ok(runFfmpegBlock.includes('remuxSyntheticDts'),'runFfmpeg must support remuxSyntheticDts mode');
 assert.ok(runFfmpegBlock.includes('setts=dts=N:pts=PTS'),'remuxSyntheticDts must apply setts=dts=N:pts=PTS');
 assert.ok(engine.includes('runFfmpeg(false, true, false, true)'),'seek-heal fallback must retry with remuxSyntheticDts on Non-monotonic DTS');

 // Fix 7: QSV Non-monotonic DTS mux error triggers SVT-AV1 software fallback
 assert.ok(engine.includes('Software SVT-AV1 Fallback (QSV Non-monotonic DTS avoidance)'),'QSV Non-monotonic DTS error must fall back to SVT-AV1');
});

test('V16.23 engine propagates verified MP4 ctts frames flag, verifies source decode DTS ties in STAGE:decode, and logs accurate fallback CRF',()=>{
 const decodeSections=Array.from(engine.matchAll(/\/\/ \[STAGE:decode:start\]([\s\S]*?)\/\/ \[STAGE:decode:end\]/g),m=>m[1]);
 assert.ok(decodeSections.some(section=>section.includes('verifySourceDecodeTimestampTies(') && section.includes('verifiedDecodeTieSlack')),'STAGE:decode must verify source decode timestamp ties and pass verifiedDecodeTieSlack');
 assert.ok(engine.includes('candidateFrameTimestampsVerified'),'validateOutput must preserve verified frame timestamp state after verifySampledPrefixTimestampsWithBestEffort');
 assert.ok(engine.includes('const effectiveQ = softwareHdrFallback ? quality : q;'),'SVT-AV1 fallback logging must use effectiveQ (CRF 28) instead of stale q');
});

test('V16.24 engine matches FFmpeg 7 QSV decode errors for Hybrid CPU-decode fallback',()=>{
 const m=engine.match(/const decodeFailure = (\/.*\/[a-z]*)\.test\(/);
 assert.ok(m,'engine must define decodeFailure regex');
 const decodeFailureRe=eval(m[1]);
 assert.equal(decodeFailureRe.test('[hevc_qsv @ 0x55c3c1d09340] video_get_buffer: image parameters invalid'),true);
 assert.equal(decodeFailureRe.test('[hevc_qsv @ 0x55c3c1d09340] get_buffer() failed'),true);
 assert.equal(decodeFailureRe.test('[vist#0:0/hevc @ 0x55c3c16b50c0] [dec:hevc_qsv @ 0x55c3c141cd40] Decoding error: Invalid argument'),true);
 assert.equal(decodeFailureRe.test('[vist#0:0/hevc @ 0x55c3c16b50c0] [dec:hevc_qsv @ 0x55c3c141cd40] Error processing packet in decoder: Invalid argument'),true);
 assert.equal(decodeFailureRe.test('Error while decoding stream #0:0'),true);
 assert.equal(decodeFailureRe.test('Error submitting packet to decoder'),true);
 assert.equal(decodeFailureRe.test('[Parsed_hwmap_2 @ 0x14e03c0023c0] Failed to map frame: -38.'),true);
 assert.equal(decodeFailureRe.test('[Parsed_hwmap_0 @ 0x154ebc001e40] Failed to created derived device context: -38.'),true);
 assert.equal(decodeFailureRe.test('[vf#0:0 @ 0x557437136700] Error while filtering: Function not implemented'),true);
 assert.equal(decodeFailureRe.test('[vost#0:0/av1_qsv @ 0x1] [enc:av1_qsv @ 0x2] Could not open encoder before EOF'),false);
});

test('V16.24 engine synthesizes HDR10 metadata from Dolby RPU Level 6/9 when DV 8.1/7 base mastering is missing and applies monotonic video setts on Non-monotonic DTS fallback',()=>{
 const runFfmpegBlock=engine.slice(engine.indexOf('const runFfmpeg ='),engine.indexOf('const cleanupChapters ='));
 assert.ok(runFfmpegBlock.includes('monotonicVideoTs'),'runFfmpeg must accept monotonicVideoTs option');
 assert.ok(runFfmpegBlock.includes('setts=dts=if(eq(DTS\\\\,NOPTS)\\\\,NOPTS\\\\,if(gt(N\\\\,0)\\\\,max(DTS\\\\,PREV_OUTDTS+1)\\\\,DTS))'),'monotonicVideoTs must clamp backward PTS without adding +1ms drift on equal PTS');
 assert.equal(runFfmpegBlock.includes('PREV_OUTPTS+1'),false,'monotonicVideoTs must not add +1ms cumulative drift to equal video PTS');
 assert.ok(engine.includes('runFfmpeg(false, false, true, false, true)'),'Non-monotonic DTS fallback must invoke libsvtav1 with monotonicVideoTs=true');
 assert.ok(engine.includes('has no base-layer mastering display metadata; synthesized HDR10 metadata from RPU Level 6'),'DV 8.1/7 preflight must synthesize HDR10 metadata from RPU Level 6/9 when base mastering is missing');
 assert.ok(engine.includes('hdrMasterOverride=preflightHdrMasterOverride;'),'post-scan DV reuse must propagate preflightHdrMasterOverride');
});

test('V16.27 flow wires tagsRequeue requireCPU without flooding staging with requireGPU and exposes TDARR_SVT_LP',()=>{
 const requeueCpu=flow.flowPlugins.find(p=>p.id==='requeue_cpu');
 const requeueGpu=flow.flowPlugins.find(p=>p.id==='requeue_gpu');
 assert.ok(requeueCpu,'requeue_cpu node must exist');
 assert.equal(requeueGpu,undefined,'requeue_gpu node must not exist to avoid flooding Staging Queue');
 assert.equal(requeueCpu.pluginName,'tagsRequeue');
 assert.equal(requeueCpu.inputsDB.useBasicQueueTags,'true');
 assert.equal(requeueCpu.inputsDB.basicQueueTags,'requireCPU');
 assert.ok(flow.flowEdges.some(e=>e.source==='arc_av1_monolithic'&&e.sourceHandle==='5'&&e.target==='requeue_cpu'));
 assert.ok(flow.flowEdges.some(e=>e.source==='requeue_cpu'&&e.target==='arc_av1_monolithic'));
 assert.equal(flow.flowEdges.some(e=>e.source==='arc_av1_monolithic'&&e.sourceHandle==='6'),false,'handle 6 bounce must not exist');
 assert.equal(engine.includes('outputNumber: 6'),false,'CPU worker must not bounce non-SVT files to Staging Queue');
 assert.ok(engine.includes('const getSvtLpCount = () =>'),'engine must define getSvtLpCount()');
 assert.ok(engine.includes('process.env.TDARR_SVT_LP'),'getSvtLpCount must read TDARR_SVT_LP');
 assert.ok(engine.includes('svtLp,'),'currentEncodeSignature must include svtLp');
 assert.ok(engine.includes('SVT_REQUIRE_CPU_REQUEUE'),'reactive SVT-AV1 fallback must throw SVT_REQUIRE_CPU_REQUEUE sentinel');
 assert.ok(engine.includes('handoffToCpuWorker'),'engine must define handoffToCpuWorker helper');
 assert.ok(engine.includes('Allow GPU workers to do CPU tasks'),'loop guard must warn about Allow GPU workers to do CPU tasks setting');
});

test('V16.26 engine uses -avoid_negative_ts make_non_negative instead of make_zero to prevent delayed-audio timestamp shifts',()=>{
 const runFfmpegBlock=engine.slice(engine.indexOf('const runFfmpeg ='),engine.indexOf('const cleanupChapters ='));
 assert.match(runFfmpegBlock,/"-avoid_negative_ts",\s*"make_non_negative"/,'runFfmpeg must use -avoid_negative_ts make_non_negative');
 assert.equal(runFfmpegBlock.includes('"make_zero"'),false,'runFfmpeg must not use -avoid_negative_ts make_zero');
});

test('failure_reason wrapper ignores non-error cache reservation logs and captures true capacity failures',async()=>{
 const wrapperStart=engine.indexOf('const runV6ArcJob = module.exports;');
 assert.ok(wrapperStart>=0,'wrapper block must exist in engine');
 const wrapperCode=engine.slice(wrapperStart).replace('const runV6ArcJob = module.exports;','const runV6ArcJob = globalThis.__stubRun;');
 const runWithLogs=async(lines)=>{
  const mod={exports:async()=>({outputNumber:2})};
  const fn=new Function('module','heartbeatCapacityReservation',wrapperCode);
  globalThis.__stubRun=async(a)=>{
   for (const line of lines) a.jobLog(line);
   return {outputNumber:2,variables:a.variables};
  };
  try {
   fn(mod,async()=>{});
   const args={variables:{user:{}},jobLog:()=>{}};
   await mod.exports(args);
   return args.variables.user.failure_reason;
  } finally {
   delete globalThis.__stubRun;
  }
 };
 const infoReason=await runWithLogs([
  '[Cache reservation] Skipping /dev/shm (TDARR_PREFER_RAM_CACHE disabled); using disk cache paths only.',
  '[Cache reservation] Insufficient available capacity on /dev/shm; trying the next candidate.',
  '[Cache reservation] Reserved 1884715521 bytes on /temp (disk); other jobs may run when capacity permits.',
  '[Cache reservation] Expanded scratch capacity for 2000000000-byte quarantined candidate.',
  '[Cache reservation] Lease heartbeat failed: ENOENT',
  '[Cache reservation] Release failed; inspect the reservation ledger: ENOENT',
 ]);
 assert.equal(infoReason,'Arc AV1 processing failed; inspect the Tdarr job log.');

 const exhaustedReason=await runWithLogs([
  '[Cache reservation] Reserved 1884715521 bytes on /temp (disk); other jobs may run when capacity permits.',
  'No cache directory has enough unreserved space for this job',
 ]);
 assert.equal(exhaustedReason,'No cache directory has enough unreserved space for this job');

 const exceededReason=await runWithLogs([
  '[Cache reservation] Reserved 1884715521 bytes on /temp (disk); other jobs may run when capacity permits.',
  '[Cache reservation] Seek-healing remux exceeded its granted output capacity (2000 bytes vs 1000); original retained.',
 ]);
 assert.ok(exceededReason.includes('[Cache reservation] Seek-healing remux exceeded its granted output capacity (2000 bytes vs 1000); original retained.'));
 assert.doesNotMatch(exceededReason,/Reserved 1884715521 bytes/);
});

test('V16.23 timestamp-isolated decode verifies source decoded frame count when sampled packet count differs',()=>{
 assert.ok(engine.includes("verifiedFramesIsPacketCount:outputFrameScan?.scanMode==='sampled'"),'verifyVideoTimeline must record whether verifiedFrames came from a sampled packet scan');
 assert.ok(engine.includes("err?.code==='frame_count_mismatch'&&durationHints?.verifiedFramesIsPacketCount===true"),'timestamp-isolated decode must fall back to verifying source decoded frame count on sampled packet-count mismatch');
 const fallbackIdx=engine.indexOf("err?.code==='frame_count_mismatch'&&durationHints?.verifiedFramesIsPacketCount===true");
 const fallbackBlock=engine.slice(fallbackIdx,fallbackIdx+500);
 assert.ok(fallbackBlock.includes('input:source,'),'timestamp-isolated fallback must pass source (not undefined file) to verifyTimestampIsolatedVideo');
 assert.ok(!fallbackBlock.includes('input:file,'),'timestamp-isolated fallback must not reference undefined variable file');
});

test('V16.24 undersized guard probes for looped still-frame fake sources and tags [Looped Fake Source]',()=>{
 assert.ok(engine.includes('detectLoopedStillFrameSource({'),'isUndersized must invoke detectLoopedStillFrameSource before deleting candidate');
 assert.ok(engine.includes('[Looped Fake Source]'),'engine must tag confirmed looped still-frame fakes for Arr replacement');
 assert.ok(!engine.includes('probeFile('),'engine must not reference undefined probeFile helper');
});

test('wrapper preserves [Looped Fake Source] reason instead of overwriting it with [Size Guard]',()=>{
 const wrapperStart=engine.indexOf('const runV6ArcJob = module.exports;');
 assert.ok(wrapperStart>0,'expected wrapper around runV6ArcJob');
 const wrapper=engine.slice(wrapperStart);
 assert.ok(wrapper.includes('looped fake source'),'wrapper reason/relevant regex must capture [Looped Fake Source] so [Size Guard] does not overwrite it');
 assert.ok(!wrapper.includes('\\[quarantine\\]|'),'wrapper must not let informational [Quarantine] lines overwrite real failure reasons');
 assert.ok(wrapper.includes('\\[quarantine\\]\\s+force-fresh cleanup failed'),'wrapper must still capture [Quarantine] force-fresh cleanup failed');
 assert.ok(wrapper.includes('\\[validation (?:rejected|inconclusive)\\]'),'wrapper must capture [Validation rejected] and [Validation inconclusive] reasons');
});

test('source precheck detects frozen video timestamps and tags [Source media corruption]',()=>{
 assert.ok(engine.includes('detectFrozenVideoTimestamps(frameScan)'),'source precheck must invoke detectFrozenVideoTimestamps(frameScan)');
 assert.ok(engine.includes('[Source media corruption] Frozen video timestamps:'),'frozen video timestamps must trigger [Source media corruption] for Arr blocklist/delete/refetch');
});

test('non_monotonic_dts SVT-AV1 CPU requeue logs DTS avoidance instead of green-y clamp HDR message',()=>{
 const idx=engine.indexOf('} else if (softwareHdrFallback) {');
 assert.ok(idx>0,'expected softwareHdrFallback logging block');
 const block=engine.slice(idx,idx+900);
 assert.ok(block.includes('non_monotonic_dts'),'softwareHdrFallback log block must branch on non_monotonic_dts');
 assert.ok(block.includes('qsvHdrClampRetryEligible'),'green-y clamp message must be gated on clamp eligibility or clamp requeue reason');
});
