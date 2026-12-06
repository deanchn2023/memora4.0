/**
 * 质量门详情文案（主进程只返回 detailKey + 参数，本文件负责中英翻译）
 */
(function () {
  'use strict';

  const ZH = {
    'video.qa.detail.G1.passBoth': '已提供 {files} 个材料文件与粘贴文本，事实可追溯',
    'video.qa.detail.G1.passFiles': '已提供 {files} 个材料文件，事实可追溯',
    'video.qa.detail.G1.passMaterials': '已上传 {files} 份素材，事实可追溯',
    'video.qa.detail.G1.passLinks': '已添加 {links} 条参考链接，事实可追溯',
    'video.qa.detail.G1.passText': '已提供需求描述，事实可追溯',
    'video.qa.detail.G1.warn': '未提供需求或素材，事实无法追溯',
    'video.qa.detail.G2.pass': '已选择方案 {concept}，小样已确认',
    'video.qa.detail.G2.warnConfirmed': '已选择方案 {concept}，但缺少小样确认时间；请回到小样步骤确认',
    'video.qa.detail.G2.warnSelected': '尚未选择方案；请回到方案步骤选择',
    'video.qa.detail.G2.warnBoth': '尚未选择方案，也缺少小样确认；请回到方案/小样步骤确认',
    'video.qa.detail.G3': '旁白 {chars} 字 / 目标 {target} 秒 ≈ {rate} 字/秒（建议 2.5–7 字/秒）',
    'video.qa.detail.G3.muted': '未启用旁白配音；脚本字数仅用于节奏参考',
    'video.qa.detail.G4.empty': '分镜为空，无法覆盖脚本',
    'video.qa.detail.G4.problems': '镜头 {scenes} 缺少旁白或时长',
    'video.qa.detail.G4.problemsMore': '镜头 {scenes} 缺少旁白或时长；另有 {more} 项',
    'video.qa.detail.G4.pass': '{count} 镜均有旁白与时长',
    'video.qa.detail.G5.pass': '逐镜旁白估算时长与画面时长偏差均在 40% 以内',
    'video.qa.detail.G5.warn': '镜头 {scenes} 的旁白估算时长与画面时长偏差超过 40%',
    'video.qa.detail.G6.manual': '需人工复核成片旁白、画面与字幕是否同步',
    'video.qa.detail.G7.noFile': '没有可用的成片文件；画幅与字幕仍需人工复核',
    'video.qa.detail.G7.noFileRatio': '没有可用的成片文件；画幅 {ratio} 与字幕仍需人工复核',
    'video.qa.detail.G7.pass': '成片文件存在（{size} MB）；画幅与字幕仍需人工复核',
    'video.qa.detail.G7.passRatio': '成片文件存在（{size} MB）；画幅 {ratio} 与字幕仍需人工复核',
    'video.qa.detail.G7.fail': '成片文件不存在或为空；画幅与字幕仍需人工复核',
    'video.qa.detail.G7.failRatio': '成片文件不存在或为空；画幅 {ratio} 与字幕仍需人工复核',
    'video.qa.detail.G8.pass': '标题已填写；发布信息（封面/简介/话题）需人工复核',
    'video.qa.detail.G8.warn': '标题为空；发布信息需人工复核并补充标题'
  };

  const EN = {
    'video.qa.detail.G1.passBoth': '{files} material file(s) plus pasted text provided; facts are traceable',
    'video.qa.detail.G1.passFiles': '{files} material file(s) provided; facts are traceable',
    'video.qa.detail.G1.passMaterials': '{files} uploaded material(s); facts are traceable',
    'video.qa.detail.G1.passLinks': '{links} reference link(s); facts are traceable',
    'video.qa.detail.G1.passText': 'Requirement text provided; facts are traceable',
    'video.qa.detail.G1.warn': 'No requirement or materials provided; facts are not traceable',
    'video.qa.detail.G2.pass': 'Concept {concept} selected; sample confirmed',
    'video.qa.detail.G2.warnConfirmed': 'Concept {concept} selected but no sample confirmation time; confirm the sample first',
    'video.qa.detail.G2.warnSelected': 'No concept selected yet; return to the concepts step',
    'video.qa.detail.G2.warnBoth': 'No concept selected and no sample confirmation; confirm concepts and sample first',
    'video.qa.detail.G3': 'Narration {chars} chars / target {target}s ≈ {rate} chars/s (recommended 2.5–7)',
    'video.qa.detail.G3.muted': 'Voice-over is off; script length is only a pacing reference',
    'video.qa.detail.G4.empty': 'Storyboard is empty; the script is not covered',
    'video.qa.detail.G4.problems': 'Shot(s) {scenes} missing narration or duration',
    'video.qa.detail.G4.problemsMore': 'Shot(s) {scenes} missing narration or duration; {more} more',
    'video.qa.detail.G4.pass': 'All {count} shots have narration and duration',
    'video.qa.detail.G5.pass': 'Estimated narration length is within 40% of every shot duration',
    'video.qa.detail.G5.warn': 'Shot(s) {scenes} differ from the estimated narration length by more than 40%',
    'video.qa.detail.G6.manual': 'Manually verify narration, visuals, and subtitles are in sync in the final cut',
    'video.qa.detail.G7.noFile': 'No usable final cut file; aspect ratio and subtitles still need manual review',
    'video.qa.detail.G7.noFileRatio': 'No usable final cut file; aspect {ratio} and subtitles still need manual review',
    'video.qa.detail.G7.pass': 'Final cut file exists ({size} MB); aspect ratio and subtitles still need manual review',
    'video.qa.detail.G7.passRatio': 'Final cut file exists ({size} MB); aspect {ratio} and subtitles still need manual review',
    'video.qa.detail.G7.fail': 'Final cut file is missing or empty; aspect ratio and subtitles still need manual review',
    'video.qa.detail.G7.failRatio': 'Final cut file is missing or empty; aspect {ratio} and subtitles still need manual review',
    'video.qa.detail.G8.pass': 'Title filled in; publishing info (cover/description/topics) needs manual review',
    'video.qa.detail.G8.warn': 'Title is empty; add a title and review publishing info manually'
  };

  function locale() {
    const l = (window.i18n && window.i18n.locale) || 'zh';
    return String(l).startsWith('en') ? 'en' : 'zh';
  }

  function t(key, params) {
    const table = locale() === 'en' ? EN : ZH;
    let s = table[key] || ZH[key] || '';
    if (params && typeof params === 'object') {
      s = String(s).replace(/\{(\w+)\}/g, (m, k) => (params[k] != null ? String(params[k]) : m));
    }
    return s;
  }

  window.VideoQaDetailI18n = { t };
})();
