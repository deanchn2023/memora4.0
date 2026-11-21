/**
 * ASR Engine — 实时语音识别 WebSocket 客户端
 * 支持火山引擎和腾讯云 ASR
 * 
 * 使用方式:
 *   const asr = new ASREngine(provider, config);
 *   asr.onResult(text, isFinal) → 识别结果回调
 *   asr.onError(err) → 错误回调
 *   asr.onStart() → 连接成功回调
 *   asr.connect() → 建立连接
 *   asr.sendAudioChunk(buffer) → 发送音频片段 (ArrayBuffer/Buffer)
 *   asr.stop() → 结束识别并关闭连接
 */

const WebSocket = require('ws');
const crypto = require('crypto');
const zlib = require('zlib');

// ─── 火山引擎 豆包流式语音识别大模型 2.0（doubao-seed-asr-2.0） ──
// 官方文档: https://www.volcengine.com/docs/82379/2516286
// 端点: wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_async
// 鉴权: X-Api-Key (Ark API Key) + X-Api-Resource-Id (volc.seedasr.sauc.duration)
// 二进制帧: 4B 头 + [4B 序列号] + [4B payload 长度] + GZIP(payload)
//   头: [0]=0x11(协议V1+头长1) [1]=(类型<<4)|标志 [2]=(序列化<<4)|压缩 [3]=保留
//   客户端全量请求=0b0001, 音频请求=0b0010, 服务端响应=0b1001, 错误=0b1111
//   标志: POS_SEQUENCE=0b0001(带正序列号) NEG_WITH_SEQUENCE=0b0011(末帧负序列号)
class VolcanoASR {
  constructor(config) {
    this.apiKey = config.apiKey;
    this.wsUrl = config.wsUrl || 'wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_async';
    this.resourceId = config.resourceId || 'volc.seedasr.sauc.duration';
    this.ws = null;
    this.onResult = null;
    this.onError = null;
    this.onStart = null;
    this._ended = false;
    this._seq = 1;
    // 说话人分离（资源包未开通时服务端忽略该参数，按单说话人降级）
    this.diarization = config.diarization !== false;
    // 火山大模型流式识别：每帧 result.text 都是整场累积全文（非增量）
    this.cumulativeResults = true;
    // ASR 逐句时间戳（utterances，单位 ms）：仅保留 definite=true 的稳定句，
    // 用于音频知识视图「点击句子播放对应录音片段」，不写入记事本正文。
    this.utterances = [];
  }

  // 合并逐句结果（按起止时间 + 说话人去重；后到的稳定句覆盖先到的）
  _mergeUtterances(list) {
    if (!Array.isArray(list) || !list.length) return;
    const map = new Map(this.utterances.map(u =>
      [u.start_time + ':' + u.end_time + ':' + (u.speakerId || ''), u]));
    for (const u of list) {
      if (!u || u.definite !== true) continue;
      const start = Number(u.start_time);
      const end = Number(u.end_time);
      if (!isFinite(start) || !isFinite(end) || end < start) continue;
      const rawSpk = u.speaker_id != null ? u.speaker_id : u.speaker;
      const speakerId = rawSpk != null && rawSpk !== '' ? String(rawSpk) : null;
      map.set(start + ':' + end + ':' + (speakerId || ''), {
        text: String(u.text || ''), start_time: start, end_time: end, speakerId
      });
    }
    this.utterances = Array.from(map.values()).sort((a, b) => a.start_time - b.start_time);
  }

  getUtterances() {
    return this.utterances.slice();
  }

  // 构造 4 字节帧头
  static _header(messageType, flags) {
    return Buffer.from([
      0x11, // 协议版本 1 + 头大小 1(×4字节)
      ((messageType & 0x0f) << 4) | (flags & 0x0f),
      0x11, // 序列化=JSON(0b0001) + 压缩=GZIP(0b0001)
      0x00, // 保留
    ]);
  }

  // 客户端全量请求（首帧 JSON 配置）
  _fullClientRequest() {
    const req = {
      user: { uid: 'memora' },
      audio: { format: 'pcm', codec: 'raw', rate: 16000, bits: 16, channel: 1 },
      request: {
        model_name: 'bigmodel',
        enable_itn: true,
        enable_punc: true,
        enable_ddc: true,
        show_utterances: true,
        enable_nonstream: false,
        ...(this.diarization ? { enable_speaker_info: true } : {}),
      },
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(req), 'utf8'));
    const seq = Buffer.alloc(4);
    seq.writeInt32BE(this._seq, 0);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(gz.length, 0);
    this._seq += 1;
    return Buffer.concat([VolcanoASR._header(0b0001, 0b0001), seq, size, gz]);
  }

  // 音频请求（GZIP 压缩；末帧用负序列号 + NEG_WITH_SEQUENCE）
  _audioOnlyRequest(buf, isLast) {
    const gz = zlib.gzipSync(buf);
    const seqVal = isLast ? -this._seq : this._seq;
    const seq = Buffer.alloc(4);
    seq.writeInt32BE(seqVal, 0);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(gz.length, 0);
    if (!isLast) this._seq += 1;
    return Buffer.concat([VolcanoASR._header(0b0010, isLast ? 0b0011 : 0b0001), seq, size, gz]);
  }

  connect() {
    return new Promise((resolve, reject) => {
      try {
        const reqId = crypto.randomUUID();
        this.ws = new WebSocket(this.wsUrl, {
          headers: {
            'X-Api-Key': this.apiKey,
            'X-Api-Resource-Id': this.resourceId,
            'X-Api-Request-Id': reqId,
            'X-Api-Connect-Id': reqId,
            'X-Api-Sequence': '-1',
          },
        });

        const timeout = setTimeout(() => {
          reject(new Error('火山引擎 ASR 连接超时'));
          this.ws.close();
        }, 10000);

        this.ws.on('open', () => {
          // 首帧: full client request（seq=1，后续音频从 seq=2 起）
          this.ws.send(this._fullClientRequest());
          clearTimeout(timeout);
          if (this.onStart) this.onStart();
          resolve();
        });

        this.ws.on('message', (data) => {
          try {
            const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
            if (buf.length < 4) return;
            const headerSize = (buf[0] & 0x0f) * 4;
            const messageType = (buf[1] >> 4) & 0x0f;
            const flags = buf[1] & 0x0f;
            const serialization = (buf[2] >> 4) & 0x0f;
            const compression = buf[2] & 0x0f;
            let payload = buf.slice(headerSize);
            if (flags & 0b0001) payload = payload.slice(4); // 4 字节序列号
            if (flags & 0b0100) payload = payload.slice(4); // 4 字节事件号

            let code = 0;
            if (messageType === 0b1001) { // 服务端全量响应
              if (payload.length < 4) return;
              const size = payload.readUInt32BE(0);
              payload = payload.slice(4, 4 + size);
            } else if (messageType === 0b1111) { // 错误响应: code(4B) + size(4B) + payload
              if (payload.length < 8) return;
              code = payload.readInt32BE(0);
              const size = payload.readUInt32BE(4);
              payload = payload.slice(8, 8 + size);
            } else {
              return;
            }

            if (compression === 0b0001 && payload.length) {
              try { payload = zlib.gunzipSync(payload); } catch (e) { /* 忽略 */ }
            }

            let json = null;
            if (serialization === 0b0001 && payload.length) {
              try { json = JSON.parse(payload.toString('utf8')); } catch (e) { /* 忽略 */ }
            }

            if (code !== 0 || (json && json.code && json.code !== 0)) {
              const errCode = code || json?.code || 'unknown';
              const errMsg = json?.message || json?.payload_msg || `ASR 错误码 ${errCode}`;
              if (this.onError) this.onError(new Error(`火山引擎 ASR 错误: ${errMsg} (code=${errCode})`));
              return;
            }

            if (json) {
              const result = json.result || {};
              const text = result.text || '';
              // utterances[].definite=true 表示该句已稳定（最终结果）
              const definite = (result.utterances || []).some(u => u.definite);
              this._mergeUtterances(result.utterances);
              if (text && this.onResult) this.onResult(text, !!definite);
            }
          } catch (e) {
            // 忽略解析错误
          }
        });

        this.ws.on('error', (err) => {
          clearTimeout(timeout);
          if (this.onError) this.onError(err);
          reject(err);
        });

        this.ws.on('close', () => {
          clearTimeout(timeout);
          // 连接关闭
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  sendAudioChunk(buffer) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && !this._ended) {
      const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
      if (!buf.length) return;
      this.ws.send(this._audioOnlyRequest(buf, false));
    }
  }

  async stop() {
    this._ended = true;
    const ws = this.ws;
    if (!ws) return;
    try {
      if (ws.readyState === WebSocket.OPEN) {
        // 末帧: 负序列号 + NEG_WITH_SEQUENCE 标志。
        // 服务端收到末帧后会先推送唯一的最终结果帧（definite=true，整场全文+标点），
        // 再主动关闭连接（实测 100–200ms，close 1000 / reason: finish last sequence）。
        // 必须等服务端关闭；若同 tick 主动 ws.close()，最终帧会被抢丢，
        // 表现为「录音时实时转译正常，点结束却提示失败且文字消失」。
        ws.send(this._audioOnlyRequest(Buffer.alloc(0), true));
        await new Promise((resolve) => {
          let settled = false;
          const finish = () => { if (!settled) { settled = true; resolve(); } };
          const timer = setTimeout(() => {
            // 兜底：服务端未按时关闭时才主动关闭
            try { if (ws.readyState === WebSocket.OPEN) ws.close(); } catch (_) {}
            finish();
          }, 2500);
          ws.once('close', () => { clearTimeout(timer); finish(); });
        });
      }
    } catch (e) {
      // 忽略关闭错误
    }
  }
}

// ─── 腾讯云 ASR ──────────────────────────────────────────────
class TencentASR {
  constructor(config) {
    this.appId = config.appId;
    this.secretId = config.secretId;
    this.secretKey = config.secretKey;
    this.engineModelType = config.engineModelType || '16k_zh_en';
    // voice_format: 1 = PCM（16kHz, 16-bit, mono）
    // VoiceRecorder 解码 WebM 后输出 PCM，所以这里用 1
    this.voiceFormat = 1;
    this.wsUrl = 'asr.cloud.tencent.com/asr/v2';
    this.ws = null;
    this.onResult = null;
    this.onError = null;
    this.onStart = null;
    this._voiceId = null;
    // 说话人分离：腾讯 16k_zh_en 等模型支持 speaker_diarization
    this.diarization = config.diarization !== false;
    this.utterances = [];
  }

  _generateSignature(params) {
    // 1. 拼接签名原文（除 signature 外的参数按字典序排序）
    // 签名路径必须包含 appId：asr.cloud.tencent.com/asr/v2/{appId}?{params}
    // 参数值使用原始值，不做 URL 编码（参考官方文档）
    const sortedKeys = Object.keys(params).sort();
    const queryParts = sortedKeys.map(k => `${k}=${params[k]}`);
    const signStr = `${this.wsUrl}/${this.appId}?${queryParts.join('&')}`;

    // 2. HMAC-SHA1 加密
    const hmac = crypto.createHmac('sha1', this.secretKey);
    hmac.update(signStr);
    const signature = hmac.digest('base64');

    // 3. 返回原始 Base64 签名（URL 编码在 connect() 中单独处理 signature）
    return signature;
  }

  connect() {
    return new Promise((resolve, reject) => {
      try {
        this._voiceId = crypto.randomUUID();

        const params = {
          secretid: this.secretId,
          timestamp: Math.floor(Date.now() / 1000).toString(),
          expired: Math.floor(Date.now() / 1000 + 86400).toString(),
          nonce: Math.floor(Math.random() * 1000000000).toString(),
          engine_model_type: this.engineModelType,
          voice_id: this._voiceId,
          voice_format: this.voiceFormat.toString(),
          needvad: '1',
          filter_punc: '1',
          ...(this.diarization ? { speaker_diarization: '1', speaker_number: '0' } : {}),
        };

        const signature = this._generateSignature(params);

        // 按官方文档方式构建 URL：
        // 1. 非签名参数按字典序排列，使用原始值（不 URL 编码）
        // 2. 签名参数 URL 编码后追加到末尾
        const sortedKeys = Object.keys(params).sort();
        const rawQueryString = sortedKeys
          .map(k => `${k}=${params[k]}`)
          .join('&');
        const signatureEncoded = encodeURIComponent(signature);
        const url = `wss://${this.wsUrl}/${this.appId}?${rawQueryString}&signature=${signatureEncoded}`;

        console.log('[ASR] Signing string:', `${this.wsUrl}/${this.appId}?${rawQueryString}`);
        console.log('[ASR] Signature (raw):', signature);
        console.log('[ASR] Signature (encoded):', signatureEncoded);
        console.log('[ASR] Full URL:', url.replace(/secretid=[^&]+/, 'secretid=***'));
        console.log('[ASR] SecretId:', this.secretId ? this.secretId.substring(0, 6) + '...' : 'MISSING');
        console.log('[ASR] SecretKey:', this.secretKey ? this.secretKey.substring(0, 4) + '...' : 'MISSING');
        console.log('[ASR] AppId:', this.appId);

        this.ws = new WebSocket(url);

        const timeout = setTimeout(() => {
          reject(new Error('腾讯云 ASR 连接超时'));
          this.ws.close();
        }, 10000);

        this.ws.on('open', () => {
          // 等待握手成功响应
        });

        this.ws.on('message', (data) => {
          try {
            const msg = JSON.parse(data.toString());
            if (msg.code !== 0) {
              if (this.onError) this.onError(new Error(`腾讯云 ASR 错误: ${msg.message} (code=${msg.code})`));
              clearTimeout(timeout);
              reject(new Error(`腾讯云 ASR 握手失败: ${msg.message}`));
              return;
            }

            // 握手成功
            if (msg.message === 'success' && !this._handshakeDone) {
              this._handshakeDone = true;
              clearTimeout(timeout);
              if (this.onStart) this.onStart();
              resolve();
              return;
            }

            // 识别结果
            if (msg.result) {
              const r = msg.result;
              const text = r.voice_text_str || '';
              const sliceType = r.slice_type;
              // slice_type: 0=开始, 1=识别中, 2=识别结束(稳态)
              const isFinal = sliceType === 2 || msg.final === 1;
              if (isFinal && text) {
                const start = Number(r.start_time);
                const end = Number(r.end_time);
                if (isFinite(start) && isFinite(end) && end >= start) {
                  this.utterances.push({
                    text,
                    start_time: start,
                    end_time: end,
                    speakerId: r.speaker_id != null ? String(r.speaker_id) : null
                  });
                }
              }
              if (this.onResult) this.onResult(text, isFinal);
            }

            if (msg.final === 1) {
              // 最终结果，连接将被服务端关闭
            }
          } catch (e) {
            // 忽略解析错误
          }
        });

        this.ws.on('error', (err) => {
          clearTimeout(timeout);
          if (this.onError) this.onError(err);
          reject(err);
        });

        this.ws.on('close', () => {
          // 连接关闭
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  sendAudioChunk(buffer) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(buffer);
    }
  }

  getUtterances() {
    const map = new Map();
    for (const u of this.utterances) {
      map.set(u.start_time + ':' + u.end_time + ':' + (u.speakerId || ''), u);
    }
    return Array.from(map.values()).sort((a, b) => a.start_time - b.start_time);
  }

  async stop() {
    const ws = this.ws;
    if (!ws) return;
    try {
      if (ws.readyState === WebSocket.OPEN) {
        // 发送结束信号；最终结果分片由服务端在关闭前推完，先等服务端关闭，
        // 不主动抢先 close（与火山同一收尾语义）
        ws.send(JSON.stringify({ type: 'end' }));
        await new Promise((resolve) => {
          let settled = false;
          const finish = () => { if (!settled) { settled = true; resolve(); } };
          const timer = setTimeout(() => {
            try { if (ws.readyState === WebSocket.OPEN) ws.close(); } catch (_) {}
            finish();
          }, 3000);
          ws.once('close', () => { clearTimeout(timer); finish(); });
        });
      }
    } catch (e) {
      // 忽略关闭错误
    }
  }
}

// ─── ASR 引擎工厂 ────────────────────────────────────────────
class ASREngine {
  constructor(provider, config) {
    this.provider = provider;
    this.config = config;
    this.client = null;
    this.onResult = null;
    this.onError = null;
    this.onStart = null;
    this._accumulatedText = '';   // 已稳定(final)文本
    this._lastInterimText = '';   // 最近一帧实时文本（final 缺失时兜底）
  }

  connect() {
    if (this.provider === 'volcano') {
      this.client = new VolcanoASR(this.config);
    } else if (this.provider === 'tencent') {
      this.client = new TencentASR(this.config);
    } else {
      return Promise.reject(new Error(`不支持的 ASR 供应商: ${this.provider}`));
    }

    // 每次新会话重置，防止上一段录音文本串入
    this._accumulatedText = '';
    this._lastInterimText = '';

    this.client.onResult = (text, isFinal) => {
      if (this.client.cumulativeResults) {
        // 火山：每帧 text 都是整场累积全文。final 帧直接替换；
        // 实时帧只记最后一份，用于极端情况下 final 丢失时兜底
        this._lastInterimText = text || '';
        if (isFinal) this._accumulatedText = text || '';
      } else if (isFinal) {
        // 腾讯：分片增量，final 分片追加
        this._accumulatedText += text;
      }
      // preview = 当前应展示的完整文本（两种供应商语义统一）：
      //   火山：每帧本身就是整场全文，直接展示，绝不能再与已稳定文本拼接
      //   腾讯：已稳定文本 + 当前未稳定分片
      const preview = this.client.cumulativeResults
        ? (text || this._accumulatedText)
        : (this._accumulatedText + (isFinal ? '' : (text || '')));
      if (this.onResult) this.onResult(text, isFinal, this._accumulatedText, preview);
    };
    this.client.onError = (err) => {
      if (this.onError) this.onError(err);
    };
    this.client.onStart = () => {
      if (this.onStart) this.onStart();
    };

    return this.client.connect();
  }

  sendAudioChunk(buffer) {
    if (this.client) {
      this.client.sendAudioChunk(buffer);
    }
  }

  async stop() {
    if (this.client) {
      await this.client.stop();
    }
    // 优先最终稳定文本；极端情况下 final 帧缺失时回退最后一帧实时文本，
    // 避免「明明转出来了却提示失败」
    return this._accumulatedText || this._lastInterimText || '';
  }

  getAccumulatedText() {
    return this._accumulatedText || this._lastInterimText || '';
  }

  // 逐句时间戳（火山大模型返回 utterances；腾讯等无此数据时返回空数组）
  getUtterances() {
    return (this.client && typeof this.client.getUtterances === 'function')
      ? this.client.getUtterances() : [];
  }
}

module.exports = { ASREngine, VolcanoASR };
