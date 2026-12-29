// QSV ICQ is global across resolution and HDR class; larger values produce lower quality.
const DEFAULT_ICQ = 22;
const VIDEO_BITSTREAM_CORRUPTION_RE = /invalid nal unit(?: size| type)|error splitting the input into nal units|missing picture in access unit|corrupt decoded frame|invalid data found when processing input|invalid bitstream|corrupt packet|packet corrupt|invalid obu|error parsing obu|invalid frame marker|invalid sync code|could not find ref with poc|concealing \d+.*(?:dc|ac|mv) errors|error while decoding mb \d+ \d+|top block unavailable for requested intra mode|invalid as first byte of an ebml number|ebml header parsing failed|length \d+ indicated by an ebml number'?s first byte|element at 0x[0-9a-f]+ ending at 0x[0-9a-f]+ exceeds containing master element|premature end of file|truncated (?:packet|frame)|unexpected end of file/i;
const AUDIO_BITSTREAM_CORRUPTION_RE = /invalid data found when processing input|invalid bitstream|corrupt (?:input )?packet|packet corrupt|crc mismatch|frame crc mismatch|header missing|invalid frame size|invalid packet|input buffer exhausted|length \d+ indicated by an ebml number'?s first byte|element at 0x[0-9a-f]+ ending at 0x[0-9a-f]+ exceeds containing master element|premature end of file|truncated (?:packet|frame)|unexpected end of file/i;
const isKnownVideoCorruptionDiagnostic = text => !isVerificationInfrastructureDiagnostic(text) && VIDEO_BITSTREAM_CORRUPTION_RE.test(String(text || ''));
const isKnownAudioCorruptionDiagnostic = text => !isVerificationInfrastructureDiagnostic(text) && AUDIO_BITSTREAM_CORRUPTION_RE.test(String(text || ''));
const selectQualityValue = () => {
  const raw = process.env.TDARR_QSV_ICQ;
  const value = raw === undefined || raw === '' ? DEFAULT_ICQ : Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 51) throw new Error('TDARR_QSV_ICQ must be an integer from 1 to 51');
  return value;
};
const isCompletedEncode = (codec, tags) => {
  const key = Object.keys(tags || {}).find(k => k.toLowerCase() === 'encoded_by');
  if (!key) return false;
  const marker=String(tags[key]);
  return ['ArcAV1_SeekHeal_V12','ArcAV1_SeekHeal_V13','ArcAV1_SeekHeal_V14','ArcAV1_SeekHeal_V15'].includes(marker)
    || (codec === 'av1' && ['ArcAV1_QSV_V4','ArcAV1_QSV_V5','ArcAV1_QSV_V6','ArcAV1_QSV_V7','ArcAV1_QSV_V8','ArcAV1_QSV_V9','ArcAV1_QSV_V11','ArcAV1_QSV_V12','ArcAV1_QSV_V13','ArcAV1_QSV_V14','ArcAV1_QSV_V15','ArcAV1_SVTAV1_HDRFallback_V15'].includes(marker));
};

// Only a positively identified HDR10 source with PQ/BT.2020 is eligible for
// the tested static-metadata path. Other HDR and ambiguous inputs fail closed.
const isNonDolbyDynamic = value => /2094|hdr10\+|hdr10[ _-]*plus|hdr.?vivid|cuva|dynamic hdr|hdr dynamic|sl.?hdr/i.test(String(value || ''));
const isDynamicHdrSignal = value => /dolby|dovi/i.test(String(value || '')) || isNonDolbyDynamic(value);
const mustRetainOriginalAtQualityFloor = _hdrClass => false;
const SDR_TRANSFER_MAP = {
  bt709: 'bt709',
  smpte170m: 'smpte170m',
  bt470bg: 'bt470bg',
  bt470m: 'bt470m',
  gamma22: 'gamma22',
  gamma28: 'gamma28',
  smpte240m: 'smpte240m',
  iec6196621: 'iec61966-2-1',
  srgb: 'iec61966-2-1',
  bt202010: 'bt2020-10',
  bt202010bit: 'bt2020-10',
  bt202012: 'bt2020-12',
  bt202012bit: 'bt2020-12'
};
const normalizeColorToken = value => String(value || '')
  .toLowerCase()
  .replace(/\bsystem\s*b\s*[/,]\s*g\b/g, 'bg')
  .replace(/\bsystem\s*m\b/g, 'm')
  .replace(/[\s.,()_-]/g, '');
const normalizeSdrTransfer = value => SDR_TRANSFER_MAP[normalizeColorToken(value)] || null;
const isBt2020Color = v => /bt2020/i.test(String(v?.color_primaries || '')) || /bt2020/i.test(String(v?.color_space || ''));
const isVerifiedHdr10CompatibleDv8 = (dovi, info, requireCompatibilityTag=false) => {
  if (!dovi || Number(dovi.dv_profile) !== 8 || Number(dovi.bl_present_flag) !== 1
      || Number(dovi.el_present_flag) !== 0 || Number(dovi.rpu_present_flag) !== 1) return false;
  const compatId = Number(dovi.dv_bl_signal_compatibility_id);
  const hasHdr10Compat = /\bhdr10\b(?!\s*\+)/i.test(String(info?.HDR_Format_Compatibility || ''));
  if (compatId === 1) return !requireCompatibilityTag || hasHdr10Compat;
  return compatId === 6 && hasHdr10Compat;
};
const normalizeSdrMatrix = value => {
  const normalized=normalizeColorToken(value);
  const aliases={bt709:'bt709',bt601:'smpte170m',smpte170m:'smpte170m',bt470bg:'bt470bg',bt470m:'smpte170m'};
  return aliases[normalized] || null;
};
const classifyVideo = (video, info) => {
  const fields = Object.entries(info || {}).filter(([key]) => /hdr|dolby|mastering|transfer|primaries|matrix/i.test(key));
  const values = fields.map(([,v]) => String(v)).join(' ').toLowerCase();
  const side = JSON.stringify(video.side_data_list || []).toLowerCase();
  if (isDynamicHdrSignal(values + ' ' + side) || /hdr10 plus/.test(values + ' ' + side)) return 'unsupported';
  const hdrFieldSignaled = Object.entries(info || {}).some(([k,v]) => /^(?:hdr_format(?:_.*)?|dolby_vision(?:_.*)?|mastering.*)/i.test(k) && !isUnknownColorValue(v));
  const explicitHdrHint = hdrFieldSignaled
    || /2086|smpte ?2084|\bpq\b|hlg|2100/.test(values)
    || /smpte2084|arib-std-b67/.test(String(video.color_transfer || ''))
    || /mastering display|content light/.test(side);
  if (!explicitHdrHint) {
    const transfer = normalizeSdrTransfer(video.color_transfer || info?.transfer_characteristics || '');
    if (transfer) return 'sdr';
    // Some SDR files carry a recognized matrix but omit transfer and primaries.
    // Accept only common SDR matrices with no HDR/DV hint; keep missing tags missing.
    const streamMatrix=normalizeSdrMatrix(video.color_space);
    if (streamMatrix && isUnknownColorValue(video.color_transfer) && isUnknownColorValue(info?.transfer_characteristics)) {
      const infoMatrix=info?.matrix_coefficients;
      if (!isUnknownColorValue(infoMatrix)) {
        const normalizedInfoMatrix=normalizeSdrMatrix(infoMatrix);
        if (!normalizedInfoMatrix || normalizedInfoMatrix!==streamMatrix) throw Error('MediaInfo color matrix_coefficients conflicts with stream or is unrecognized');
      }
      return 'sdr';
    }
    return 'unsupported';
  }
  if (String(info.HDR_Format || '').trim() === 'SMPTE ST 2086'
      && String(info.HDR_Format_Compatibility || '').trim() === 'HDR10'
      && video.color_transfer === 'smpte2084' && video.color_primaries === 'bt2020'
      && video.color_space === 'bt2020nc') return 'hdr10';
  return 'unsupported';
};
const validateHdr10 = (source, output, options={}) => {
  if (!options.allowDynamicHdr && (output.side_data_list || []).some(s => isDynamicHdrSignal(s.side_data_type))) throw Error('HDR10 output retains Dolby Vision or dynamic HDR signaling');
  for (const type of ['Mastering display metadata','Content light level metadata']) if ((output.side_data_list || []).filter(s=>s.side_data_type===type).length>1) throw Error(`Duplicate HDR output metadata: ${type}`);
  for (const field of ['color_transfer','color_primaries','color_space','color_range']) {
    if (!source[field] || source[field] !== output[field]) throw Error(`HDR10 color ${field} changed`);
  }
  const number = (value) => {
    const bits = String(value).split('/');
    const n = Number(bits[0]), d = bits.length === 2 ? Number(bits[1]) : 1;
    return bits.length <= 2 && Number.isFinite(n) && Number.isFinite(d) && d !== 0 ? n / d : NaN;
  };
  const kinds = [
    ['Mastering display metadata',['red_x','red_y','green_x','green_y','blue_x','blue_y','white_point_x','white_point_y','min_luminance','max_luminance']],
    ['Content light level metadata',['max_content','max_average']]
  ];
  for (const [type, fields] of kinds) {
    const from = (source.side_data_list || []).find(x => x.side_data_type === type);
    const to = (output.side_data_list || []).find(x => x.side_data_type === type);
    if (!from && to) throw Error('HDR10 metadata added without source data: '+type);
    if (from && !to) throw Error('HDR10 metadata missing: '+type);
    if (!from && !to) continue;
    for (const field of fields) {
      const a = number(from[field]), b = number(to[field]);
      const tolerance = field === 'max_luminance' ? 0.1 : field.startsWith('max_') ? 0 : 0.0001;
      if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a-b) > tolerance) throw Error(`HDR10 metadata changed: ${type} ${field}`);
    }
  }
};
const validateSdrColor = (source, output) => {
  for (const field of ['color_transfer','color_primaries','color_space','color_range']) {
    const v = source[field];
    if (v && v !== 'unknown' && v !== 'unspecified' && v !== output[field]) throw Error(`SDR color ${field} changed or was lost`);
  }
};
const guardSourceVideo = (video) => {
  const pix = String(video.pix_fmt || '').toLowerCase().split('(')[0].trim();
  const depth = Number(video.bits_per_raw_sample || 0);
  const supported420 = ['nv12','p010','p010le','yuv420p','yuv420p8','yuv420p9le','yuv420p10le','yuv420p12le'];
  const supported422444 = ['yuv422p','yuv422p9le','yuv422p10le','yuv422p12le','yuv444p','yuv444p9le','yuv444p10le','yuv444p12le','yuvj422p','yuvj444p'];
  if (![...supported420,...supported422444].includes(pix) || (Number.isFinite(depth) && depth > 12)) throw Error(`Unsupported source pixel format/depth ${pix}`);
  const order = String(video.field_order || '').toLowerCase();
  if (order !== 'progressive' && !(String(video.codec_name || '').toLowerCase() === 'av1' && (!order || order === 'unknown'))) throw Error(`Interlaced or unknown source field order ${order || 'missing'} is not verified as progressive`);
};
const useQsvDecode = (video) => {
  const codec=String(video.codec_name || '').toLowerCase();
  const pix=String(video.pix_fmt || '').toLowerCase().split('(')[0].trim();
  const qsv420_8=['nv12','yuv420p','yuv420p8'].includes(pix);
  const qsv420_10=['p010','p010le','yuv420p10le'].includes(pix);
  if (codec==='h264') return qsv420_8;
  if (codec==='hevc' || codec==='av1') return qsv420_8 || qsv420_10;
  return false;
};
const isMissingSampleAspectRatio = value => {
  const text=String(value || '').trim();
  return !text || /^(?:n\/a|unknown|unspecified|0:0|0:1)$/i.test(text);
};
const isSquareMediaInfoPixelAspectRatio = infoVideo =>
  /^1(?:\.0+)?$/.test(String(infoVideo?.PixelAspectRatio || '').trim());
const isInterlacedFieldOrderTag = video => {
  const order=String(video?.field_order || '').toLowerCase();
  return !!(order && !['progressive','unknown'].includes(order));
};
const validateAspect = (source, output, checkOutputFieldOrder = true) => {
  const parse = value => {
    const match=String(value || '').match(/^(\d+):(\d+)$/);
    return match && Number(match[1])>0 && Number(match[2])>0 ? Number(match[1])/Number(match[2]) : null;
  };
  const a=parse(source.sample_aspect_ratio), b=parse(output.sample_aspect_ratio);
  const sourceSarMissing=isMissingSampleAspectRatio(source.sample_aspect_ratio);
  if (b === null) throw Error('Source or output sample aspect ratio is missing or changed');
  if (a === null) {
    const sameGeometry=Number.isSafeInteger(Number(source.width)) && Number(source.width)>0
      && Number.isSafeInteger(Number(source.height)) && Number(source.height)>0
      && Number(source.width)===Number(output.width) && Number(source.height)===Number(output.height);
    if (!sourceSarMissing || !sameGeometry || Math.abs(b-1)>1e-3) throw Error('Source or output sample aspect ratio is missing or changed');
  } else if (Math.abs(a-b)>1e-3) throw Error('Source or output sample aspect ratio is missing or changed');
  if (checkOutputFieldOrder && isInterlacedFieldOrderTag(output)) throw Error('Output has interlaced field order');
};

// HDR10-compatible Dolby Vision Profile 8.1 carries a plain HDR10 base layer.
// Only an explicitly signaled single-layer source can take this downgrade.
const isHdr10PlusSignal = value => /hdr10(?:\+|[ _-]*plus)|2094(?:[- ]?40|.{0,12}app.?4)/i.test(String(value || ''));
const isHdrVividSignal = value => /hdr.?vivid|cuva/i.test(String(value || ''));
// Free-text titles often repeat HDR labels in abbreviated forms (for example,
// "SMPTE ST 2094 HDR10+ Profile B"). Classify only MediaInfo's structured HDR
// fields; actual dynamic metadata is independently confirmed from decoded frames.
const mediaInfoHdrText = info => Object.entries(info || {})
  .filter(([key,value]) => /^(?:hdr_format(?:_.*)?|dolby_vision(?:_.*)?)$/i.test(key) && !isUnknownColorValue(value))
  .map(([key,value]) => `${key}=${String(value || '')}`).join(' ');
const validateMediaInfoHdrColors = (video, info) => {
  const mappings = [
    [['transfer_characteristics'], 'color_transfer', {pq:'smpte2084', smptest2084:'smpte2084', smpte2084:'smpte2084', hlg:'arib-std-b67', aribstdb67:'arib-std-b67', ...SDR_TRANSFER_MAP}],
    [['colour_primaries','color_primaries'], 'color_primaries', {bt2020:'bt2020', bt709:'bt709', bt601:'smpte170m', smpte170m:'smpte170m', bt470bg:'bt470bg', bt470m:'bt470m'}],
    [['matrix_coefficients'], 'color_space', {bt2020nonconstant:'bt2020nc', bt2020nonconstantluminance:'bt2020nc', bt2020nc:'bt2020nc', bt2020constant:'bt2020c', bt2020constantluminance:'bt2020c', bt2020c:'bt2020c', bt709:'bt709', bt601:'smpte170m', smpte170m:'smpte170m', bt470bg:'bt470bg', bt470m:'smpte170m'}],
    [['colour_range','color_range'], 'color_range', {limited:'tv', full:'pc', tv:'tv', pc:'pc'}]
  ];
  for (const [keys, field, map] of mappings) for (const key of keys) {
    const value=info?.[key];
    if (isUnknownColorValue(value)) continue;
    for (const part of String(value).replace(/\bsystem\s*b\s*[/,]\s*g\b/gi, 'bg').split(/\s*\/\s*/)) {
      const normalized=normalizeColorToken(part);
      if (!map[normalized] || map[normalized] !== video[field]) throw Error(`MediaInfo color ${key} conflicts with stream or is unrecognized`);
    }
  }
};
// Run this inexpensive metadata-only gate before the full frame scan. It lets
// verified DV 8.1 and Profile 7 HDR10+ hybrids continue, while unsupported
// combinations fail before spending hours scanning a large source.
const preflightHybridHdr = (video, info, frameHdr10Plus=false) => {
  const infoText=mediaInfoHdrText(info), side=video.side_data_list || [];
  const hasDovi=/dolby vision|\bdovi\b/i.test(infoText)
    || side.some(item=>/dovi configuration/i.test(String(item.side_data_type || '')));
  const hasHdr10Plus=frameHdr10Plus || isHdr10PlusSignal(infoText)
    || side.some(item=>isHdr10PlusSignal(item.side_data_type));
  if (!hasDovi || !hasHdr10Plus) return 'not_hybrid';
  const config=side.filter(item=>/dovi configuration/i.test(String(item.side_data_type || '')));
  const compatible=/\bhdr10\b(?!\s*\+)/i.test(String(info?.HDR_Format_Compatibility || ''));
  const d=config.length===1 ? config[0] : null;
  if (!d || video.codec_name!=='hevc' || video.color_range!=='tv'
      || video.color_transfer!=='smpte2084' || video.color_primaries!=='bt2020'
      || video.color_space!=='bt2020nc') {
    throw Error('Hybrid Dolby Vision and HDR10+ combination is not verified for automated conversion');
  }
  if (Number(d.dv_profile)===7) {
    if (Number(d.bl_present_flag)!==1 || Number(d.el_present_flag)!==1
        || Number(d.rpu_present_flag)!==1 || Number(d.dv_bl_signal_compatibility_id)!==6) {
      throw Error('Dolby Vision Profile 7 HDR10+ hybrid lacks a verified HDR10-compatible base layer');
    }
    return 'dovi7_hdr10plus_candidate';
  }
  if (!isVerifiedHdr10CompatibleDv8(d, info, true)) {
    throw Error('Hybrid Dolby Vision and HDR10+ combination is not verified for automated conversion');
  }
  return 'dovi81_hdr10plus_candidate';
};
const isVerifiedDolbyProfile5Config = (video, info, config) => {
  if (!config || Number(config.dv_profile)!==5 || Number(config.bl_present_flag)!==1
      || Number(config.el_present_flag)!==0 || Number(config.rpu_present_flag)!==1
      || Number(config.dv_bl_signal_compatibility_id)!==0) return false;
  if (video?.codec_name!=='hevc') return false;
  const pixFmt=String(video?.pix_fmt || '').toLowerCase().split('(')[0].trim();
  if (!['yuv420p10le','p010','p010le'].includes(pixFmt)) return false;
  const videoRange=normalizeColorRange(video?.color_range);
  const infoRange=info?.colour_range ?? info?.color_range;
  const infoRangeUnknown=isUnknownColorValue(infoRange);
  if (videoRange==='pc') {
    if (!infoRangeUnknown && normalizeColorRange(infoRange)!=='pc') return false;
  } else if (videoRange==='tv') {
    // HEVC decoders default unflagged VUI streams (video_signal_type_present_flag=0) to tv
    // while MediaInfo leaves colour_range unset; explicit MediaInfo ranges remain rejected here.
    if (!infoRangeUnknown) return false;
  } else {
    return false;
  }
  for (const field of ['color_transfer','color_primaries','color_space']) {
    if (!isUnknownColorValue(video?.[field])) return false;
  }
  return true;
};
// Verify opening decoded frames carry Profile 5 full-range RPU signaling (bl_video_full_range_flag=1).
const verifyDolbyProfile5RpuFullRange = (frames) => {
  if (!Array.isArray(frames) || !frames.length) {
    throw Error('Dolby Vision Profile 5 RPU full-range signaling is unavailable');
  }
  for (const frame of frames) {
    const meta=(frame?.side_data_list || []).find(item=>item?.side_data_type==='Dolby Vision Metadata');
    if (!meta || Number(meta.vdr_rpu_profile)!==0 || Number(meta.bl_video_full_range_flag)!==1) {
      throw Error('Dolby Vision Profile 5 RPU full-range signaling is missing or unverified');
    }
  }
  return true;
};
const isVerifiedHdrColorRange = (video, info, allowFullRange=false) => {
  const streamRange=video?.color_range;
  if (streamRange!=='tv' && !(allowFullRange && streamRange==='pc')) return false;
  for (const key of ['colour_range','color_range']) {
    const raw=info?.[key];
    if (isUnknownColorValue(raw)) continue;
    if (normalizeColorRange(raw)!==streamRange) return false;
  }
  if (streamRange==='pc') {
    const hasExplicitFull=['colour_range','color_range'].some(key=>normalizeColorRange(info?.[key])==='pc');
    if (!hasExplicitFull) return false;
  }
  return true;
};
const hasFrameDolbyRpu = frames => (Array.isArray(frames) ? frames : []).some(frame =>
  (frame?.side_data_list || []).some(item => /dolby vision (?:rpu data|metadata)/i.test(String(item?.side_data_type || '')))
);
const isExplicitSdrColorTriplet = (video, info) => {
  if (!video || video.color_transfer!=='bt709' || video.color_primaries!=='bt709' || video.color_space!=='bt709' || video.color_range!=='tv') return false;
  const transfer=normalizeSdrTransfer(info?.transfer_characteristics);
  const primaries=normalizeColorToken(info?.colour_primaries ?? info?.color_primaries);
  const matrix=normalizeSdrMatrix(info?.matrix_coefficients);
  const range=normalizeColorRange(info?.colour_range ?? info?.color_range);
  if (transfer!=='bt709' || primaries!=='bt709' || matrix!=='bt709' || range!=='tv') return false;
  try { validateMediaInfoHdrColors(video, info); } catch (_) { return false; }
  return true;
};
const isSdrWithOrphanStaticHdr = (video, info, scan) => {
  if (!isExplicitSdrColorTriplet(video, info)) return false;
  if (!scan || scan.dovi || scan.hdr10plus || scan.hdrVivid || scan.otherDynamic || !scan.staticInfo || scan.staticInfo.conflict || scan.staticInfo.introSplice || scan.staticInfo.outroSplice || scan.staticInfo.varyingCll) return false;
  const side=video?.side_data_list || [];
  if (side.some(s => isDynamicHdrSignal(s.side_data_type) || /dovi configuration/i.test(String(s.side_data_type || '')))) return false;
  const hasStreamStatic=side.some(s => /mastering display metadata|content light level metadata/i.test(String(s.side_data_type || '')));
  const hasFrameStatic=Boolean(scan.staticInfo.mastering || scan.staticInfo.light);
  const hasMediaInfoStatic=/2086|\bhdr10\b/i.test(mediaInfoHdrText(info)) || !isUnknownColorValue(info?.MasteringDisplay_ColorPrimaries) || !isUnknownColorValue(info?.MaxCLL);
  return hasStreamStatic || hasFrameStatic || hasMediaInfoStatic;
};
const preflightDolbyHdrRoute = (video, info, hybrid='not_hybrid', frameHasRpu=false) => {
  const side=video?.side_data_list || [];
  const configs=side.filter(item=>/dovi configuration/i.test(String(item.side_data_type || '')));
  const infoText=mediaInfoHdrText(info);
  const doviSignaled=/dolby vision|\bdovi\b/i.test(infoText) || configs.length>0;
  if (!doviSignaled) return null;
  if (configs.length!==1) throw Error('Dolby Vision configuration is missing or ambiguous');
  const d=configs[0];
  if (hybrid==='not_hybrid' && isExplicitSdrColorTriplet(video, info)) {
    if (frameHasRpu) throw Error('Dolby Vision RPU frames found in explicit BT.709 SDR stream');
    return 'orphan_dovi_sdr';
  }
  if (Number(d.dv_profile)===5) {
    if (hybrid!=='not_hybrid') throw Error('Hybrid Dolby Vision Profile 5 and HDR10+ signaling is not verified');
    if (!isVerifiedDolbyProfile5Config(video,info,d)) throw Error('Dolby Vision Profile 5 configuration or color signaling is not verified');
    return 'dovi5_hdr10';
  }
  if (video.codec_name!=='hevc' || video.color_range!=='tv'
      || video.color_transfer!=='smpte2084' || video.color_primaries!=='bt2020'
      || video.color_space!=='bt2020nc') throw Error('Dolby Vision HDR10 base-layer codec or color metadata is not verified');
  if (hybrid==='dovi7_hdr10plus_candidate' && Number(d.dv_profile)===7
      && Number(d.bl_present_flag)===1 && Number(d.el_present_flag)===1
      && Number(d.rpu_present_flag)===1 && Number(d.dv_bl_signal_compatibility_id)===6) return 'dovi7_hdr10plus_hdr10';
  if (hybrid==='dovi81_hdr10plus_candidate' && isVerifiedHdr10CompatibleDv8(d, info, true)) return 'dovi81_hdr10plus_hdr10';
  if (Number(d.dv_profile)===7) {
    if (Number(d.bl_present_flag)!==1 || Number(d.el_present_flag)!==1
        || Number(d.rpu_present_flag)!==1 || Number(d.dv_bl_signal_compatibility_id)!==6
        || !/\bhdr10\b/i.test(String(info?.HDR_Format_Compatibility || ''))) {
      throw Error('Dolby Vision Profile 7 HDR10 base is not verified');
    }
    return 'dovi7_hdr10';
  }
  if (Number(d.dv_profile)===8 && Number(d.dv_bl_signal_compatibility_id)===4) throw Error('Dolby Vision Profile 8.4 HLG-base route is unverified');
  if (!isVerifiedHdr10CompatibleDv8(d, info)) throw Error('Dolby Vision profile or base layer is not verified for HDR10 conversion');
  return 'dovi81_hdr10';
};
const determineHdrRoute = (video, info, scan) => {
  if (!scan || !Number.isSafeInteger(scan.frames) || scan.frames < 1) throw Error('Decoded frame metadata unavailable');
  if (scan.interlaced) throw Error('Interlaced video is not supported');
  validateMediaInfoHdrColors(video, info);
  const infoText=mediaInfoHdrText(info), side=video.side_data_list || [];
  const strippedInfo=infoText.replace(/hdr10(?:\+|[ _-]*plus)|(?:smpte(?:\s*st)?\s*)?2094(?:[- ]?40|.{0,12}app.?4)|hdr.?vivid|cuva/gi,'');
  const nonDolbyDynamic=side.filter(s=>isNonDolbyDynamic(s.side_data_type));
  if (scan.otherDynamic || isNonDolbyDynamic(strippedInfo) || nonDolbyDynamic.some(s=>!isHdr10PlusSignal(s.side_data_type) && !isHdrVividSignal(s.side_data_type))) throw Error('Unsupported dynamic HDR metadata');
  const config=side.filter(s => /dovi configuration/i.test(String(s.side_data_type || '')));
  const saysDovi = /dolby vision|\bdovi\b/i.test(infoText) || scan.dovi > 0 || config.length > 0;
  const plusSignaled = isHdr10PlusSignal(infoText) || nonDolbyDynamic.some(s=>isHdr10PlusSignal(s.side_data_type));
  const vividSignaled = isHdrVividSignal(infoText) || nonDolbyDynamic.some(s=>isHdrVividSignal(s.side_data_type));
  if (scan.hdrVivid || vividSignaled) {
    if (saysDovi || scan.hdr10plus || plusSignaled) throw Error('Hybrid HDR Vivid dynamic metadata with Dolby Vision or HDR10+ is not verified');
    if (!isVerifiedHdrColorRange(video, info, true)) throw Error('HDR color range is not verified');
    if (!scan.hdrVivid) throw Error('HDR Vivid dynamic metadata is not verified in decoded frames');
    if (video.codec_name!=='hevc' || video.color_transfer!=='smpte2084' || video.color_primaries!=='bt2020' || video.color_space!=='bt2020nc') throw Error('HDR Vivid base layer color or codec is not verified');
    return 'hdrvivid_hdr10';
  }
  if (scan.hdr10plus || plusSignaled) {
    if (saysDovi) {
      if (!isVerifiedHdrColorRange(video, info, false)) throw Error('HDR color range is not verified as limited');
      const hybrid=preflightHybridHdr(video,info,scan.hdr10plus>0);
      if (!scan.hdr10plus) throw Error('HDR10+ signaling is not verified in decoded frames');
      if (hybrid==='dovi7_hdr10plus_candidate') return 'dovi7_hdr10plus_hdr10';
      if (hybrid!=='dovi81_hdr10plus_candidate') throw Error('Hybrid Dolby Vision and HDR10+ signaling is incomplete or unverified');
      return 'dovi81_hdr10plus_hdr10';
    }
    if (!isVerifiedHdrColorRange(video, info, true)) throw Error('HDR color range is not verified');
    if (!scan.hdr10plus) throw Error('HDR10+ signaling is not verified in decoded frames');
    if (video.codec_name!=='hevc' || video.color_transfer!=='smpte2084' || video.color_primaries!=='bt2020' || video.color_space!=='bt2020nc') throw Error('HDR10+ base layer color or codec is not verified');
    return 'hdr10plus_hdr10';
  }
  if (saysDovi) {
    if (config.length !== 1 || !scan.dovi) throw Error('Dolby Vision metadata is incomplete or conflicts with stream signaling');
    const d=config[0];
    if (Number(d.dv_profile)===5) {
      if (!isVerifiedDolbyProfile5Config(video,info,d)) throw Error('Dolby Vision Profile 5 configuration or color signaling is not verified');
      return 'dovi5_hdr10';
    }
    if (video.color_range !== 'tv') throw Error('HDR color range is not verified as limited');
    if (Number(d.dv_profile)===7) {
      if (video.codec_name!=='hevc' || Number(d.bl_present_flag)!==1 || Number(d.el_present_flag)!==1 || Number(d.rpu_present_flag)!==1 || Number(d.dv_bl_signal_compatibility_id)!==6 || !/\bhdr10\b/i.test(String(info?.HDR_Format_Compatibility || ''))) throw Error('Dolby Vision Profile 7 HDR10 base is not verified');
      if (video.color_transfer!=='smpte2084' || video.color_primaries!=='bt2020' || video.color_space!=='bt2020nc') throw Error('Dolby Vision Profile 7 HDR10 base-layer color metadata conflicts');
      return 'dovi7_hdr10';
    }
    if (Number(d.dv_profile)===8 && Number(d.dv_bl_signal_compatibility_id)===4 && video.codec_name==='hevc') {
      if (video.color_transfer!=='arib-std-b67' || video.color_primaries!=='bt2020' || video.color_space!=='bt2020nc') throw Error('Dolby Vision HLG base-layer color metadata conflicts');
      throw Error('Dolby Vision Profile 8.4 HLG-base route is unverified pending a genuine source sample');
    }
    if (!isVerifiedHdr10CompatibleDv8(d, info) || video.codec_name!=='hevc') throw Error('Dolby Vision profile or base layer is not verified for HDR10 conversion');
    if (video.color_transfer!=='smpte2084' || video.color_primaries!=='bt2020' || video.color_space!=='bt2020nc') throw Error('Dolby Vision HDR10 base-layer color metadata conflicts');
    return 'dovi81_hdr10';
  }
  if (video.color_transfer==='arib-std-b67' && video.color_primaries==='bt2020' && video.color_space==='bt2020nc') {
    if (!isVerifiedHdrColorRange(video, info, false)) throw Error('HDR color range is not verified as limited');
    const mediaInfoTransfer=normalizeColorToken(info?.transfer_characteristics ?? info?.transfer_characteristics_Original);
    if (/hlg/i.test(infoText) || (!infoText.trim() && ['hlg','aribstdb67'].includes(mediaInfoTransfer))) return 'hlg';
  }
  if (!isVerifiedHdrColorRange(video, info, true)) throw Error('HDR color range is not verified');
  if (video.color_transfer==='smpte2084' && video.color_primaries==='bt2020' && video.color_space==='bt2020nc') {
    const mediaInfoTransfer=normalizeColorToken(info?.transfer_characteristics ?? info?.transfer_characteristics_Original);
    if (/hdr10|2086/i.test(infoText) || (!infoText.trim() && ['pq','smptest2084','smpte2084'].includes(mediaInfoTransfer))) return 'hdr10';
  }
  throw Error('HDR color signaling is unsupported or ambiguous');
};

const mergeHdrMetadata = (video, frames, options={}) => {
  for (const item of [video,...frames]) for (const type of ['Mastering display metadata','Content light level metadata']) if ((item.side_data_list || []).filter(s=>s.side_data_type===type).length>1) throw Error(`Duplicate HDR metadata: ${type}`);
  const all=[...(video.side_data_list || []),...frames.flatMap(f=>f.side_data_list || [])];
  const get=type=>all.find(x=>x.side_data_type===type);
  const mastering=get('Mastering display metadata');
  let light=get('Content light level metadata');
  if ((!mastering && !options.allowMissingAll) || (!light && !options.allowMissingLight && !options.allowMissingAll)) throw Error('HDR10 mastering or light metadata is missing');
  if (!light && options.allowMissingLight) light={side_data_type:'Content light level metadata',max_content:0,max_average:0};
  return {...video,side_data_list:[mastering,light].filter(Boolean)};
};
const recordHdrFrame = (line, scan) => {
  const text=String(line);
  const len=text.length;
  const checkSideData=text.indexOf('side_data_type=')>=0;
  const checkColor=Boolean(scan.colorInfo);
  let isFrame=false, interlacedVal=null, tsRaw=null;
  let hasDovi=false, hasHdr10Plus=false, hasHdrVivid=false, hasOtherDynamic=false;
  let cTransfer, cPrimaries, cSpace, cRange;
  for (let segStart=0; segStart<=len; ) {
    let segEnd=text.indexOf('|', segStart);
    if (segEnd<0) segEnd=len;
    const eq=text.indexOf('=', segStart);
    if (eq<0 || eq>=segEnd) {
      if (segEnd-segStart===5 && text.slice(segStart, segEnd).toLowerCase()==='frame') isFrame=true;
    } else {
      const kLen=eq-segStart;
      if (kLen===16 && text.startsWith('interlaced_frame', segStart)) {
        isFrame=true;
        if (interlacedVal===null && segEnd-eq===2) {
          const ch=text.charCodeAt(eq+1);
          if (ch===48 || ch===49) interlacedVal=ch-48;
        }
      } else if (kLen===26 && text.startsWith('best_effort_timestamp_time', segStart)) {
        isFrame=true;
        if (tsRaw===null && segEnd>eq+1) tsRaw=text.slice(eq+1, segEnd);
      } else if (checkSideData && kLen>=14 && text.startsWith('side_data_type', eq-14)) {
        const val=text.slice(eq+1, segEnd);
        if (/^Dolby Vision (?:RPU Data|Metadata)/i.test(val)) hasDovi=true;
        if (/SMPTE\s*2094-40|HDR10(?:\+|[ _-]*plus)/i.test(val)) hasHdr10Plus=true;
        else if (isHdrVividSignal(val)) hasHdrVivid=true;
        else if (isNonDolbyDynamic(val)) hasOtherDynamic=true;
      } else if (checkColor && text.charCodeAt(segStart)===99) {
        if (cTransfer===undefined && kLen===14 && text.startsWith('color_transfer', segStart)) cTransfer=text.slice(eq+1, segEnd);
        else if (cPrimaries===undefined && kLen===15 && text.startsWith('color_primaries', segStart)) cPrimaries=text.slice(eq+1, segEnd);
        else if (cSpace===undefined && kLen===11 && text.startsWith('color_space', segStart)) cSpace=text.slice(eq+1, segEnd);
        else if (cRange===undefined && kLen===11 && text.startsWith('color_range', segStart)) cRange=text.slice(eq+1, segEnd);
      }
    }
    if (segEnd===len) break;
    segStart=segEnd+1;
  }
  if (!isFrame) return;
  scan.frames++;
  let frameTs=NaN;
  if (tsRaw!==null) {
    const trimmed=tsRaw.trim();
    const value=trimmed && trimmed!=='N/A' ? Number(trimmed) : NaN;
    if (Number.isFinite(value)) frameTs=value;
  }
  if (scan.timestamps) scan.timestamps.push(frameTs);
  if (interlacedVal===1) scan.interlaced++;
  if (hasDovi) scan.dovi++;
  if (hasHdr10Plus) scan.hdr10plus++;
  if (hasHdrVivid) scan.hdrVivid=(scan.hdrVivid || 0)+1;
  if (hasOtherDynamic) scan.otherDynamic++;
  if (scan.staticInfo) collectHdrFrameStatic(text, scan.staticInfo, scan.frames, frameTs);
  if (scan.colorInfo) {
    if (!scan.colorInfo.observed) scan.colorInfo.observed={};
    for (const [field, got] of [
      ['color_transfer', cTransfer],
      ['color_primaries', cPrimaries],
      ['color_space', cSpace],
      ['color_range', cRange]
    ]) {
      if (!got || got==='unknown' || got==='unspecified') continue;
      const wanted=scan.colorInfo.expected?.[field];
      if (scan.colorInfo.observed[field] && scan.colorInfo.observed[field]!==got) scan.colorInfo.conflict=true;
      else scan.colorInfo.observed[field]=got;
      if (wanted && wanted!=='unknown' && wanted!=='unspecified' && got!==wanted) scan.colorInfo.conflict=true;
    }
  }
};
const estimateVideoFrames = (video, fallbackDuration=0) => {
  const exact=Number(video?.nb_frames);
  if (Number.isSafeInteger(exact) && exact>0) return exact;
  const duration=Number(video?.duration || fallbackDuration);
  const [num,den]=String(video?.avg_frame_rate || video?.r_frame_rate || '').split('/').map(Number);
  const rate=Number.isFinite(num) && Number.isFinite(den) && den>0 ? num/den : NaN;
  const estimate=Math.round(duration*rate);
  return Number.isSafeInteger(estimate) && estimate>0 ? estimate : null;
};
const getDecodeThreadCount = () => {
  const raw=process.env.TDARR_DECODE_THREADS ?? process.env.TDARR_PRECHECK_THREADS;
  if(raw===undefined)return 4;
  const value=String(raw).trim();
  const threads=Number(value);
  if(!value||!Number.isSafeInteger(threads)||threads<1||threads>16) throw Error('TDARR_DECODE_THREADS must be an integer from 1 to 16');
  return threads;
};
const getFrameScanMode = () => {
  const raw=process.env.TDARR_FRAME_SCAN_MODE;
  if(raw===undefined)return 'sampled';
  const mode=String(raw).trim().toLowerCase();
  if(mode!=='full'&&mode!=='sampled') throw Error('TDARR_FRAME_SCAN_MODE must be "full" or "sampled"');
  return mode;
};
const resolveSourceFrameScanMode = (file, formatName, videoStream, configuredMode = getFrameScanMode()) => {
  if (configuredMode === 'full') return 'full';
  const pathText = String(file || '').trim();
  const formatText = String(formatName || '').trim();
  const codec = String(videoStream?.codec_name || '').trim().toLowerCase();
  const legacyExt = /\.(?:avi|asf|wmv|flv|mpg|mpeg|m2ts|ts|vob|rm|rmvb)$/i.test(pathText);
  const legacyFormat = /(?:^|,)(?:avi|asf|flv|mpeg|mpegts|mpegvideo|rm|svcd|vob)(?:$|,)/i.test(formatText);
  const legacyCodec = ['mpeg4', 'msmpeg4v1', 'msmpeg4v2', 'msmpeg4v3', 'wmv1', 'wmv2', 'wmv3', 'mpeg1video', 'mpeg2video'].includes(codec);
  if (legacyExt || legacyFormat || legacyCodec) return 'full';
  return configuredMode;
};
const shouldPreferRamCache = () => {
  const raw=process.env.TDARR_PREFER_RAM_CACHE;
  if(raw===undefined)return false;
  const val=String(raw).trim().toLowerCase();
  if(['1','true','yes','on'].includes(val))return true;
  if(['0','false','no','off'].includes(val))return false;
  throw Error('TDARR_PREFER_RAM_CACHE must be a boolean (1/0, true/false)');
};
const buildSampledReadIntervals = (duration) => {
  const dur=Number(duration);
  if(!Number.isFinite(dur)||dur<=30)return '0%+30';
  const p25=Math.floor(dur*0.25),p50=Math.floor(dur*0.5),p75=Math.floor(dur*0.75),tail=Math.max(0,Math.floor(dur-3));
  return `0%+2,${p25}%+2,${p50}%+2,${p75}%+2,${tail}%+3`;
};
const buildVideoPacketScanArguments = (file,index) => {
  return ['-v','error','-select_streams',String(index),'-show_packets','-show_entries','packet=pts_time,pos,dts_time','-of','compact=p=0:nk=0',file];
};
const readCompactLineField = (text,key) => {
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
const withDecoderThreads = (argv,threads=getDecodeThreadCount()) => {
  const value=Number(threads);
  if(!Number.isSafeInteger(value)||value<1||value>16) throw Error('Decoder thread count must be an integer from 1 to 16');
  const args=[...argv],inputIndex=args.indexOf('-i');
  if(inputIndex<0)throw Error('FFmpeg decoder thread helper requires an input argument (-i)');
  const existingIndex=args.lastIndexOf('-threads',inputIndex);
  if(existingIndex>=0) {
    if(existingIndex+1>=inputIndex)throw Error('FFmpeg decoder thread option is missing its value before the input');
    args[existingIndex+1]=String(value);
  }
  else args.splice(inputIndex,0,'-threads',String(value));
  return args;
};
const buildFrameScanArguments = (file,index,threads=getDecodeThreadCount(),readIntervals=null) => {
  const value=Number(threads);
  if(!Number.isSafeInteger(value)||value<1||value>16) throw Error('Frame scan thread count must be an integer from 1 to 16');
  const args=['-v','error','-threads',String(value),'-select_streams',String(index)];
  if(typeof readIntervals==='string'&&readIntervals.trim()) args.push('-read_intervals',readIntervals.trim());
  args.push('-show_frames','-show_entries','frame=best_effort_timestamp_time,pkt_pos,interlaced_frame,color_range,color_space,color_primaries,color_transfer:frame_side_data=side_data_type,red_x,red_y,green_x,green_y,blue_x,blue_y,white_point_x,white_point_y,min_luminance,max_luminance,max_content,max_average','-of','compact=p=1:nk=0',file);
  return args;
};
const inspectVideoPackets = async (ffprobe, file, index, options={}) => {
  let frames=0,fileBytes=0,lastPacketPosition=0,hasPacketPosition=false,maxTimestamp=0,hasTimestamp=false;
  const timestamps=options.timestamps ? [] : null;
  try { fileBytes=require('fs').statSync(file).size; } catch (_) {}
  const expectedFrames=Number(options.expectedFrames),expectedDuration=Number(options.expectedDuration);
  const onProgress=options.onProgress,assertUnchanged=options.assertUnchanged;
  const scanStartedAt=Date.now();
  let lastProgressAt=0,lastFpsSampleAt=scanStartedAt,lastFpsSampleFrames=0,lastFps=0;
  const update=(complete=false)=>{
    if(typeof assertUnchanged==='function')assertUnchanged();
    if(typeof onProgress!=='function')return;
    const now=Date.now(),elapsed=(now-lastFpsSampleAt)/1000;
    if(elapsed>=0.25){
      const delta=frames-lastFpsSampleFrames;
      if(delta>0)lastFps=delta/elapsed;
      lastFpsSampleAt=now;lastFpsSampleFrames=frames;
    }
    if(complete&&lastFps<=0){
      const totalElapsed=Math.max(0.001,(now-scanStartedAt)/1000);
      lastFps=frames/totalElapsed;
    }
    const hasFrameEstimate=Number.isSafeInteger(expectedFrames)&&expectedFrames>0;
    const positionRatio=hasPacketPosition&&fileBytes>0?lastPacketPosition/fileBytes:NaN;
    const timestampRatio=hasTimestamp&&expectedDuration>0?maxTimestamp/expectedDuration:NaN;
    const progressRatio=complete?1:hasFrameEstimate?frames/expectedFrames:Number.isFinite(positionRatio)?positionRatio:timestampRatio;
    try { const result=onProgress(frames,hasFrameEstimate?expectedFrames:0,complete,Math.round(lastFps*10)/10,progressRatio); if(result&&typeof result.catch==='function')result.catch(()=>{}); } catch (_) {}
  };
  update(false);
  const argv=buildVideoPacketScanArguments(file,index);
  let scannerDiagnostics='';
  await runTimelineProcess(ffprobe,argv,line=>{
    const text=String(line || '');
    const ptsRaw=readCompactLineField(text,'pts_time'),dtsRaw=readCompactLineField(text,'dts_time');
    if(ptsRaw===undefined&&dtsRaw===undefined)return;
    frames++;
    const posRaw=readCompactLineField(text,'pos');
    const position=posRaw!==undefined&&posRaw!=='N/A'&&posRaw!==''?Number(posRaw):NaN;
    if(Number.isFinite(position)&&position>=0){lastPacketPosition=Math.max(lastPacketPosition,position);hasPacketPosition=true;}
    const pts=ptsRaw!==undefined&&ptsRaw!=='N/A'&&ptsRaw!==''?Number(ptsRaw):NaN;
    if(timestamps)timestamps.push(pts);
    const ts=Number.isFinite(pts)?pts:(dtsRaw!==undefined&&dtsRaw!=='N/A'&&dtsRaw!==''?Number(dtsRaw):NaN);
    if(Number.isFinite(ts)){maxTimestamp=Math.max(maxTimestamp,ts);hasTimestamp=true;}
    const now=Date.now();
    if(frames===1||frames%1024===0||now-lastProgressAt>=1000){update(false);lastProgressAt=now;}
  },null,(diagnostic,streaming=false)=>{
    scannerDiagnostics=String(diagnostic || '');
    if(streaming&&options.failFast&&isVerificationInfrastructureDiagnostic(scannerDiagnostics))
      throw validationUnavailable(`Frame scanner could not complete: ${scannerDiagnostics.trim().slice(-800)}`);
    if(streaming&&options.failFast&&isKnownVideoCorruptionDiagnostic(scannerDiagnostics)){
      const prefix=options.scanRole==='source'?'[Source media corruption]':'[Candidate validation]';
      throw Error(`${prefix} ${scannerDiagnostics.trim().slice(-800)}`);
    }
  });
  if(isVerificationInfrastructureDiagnostic(scannerDiagnostics))throw validationUnavailable(`Frame scanner could not complete: ${scannerDiagnostics.trim().slice(-800)}`);
  if(isKnownVideoCorruptionDiagnostic(scannerDiagnostics)){
    const prefix=options.scanRole==='source'?'[Source media corruption]':'[Candidate validation]';
    throw Error(`${prefix} ${scannerDiagnostics.trim().slice(-800)}`);
  }
  if(!frames)throw validationUnavailable('Video packet timeline unavailable');
  if(timestamps&&timestamps.every(Number.isFinite))timestamps.sort((a,b)=>a-b);
  update(true);
  return {frames,timestamps:timestamps||undefined,duration:hasTimestamp?maxTimestamp:0};
};
const inspectVideoFrames = async (ffprobe, file, index, options={}) => {
  let scanMode=options.scanMode ?? getFrameScanMode();
  if(scanMode!=='full'&&scanMode!=='sampled') throw Error('TDARR_FRAME_SCAN_MODE must be "full" or "sampled"');
  const scan={frames:0,interlaced:0,dovi:0,hdr10plus:0,hdrVivid:0,otherDynamic:0};
  if (options.staticMetadata) {
    scan.staticInfo={mastering:null,light:null,conflict:false};
    if (options.allowIntroMasteringSplice) scan.staticInfo.allowIntroSplice=true;
  }
  if (options.timestamps && scanMode==='full') scan.timestamps=[];
  if (options.expectedColor) scan.colorInfo={expected:options.expectedColor,conflict:false};
  const expectedFrames=Number(options.expectedFrames),onProgress=options.onProgress;
  const expectedDuration=Number(options.expectedDuration),assertUnchanged=options.assertUnchanged;
  let packetScan=null;
  if (scanMode==='sampled') {
    packetScan=await inspectVideoPackets(ffprobe,file,index,{
      timestamps:Boolean(options.timestamps),
      expectedFrames,
      expectedDuration,
      scanRole:options.scanRole,
      failFast:options.failFast,
      assertUnchanged,
      onProgress:typeof onProgress==='function' ? (frames,total,complete,fps,ratio)=>{
        const scaledRatio=Number.isFinite(ratio)?Math.min(0.6,Math.max(0,ratio*0.6)):0;
        onProgress(frames,total,false,fps,scaledRatio);
      } : undefined
    });
    if (options.timestamps && (!Array.isArray(packetScan.timestamps) || packetScan.timestamps.some(t => !Number.isFinite(t)))) {
      scanMode='full';
      packetScan=null;
      scan.timestamps=[];
    }
  }
  let fileBytes=0,lastPacketPosition=0,hasPacketPosition=false,lastTimestamp=0;
  try { fileBytes=require('fs').statSync(file).size; } catch (_) {}
  const scanStartedAt=Date.now();
  let lastProgressAt=0,lastFpsSampleAt=scanStartedAt,lastFpsSampleFrames=0,lastFps=0;
  const update=(complete=false)=>{
    if(typeof assertUnchanged==='function')assertUnchanged();
    if (typeof onProgress!=='function') return;
    const now=Date.now(),elapsed=(now-lastFpsSampleAt)/1000;
    if(elapsed>=0.25){
      const delta=scan.frames-lastFpsSampleFrames;
      if(delta>0)lastFps=delta/elapsed;
      lastFpsSampleAt=now;
      lastFpsSampleFrames=scan.frames;
    }
    if(complete&&lastFps<=0){
      const totalElapsed=Math.max(0.001,(now-scanStartedAt)/1000);
      lastFps=scan.frames/totalElapsed;
    }
    const hasFrameEstimate=Number.isSafeInteger(expectedFrames)&&expectedFrames>0;
    const positionRatio=hasPacketPosition&&fileBytes>0?lastPacketPosition/fileBytes:NaN;
    const timestampRatio=Number.isFinite(lastTimestamp)&&expectedDuration>0?lastTimestamp/expectedDuration:NaN;
    const rawRatio=complete?1:hasFrameEstimate?scan.frames/expectedFrames:Number.isFinite(positionRatio)?positionRatio:timestampRatio;
    const progressRatio=scanMode==='sampled'?(complete?1:0.6+0.4*Math.min(1,Math.max(0,Number.isFinite(rawRatio)?rawRatio:0))):rawRatio;
    try { const result=onProgress(scan.frames,hasFrameEstimate?expectedFrames:0,complete,Math.round(lastFps*10)/10,progressRatio); if (result && typeof result.catch==='function') result.catch(()=>{}); } catch (_) {}
  };
  const failOnKnownFrameMismatch=()=>{
    if (!options.failFast) return;
    if (scan.interlaced) throw Error('Interlaced video frames are unsupported');
    if (scan.colorInfo?.conflict) throw Error('Video frame color signaling conflicts with the stream');
    if (scan.staticInfo?.incomplete) throw Error('Static HDR metadata is incomplete in decoded frames');
    if (scan.staticInfo?.conflict) throw Error('Conflicting or changing static HDR metadata in decoded frames');
    if (scan.otherDynamic) throw Error('Unsupported dynamic HDR metadata detected in decoded frames');
    if (options.rejectDolbyVision && scan.dovi) throw Error('Dolby Vision metadata is not allowed in this output');
    if (options.rejectHdr10Plus && scan.hdr10plus) throw Error('HDR10+ metadata is not allowed in this output');
    if (options.rejectHdrVivid && scan.hdrVivid) throw Error('HDR Vivid metadata is not allowed in this output');
    if (options.sourceBasic==='sdr') validateSdrFrameSignaling(options.sourceBasic,scan,options.expectedColor);
  };
  update(false);
  const effectiveDuration=Number.isFinite(expectedDuration)&&expectedDuration>0?expectedDuration:(packetScan?.duration || 0);
  if (scan.staticInfo && options.allowIntroMasteringSplice && Number.isFinite(effectiveDuration) && effectiveDuration>0) {
    scan.staticInfo.expectedDuration=effectiveDuration;
  }
  const readIntervals=scanMode==='sampled'?buildSampledReadIntervals(effectiveDuration):null;
  const argv=buildFrameScanArguments(file,index,options.threads ?? getDecodeThreadCount(),readIntervals);
  const isSampledSeekRetryableError=err=>{
    if(scanMode!=='sampled')return false;
    const detail=String(err?.processFailure?.diagnostic || err?.message || err || '');
    if(isVerificationInfrastructureDiagnostic(detail) || err?.validation?.code==='measurement_unavailable' || err?.code || err?.processFailure?.infrastructure || err?.processFailure?.timedOut)return false;
    return isKnownVideoCorruptionDiagnostic(detail) || Boolean(err?.processFailure && err.processFailure.status!==0 && err.processFailure.status!==null);
  };
  let scannerDiagnostics='';
  try {
    await runTimelineProcess(ffprobe, argv, line=>{
      recordHdrFrame(line,scan);
      failOnKnownFrameMismatch();
      const text=String(line);
      const posRaw=readCompactLineField(text,'pkt_pos');
      const position=posRaw!==undefined&&posRaw!=='N/A'&&posRaw!==''?Number(posRaw):NaN;
      if(Number.isFinite(position)&&position>=0){lastPacketPosition=Math.max(lastPacketPosition,position);hasPacketPosition=true;}
      let timestamp=NaN;
      if(scan.timestamps){
        if(scan.timestamps.length)timestamp=scan.timestamps[scan.timestamps.length-1];
      }else{
        const tsRaw=readCompactLineField(text,'best_effort_timestamp_time');
        timestamp=tsRaw!==undefined&&tsRaw!=='N/A'&&tsRaw!==''?Number(tsRaw):NaN;
      }
      if(Number.isFinite(timestamp))lastTimestamp=Math.max(lastTimestamp,timestamp);
      const now=Date.now();
      if (scan.frames===1 || scan.frames%256===0 || now-lastProgressAt>=1000) { update(false); lastProgressAt=now; }
    }, null, (diagnostic,streaming=false)=>{
      scannerDiagnostics=String(diagnostic || '');
      if(streaming && options.failFast && isVerificationInfrastructureDiagnostic(scannerDiagnostics))
        throw validationUnavailable(`Frame scanner could not complete: ${scannerDiagnostics.trim().slice(-800)}`);
      if(streaming && options.failFast && isKnownVideoCorruptionDiagnostic(scannerDiagnostics)) {
        const prefix=options.scanRole==='source'?'[Source media corruption]':'[Candidate validation]';
        throw Error(`${prefix} ${scannerDiagnostics.trim().slice(-800)}`);
      }
    });
    if(isVerificationInfrastructureDiagnostic(scannerDiagnostics))throw validationUnavailable(`Frame scanner could not complete: ${scannerDiagnostics.trim().slice(-800)}`);
    if (isKnownVideoCorruptionDiagnostic(scannerDiagnostics)) {
      const prefix=options.scanRole==='source'?'[Source media corruption]':'[Candidate validation]';
      throw Error(`${prefix} ${scannerDiagnostics.trim().slice(-800)}`);
    }
  } catch(scanErr) {
    if(isSampledSeekRetryableError(scanErr)){
      if(typeof options.onFallback==='function'){try{options.onFallback(scanErr);}catch(_){}}
      return await inspectVideoFrames(ffprobe,file,index,{...options,scanMode:'full'});
    }
    throw scanErr;
  }
  if (!scan.frames) throw validationUnavailable('Decoded frame metadata unavailable');
  if (scan.staticInfo?.introSplice && !scan.staticInfo.conflict) {
    const splice=scan.staticInfo.introSplice;
    const postSpliceFrames=scan.frames-splice.introFrames;
    const totalFramesForSplice=scanMode==='sampled'?packetScan.frames:scan.frames;
    const totalPostSplice=totalFramesForSplice-splice.introFrames;
    const ratioOk=totalFramesForSplice>=1000 ? (splice.introFrames/totalFramesForSplice)<=0.01 : totalPostSplice>=splice.introFrames*3;
    if (!(splice.introFrames>=1 && splice.mainFrames>=1 && postSpliceFrames>=splice.introFrames*3 && ratioOk)) {
      scan.staticInfo.conflict=true;
      if (options.failFast) throw Error('Conflicting or changing static HDR metadata in decoded frames');
    } else {
      splice.postSpliceFrames=totalPostSplice;
    }
  }
  if (scan.staticInfo?.outroSplice && !scan.staticInfo.conflict) {
    const outro=scan.staticInfo.outroSplice;
    const totalDuration=Math.max(effectiveDuration || 0, Number.isFinite(lastTimestamp) ? lastTimestamp : 0);
    const maxOutroSec=totalDuration>=60 ? Math.min(30.0,totalDuration*0.005) : 5.0;
    if (scanMode==='sampled') {
      const boundaryTs=Math.max(0,Math.floor(totalDuration-maxOutroSec));
      if (!(totalDuration>=60 && boundaryTs>0 && outro.outroStartTs!==null && outro.outroStartTs>=boundaryTs && scan.staticInfo.mastering)) {
        scan.staticInfo.conflict=true;
      } else {
        const boundaryScan={frames:0,interlaced:0,dovi:0,hdr10plus:0,hdrVivid:0,otherDynamic:0,staticInfo:{mastering:null,light:null,conflict:false}};
        const boundaryArgs=buildFrameScanArguments(file,index,options.threads ?? getDecodeThreadCount(),`${boundaryTs}%+#3`);
        await runTimelineProcess(ffprobe,boundaryArgs,line=>{
          recordHdrFrame(line,boundaryScan);
        });
        if (!(boundaryScan.frames>=1 && !boundaryScan.staticInfo.conflict && boundaryScan.staticInfo.mastering && sameHdrSideData(boundaryScan.staticInfo.mastering,scan.staticInfo.mastering,hdrMasterFields))) {
          scan.staticInfo.conflict=true;
        } else {
          outro.verifiedBoundaryTs=boundaryTs;
          outro.outroDurationSec=Number(Math.max(0,totalDuration-outro.outroStartTs).toFixed(3));
          outro.totalDurationSec=Number(totalDuration.toFixed(3));
          outro.totalFrames=packetScan.frames;
        }
      }
    } else {
      const totalFrames=scan.frames;
      const outroDurationSec=outro.outroStartTs!==null && totalDuration>0 ? Math.max(0,totalDuration-outro.outroStartTs) : null;
      const ratioOk=totalFrames>=1000 ? (outro.outroFrames/totalFrames)<=0.005 : outro.mainFramesBeforeOutro>=outro.outroFrames*3;
      const durOk=outroDurationSec===null || (outroDurationSec>=0 && outroDurationSec<=maxOutroSec+0.5);
      const framesOk=outro.outroFrames>=1 && outro.outroFrames<=900 && outro.mainFramesBeforeOutro>=outro.outroFrames*3 && ratioOk && durOk;
      if (!framesOk) {
        scan.staticInfo.conflict=true;
      } else {
        outro.outroDurationSec=outroDurationSec!==null ? Number(outroDurationSec.toFixed(3)) : null;
        outro.totalDurationSec=totalDuration>0 ? Number(totalDuration.toFixed(3)) : null;
        outro.totalFrames=totalFrames;
      }
    }
    if (scan.staticInfo.conflict && options.failFast) throw Error('Conflicting or changing static HDR metadata in decoded frames');
  }
  if (scan.staticInfo) {
    delete scan.staticInfo.allowIntroSplice;
    delete scan.staticInfo.expectedDuration;
    delete scan.staticInfo.firstFrameTs;
    delete scan.staticInfo.masteringFrames;
    delete scan.staticInfo.lightFrames;
    delete scan.staticInfo.initialLight;
    delete scan.staticInfo.lastLight;
  }
  if (scanMode==='sampled') {
    scan.sampledFrames=scan.frames;
    scan.frames=packetScan.frames;
    scan.scanMode='sampled';
    if (options.timestamps) scan.timestamps=packetScan.timestamps;
  }
  update(true);
  return scan;
};
const parseDolbyLevel6 = (rpu) => {
  const blocks=[...(rpu?.vdr_dm_data?.cmv29_metadata?.ext_metadata_blocks || []),...(rpu?.vdr_dm_data?.cmv40_metadata?.ext_metadata_blocks || [])];
  const levels=blocks.filter(b=>b && b.Level6).map(b=>b.Level6);
  if (levels.length !== 1) throw Error('Dolby Level 6 mastering metadata unavailable or ambiguous');
  const l=levels[0], max=Number(l.max_content_light_level), avg=Number(l.max_frame_average_light_level), masterMax=Number(l.max_display_mastering_luminance), masterMin=Number(l.min_display_mastering_luminance);
  const unknownLight=max===0 && avg===0;
  const validLight=max>=1 && max<=65535 && avg>=1 && avg<=max;
  if (![max,avg,masterMax,masterMin].every(Number.isInteger) || (!unknownLight && !validLight) || masterMax<1 || masterMax>65535 || masterMin<0 || masterMin>65535) throw Error('Dolby Level 6 light metadata is invalid');
  return {max_content:max,max_average:avg,max_luminance:masterMax,min_luminance:masterMin/10000};
};
const readHdrFrames = (ffprobe, file, index) => {
  const raw=execFileSync(ffprobe,['-v','error','-threads',String(getDecodeThreadCount()),'-select_streams',String(index),'-read_intervals','%+1','-show_frames','-show_entries','frame=side_data_list','-of','json',file],{encoding:'utf8',timeout:120000,maxBuffer:32*1024*1024});
  const frames=JSON.parse(raw).frames;
  if (!Array.isArray(frames) || !frames.length) throw Error('HDR source frame metadata unavailable');
  return frames;
};
const summarizeLevel6Rows = (rows, expectedFrames, includeCount=false) => {
  const header='frame,max_display_mastering_luminance,min_display_mastering_luminance,max_content_light_level,max_frame_average_light_level';
  if (!Array.isArray(rows) || rows[0]?.trim() !== header || (expectedFrames!==null && (!Number.isSafeInteger(expectedFrames) || expectedFrames < 1))) throw Error('Dolby Level 6 export is invalid');
  let first=null,count=0;
  for (const line of rows.slice(1)) {
    if (!line.trim()) continue;
    const fields=line.trim().split(',');
    if (fields.length!==5 || fields.some(x=>!/^\d+$/.test(x)) || Number(fields[0])!==count) throw Error('Dolby Level 6 export is incomplete');
    const value=parseDolbyLevel6({vdr_dm_data:{cmv29_metadata:{ext_metadata_blocks:[{Level6:{max_display_mastering_luminance:Number(fields[1]),min_display_mastering_luminance:Number(fields[2]),max_content_light_level:Number(fields[3]),max_frame_average_light_level:Number(fields[4])}}]}}});
    if (first && JSON.stringify(first)!==JSON.stringify(value)) throw Error('Dolby Level 6 changes during the source');
    if (!first) first=value;
    count++;
  }
  if (!first || count<1 || (expectedFrames!==null && count!==expectedFrames)) throw Error(`Dolby Level 6 frame count mismatch (${count} / ${expectedFrames})`);
  return includeCount ? {value:first,frames:count} : first;
};
const reconcileDolbyLevel6FrameCount = (route, level6Frames, scanFrames) => {
  if (level6Frames === scanFrames) return {warning: null};
  const missing = scanFrames - level6Frames;
  // DV7/8.1 discards the RPU/EL and uses uniform Level 6 only as static HDR10 fallback; tolerate 1-2 missing RPU frames on full-length streams.
  if (route !== 'dovi5_hdr10' && missing >= 1 && missing <= 2 && scanFrames >= 100 && level6Frames >= 1) {
    return {warning: `[HDR warning] Dolby Level 6 metadata missing on ${missing} of ${scanFrames} frame(s); all ${level6Frames} present frames are uniform.`};
  }
  throw Error(`Dolby Level 6 frame count mismatch (${level6Frames} / ${scanFrames})`);
};
// Verified Dolby Vision Level 9 source_primary_index chromaticity coordinates (1/50000 units).
const DOLBY_LEVEL9_PRIMARIES = {
  0: {r:[34000,16000],g:[13250,34500],b:[7500,3000],wp:[15635,16450]}, // DCI-P3 D65 (Display P3)
  2: {r:[35400,14600],g:[8500,39850],b:[6550,2300],wp:[15635,16450]},  // BT.2020
  5: {r:[34000,16000],g:[13250,34500],b:[7500,3000],wp:[15700,17550]}   // DCI-P3
};
const parseDolbyLevel9 = (row) => {
  const fields=typeof row==='string' ? row.trim().split(',') : Array.isArray(row) ? row : null;
  if (!fields || fields.length<3 || !fields.slice(0,3).every(x=>/^\d+$/.test(String(x).trim()))) throw Error('Dolby Level 9 export is invalid');
  const length=Number(fields[1]), index=Number(fields[2]);
  if (![1,17].includes(length) || !Number.isInteger(index) || index<0 || index>255) throw Error('Dolby Level 9 metadata is invalid');
  return {length,source_primary_index:index};
};
const summarizeLevel9Rows = (rows, expectedFrames=null) => {
  const header='frame,length,source_primary_index';
  const head=Array.isArray(rows) ? String(rows[0] || '').trim() : '';
  if (!head || (head!==header && !head.startsWith(`${header},`))) throw Error('Dolby Level 9 export is invalid');
  if (expectedFrames!==null && (!Number.isSafeInteger(expectedFrames) || expectedFrames<1)) throw Error('Dolby Level 9 export is invalid');
  let first=null,count=0;
  for (const line of rows.slice(1)) {
    if (!line.trim()) continue;
    const fields=line.trim().split(',');
    if (fields.length<3 || !/^\d+$/.test(fields[0]) || Number(fields[0])!==count) throw Error('Dolby Level 9 export is incomplete');
    const value=parseDolbyLevel9(fields);
    if (first && first.source_primary_index!==value.source_primary_index) throw Error('Dolby Level 9 changes during the source');
    if (!first) first={source_primary_index:value.source_primary_index};
    count++;
  }
  if (!first) return null;
  if (expectedFrames!==null && count!==expectedFrames) throw Error(`Dolby Level 9 frame count mismatch (${count} / ${expectedFrames})`);
  return {...first,frames:count};
};
const formatMasteringDisplayArg = (primaries, minLuminance, maxLuminance) => {
  const maxRaw=Math.round(Number(maxLuminance)*10000), minRaw=Math.round(Number(minLuminance)*10000);
  if (!primaries || !Number.isFinite(maxRaw) || !Number.isFinite(minRaw) || maxRaw<1 || minRaw<0) throw Error('Mastering display parameters are invalid');
  return `G(${primaries.g[0]},${primaries.g[1]})B(${primaries.b[0]},${primaries.b[1]})R(${primaries.r[0]},${primaries.r[1]})WP(${primaries.wp[0]},${primaries.wp[1]})L(${maxRaw},${minRaw})`;
};
const buildDovi5HdrTarget = (level6, level9=null) => {
  if (!level6 || !Number.isFinite(level6.max_luminance) || !Number.isFinite(level6.min_luminance)) throw Error('Dolby Level 6 mastering metadata unavailable');
  const side=[];
  let masteringDisplayArg=null,contentLightArg=null;
  if (level9) {
    const idx=Number(level9.source_primary_index);
    const primaries=DOLBY_LEVEL9_PRIMARIES[idx];
    if (!primaries) throw Error(`Unsupported Dolby Level 9 source_primary_index: ${idx}`);
    const maxRaw=Math.round(Number(level6.max_luminance)*10000), minRaw=Math.round(Number(level6.min_luminance)*10000);
    masteringDisplayArg=formatMasteringDisplayArg(primaries,level6.min_luminance,level6.max_luminance);
    side.push({
      side_data_type:'Mastering display metadata',
      red_x:`${primaries.r[0]}/50000`,red_y:`${primaries.r[1]}/50000`,
      green_x:`${primaries.g[0]}/50000`,green_y:`${primaries.g[1]}/50000`,
      blue_x:`${primaries.b[0]}/50000`,blue_y:`${primaries.b[1]}/50000`,
      white_point_x:`${primaries.wp[0]}/50000`,white_point_y:`${primaries.wp[1]}/50000`,
      min_luminance:`${minRaw}/10000`,max_luminance:`${maxRaw}/10000`
    });
  }
  const max=Number(level6.max_content), avg=Number(level6.max_average);
  if (Number.isInteger(max) && max>0 && max<=65535 && Number.isInteger(avg) && avg>0 && avg<=max) {
    contentLightArg=`${max},${avg}`;
    side.push({side_data_type:'Content light level metadata',max_content:max,max_average:avg});
  }
  return {
    targetVideo:{codec_name:'av1',color_transfer:'smpte2084',color_primaries:'bt2020',color_space:'bt2020nc',color_range:'tv',side_data_list:side},
    masteringDisplayArg,
    contentLightArg
  };
};
/** Extract Dolby Vision RPU Level 6 (and optional Level 9) metadata asynchronously with live progress heartbeats. */
const extractDolbyLevel6 = async (ffmpeg, file, index, expectedFrames, includeCount=false, includeLevel9=false, options={}) => {
  const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'tdarr-dovi-'));
  const onProgress=typeof options?.onProgress==='function'?options.onProgress:null;
  const expectedDuration=Number(options?.expectedDuration||0);
  const heartbeatMs=Number.isFinite(options?.heartbeatIntervalMs)&&options.heartbeatIntervalMs>0?options.heartbeatIntervalMs:10000;
  let lastRatio=0,lastFrames=0,lastFps=0,lastStage='extract',heartbeatTimer=null;
  const emitProgress=(ratio,stage=lastStage,frames=lastFrames,fps=lastFps)=>{
    if(!onProgress)return;
    const bounded=Math.max(lastRatio,Math.min(1,Number.isFinite(ratio)?ratio:lastRatio));
    lastRatio=bounded;
    lastStage=stage;
    onProgress({frames,fps,ratio:bounded,stage});
  };
  try {
    const rpu=path.join(dir,'rpu.bin'), csv=path.join(dir,'level6.csv'), csv9=path.join(dir,'level9.csv');
    const sourceArgs=onProgress
      ? ['-v','error','-xerror','-progress','pipe:3','-nostats','-fflags','+genpts+igndts','-i',file,'-map',`0:${index}`,'-c:v','copy','-bsf:v','hevc_mp4toannexb','-f','hevc','-']
      : ['-v','error','-xerror','-fflags','+genpts+igndts','-i',file,'-map',`0:${index}`,'-c:v','copy','-bsf:v','hevc_mp4toannexb','-f','hevc','-'];
    const sourceStdio=onProgress?['ignore','pipe','pipe','pipe']:['ignore','pipe','pipe'];
    const source=timelineSpawn(ffmpeg,sourceArgs,{stdio:sourceStdio});
    const extract=timelineSpawn('dovi_tool',['extract-rpu','-','-o',rpu],{stdio:['pipe','ignore','pipe']});
    let sourceErr='',extractErr='',progBuf='';
    source.stderr.on('data',x=>sourceErr=(sourceErr+x.toString()).slice(-8192));
    extract.stderr.on('data',x=>extractErr=(extractErr+x.toString()).slice(-8192));
    if(onProgress && source.stdio && source.stdio[3]){
      source.stdio[3].setEncoding('utf8');
      source.stdio[3].on('data',chunk=>{
        progBuf+=chunk;
        const lines=progBuf.split(/\r?\n/);
        progBuf=lines.pop()||'';
        for(const raw of lines){
          const line=raw.trim();
          const mFrame=/^frame=(\d+)$/.exec(line);
          if(mFrame)lastFrames=Number(mFrame[1]);
          const mFps=/^fps=([0-9.]+)$/.exec(line);
          if(mFps)lastFps=Number(mFps[1]);
          const mTime=/^out_time_us=(\d+)$/.exec(line);
          let timeRatio=0;
          if(mTime && expectedDuration>0)timeRatio=Number(mTime[1])/(expectedDuration*1e6);
          const frameRatio=(expectedFrames>0 && lastFrames>0)?lastFrames/expectedFrames:0;
          const best=Math.max(frameRatio,timeRatio);
          if(line==='progress=continue' || line==='progress=end'){
            const r=best>0?Math.min(0.92,best*0.92):Math.min(0.9,lastRatio+0.01);
            emitProgress(r,'extract',lastFrames,lastFps);
          }
        }
      });
    }
    if(onProgress){
      emitProgress(0.01,'extract',0,0);
      heartbeatTimer=setInterval(()=>{
        if(lastStage==='extract'){
          emitProgress(Math.min(0.9,lastRatio+0.01),'extract',lastFrames,lastFps);
        } else if(lastStage==='export'){
          emitProgress(Math.min(0.99,Math.max(0.92,lastRatio+0.01)),'export',lastFrames,lastFps);
        }
      },heartbeatMs);
      if(heartbeatTimer.unref)heartbeatTimer.unref();
    }
    const closed = (proc,getError,label) => new Promise((resolve,reject)=>{
      proc.on('error',reject);
      proc.on('close',(status,signal)=>status===0?resolve():reject(Error(`${label} (${status ?? signal}): ${getError().slice(-500)}`)));
    });
    const timer=setTimeout(()=>{source.kill('SIGKILL');extract.kill('SIGKILL');},12*60*60*1000);
    if (timer.unref) timer.unref();
    try {
      await Promise.all([closed(source,()=>sourceErr,'Dolby extraction failed'),closed(extract,()=>extractErr,'Dolby extraction failed'),require('stream/promises').pipeline(source.stdout,extract.stdin)]);
    } catch (e) {source.kill('SIGKILL');extract.kill('SIGKILL');throw e;}
    finally {clearTimeout(timer);}
    emitProgress(Math.max(lastRatio,0.92),'export',lastFrames,lastFps);
    const levelsSpec=includeLevel9 ? `level6=${csv},level9=${csv9}` : `level6=${csv}`;
    const exportProc=timelineSpawn('dovi_tool',['export','-i',rpu,'--levels',levelsSpec,'--levels-format','csv'],{stdio:['ignore','pipe','pipe']});
    let exportErr='';
    exportProc.stderr.on('data',x=>exportErr=(exportErr+x.toString()).slice(-8192));
    const exportTimer=setTimeout(()=>exportProc.kill('SIGKILL'),12*60*60*1000);
    if(exportTimer.unref)exportTimer.unref();
    try {
      await closed(exportProc,()=>exportErr,'Dolby export failed');
    } finally {
      clearTimeout(exportTimer);
    }
    if (fs.statSync(csv).size>128*1024*1024) throw Error('Dolby Level 6 export exceeds safety limit');
    const l6=summarizeLevel6Rows(fs.readFileSync(csv,'utf8').split(/\r?\n/),expectedFrames,includeCount || includeLevel9);
    let level9=null;
    if (includeLevel9 && fs.existsSync(csv9)) {
      if (fs.statSync(csv9).size>128*1024*1024) throw Error('Dolby Level 9 export exceeds safety limit');
      const l9Raw=fs.readFileSync(csv9,'utf8').trim();
      if (l9Raw) level9=summarizeLevel9Rows(l9Raw.split(/\r?\n/),expectedFrames ?? l6.frames);
    }
    emitProgress(1,'complete',includeCount||includeLevel9?l6.frames:(expectedFrames||lastFrames),lastFps);
    if (!includeLevel9) return l6;
    return {...l6,level6:l6.value,level9};
  } finally {
    if(heartbeatTimer)clearInterval(heartbeatTimer);
    fs.rmSync(dir,{recursive:true,force:true});
  }
};
const extractDolbyProfile5HdrMetadata = (ffmpeg, file, index, expectedFrames=null, options={}) =>
  extractDolbyLevel6(ffmpeg,file,index,expectedFrames,true,true,options);

const rationalValue = (x) => {
  const parts=String(x).split('/'), n=Number(parts[0]), d=parts.length===2?Number(parts[1]):1;
  return parts.length<=2 && Number.isFinite(n) && Number.isFinite(d) && d!==0 ? n/d : NaN;
};
const resolveHdrLight = async (metadata, route, getLevel6) => {
  const mastering=metadata.side_data_list.find(x=>x.side_data_type==='Mastering display metadata');
  const light=metadata.side_data_list.find(x=>x.side_data_type==='Content light level metadata');
  let max=Number(light?.max_content), avg=Number(light?.max_average), override=null;
  if (!(Number.isInteger(max) && max>0 && max<=65535 && Number.isInteger(avg) && avg>0 && avg<=max)) {
    const unknownPair=light && Number(light.max_content)===0 && Number(light.max_average)===0;
    if (light && !unknownPair) throw Error('HDR10 content-light metadata is invalid');
    if (route==='hdr10' || route==='hdr10plus_hdr10' || route==='hdrvivid_hdr10') {
      return {metadata:{...metadata,side_data_list:(metadata.side_data_list || []).filter(x=>x.side_data_type!=='Content light level metadata')},override:null};
    }
    if (!['dovi81_hdr10','dovi7_hdr10','dovi81_hdr10plus_hdr10','dovi7_hdr10plus_hdr10'].includes(route)) throw Error('HDR10 light metadata is absent or unspecified');
    const sourceMax=rationalValue(mastering?.max_luminance), sourceMin=rationalValue(mastering?.min_luminance);
    if (!Number.isFinite(sourceMax) || !Number.isFinite(sourceMin)) throw Error('HDR10 mastering metadata is missing or invalid');
    const l6=await getLevel6();
    if (l6.max_content===0 && l6.max_average===0) {
      return {metadata:{...metadata,side_data_list:(metadata.side_data_list || []).filter(x=>x.side_data_type!=='Content light level metadata')},override:null};
    }
    if (Math.abs(sourceMax-l6.max_luminance)>0.1 || Math.abs(sourceMin-l6.min_luminance)>0.0001) {
      const omittedCll=` (ignored Dolby Level 6 CLL ${l6.max_content},${l6.max_average})`;
      const warning=`Dolby Level 6 mastering luminance (${l6.min_luminance}-${l6.max_luminance} cd/m^2) conflicts with verified HDR10 base (${sourceMin}-${sourceMax} cd/m^2)${omittedCll}; encoding HDR10 base without content-light metadata.`;
      return {metadata:{...metadata,side_data_list:[mastering].filter(Boolean)},override:null,warning};
    }
    max=l6.max_content;avg=l6.max_average;override=`${max},${avg}`;
  }
  const resolved={...metadata,side_data_list:[mastering,{side_data_type:'Content light level metadata',max_content:max,max_average:avg}].filter(Boolean)};
  validateHdr10(resolved,resolved);
  return {metadata:resolved,override};
};

const hdrMasterFields=['red_x','red_y','green_x','green_y','blue_x','blue_y','white_point_x','white_point_y','min_luminance','max_luminance'];
const sameHdrSideData = (a,b,fields) => fields.every(field => {
  const x=rationalValue(a?.[field]),y=rationalValue(b?.[field]);
  const tolerance=field==='max_luminance'?0.1:field.startsWith('max_')?0:0.0001;
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x-y)<=tolerance;
});
const mediaInfoHdrNumber = value => {
  const match=String(value ?? '').trim().match(/^(\d+(?:\.\d+)?)(?:\s*cd\/m2)?$/i);
  return match ? Number(match[1]) : NaN;
};
const mediaInfoMasteringMetadata = info => {
  if (String(info?.HDR_Format || '').trim()!=='SMPTE ST 2086'
      || String(info?.HDR_Format_Compatibility || '').trim()!=='HDR10'
      || String(info?.MasteringDisplay_ColorPrimaries_Source || '').trim().toLowerCase()!=='stream'
      || String(info?.MasteringDisplay_Luminance_Source || '').trim().toLowerCase()!=='stream') return null;
  const primaries={
    'display p3':{red_x:'0.6800',red_y:'0.3200',green_x:'0.2650',green_y:'0.6900',blue_x:'0.1500',blue_y:'0.0600',white_point_x:'0.3127',white_point_y:'0.3290'},
    'dci p3':{red_x:'0.6800',red_y:'0.3200',green_x:'0.2650',green_y:'0.6900',blue_x:'0.1500',blue_y:'0.0600',white_point_x:'0.3140',white_point_y:'0.3510'},
    'bt.2020':{red_x:'0.7080',red_y:'0.2920',green_x:'0.1700',green_y:'0.7970',blue_x:'0.1310',blue_y:'0.0460',white_point_x:'0.3127',white_point_y:'0.3290'}
  }[String(info?.MasteringDisplay_ColorPrimaries || '').trim().toLowerCase()];
  if (!primaries) return null;
  const luminance=String(info?.MasteringDisplay_Luminance || '').trim().match(/^min:\s*(\d+(?:\.\d+)?)\s*cd\/m2\s*,\s*max:\s*(\d+(?:\.\d+)?)\s*cd\/m2$/i);
  if (!luminance) return null;
  const min=Number(luminance[1]),max=Number(luminance[2]);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min<0 || max<=0 || min>max) return null;
  return {side_data_type:'Mastering display metadata',...primaries,min_luminance:String(min),max_luminance:String(max)};
};
const mediaInfoContentLightMetadata = info => {
  if (String(info?.HDR_Format || '').trim()!=='SMPTE ST 2086'
      || String(info?.HDR_Format_Compatibility || '').trim()!=='HDR10'
      || String(info?.MaxCLL_Source || '').trim().toLowerCase()!=='stream'
      || String(info?.MaxFALL_Source || '').trim().toLowerCase()!=='stream') return null;
  const max=mediaInfoHdrNumber(info?.MaxCLL),avg=mediaInfoHdrNumber(info?.MaxFALL);
  if (!Number.isInteger(max) || !Number.isInteger(avg) || max<1 || max>65535 || avg<1 || avg>max) return null;
  return {side_data_type:'Content light level metadata',max_content:max,max_average:avg};
};
const seedHdrMetadataFromMediaInfo = (video,info,staticInfo=null) => {
  const side=[...(video?.side_data_list || [])],added=[];
  const candidateMastering=mediaInfoMasteringMetadata(info);
  if(candidateMastering){
    const existing=side.find(item=>item.side_data_type==='Mastering display metadata');
    if(existing){
      if(!sameHdrSideData(existing,candidateMastering,hdrMasterFields)){
        const splice=staticInfo?.introSplice && !staticInfo.conflict ? staticInfo.introSplice : null;
        const spliceMatch=splice && staticInfo.mastering && (
          (sameHdrSideData(existing,splice.introMastering,hdrMasterFields) && sameHdrSideData(candidateMastering,staticInfo.mastering,hdrMasterFields))
          || (sameHdrSideData(existing,staticInfo.mastering,hdrMasterFields) && sameHdrSideData(candidateMastering,splice.introMastering,hdrMasterFields))
        );
        const outro=staticInfo?.outroSplice && !staticInfo.conflict ? staticInfo.outroSplice : null;
        const outroMatch=outro && staticInfo.mastering && (
          (sameHdrSideData(existing,outro.outroMastering,hdrMasterFields) && sameHdrSideData(candidateMastering,staticInfo.mastering,hdrMasterFields))
          || (sameHdrSideData(existing,staticInfo.mastering,hdrMasterFields) && sameHdrSideData(candidateMastering,outro.outroMastering,hdrMasterFields))
        );
        if(!spliceMatch && !outroMatch)throw Error('MediaInfo and FFprobe HDR mastering metadata conflict');
      }
    }else{side.push(candidateMastering);added.push('mastering');}
  }
  const candidateLight=mediaInfoContentLightMetadata(info);
  if(candidateLight){
    const index=side.findIndex(item=>item.side_data_type==='Content light level metadata');
    if(index>=0){
      const existing=side[index];
      const unspecified=Number(existing.max_content)===0 && Number(existing.max_average)===0;
      if(unspecified){side[index]=candidateLight;added.push('content-light');}
      else if(!sameHdrSideData(existing,candidateLight,['max_content','max_average'])){
        const splice=staticInfo?.introSplice && !staticInfo.conflict ? staticInfo.introSplice : null;
        const vary=staticInfo?.varyingCll && !staticInfo.conflict ? staticInfo.varyingCll : null;
        const cllFields=['max_content','max_average'];
        const lightSpliceMatch=splice?.introLight && staticInfo.light && (
          (sameHdrSideData(existing,splice.introLight,cllFields) && sameHdrSideData(candidateLight,staticInfo.light,cllFields))
          || (sameHdrSideData(existing,staticInfo.light,cllFields) && sameHdrSideData(candidateLight,splice.introLight,cllFields))
        );
        const varyMatch=vary && staticInfo.light && (
          (sameHdrSideData(existing,vary.initialLight,cllFields) || sameHdrSideData(existing,staticInfo.light,cllFields))
          && (sameHdrSideData(candidateLight,vary.initialLight,cllFields) || sameHdrSideData(candidateLight,staticInfo.light,cllFields))
        );
        if(!lightSpliceMatch && !varyMatch)throw Error('MediaInfo and FFprobe content-light metadata conflict');
      }
    }else{side.push(candidateLight);added.push('content-light');}
  }
  return {
    video:{...video,side_data_list:side},
    added,
    contentLightOverride:added.includes('content-light')?`${candidateLight.max_content},${candidateLight.max_average}`:null
  };
};
const isQsvHdrMasteringClampRisk = source => {
  const mastering=(source?.side_data_list || []).find(item=>item.side_data_type==='Mastering display metadata');
  const greenY=rationalValue(mastering?.green_y),qsvClamp=50000/65536;
  return Number.isFinite(greenY) && greenY>qsvClamp+0.0001 && greenY<0.84;
};
const shouldRetrySvtForQsvHdrClamp = (source,error) => {
  if (!isQsvHdrMasteringClampRisk(source)) return false;
  const failure=error?.validation;
  return failure?.outcome==='rejected'
    && failure.stage==='hdr_color'
    && failure.code==='validation_mismatch'
    && /HDR mastering metadata conflicts with decoded frames \(identified Intel QSV AV1 green-y clamp\)/.test(String(failure.message || error?.message || ''));
};
const validateQsvWithSvtHdrClampFallback = async ({source,validateQsvCandidate,encodeSvtFallback,validateSvtCandidate}) => {
  if (typeof validateQsvCandidate!=='function' || typeof encodeSvtFallback!=='function' || typeof validateSvtCandidate!=='function') throw Error('QSV HDR fallback callbacks are required');
  try {
    return {encoder:'qsv',validation:await validateQsvCandidate()};
  } catch(error) {
    if (!shouldRetrySvtForQsvHdrClamp(source,error)) throw error;
    const candidate=await encodeSvtFallback();
    const validation=await validateSvtCandidate(candidate);
    return {encoder:'svt',candidate,validation};
  }
};
const isKnownQsvHdrMasteringClamp = (source,output,error) => {
  if (String(error?.message || error || '') !== 'HDR mastering metadata conflicts with decoded frames') return false;
  const sourceMastering=(source?.side_data_list || []).find(item=>item.side_data_type==='Mastering display metadata');
  const outputMastering=(output?.side_data_list || []).find(item=>item.side_data_type==='Mastering display metadata');
  if (!sourceMastering || !outputMastering) return false;
  const sourceGreenY=rationalValue(sourceMastering.green_y), outputGreenY=rationalValue(outputMastering.green_y);
  const qsvClamp=50000/65536;
  if (!Number.isFinite(sourceGreenY) || !Number.isFinite(outputGreenY)
      || Math.abs(outputGreenY-qsvClamp)>0.0001
      || sourceGreenY<=qsvClamp+0.0001 || sourceGreenY>=0.84) return false;
  return sameHdrSideData(sourceMastering,outputMastering,hdrMasterFields.filter(field=>field!=='green_y'));
};
const collectHdrFrameStatic = (line, info, frameIndex=0, timestamp=NaN) => {
  if (info.allowIntroSplice && Number.isFinite(timestamp) && info.firstFrameTs===undefined) {
    info.firstFrameTs=timestamp;
  }
  const text=String(line);
  if (text.indexOf('side_datum/')<0) return;
  const masterPrefix='side_datum/mastering_display_metadata:';
  const lightPrefix='side_datum/content_light_level_metadata:';
  let masterValue=null, masterSeen=null;
  let lightValue=null, lightSeen=null;
  const len=text.length;
  for (let segStart=0; segStart<=len; ) {
    let segEnd=text.indexOf('|', segStart);
    if (segEnd<0) segEnd=len;
    if (text.startsWith(masterPrefix, segStart)) {
      const i=text.indexOf('=', segStart+masterPrefix.length);
      if (i>segStart+masterPrefix.length && i<segEnd) {
        if (!masterValue) { masterValue={side_data_type:'Mastering display metadata'}; masterSeen=new Set(); }
        const k=text.slice(segStart+masterPrefix.length, i);
        if (masterSeen.has(k)) info.conflict=true;
        masterSeen.add(k);
        masterValue[k]=text.slice(i+1, segEnd);
      }
    } else if (text.startsWith(lightPrefix, segStart)) {
      const i=text.indexOf('=', segStart+lightPrefix.length);
      if (i>segStart+lightPrefix.length && i<segEnd) {
        if (!lightValue) { lightValue={side_data_type:'Content light level metadata'}; lightSeen=new Set(); }
        const k=text.slice(segStart+lightPrefix.length, i);
        if (lightSeen.has(k)) info.conflict=true;
        lightSeen.add(k);
        lightValue[k]=text.slice(i+1, segEnd);
      }
    }
    if (segEnd===len) break;
    segStart=segEnd+1;
  }
  if (masterValue && hdrMasterFields.some(f=>!Number.isFinite(rationalValue(masterValue[f])))) {
    info.conflict=true;
    info.incomplete=true;
    masterValue=null;
  }
  if (lightValue) {
    if (['max_content','max_average'].some(f=>!Number.isFinite(rationalValue(lightValue[f])))) {
      info.conflict=true;
      info.incomplete=true;
      lightValue=null;
    } else if (Number(lightValue.max_content)===0 && Number(lightValue.max_average)===0) {
      // FFmpeg reports 0/0 for both CLL fields when HDR content-light data is
      // unspecified. Do not compare this placeholder against Dolby Level 6 data
      // used to supply the missing HDR10 light metadata.
      lightValue=null;
    }
  }
  if (!masterValue && !lightValue) return;
  if (info.allowIntroSplice) {
    if (masterValue) info.masteringFrames=(info.masteringFrames || 0)+1;
    if (lightValue) {
      info.lightFrames=(info.lightFrames || 0)+1;
      if (!info.initialLight) info.initialLight=lightValue;
    }
  }
  const maxLightPair=(a,b)=>({
    side_data_type:'Content light level metadata',
    max_content:Math.max(Number(a.max_content),Number(b.max_content)),
    max_average:Math.max(Number(a.max_average),Number(b.max_average))
  });
  const isValidLightPair=val=>{
    const cMax=Number(val?.max_content), cAvg=Number(val?.max_average);
    return Number.isInteger(cMax) && Number.isInteger(cAvg) && cMax>=1 && cMax<=65535 && cAvg>=1 && cAvg<=cMax;
  };
  const isValidMasteringDisplay=val=>{
    if(!val)return false;
    const chromFields=['red_x','red_y','green_x','green_y','blue_x','blue_y','white_point_x','white_point_y'];
    for(const f of chromFields){const v=rationalValue(val[f]);if(!Number.isFinite(v)||v<0||v>1)return false;}
    const minL=rationalValue(val.min_luminance), maxL=rationalValue(val.max_luminance);
    return Number.isFinite(minL) && Number.isFinite(maxL) && minL>=0 && maxL>0 && minL<=maxL;
  };
  const masterChanged=Boolean(masterValue && info.mastering && !sameHdrSideData(info.mastering,masterValue,hdrMasterFields));
  const lightChanged=Boolean(lightValue && info.light && !sameHdrSideData(info.light,lightValue,['max_content','max_average']));

  if (info.allowIntroSplice && info.varyingCll) {
    if (masterChanged) { info.conflict=true; return; }
    if (masterValue && !info.mastering) info.mastering=masterValue;
    if (lightValue) {
      if (!isValidLightPair(lightValue)) { info.conflict=true; return; }
      const prev=info.lastLight || info.light;
      if (prev && !sameHdrSideData(prev,lightValue,['max_content','max_average'])) {
        info.varyingCll.switches++;
        info.lastLight=lightValue;
      }
      info.light=info.light ? maxLightPair(info.light,lightValue) : lightValue;
    }
    if (info.introSplice) info.introSplice.mainFrames=(info.introSplice.mainFrames || 0)+1;
    return;
  }

  if (info.allowIntroSplice && info.outroSplice) {
    if (lightChanged) { info.conflict=true; return; }
    if (masterValue) {
      if (sameHdrSideData(info.outroSplice.outroMastering,masterValue,hdrMasterFields)) {
        info.outroSplice.outroFrames=(info.outroSplice.outroFrames || 0)+1;
      } else {
        info.conflict=true;
        return;
      }
    }
    if (lightValue && !info.light) { info.light=lightValue; info.lastLight=lightValue; }
    return;
  }

  if (!masterChanged && !lightChanged) {
    if (masterValue && !info.mastering) info.mastering=masterValue;
    if (lightValue && !info.light) { info.light=lightValue; info.lastLight=lightValue; }
    if (info.introSplice) info.introSplice.mainFrames=(info.introSplice.mainFrames || 0)+1;
    return;
  }
  if (!info.allowIntroSplice) {
    info.conflict=true;
    return;
  }
  if (info.introSplice) {
    const introDur=Number.isFinite(timestamp) && Number.isFinite(info.firstFrameTs) ? timestamp-info.firstFrameTs : NaN;
    const stillInIntroWindow=frameIndex<=300 && (Number.isFinite(introDur) ? introDur<=5.0 : frameIndex<=150);
    if (masterChanged || !lightChanged || !isValidLightPair(lightValue)
        || (info.introSplice.introMastering && !info.introSplice.introLight && stillInIntroWindow)) {
      info.conflict=true;
      return;
    }
    const seedLight=(info.introSplice.introLight && !info.introSplice.introMastering)
      ? maxLightPair(info.introSplice.introLight,info.light)
      : info.light;
    info.varyingCll={
      switches:info.introSplice.introLight ? 2 : 1,
      initialLight:info.initialLight || info.introSplice.introLight || info.light
    };
    if (!info.introSplice.introMastering) delete info.introSplice;
    else { info.introSplice.introLight=null; info.introSplice.mainFrames=(info.introSplice.mainFrames || 0)+1; }
    info.light=maxLightPair(seedLight,lightValue);
    info.lastLight=lightValue;
    return;
  }
  const introFrames=frameIndex>1
    ? frameIndex-1
    : Math.max(0,(masterChanged ? info.masteringFrames : info.lightFrames)-1);
  const introDurationSec=Number.isFinite(timestamp) && Number.isFinite(info.firstFrameTs) ? timestamp-info.firstFrameTs : NaN;
  const windowOk=introFrames>=1 && introFrames<=300
    && (Number.isFinite(introDurationSec) ? (introDurationSec>=0 && introDurationSec<=5.0) : introFrames<=150);
  if (!windowOk && masterChanged && !lightChanged && isValidMasteringDisplay(masterValue) && (info.masteringFrames || 0)>=2 && frameIndex>=4) {
    let tailOk=true;
    if (Number.isFinite(info.expectedDuration) && info.expectedDuration>0 && Number.isFinite(timestamp)) {
      const maxOutroSec=info.expectedDuration>=60 ? Math.min(30.0,info.expectedDuration*0.005) : 5.0;
      const remainingSec=info.expectedDuration-timestamp;
      tailOk=timestamp>0 && remainingSec>=-1.0 && remainingSec<=maxOutroSec+1.0;
    }
    if (tailOk) {
      info.outroSplice={
        outroMastering:masterValue,
        outroStartTs:Number.isFinite(timestamp)?Number(timestamp.toFixed(3)):null,
        outroFrames:1,
        mainFramesBeforeOutro:frameIndex-1
      };
      return;
    }
  }
  let masterOk=true;
  if (masterChanged) {
    const chromFields=['red_x','red_y','green_x','green_y','blue_x','blue_y','white_point_x','white_point_y'];
    const minL=rationalValue(masterValue.min_luminance), maxL=rationalValue(masterValue.max_luminance);
    masterOk=sameHdrSideData(info.mastering,masterValue,chromFields)
      && Number.isFinite(minL) && Number.isFinite(maxL) && minL>=0 && maxL>0 && minL<=maxL;
  }
  const lightOk=!lightChanged || isValidLightPair(lightValue);
  if (!masterOk || !lightOk) {
    info.conflict=true;
    return;
  }
  if (!masterChanged && lightChanged && !windowOk) {
    info.varyingCll={
      switches:1,
      initialLight:info.initialLight || info.light
    };
    info.light=maxLightPair(info.light,lightValue);
    info.lastLight=lightValue;
    return;
  }
  if (!windowOk) {
    info.conflict=true;
    return;
  }
  info.introSplice={
    introMastering:masterChanged ? info.mastering : null,
    introLight:lightChanged ? info.light : null,
    introFrames,
    introDurationSec:Number.isFinite(introDurationSec)?Number(introDurationSec.toFixed(3)):null,
    mainFrames:1
  };
  if (masterChanged) info.mastering=masterValue;
  else if (masterValue && !info.mastering) info.mastering=masterValue;
  if (lightChanged) { info.light=lightValue; info.lastLight=lightValue; }
  else if (lightValue && !info.light) { info.light=lightValue; info.lastLight=lightValue; }
};
/** Normalize a verified leading intro mastering-display/CLL splice, trailing outro mastering-display splice, or mid-movie varying CLL to uniform feature/peak values. */
const normalizeIntroMasteringSplice = (source, scan) => {
  const staticInfo=scan?.staticInfo;
  const splice=staticInfo?.introSplice;
  const outroSplice=staticInfo?.outroSplice;
  const varyingCll=staticInfo?.varyingCll;
  if (!splice && !outroSplice && !varyingCll) return {metadata:source,masteringDisplayArg:null,contentLightArg:null,normalized:null};
  const mainMastering=staticInfo?.mastering, mainLightSide=staticInfo?.light;
  const totalFrames=Number(scan?.frames || 0);
  const postSpliceFrames=splice
    ? (Number.isSafeInteger(splice.postSpliceFrames) ? splice.postSpliceFrames : (totalFrames-Number(splice.introFrames || 0)))
    : totalFrames;
  if (staticInfo?.incomplete) throw Error('Static HDR metadata is incomplete in decoded frames');
  if (staticInfo?.conflict) throw Error('Conflicting or changing static HDR metadata in decoded frames');
  if (splice) {
    const ratioOk=totalFrames>=1000
      ? (Number(splice.introFrames || 0)/totalFrames)<=0.01
      : postSpliceFrames>=Number(splice.introFrames || 0)*3;
    if ((!splice.introMastering && !splice.introLight)
        || !(splice.introFrames>=1 && splice.introFrames<=300)
        || (splice.introDurationSec!==null && splice.introDurationSec!==undefined && !(splice.introDurationSec>=0 && splice.introDurationSec<=5.0))
        || !(splice.mainFrames>=1 && postSpliceFrames>=splice.introFrames*3 && ratioOk)) {
      throw Error('Conflicting or changing static HDR metadata in decoded frames');
    }
  }
  let outroSpliceNorm=null;
  const side=[...(source?.side_data_list || [])];
  let masteringDisplayArg=null, contentLightArg=null;
  let introMinLuminance=null, mainMinLuminance=null, introMaxLuminance=null, mainMaxLuminance=null;
  let introLight=null, mainLight=null, varyingCllNorm=null;

  if (outroSplice) {
    const chromFields=['red_x','red_y','green_x','green_y','blue_x','blue_y','white_point_x','white_point_y'];
    const validateMastering=m=>{
      if (!m) throw Error('Conflicting or changing static HDR metadata in decoded frames');
      const coords=chromFields.map(f=>{
        const v=rationalValue(m[f]);
        if (!Number.isFinite(v) || v<0 || v>1) throw Error('HDR mastering display chromaticities are invalid');
        return Math.round(v*50000);
      });
      const minL=rationalValue(m.min_luminance), maxL=rationalValue(m.max_luminance);
      if (!Number.isFinite(minL) || !Number.isFinite(maxL) || minL<0 || maxL<=0 || minL>maxL) {
        throw Error('HDR mastering display luminance bounds are invalid');
      }
      return {coords,minL,maxL};
    };
    const isVerifiedSampledOutro=outroSplice.verifiedBoundaryTs!==undefined;
    if (!outroSplice.outroMastering || !mainMastering || !(outroSplice.outroFrames>=1)) {
      throw Error('Conflicting or changing static HDR metadata in decoded frames');
    }
    if (!isVerifiedSampledOutro) {
      const ratioOk=totalFrames>=1000 ? (outroSplice.outroFrames/totalFrames)<=0.005 : true;
      if (!(outroSplice.outroFrames<=900 && outroSplice.mainFramesBeforeOutro>=outroSplice.outroFrames*3 && ratioOk)) {
        throw Error('Conflicting or changing static HDR metadata in decoded frames');
      }
    }
    if (outroSplice.outroDurationSec!==null && outroSplice.outroDurationSec!==undefined) {
      const totalDur=Number(outroSplice.totalDurationSec);
      const durRatioOk=Number.isFinite(totalDur) && totalDur>=60 ? (outroSplice.outroDurationSec/totalDur)<=0.005 : true;
      if (!(outroSplice.outroDurationSec>=0 && outroSplice.outroDurationSec<=30.0 && durRatioOk)) {
        throw Error('Conflicting or changing static HDR metadata in decoded frames');
      }
    }
    const mainParsed=validateMastering(mainMastering);
    validateMastering(outroSplice.outroMastering);
    const primaries={
      r:[mainParsed.coords[0],mainParsed.coords[1]],
      g:[mainParsed.coords[2],mainParsed.coords[3]],
      b:[mainParsed.coords[4],mainParsed.coords[5]],
      wp:[mainParsed.coords[6],mainParsed.coords[7]]
    };
    masteringDisplayArg=formatMasteringDisplayArg(primaries,mainParsed.minL,mainParsed.maxL);
    const mdIdx=side.findIndex(x=>x.side_data_type==='Mastering display metadata');
    if (mdIdx>=0) {
      const existing=side[mdIdx];
      if (!sameHdrSideData(existing,outroSplice.outroMastering,hdrMasterFields)
          && !sameHdrSideData(existing,mainMastering,hdrMasterFields)) {
        throw Error('HDR mastering metadata conflicts with decoded frames');
      }
      side[mdIdx]={...mainMastering};
    } else {
      side.push({...mainMastering});
    }
    outroSpliceNorm={
      outroFrames:outroSplice.outroFrames,
      outroDurationSec:outroSplice.outroDurationSec ?? null,
      mainFramesBeforeOutro:outroSplice.mainFramesBeforeOutro,
      totalFrames:outroSplice.totalFrames ?? totalFrames,
      verifiedBoundaryTs:outroSplice.verifiedBoundaryTs
    };
  }

  if (splice?.introMastering) {
    const chromFields=['red_x','red_y','green_x','green_y','blue_x','blue_y','white_point_x','white_point_y'];
    if (!mainMastering || !sameHdrSideData(splice.introMastering,mainMastering,chromFields)) {
      throw Error('Conflicting or changing static HDR metadata in decoded frames');
    }
    const coordUnits=chromFields.map(f=>{
      const v=rationalValue(mainMastering[f]);
      if (!Number.isFinite(v) || v<0 || v>1) throw Error('HDR mastering display chromaticities are invalid');
      return Math.round(v*50000);
    });
    const minLum=rationalValue(mainMastering.min_luminance), maxLum=rationalValue(mainMastering.max_luminance);
    const introMinLum=rationalValue(splice.introMastering.min_luminance), introMaxLum=rationalValue(splice.introMastering.max_luminance);
    if (!Number.isFinite(minLum) || !Number.isFinite(maxLum) || !Number.isFinite(introMinLum) || !Number.isFinite(introMaxLum)
        || minLum<0 || maxLum<=0 || minLum>maxLum || introMinLum<0 || introMaxLum<=0 || introMinLum>introMaxLum) {
      throw Error('HDR mastering display luminance bounds are invalid');
    }
    const primaries={
      r:[coordUnits[0],coordUnits[1]],
      g:[coordUnits[2],coordUnits[3]],
      b:[coordUnits[4],coordUnits[5]],
      wp:[coordUnits[6],coordUnits[7]]
    };
    masteringDisplayArg=formatMasteringDisplayArg(primaries,minLum,maxLum);
    const mdIdx=side.findIndex(x=>x.side_data_type==='Mastering display metadata');
    if (mdIdx>=0) {
      const existing=side[mdIdx];
      if (!sameHdrSideData(existing,splice.introMastering,hdrMasterFields)
          && !sameHdrSideData(existing,mainMastering,hdrMasterFields)) {
        throw Error('HDR mastering metadata conflicts with decoded frames');
      }
      side[mdIdx]={...mainMastering};
    } else {
      side.push({...mainMastering});
    }
    introMinLuminance=Math.round(introMinLum*10000)/10000;
    mainMinLuminance=Math.round(minLum*10000)/10000;
    introMaxLuminance=Math.round(introMaxLum*10000)/10000;
    mainMaxLuminance=Math.round(maxLum*10000)/10000;
  }

  const cllSource=varyingCll ? varyingCll.initialLight : splice?.introLight;
  if (cllSource) {
    const iMax=Number(cllSource.max_content), iAvg=Number(cllSource.max_average);
    const mMax=Number(mainLightSide?.max_content), mAvg=Number(mainLightSide?.max_average);
    const validPair=(max,avg)=>Number.isInteger(max) && Number.isInteger(avg) && max>=1 && max<=65535 && avg>=1 && avg<=max;
    if (!mainLightSide || !validPair(iMax,iAvg) || !validPair(mMax,mAvg)) {
      throw Error('Conflicting or changing static HDR metadata in decoded frames');
    }
    contentLightArg=`${mMax},${mAvg}`;
    const cllIdx=side.findIndex(x=>x.side_data_type==='Content light level metadata');
    if (cllIdx>=0) {
      const existing=side[cllIdx];
      const unspecified=Number(existing.max_content)===0 && Number(existing.max_average)===0;
      if (!unspecified
          && !sameHdrSideData(existing,cllSource,['max_content','max_average'])
          && !sameHdrSideData(existing,mainLightSide,['max_content','max_average'])) {
        throw Error('HDR light metadata conflicts with decoded frames');
      }
      side[cllIdx]={side_data_type:'Content light level metadata',max_content:mMax,max_average:mAvg};
    } else {
      side.push({side_data_type:'Content light level metadata',max_content:mMax,max_average:mAvg});
    }
    introLight={max_content:iMax,max_average:iAvg};
    mainLight={max_content:mMax,max_average:mAvg};
    if (varyingCll) varyingCllNorm={switches:Number(varyingCll.switches || 1),initialLight:introLight};
  }

  return {
    metadata:{...source,side_data_list:side},
    masteringDisplayArg,
    contentLightArg,
    normalized:{
      introFrames:splice?.introFrames ?? 0,
      postSpliceFrames,
      introDurationSec:splice?.introDurationSec ?? null,
      introMinLuminance,
      mainMinLuminance,
      introMaxLuminance,
      mainMaxLuminance,
      introLight,
      mainLight,
      varyingCll:varyingCllNorm,
      outroSplice:outroSpliceNorm
    }
  };
};
const checkHdrFrameStatic = (metadata, scan, requireLight=true, requireMastering=true) => {
  const current=scan?.staticInfo;
  if (!current || current.conflict || (requireMastering && !current.mastering) || (requireLight && !current.light)) throw Error('HDR static metadata is missing or changes within the video');
  const side=metadata.side_data_list || [];
  const mastering=side.find(s=>s.side_data_type==='Mastering display metadata');
  const light=side.find(s=>s.side_data_type==='Content light level metadata');
  if (current.mastering && (!mastering || !sameHdrSideData(mastering,current.mastering,hdrMasterFields))) {
    const mismatch=Error('HDR mastering metadata conflicts with decoded frames');
    if (isKnownQsvHdrMasteringClamp(metadata,{side_data_list:[current.mastering]},mismatch)) {
      throw Error(`${mismatch.message} (identified Intel QSV AV1 green-y clamp)`);
    }
    throw mismatch;
  }
  if (current.light && (!light || !sameHdrSideData(light,current.light,['max_content','max_average']))) throw Error('HDR light metadata conflicts with decoded frames');
};
const hdrFrameMetadataRequirements = (source, optionalHdrStatic=false) => {
  const side=source?.side_data_list || [];
  return {
    requireLight:!optionalHdrStatic && side.some(x=>x.side_data_type==='Content light level metadata'),
    requireMastering:!optionalHdrStatic && side.some(x=>x.side_data_type==='Mastering display metadata')
  };
};
const parseSvtHdrRational = value => {
  if (value === undefined || value === null || String(value).trim() === '') return NaN;
  const bits = String(value).trim().split('/');
  const n = Number(bits[0]), d = bits.length === 2 ? Number(bits[1]) : 1;
  return bits.length <= 2 && Number.isFinite(n) && Number.isFinite(d) && d > 0 ? n / d : NaN;
};
const buildSvtAv1HdrParams = (hdrSource, baseParams = 'lp=4') => {
  const parts = baseParams ? [String(baseParams)] : [];
  const side = hdrSource?.side_data_list || [];
  const mastering = side.find(s => s.side_data_type === 'Mastering display metadata');
  const light = side.find(s => s.side_data_type === 'Content light level metadata');
  let hasHdrParam = false;
  if (mastering) {
    const gx = parseSvtHdrRational(mastering.green_x), gy = parseSvtHdrRational(mastering.green_y);
    const bx = parseSvtHdrRational(mastering.blue_x), by = parseSvtHdrRational(mastering.blue_y);
    const rx = parseSvtHdrRational(mastering.red_x), ry = parseSvtHdrRational(mastering.red_y);
    const wpx = parseSvtHdrRational(mastering.white_point_x), wpy = parseSvtHdrRational(mastering.white_point_y);
    const maxL = parseSvtHdrRational(mastering.max_luminance), minL = parseSvtHdrRational(mastering.min_luminance);
    if ([gx, gy, bx, by, rx, ry, wpx, wpy, maxL, minL].every(Number.isFinite) && maxL > 0 && minL >= 0) {
      parts.push('enable-hdr=1');
      parts.push(`mastering-display=G(${gx.toFixed(4)},${gy.toFixed(4)})B(${bx.toFixed(4)},${by.toFixed(4)})R(${rx.toFixed(4)},${ry.toFixed(4)})WP(${wpx.toFixed(4)},${wpy.toFixed(4)})L(${maxL.toFixed(4)},${minL.toFixed(4)})`);
      hasHdrParam = true;
    }
  }
  if (light) {
    const maxCll = Number(light.max_content), maxFall = Number(light.max_average);
    if (Number.isInteger(maxCll) && maxCll > 0 && Number.isInteger(maxFall) && maxFall > 0) {
      if (!hasHdrParam) parts.push('enable-hdr=1');
      parts.push(`content-light=${maxCll},${maxFall}`);
    }
  }
  return parts.join(':');
};
const AV1_META_PRIMARIES = {
  bt709: 1, bt470m: 4, bt470bg: 5, smpte170m: 6, smpte240m: 7,
  film: 8, bt2020: 9, smpte428: 10, smpte431: 11, smpte432: 12, 'jedec-p22': 22
};
const AV1_META_TRANSFER = {
  bt709: 1, gamma22: 4, gamma28: 5, smpte170m: 6, smpte240m: 7,
  linear: 8, 'iec61966-2-4': 11, bt1361e: 12, 'iec61966-2-1': 13,
  'bt2020-10': 14, 'bt2020-12': 15, smpte2084: 16, smpte428: 17, 'arib-std-b67': 18
};
const AV1_META_MATRIX = {
  gbr: 0, bt709: 1, fcc: 4, bt470bg: 5, smpte170m: 6, smpte240m: 7,
  ycgco: 8, bt2020nc: 9, bt2020c: 10, 'chroma-derived-nc': 12, 'chroma-derived-c': 13, ictcp: 14
};
const buildAv1MetadataBsfArg = (color = {}) => {
  const opts = [];
  const tok = v => isUnknownColorValue(v) ? '' : String(v).trim().toLowerCase();
  const p = AV1_META_PRIMARIES[tok(color.color_primaries)];
  const t = AV1_META_TRANSFER[tok(color.color_transfer)];
  const m = AV1_META_MATRIX[tok(color.color_space)];
  const r = normalizeColorRange(color.color_range);
  if (p !== undefined) opts.push(`color_primaries=${p}`);
  if (t !== undefined) opts.push(`transfer_characteristics=${t}`);
  if (m !== undefined) opts.push(`matrix_coefficients=${m}`);
  if (r !== null) opts.push(`color_range=${r}`);
  return opts.length ? `av1_metadata=${opts.join(':')}` : null;
};
const composeVideoFilterChain = (baseFilter, options={}) => {
  const filters=[];
  if (options.normalizeProgressiveFieldOrder) filters.push('setfield=mode=prog');
  if (options.removeDoviMetadata) filters.push('sidedata=mode=delete:type=DOVI_METADATA');
  if (options.removeHdr10Plus) filters.push('sidedata=mode=delete:type=DYNAMIC_HDR_PLUS');
  if (options.removeHdrVivid) filters.push('sidedata=mode=delete:type=DYNAMIC_HDR_VIVID');
  if (options.removeMasteringDisplay) filters.push('sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA');
  if (options.removeContentLight) filters.push('sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL');
  if (baseFilter) filters.push(String(baseFilter));
  return filters.join(',');
};
/**
 * Builds the FFmpeg `-vf` filter chain for video encodes.
 * QSV paths avoid `vpp_qsv` / `scale_qsv` because both rescale timestamps onto `1/fps` ticks.
 */
const buildVideoEncodeFilterChain = (options={}) => {
  const baseFilter=options.hdrClass==='dovi5_hdr10'
    ? `libplacebo=apply_dolbyvision=true:colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084:range=tv:tonemapping=clip:peak_detect=false:format=${options.useSoftwareFallback?'yuv420p10le':'p010le'},sidedata=mode=delete:type=DOVI_METADATA`
    : options.useSoftwareFallback
      ? 'sidedata=mode=delete:type=DOVI_METADATA,format=yuv420p10le'
      : options.useHybrid
        ? 'format=p010le'
        : options.is10Bit
          ? ''
          : 'hwmap=derive_device=vaapi:reverse=1,scale_vaapi=format=p010,hwmap=derive_device=qsv';
  return composeVideoFilterChain(baseFilter,options);
};
const compareVideoTimestamps = (source, output) => {
  const a=source?.timestamps,b=output?.timestamps;
  const frameCount=(scan,timestamps)=>Number.isSafeInteger(scan?.frames)&&scan.frames>=0?scan.frames:(Array.isArray(timestamps)?timestamps.length:0);
  const sourceFrames=frameCount(source,a),outputFrames=frameCount(output,b);
  const timestampCount=timestamps=>Array.isArray(timestamps)?timestamps.length:'unavailable';
  const summary=`source ${sourceFrames} frames/${timestampCount(a)} timestamps; output ${outputFrames} frames/${timestampCount(b)} timestamps`;
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || !b.length) throw validationUnavailable(`Video presentation timestamp scan is unavailable (${summary})`);
  if (sourceFrames!==a.length || outputFrames!==b.length) throw validationUnavailable(`Video presentation timestamp scan is incomplete (${summary})`);
  if (sourceFrames!==outputFrames || a.length!==b.length) throw Error(`Video frame count differs (${summary})`);
  const missing=(timestamps)=>timestamps.flatMap((value,index)=>Number.isFinite(value)?[]:[index]).slice(0,5);
  const missingSource=missing(a),missingOutput=missing(b);
  const missingSourceTotal=a.filter(x=>!Number.isFinite(x)).length;
  const missingOutputTotal=b.filter(x=>!Number.isFinite(x)).length;
  // Legacy containers (e.g. AVI MPEG-4 ASP) often emit N/A timestamps on the final EOF-flushed source frame
  const allowTrailingSourceFlush=missingOutputTotal===0 && missingSourceTotal===1 && a.length>=2 && !Number.isFinite(a[a.length-1]);
  if ((missingSource.length && !allowTrailingSourceFlush) || missingOutput.length) {
    const describe=(indices,total)=>indices.length?`${indices.join(', ')}${total>indices.length?', …':''}`:'none';
    const message=`Video presentation timestamps missing or invalid (${summary}; first source frame indexes: ${describe(missingSource,missingSourceTotal)}; first output frame indexes: ${describe(missingOutput,missingOutputTotal)})`;
    if(!missingSource.length)throw validationFailure('rejected','frames','video_timestamps_lost',message);
    throw validationUnavailable(message);
  }
  let isolatedOrderGlitches=0,sourceDuplicateTies=0;
  const allowIsolatedOrderGlitch=a.length>=1000?1:0;
  for (let i=0;i<a.length;i++) {
    if (allowTrailingSourceFlush && i===a.length-1) {
      if (b[i]<=b[i-1]) {
        throw validationFailure('rejected','frames','video_timestamp_order_changed',`Output video presentation timestamp is repeated or moves backwards at trailing frame ${i} (output ${b[i-1].toFixed(6)}s -> ${b[i].toFixed(6)}s)`);
      }
      if (i>=2 && a[i-1]>a[i-2]) {
        const expectedTrailing=a[i-1]+(a[i-1]-a[i-2]);
        const delta=Math.abs((expectedTrailing-a[0])-(b[i]-b[0]));
        if (delta>0.05) throw Error(`Video presentation timestamp differs at trailing frame ${i} by ${delta.toFixed(3)}s (tolerance 0.050s)`);
      }
      continue;
    }
    if (i>0 && ((a[i]>a[i-1] && b[i]<=b[i-1]) || (a[i]>=a[i-1] && b[i]<b[i-1]))) {
      const sourceStep=a[i]-a[i-1], outputStep=b[i]-b[i-1];
      const isSubFrameQuantizationTie=b[i]>=b[i-1] && sourceStep>=0 && sourceStep<=0.002+1e-6;
      const isIsolatedRecoveredGlitch=i+1<b.length && b[i+1]>b[i-1] && Math.abs(outputStep)<=0.05;
      if (!isSubFrameQuantizationTie) {
        if (isIsolatedRecoveredGlitch && isolatedOrderGlitches<allowIsolatedOrderGlitch) {
          isolatedOrderGlitches++;
        } else {
          throw validationFailure('rejected','frames','video_timestamp_order_changed',`Output video presentation timestamp is repeated or moves backwards newly at frame ${i} (source ${a[i-1].toFixed(6)}s -> ${a[i].toFixed(6)}s; output ${b[i-1].toFixed(6)}s -> ${b[i].toFixed(6)}s)`);
        }
      }
    }
    if (i>0 && Math.abs(a[i]-a[i-1])<1e-6) sourceDuplicateTies++;
    // FFmpeg's muxer path re-spaces repeated source PTS by 1 ms each; allow that per tie, capped at 100 ms total.
    const tolerance=Math.min(0.1,0.05+0.001*sourceDuplicateTies+1e-6);
    const delta=Math.abs((a[i]-a[0])-(b[i]-b[0]));
    if (delta>tolerance) throw Error(`Video presentation timestamp differs at frame ${i} by ${delta.toFixed(3)}s (tolerance 0.050s)`);
  }
};
const detectFrozenVideoTimestamps = (frameScan, minRun = 100) => {
  const timestamps = Array.isArray(frameScan?.timestamps) ? frameScan.timestamps : [];
  let maxRun = 0, startIndex = -1, endIndex = -1, timestamp = null, totalDuplicateTies = 0;
  let runStart = -1, runCount = 0, runTs = null;
  for (let i = 0; i < timestamps.length; i++) {
    const value = timestamps[i];
    if (!Number.isFinite(value)) {
      runStart = -1; runCount = 0; runTs = null;
      continue;
    }
    if (runTs !== null && Math.abs(value - runTs) < 1e-6) {
      runCount++;
      totalDuplicateTies++;
    } else {
      runStart = i;
      runCount = 1;
      runTs = value;
    }
    if (runCount > maxRun) {
      maxRun = runCount;
      startIndex = runStart;
      endIndex = i;
      timestamp = runTs;
    }
  }
  return {
    frozen: maxRun >= minRun,
    maxRun,
    startIndex,
    endIndex,
    timestamp,
    totalDuplicateTies
  };
};
const hasVerifiedCandidateFrameTimestamps = (sourceScan, outputScan) => {
  if (!sourceScan || !outputScan) return false;
  if (!Array.isArray(sourceScan.timestamps) || sourceScan.timestamps.length !== sourceScan.frames) return false;
  if (!Array.isArray(outputScan.timestamps) || outputScan.timestamps.length !== outputScan.frames) return false;
  try {
    compareVideoTimestamps(sourceScan, outputScan);
    return true;
  } catch (_) {
    return false;
  }
};
const verifySampledPrefixTimestampsWithBestEffort = async (ffprobe, sourceFile, sourceVideoIndex, sourceFrameScan, outputFrameScan, mismatchIndex) => {
  if (sourceFrameScan?.scanMode !== 'sampled') return false;
  if (!Number.isSafeInteger(mismatchIndex) || mismatchIndex < 0 || mismatchIndex >= 120) return false;
  if (!Array.isArray(sourceFrameScan?.timestamps) || !Array.isArray(outputFrameScan?.timestamps)) return false;
  const prefixCount = Math.min(sourceFrameScan.timestamps.length, Math.max(mismatchIndex + 24, 32));
  if (prefixCount < 2) return false;
  // ffprobe flushes the decoder reorder buffer at the end of a %+#N interval, which skews the last few
  // best_effort timestamps; read extra lookahead frames and only use the first prefixCount of them.
  const readCount = Math.min(sourceFrameScan.timestamps.length, prefixCount + 16);
  const argv = [
    '-v', 'error', '-select_streams', String(sourceVideoIndex),
    '-read_intervals', `%+#${readCount}`,
    '-show_frames', '-show_entries', 'frame=pts_time,best_effort_timestamp_time',
    '-of', 'compact=p=0:nk=0', sourceFile
  ];
  const bestEffort = [];
  const rawPts = [];
  await runTimelineProcess(ffprobe, argv, line => {
    const text = String(line || '');
    const beRaw = readCompactLineField(text, 'best_effort_timestamp_time');
    const ptsRaw = readCompactLineField(text, 'pts_time');
    if (beRaw === undefined && ptsRaw === undefined) return;
    const beVal = beRaw !== undefined && beRaw !== 'N/A' && beRaw !== '' ? Number(beRaw) : NaN;
    const ptsVal = ptsRaw !== undefined && ptsRaw !== 'N/A' && ptsRaw !== '' ? Number(ptsRaw) : NaN;
    bestEffort.push(beVal);
    rawPts.push(ptsVal);
  });
  if (bestEffort.length < prefixCount || bestEffort.length > sourceFrameScan.timestamps.length) return false;
  bestEffort.length = prefixCount;
  rawPts.length = prefixCount;
  if (bestEffort.some(t => !Number.isFinite(t))) return false;
  let hasCttsDiscrepancy = false;
  for (let i = 0; i < bestEffort.length; i++) {
    if (Number.isFinite(rawPts[i]) && Math.abs(rawPts[i] - bestEffort[i]) > 0.002) {
      hasCttsDiscrepancy = true;
      break;
    }
    if (i > 0 && Number.isFinite(rawPts[i]) && Number.isFinite(rawPts[i - 1]) && rawPts[i] < rawPts[i - 1]) {
      hasCttsDiscrepancy = true;
      break;
    }
  }
  if (!hasCttsDiscrepancy) return false;
  const patchedTimestamps = sourceFrameScan.timestamps.slice();
  for (let i = 0; i < bestEffort.length; i++) patchedTimestamps[i] = bestEffort[i];
  compareVideoTimestamps({ ...sourceFrameScan, timestamps: patchedTimestamps }, outputFrameScan);
  return true;
};

const validateHlg = (source, output) => {
  for (const field of ['color_transfer','color_primaries','color_space','color_range']) if (!source[field] || source[field] !== output[field]) throw Error(`HLG color ${field} changed`);
  for (const v of [source,output]) if ((v.side_data_list || []).some(s=>isDynamicHdrSignal(s.side_data_type) || /mastering display|content light/i.test(String(s.side_data_type || '')))) throw Error('HLG has unexpected HDR metadata');
};
const isVerifiedSdr = (basic, scan) => basic === 'sdr' && !scan.dovi && !scan.hdr10plus && !scan.hdrVivid && !scan.otherDynamic && !!scan.staticInfo && !scan.staticInfo.mastering && !scan.staticInfo.light && !scan.staticInfo.conflict;

const validateEffectiveSdrTransfer = (video,info,scan) => {
  const norm=x=>normalizeSdrTransfer(x) || normalizeColorToken(x);
  const stream=String(video.color_transfer || '').toLowerCase();
  const expected=stream && stream!=='unknown' && stream!=='unspecified' ? stream : info?.transfer_characteristics;
  const actual=scan?.colorInfo?.observed?.color_transfer;
  if (actual && !isUnknownColorValue(expected) && norm(actual)!==norm(expected)) throw Error('SDR decoded-frame transfer conflicts with source signaling');
};

const validateSdrFrameSignaling = (basic,scan,sourceVideo=null) => {
  if (basic!=='sdr') return;
  const observed=scan?.colorInfo?.observed || {};
  const transfer=normalizeColorToken(observed.color_transfer);
  const primaries=normalizeColorToken(observed.color_primaries);
  const matrix=normalizeColorToken(observed.color_space);
  if (['smpte2084','aribstdb67'].includes(transfer)) {
    throw Error('Decoded-frame HDR color signaling conflicts with SDR stream classification');
  }
  const allowBt2020=sourceVideo && isBt2020Color(sourceVideo) && Boolean(normalizeSdrTransfer(sourceVideo.color_transfer));
  if (!allowBt2020 && (primaries.includes('bt2020') || matrix.includes('bt2020'))) {
    throw Error('Decoded-frame HDR color signaling conflicts with SDR stream classification');
  }
};

const effectiveSdrSource = (video,info,scan) => {
  const effective={...video},observed=scan?.colorInfo?.observed || {};
  for (const field of ['color_transfer','color_primaries','color_space','color_range']) if (!effective[field] || ['unknown','unspecified'].includes(effective[field])) if (observed[field]) effective[field]=observed[field];
  if (!effective.color_transfer || ['unknown','unspecified'].includes(effective.color_transfer)) {
    const mapped=normalizeSdrTransfer(info?.transfer_characteristics);
    if (mapped) effective.color_transfer=mapped;
  }
  return effective;
};
const isUnknownColorValue = value => value === undefined || value === null || value === '' || /^(?:unknown|unspecified|reserved|n\/?a|none)$/i.test(String(value).trim());
const normalizeColorRange = value => {
  const range=String(value || '').trim().toLowerCase();
  if (['tv','mpeg','limited'].includes(range)) return 'tv';
  if (['pc','jpeg','full'].includes(range)) return 'pc';
  return null;
};
const inferUntaggedColorRange = (video,info,scan) => {
  const values=[video?.color_range,scan?.colorInfo?.observed?.color_range,info?.colour_range,info?.color_range];
  const ranges=[];
  for (const value of values) {
    if (isUnknownColorValue(value)) continue;
    const range=normalizeColorRange(value);
    if (!range) return null;
    ranges.push(range);
  }
  if (ranges.some(range=>range!==ranges[0])) return null;
  if (ranges.length) return ranges[0];
  const pixelFormat=String(video?.pix_fmt || '').toLowerCase().split('(')[0].trim();
  if (['yuvj422p','yuvj444p'].includes(pixelFormat)) return 'pc';
  const limitedYuvFormats=[
    'nv12','p010','p010le','yuv420p','yuv420p8','yuv420p9le','yuv420p10le','yuv420p12le',
    'yuv422p','yuv422p9le','yuv422p10le','yuv422p12le','yuv444p','yuv444p9le','yuv444p10le','yuv444p12le'
  ];
  return limitedYuvFormats.includes(pixelFormat)?'tv':null;
};
const untaggedColorRangeArgs = (hdrClass,source) => {
  if (hdrClass!=='untagged') return [];
  const range=normalizeColorRange(source?.color_range);
  if (!range) throw Error('Untagged SDR color range could not be resolved');
  return ['-color_range',range];
};
const isUntaggedVideo = (video,info,scan) => {
  if (!scan || !scan.frames || scan.interlaced || scan.dovi || scan.hdr10plus || scan.hdrVivid || scan.otherDynamic || !scan.staticInfo || scan.staticInfo.mastering || scan.staticInfo.light || scan.staticInfo.conflict || scan.colorInfo?.conflict) return false;
  if ((video.side_data_list || []).some(s=>isDynamicHdrSignal(s.side_data_type) || /mastering display|content light/i.test(String(s.side_data_type || '')))) return false;
  for (const field of ['color_transfer','color_primaries','color_space']) if (!isUnknownColorValue(video[field]) || !isUnknownColorValue(scan.colorInfo?.observed?.[field])) return false;
  for (const [field,value] of Object.entries(info || {})) {
    if (!/_source$/i.test(field) && /hdr|dolby|dovi|colour_primaries|color_primaries|transfer_characteristics|matrix_coefficients/i.test(field) && !isUnknownColorValue(value)) return false;
  }
  return true;
};
const isUntaggedWithObservedSdr = (video,info,scan) => {
  if (!scan || !scan.frames || scan.interlaced || scan.dovi || scan.hdr10plus || scan.hdrVivid || scan.otherDynamic || !scan.staticInfo || scan.staticInfo.mastering || scan.staticInfo.light || scan.staticInfo.conflict || scan.colorInfo?.conflict) return false;
  if ((video?.side_data_list || []).some(s=>isDynamicHdrSignal(s.side_data_type) || /mastering display|content light|dovi configuration/i.test(String(s.side_data_type || '')))) return false;
  for (const field of ['color_transfer','color_primaries','color_space']) if (!isUnknownColorValue(video?.[field])) return false;
  for (const [field,value] of Object.entries(info || {})) {
    if (!/_source$/i.test(field) && /hdr|dolby|dovi|colour_primaries|color_primaries|transfer_characteristics|matrix_coefficients/i.test(field) && !isUnknownColorValue(value)) return false;
  }
  const observed=scan.colorInfo?.observed || {};
  const transfer=observed.color_transfer, primaries=observed.color_primaries, matrix=observed.color_space;
  if (isUnknownColorValue(transfer) && isUnknownColorValue(primaries) && isUnknownColorValue(matrix)) return false;
  if (!isUnknownColorValue(transfer) && !normalizeSdrTransfer(transfer)) return false;
  if (!isUnknownColorValue(primaries) && normalizeColorToken(primaries)==='bt2020') return false;
  if (!isUnknownColorValue(matrix) && !normalizeSdrMatrix(matrix)) return false;
  return true;
};
const validateUntaggedOutput = (source,output,scan) => {
  for (const field of ['color_transfer','color_primaries','color_space']) if (!isUnknownColorValue(output[field]) || !isUnknownColorValue(scan?.colorInfo?.observed?.[field])) throw Error(`Untagged output assigned color ${field}`);
  const wanted=source.color_range, got=output.color_range;
  if (isUnknownColorValue(wanted) ? !isUnknownColorValue(got) : wanted!==got) throw Error('Untagged output color range changed');
  const observed=scan?.colorInfo?.observed?.color_range;
  if (isUnknownColorValue(wanted) ? !isUnknownColorValue(observed) : !isUnknownColorValue(observed) && observed!==wanted) throw Error('Untagged output frame color range changed');
  if ((output.side_data_list || []).some(s=>isDynamicHdrSignal(s.side_data_type) || /mastering display|content light/i.test(String(s.side_data_type || '')))) throw Error('Untagged output gained HDR metadata');
};
