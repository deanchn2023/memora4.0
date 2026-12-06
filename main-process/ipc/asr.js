// ============================================================
// asr.js - 语音 ASR 实时识别 IPC 收敛层（主进程）
//
// 所有 asr:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 依赖通过 register(ctx) 注入：{ getSetting, setSetting, petThinking }
// 注意：
//   1. ASREngine 与打包 ffmpeg 的相对路径按本文件深度（main-process/ipc/）修正。
//   2. 引擎实例 / ffmpeg 管道等运行态全部收敛在本模块内，main.js 无反向引用。
// ============================================================
const { app, ipcMain, systemPreferences } = require('electron');
const { ASREngine } = require('../../src/scripts/asr-engine');

const DEFAULT_API_KEY = process.env.DEFAULT_API_KEY || '';

let ctx = {};

function getSetting(key) { return ctx.getSetting(key); }
function setSetting(key, value) { return ctx.setSetting(key, value); }
function petThinking(active, source) {
  try { return ctx.petThinking && ctx.petThinking(active, source); } catch (_) {}
}

let asrEngine = null;
let asrWebContents = null;
let asrStopping = false; // 停止收尾窗口：期间丢弃迟到的音频块，防止重建 ffmpeg 管道污染末帧
let asrLanguage = '';    // 本场识别语种（asr:stop 时随结果返回，供旁车落盘）

// 识别语种 → 腾讯云 engineModelType（火山链路仅中英支持实时，其余走 nostream）
const TENCENT_ENGINE = {
  'zh-CN': '16k_zh_en',
  'en-US': '16k_en',
  'ja-JP': '16k_ja',
  'ko-KR': '16k_ko',
  auto: '16k_multi_lang',
};

function register(deps) {
  ctx = deps || {};

  // macOS 麦克风权限检查
  ipcMain.handle('asr:check-mic-permission', async () => {
    try {
      if (process.platform === 'darwin') {
        const status = systemPreferences.getMediaAccessStatus('microphone');
        console.log('[ASR] macOS microphone permission status:', status);
        if (status === 'not-determined') {
          // 请求权限
          const result = await systemPreferences.askForMediaAccess('microphone');
          console.log('[ASR] askForMediaAccess result:', result);
          return { granted: result, status: result ? 'granted' : 'denied' };
        }
        return { granted: status === 'granted', status };
      }
      // 非 macOS 默认有权限
      return { granted: true, status: 'granted' };
    } catch (e) {
      console.error('[ASR] check-mic-permission error:', e);
      return { granted: false, status: 'error', error: e.message };
    }
  });

  // ASR 配置读写（火山引擎已升级为豆包大模型 2.0，鉴权使用 Ark API Key）
  ipcMain.handle('asr:get-config', async () => {
    return {
      provider: getSetting('asr_provider') || 'volcano',
      language: getSetting('asr_language') || 'zh-CN',
      volcano: {
        apiKey: getSetting('asr_volcano_apiKey') || '',
      },
      tencent: {
        appId: getSetting('asr_tencent_appId') || '',
        secretId: getSetting('asr_tencent_secretId') || '',
        secretKey: getSetting('asr_tencent_secretKey') || '',
        engineModelType: getSetting('asr_tencent_engineModelType') || '16k_zh_en',
      },
    };
  });

  ipcMain.handle('asr:set-config', async (event, config) => {
    if (config.provider !== undefined) setSetting('asr_provider', config.provider);
    if (config.language !== undefined) setSetting('asr_language', config.language);
    if (config.volcano) {
      if (config.volcano.apiKey !== undefined) setSetting('asr_volcano_apiKey', config.volcano.apiKey);
    }
    if (config.tencent) {
      if (config.tencent.appId !== undefined) setSetting('asr_tencent_appId', config.tencent.appId);
      if (config.tencent.secretId !== undefined) setSetting('asr_tencent_secretId', config.tencent.secretId);
      if (config.tencent.secretKey !== undefined) setSetting('asr_tencent_secretKey', config.tencent.secretKey);
      if (config.tencent.engineModelType !== undefined) setSetting('asr_tencent_engineModelType', config.tencent.engineModelType);
    }
    return { success: true };
  });

  // 启动 ASR 识别
  ipcMain.handle('asr:start', async (event, params) => {
    asrStopping = false;
    // 清理上次的资源
    _stopFfmpegPipe();
    if (asrEngine) {
      await asrEngine.stop();
      asrEngine = null;
    }

    asrWebContents = event.sender;
    const provider = params.provider || getSetting('asr_provider') || 'volcano';
    // 识别语种：zh-CN / en-US / ja-JP / ko-KR / auto
    // 火山实时链路仅支持中英及方言；日/韩/自动走流式输入模式（nostream），
    // 该模式不支持说话人分离，故语种非中英时强制关闭 diarization
    asrLanguage = String(params.language || getSetting('asr_language') || 'zh-CN');
    const multilingual = asrLanguage === 'auto' ||
      (asrLanguage !== 'zh-CN' && asrLanguage !== 'en-US');
    // 说话人分离默认开启；资源包不支持时由下面的降级重连兜底
    const diarization = !multilingual && getSetting('asr_diarization') !== false;
    let providerConfig;

    if (provider === 'volcano') {
      // 优先用 ASR 专用 key，未配置则回退到 LLM 的 Ark API Key（豆包大模型 2.0 语音与 LLM 同一 Key 体系）
      providerConfig = {
        apiKey: getSetting('asr_volcano_apiKey') || getSetting('api_key') || DEFAULT_API_KEY || '',
        diarization,
        language: asrLanguage,
      };
      if (!providerConfig.apiKey) {
        return { success: false, error: '火山引擎 ASR 未配置，请在设置中填写 Ark API Key' };
      }
    } else if (provider === 'tencent') {
      // 腾讯按语种切换识别模型；中文保留用户在设置里选定的模型
      let engineModelType = getSetting('asr_tencent_engineModelType') || '16k_zh_en';
      if (asrLanguage !== 'zh-CN' && TENCENT_ENGINE[asrLanguage]) {
        engineModelType = TENCENT_ENGINE[asrLanguage];
      }
      providerConfig = {
        appId: (getSetting('asr_tencent_appId') || '').trim(),
        secretId: (getSetting('asr_tencent_secretId') || '').trim(),
        secretKey: (getSetting('asr_tencent_secretKey') || '').trim(),
        engineModelType,
        diarization,
        language: asrLanguage,
      };
      if (!providerConfig.appId || !providerConfig.secretId || !providerConfig.secretKey) {
        return { success: false, error: '腾讯云 ASR 未配置，请在设置中填写 AppID、SecretID 和 SecretKey' };
      }
    } else {
      return { success: false, error: `不支持的 ASR 供应商: ${provider}` };
    }

    // 统一绑定回调；连接阶段错误交由 connect() reject 处理，
    // 避免「开启说话人分离失败→自动降级重连」期间向渲染层误报
    const bindEngine = (engine) => {
      let ready = false;
      engine.onResult = (text, isFinal, accumulatedText, preview) => {
        if (asrWebContents && !asrWebContents.isDestroyed()) {
          asrWebContents.send('asr:result', { text, isFinal, accumulatedText, preview });
        }
      };
      engine.onError = (err) => {
        console.error('[ASR] Error:', err.message);
        if (!ready) return;
        if (asrWebContents && !asrWebContents.isDestroyed()) {
          asrWebContents.send('asr:error', { message: err.message });
        }
      };
      engine.onStart = () => {
        ready = true;
        if (asrWebContents && !asrWebContents.isDestroyed()) {
          asrWebContents.send('asr:started', { provider });
        }
      };
      return engine;
    };

    try {
      asrEngine = bindEngine(new ASREngine(provider, providerConfig));
      await asrEngine.connect();
      petThinking(true, 'asr'); // 桌面宠物：语音识别中 → 思考态
      return { success: true, provider, diarization: providerConfig.diarization !== false, language: asrLanguage };
    } catch (e) {
      // 资源包未开通说话人分离时，自动去掉该参数重连一次（单说话人降级）
      if (providerConfig.diarization !== false) {
        console.warn('[ASR] diarization connect failed, retry without it:', e.message);
        try {
          asrEngine = bindEngine(new ASREngine(provider, { ...providerConfig, diarization: false }));
          await asrEngine.connect();
          petThinking(true, 'asr');
          return { success: true, provider, diarization: false, language: asrLanguage };
        } catch (e2) {
          asrEngine = null;
          petThinking(false, 'asr');
          return { success: false, error: e2.message };
        }
      }
      asrEngine = null;
      petThinking(false, 'asr');
      return { success: false, error: e.message };
    }
  });

  // 发送音频片段（WebM/Opus → ffmpeg → PCM → ASR）
  ipcMain.handle('asr:audio-chunk', async (event, data) => {
    if (!asrEngine || asrStopping) return { success: false };
    try {
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);

      // 启动 ffmpeg 管道（首次调用时）
      if (!ffmpegProc) {
        _startFfmpegPipe();
      }

      // 把 WebM 数据写入 ffmpeg stdin（管道关闭时放弃本块，等待下次自动重建管道）
      const stdin = ffmpegProc && ffmpegProc.stdin;
      if (stdin && stdin.writable && !stdin.destroyed && !stdin.writableEnded) {
        stdin.write(buffer, (err) => {
          if (err) console.warn('[FFmpeg] audio chunk write failed:', err.message);
        });
      }

      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 停止 ASR 识别
  ipcMain.handle('asr:stop', async () => {
    asrStopping = true;
    petThinking(false, 'asr'); // 桌面宠物：停止识别 → 退出思考态

    const engine = asrEngine;
    // 优雅排空 ffmpeg：等其退出并取回残余 PCM（不足 200ms 的句尾）
    const tail = await _drainFfmpegPipe();

    if (!engine) {
      asrStopping = false;
      return { success: true, text: '' };
    }
    try {
      // 末帧前补发句尾 PCM，随后 engine.stop() 发末帧并等待服务端推完最终结果、关闭连接
      if (tail && tail.length) engine.sendAudioChunk(tail);
      const text = await engine.stop();
      // 逐句时间戳：随停止结果一并返回，供渲染进程按 audioPath 落到旁车文件
      const utterances = engine.getUtterances ? engine.getUtterances() : [];
      // 本场语种：自动模式取 lid 检测结果，显式模式即配置语种
      const language = (engine.getLanguage && engine.getLanguage()) || asrLanguage;
      asrEngine = null;
      return { success: true, text: text || engine.getAccumulatedText(), utterances, language };
    } catch (e) {
      asrEngine = null;
      return { success: false, error: e.message };
    } finally {
      asrStopping = false;
    }
  });
}

// ── WebM→PCM 转换管道（使用 ffmpeg）
let ffmpegProc = null;
let ffmpegPcmBuffer = Buffer.alloc(0);

function _startFfmpegPipe() {
  if (ffmpegProc) return;
  const { spawn } = require('child_process');
  const path = require('path');
  const fs = require('fs');
  // 优先使用打包的 ffmpeg，回退到系统安装
  let ffmpegPath = process.env.FFMPEG_PATH;
  if (!ffmpegPath) {
    const arch = process.arch; // 'arm64' or 'x64'
    const bundledName = arch === 'arm64' ? 'ffmpeg-arm64' : 'ffmpeg-x64';

    // 尝试多个可能的路径
    const candidates = [];
    if (app.isPackaged) {
      // asarUnpack 模式：resources/** 解包到 app.asar.unpacked/resources/
      candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'bin', bundledName));
      // extraResources 模式（如果配置了 extraResources）
      candidates.push(path.join(process.resourcesPath, 'bin', bundledName));
      // 直接在 resourcesPath 下
      candidates.push(path.join(process.resourcesPath, 'resources', 'bin', bundledName));
    }
    // 开发模式（本模块位于 main-process/ipc/，项目根在两级之上）
    candidates.push(path.join(__dirname, '..', '..', 'resources', 'bin', bundledName));
    // 回退：PATH 中的 ffmpeg
    candidates.push('ffmpeg');

    ffmpegPath = null;
    for (const candidate of candidates) {
      try {
        if (candidate === 'ffmpeg') {
          // 检查系统 PATH 中是否有 ffmpeg
          const { execSync } = require('child_process');
          execSync('which ffmpeg', { stdio: 'pipe' });
          ffmpegPath = 'ffmpeg';
          console.log('[FFmpeg] Using system PATH');
          break;
        }
        // 检查文件存在
        fs.accessSync(candidate, fs.constants.F_OK);
        // 确保有执行权限（打包后可能丢失）
        try {
          fs.chmodSync(candidate, 0o755);
        } catch (e) {
          console.warn('[FFmpeg] chmod failed:', candidate, e.message);
        }
        // 再次验证可执行
        fs.accessSync(candidate, fs.constants.X_OK);
        ffmpegPath = candidate;
        console.log('[FFmpeg] Using bundled:', ffmpegPath);
        break;
      } catch (e) {
        console.log('[FFmpeg] Candidate not usable:', candidate, e.message);
      }
    }

    if (!ffmpegPath) {
      console.error('[FFmpeg] No ffmpeg found in any candidate path');
      // 最后回退，即使可能失败
      ffmpegPath = candidates[candidates.length - 2] || candidates[0];
    }
  }
  ffmpegProc = spawn(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'webm',         // 输入格式
    '-i', 'pipe:0',       // 从 stdin 读
    '-f', 's16le',        // 输出原始 PCM (signed 16-bit little-endian)
    '-ar', '16000',       // 采样率 16kHz
    '-ac', '1',           // 单声道
    'pipe:1'              // 输出到 stdout
  ]);

  ffmpegProc.stdout.on('data', (pcmChunk) => {
    if (!asrEngine) return;
    // 分成 6400 字节的小包（16kHz * 16bit * 200ms = 6400 bytes）发送
    ffmpegPcmBuffer = Buffer.concat([ffmpegPcmBuffer, pcmChunk]);
    const chunkSize = 6400;
    while (ffmpegPcmBuffer.length >= chunkSize) {
      asrEngine.sendAudioChunk(ffmpegPcmBuffer.slice(0, chunkSize));
      ffmpegPcmBuffer = ffmpegPcmBuffer.slice(chunkSize);
    }
  });

  const proc = ffmpegProc;

  ffmpegProc.stderr.on('data', (d) => {
    const msg = d.toString().trim();
    if (msg) console.error('[FFmpeg]', msg);
  });

  // ffmpeg 异常退出后继续写 stdin 会异步抛 EPIPE（无监听器则冒泡为
  // uncaughtException 并触发 Electron 原生错误框），在此就地消化并标记进程失效
  ffmpegProc.stdin.on('error', (err) => {
    console.warn('[FFmpeg] stdin error:', err && err.message);
    if (ffmpegProc === proc) {
      ffmpegProc = null;
      ffmpegPcmBuffer = Buffer.alloc(0);
    }
  });

  ffmpegProc.on('close', (code) => {
    console.log('[FFmpeg] process closed, code:', code);
    if (ffmpegProc === proc) {
      ffmpegProc = null;
      ffmpegPcmBuffer = Buffer.alloc(0);
    }
  });

  ffmpegProc.on('error', (err) => {
    console.error('[FFmpeg] spawn error:', err.message, 'path was:', ffmpegPath);
    if (ffmpegProc === proc) ffmpegProc = null;
  });
}

function _stopFfmpegPipe() {
  if (ffmpegProc) {
    try { ffmpegProc.stdin.end(); } catch (_) {}
    ffmpegProc = null;
  }
  ffmpegPcmBuffer = Buffer.alloc(0);
}

/**
 * 停止录音时的「优雅排空」：结束 ffmpeg stdin 并等待进程退出（stdout 数据全部吐出），
 * 返回残余的不足 6400 字节的 PCM 尾巴（<200ms），供 asr:stop 在末帧前补发，
 * 避免句尾音频丢失。800ms 兜底超时，防止异常退出时收尾永久挂起。
 */
function _drainFfmpegPipe() {
  return new Promise((resolve) => {
    const proc = ffmpegProc;
    if (!proc) {
      const tail = ffmpegPcmBuffer;
      ffmpegPcmBuffer = Buffer.alloc(0);
      return resolve(tail);
    }
    // 先摘掉全局引用：阻止迟到音频块重建管道；同时让 spawn 时注册的
    // close 监听（仅在 ffmpegProc===proc 时清 buffer）跳过清空，保留尾巴
    ffmpegProc = null;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      const tail = ffmpegPcmBuffer;
      ffmpegPcmBuffer = Buffer.alloc(0);
      resolve(tail);
    };
    const timer = setTimeout(finish, 800);
    proc.once('close', () => { clearTimeout(timer); finish(); });
    try { proc.stdin.end(); } catch (_) { clearTimeout(timer); finish(); }
  });
}

module.exports = { register };
