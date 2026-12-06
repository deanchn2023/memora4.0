/**
 * asr-tencent.js — 腾讯云实时语音识别 WebSocket 客户端
 *
 * 从 asr-engine.js 机械拆出（行为不变），仅负责腾讯云协议；
 * 由 asr-engine.js 统一装配。
 */

const WebSocket = require('ws');
const crypto = require('crypto');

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

module.exports = { TencentASR };
